/**
 * 中国移动 · app_token 自动捕获与青龙上报（Loon 专用）
 *
 * 触发点：
 *   POST https://wx.10086.cn/qwhdsso/appTokenLogin?sid=...
 *   （进入中国移动 App「我的 → 签到领流量」页面时自动触发）
 *
 * 行为：
 *   - capture=false          直接放行
 *   - autoReport=false       仅提取并保存在本地 $persistentStore，发通知不上报
 *   - autoReport=true        经青龙 Open API 更新 CMCC_APP_TOKEN（必要时自动启用）
 *   - triggerKeepalive=true  更新后按关键词自动触发青龙保活任务验证并刷新 JWT
 *
 * 安全说明：脚本日志与通知不输出完整 app_token / Client Secret / Bearer 令牌。
 */

const STORE_KEYS = {
  token: 'cmcc_app_token',
  tokenTs: 'cmcc_app_token_ts',
  bearer: 'cmcc_ql_bearer',
  lastSync: 'cmcc_ql_last_sync',
  lastLocalNotify: 'cmcc_local_last_notify',
};

const HTTP_TIMEOUT_MS = 5000;
const SYNC_DEDUPE_MS = 5 * 60 * 1000;
const LOCAL_NOTIFY_DEDUPE_MS = 60 * 1000;
const BEARER_REFRESH_BUFFER_SEC = 300;
const DEFAULT_REMARKS = '中国移动 App 票据（Loon 自动上报）';

function toBool(val, fallback) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return fallback;
}

function toStr(val, fallback = '') {
  if (val === undefined || val === null) return fallback;
  return String(val).trim();
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function fingerprint(str) {
  const s = String(str || '');
  return `${fnv1a(s)}:${s.length}`;
}

function readJson(key) {
  try {
    const raw = $persistentStore.read(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  $persistentStore.write(JSON.stringify(value), key);
}

function notify(subtitle, body) {
  if (typeof $notification !== 'undefined' && $notification && $notification.post) {
    $notification.post('中国移动 · 票据同步', subtitle, body);
  }
}

function readConfig() {
  const arg = typeof $argument === 'object' && $argument !== null ? $argument : {};
  return {
    capture: toBool(arg.capture, true),
    autoReport: toBool(arg.autoReport, true),
    triggerKeepalive: toBool(arg.triggerKeepalive, true),
    qlUrl: toStr(arg.qlUrl, '').replace(/\/+$/, ''),
    qlClientId: toStr(arg.qlClientId, ''),
    qlClientSecret: toStr(arg.qlClientSecret, ''),
    qlEnvName: toStr(arg.qlEnvName, 'CMCC_APP_TOKEN') || 'CMCC_APP_TOKEN',
    qlCronKeyword: toStr(arg.qlCronKeyword, 'cmcc_keepalive'),
    qlNode: toStr(arg.qlNode, ''),
  };
}

function extractToken(body) {
  if (!body || typeof body !== 'string') return '';
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return '';
  }
  if (!parsed || typeof parsed.token !== 'string') return '';
  const token = parsed.token.trim();
  if (token.length < 20 || token === 'null' || token === 'undefined') return '';
  return token;
}

function httpRequest(method, url, headers, body, node) {
  return new Promise((resolve, reject) => {
    const fn = $httpClient && $httpClient[method];
    if (typeof fn !== 'function') {
      reject(new Error(`不支持的 HTTP 方法: ${method}`));
      return;
    }
    const opts = {
      url,
      timeout: HTTP_TIMEOUT_MS,
      headers: headers || {},
    };
    if (body !== undefined && body !== null) {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    if (node) {
      opts.node = node;
    }
    fn.call($httpClient, opts, (error, response, data) => {
      if (error) {
        reject(new Error(typeof error === 'string' ? error : (error.message || '网络请求失败')));
        return;
      }
      const status = response ? (response.status || response.statusCode || 0) : 0;
      let json = null;
      if (typeof data === 'string' && data.trim()) {
        try {
          json = JSON.parse(data);
        } catch {
          json = null;
        }
      }
      resolve({ status, json, raw: data || '' });
    });
  });
}

async function getBearerToken(cfg, forceRefresh = false) {
  const cidHash = fnv1a(cfg.qlClientId);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!forceRefresh) {
    const cached = readJson(STORE_KEYS.bearer);
    if (
      cached &&
      cached.token &&
      cached.url === cfg.qlUrl &&
      cached.cidHash === cidHash &&
      Number(cached.exp || 0) - nowSec > BEARER_REFRESH_BUFFER_SEC
    ) {
      return cached.token;
    }
  }

  const url =
    `${cfg.qlUrl}/open/auth/token` +
    `?client_id=${encodeURIComponent(cfg.qlClientId)}` +
    `&client_secret=${encodeURIComponent(cfg.qlClientSecret)}`;
  const res = await httpRequest('get', url, {}, null, cfg.qlNode);
  if (res.status !== 200 || !res.json || res.json.code !== 200 || !res.json.data || !res.json.data.token) {
    const msg = (res.json && res.json.message) || `HTTP ${res.status}`;
    throw new Error(`青龙鉴权失败: ${msg}`);
  }
  const token = res.json.data.token;
  const exp = Number(res.json.data.expiration || nowSec + 3600);
  writeJson(STORE_KEYS.bearer, { token, exp, url: cfg.qlUrl, cidHash });
  return token;
}

async function qlApi(cfg, method, path, body, allowRetry = true) {
  const bearer = await getBearerToken(cfg, false);
  const headers = { Authorization: `Bearer ${bearer}` };
  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await httpRequest(method, `${cfg.qlUrl}${path}`, headers, body, cfg.qlNode);
  const isUnauthorized = res.status === 401 || (res.json && res.json.code === 401);
  if (isUnauthorized && allowRetry) {
    $persistentStore.write('', STORE_KEYS.bearer);
    await getBearerToken(cfg, true);
    return qlApi(cfg, method, path, body, false);
  }
  if (res.status < 200 || res.status >= 300 || !res.json || res.json.code !== 200) {
    const msg = (res.json && res.json.message) || `HTTP ${res.status}`;
    throw new Error(`青龙接口 ${path} 失败: ${msg}`);
  }
  return res.json;
}

async function upsertEnv(cfg, token) {
  const listRes = await qlApi(
    cfg,
    'get',
    `/open/envs?searchValue=${encodeURIComponent(cfg.qlEnvName)}`
  );
  const list = Array.isArray(listRes.data) ? listRes.data : [];
  const existing = list.find((item) => item && item.name === cfg.qlEnvName);

  if (!existing) {
    await qlApi(cfg, 'post', '/open/envs', [
      { name: cfg.qlEnvName, value: token, remarks: DEFAULT_REMARKS },
    ]);
    return 'created';
  }

  let status = 'unchanged';
  if (existing.value !== token) {
    const payload = {
      id: existing.id,
      name: cfg.qlEnvName,
      value: token,
      remarks: existing.remarks || DEFAULT_REMARKS,
    };
    if (Array.isArray(existing.labels) && existing.labels.length > 0) {
      payload.labels = existing.labels;
    }
    await qlApi(cfg, 'put', '/open/envs', payload);
    status = 'updated';
  }

  if (existing.status !== 0) {
    await qlApi(cfg, 'put', '/open/envs/enable', [existing.id]);
    if (status === 'unchanged') status = 'enabled';
  }

  return status;
}

async function triggerKeepaliveCron(cfg) {
  const keyword = cfg.qlCronKeyword;
  if (!keyword) return { triggered: false, reason: '未设关键词' };

  const res = await qlApi(
    cfg,
    'get',
    `/open/crons?searchValue=${encodeURIComponent(keyword)}`
  );
  const items = Array.isArray(res.data)
    ? res.data
    : res.data && Array.isArray(res.data.data)
      ? res.data.data
      : [];
  const lower = keyword.toLowerCase();
  const target = items.find(
    (c) =>
      c &&
      c.isDisabled !== 1 &&
      (String(c.command || '').toLowerCase().includes(lower) ||
        String(c.name || '').toLowerCase().includes(lower))
  );
  if (!target) {
    return { triggered: false, reason: `未找到启用任务(${keyword})` };
  }
  await qlApi(cfg, 'put', '/open/crons/run', [target.id]);
  return { triggered: true, id: target.id, name: target.name || String(target.id) };
}

async function main() {
  const cfg = readConfig();
  if (!cfg.capture) {
    return;
  }

  if (typeof $request === 'undefined' || !$request || !$request.body) {
    console.log('[CMCC] 未读取到请求体，跳过');
    return;
  }

  const token = extractToken($request.body);
  if (!token) {
    console.log('[CMCC] appTokenLogin 请求体无有效 token（可能是纯 JWT 续期），跳过');
    return;
  }

  const fp = fingerprint(token);
  const now = Date.now();
  $persistentStore.write(token, STORE_KEYS.token);
  $persistentStore.write(String(now), STORE_KEYS.tokenTs);

  if (!cfg.autoReport) {
    const prev = readJson(STORE_KEYS.lastLocalNotify);
    if (!prev || prev.fp !== fp || now - Number(prev.ts || 0) >= LOCAL_NOTIFY_DEDUPE_MS) {
      writeJson(STORE_KEYS.lastLocalNotify, { fp, ts: now });
      notify('已捕获（仅本地保存）', `已提取 app_token（${token.length} 字符），自动上报开关当前关闭。`);
    }
    console.log(`[CMCC] 已本地捕获 app_token（${token.length} 字符，自动上报关闭）`);
    return;
  }

  if (!cfg.qlUrl || !/^https?:\/\//i.test(cfg.qlUrl) || !cfg.qlClientId || !cfg.qlClientSecret) {
    notify('上报未配置', `已捕获 app_token（${token.length} 字符），请补全插件里的青龙地址与 Client 凭据。`);
    console.log('[CMCC] 青龙地址或 Client 凭据缺失，跳过自动上报');
    return;
  }

  const lastSync = readJson(STORE_KEYS.lastSync);
  if (
    lastSync &&
    lastSync.fp === fp &&
    lastSync.url === cfg.qlUrl &&
    lastSync.env === cfg.qlEnvName &&
    now - Number(lastSync.ts || 0) < SYNC_DEDUPE_MS
  ) {
    console.log('[CMCC] 5 分钟内已成功同步相同票据，跳过重复上报');
    return;
  }

  const envAction = await upsertEnv(cfg, token);
  writeJson(STORE_KEYS.lastSync, {
    fp,
    url: cfg.qlUrl,
    env: cfg.qlEnvName,
    ts: now,
  });

  const actionLabel = {
    created: '已新建',
    updated: '已更新',
    enabled: '已启用',
    unchanged: '已是最新',
  }[envAction] || '已同步';

  let keepaliveNote = '';
  if (cfg.triggerKeepalive && cfg.qlCronKeyword) {
    try {
      const ka = await triggerKeepaliveCron(cfg);
      keepaliveNote = ka.triggered
        ? `；已触发保活任务(ID=${ka.id})`
        : `；未触发保活(${ka.reason})`;
    } catch (err) {
      keepaliveNote = `；保活触发失败(${err.message || err})`;
    }
  }

  const msg = `${cfg.qlEnvName} ${actionLabel}（${token.length} 字符）${keepaliveNote}`;
  console.log(`[CMCC] 自动上报成功：${msg}`);
  notify('自动上报青龙成功', msg);
}

main()
  .catch((err) => {
    const reason = (err && err.message) || String(err);
    console.log(`[CMCC] 自动上报失败: ${reason}`);
    notify('自动上报青龙失败', `${reason}（票据已暂存本地）`);
  })
  .finally(() => {
    if (typeof $done === 'function') {
      $done({});
    }
  });
