/**
 * 移动云盘 · 凭据自动捕获与青龙上报（Loon 专用）
 *
 * 触发点：
 *   1. 打开移动云盘 App 首页，命中 user-njs.yun.139.com/user/ -> 抓 Authorization（含手机号）+ 真机 UA
 *   2. 进入「签到领云朵」触发 receiveV3（mrp/m.mcloud.139.com）-> 抓 deviceToken（请求体 deviceId）+ 真机 UA
 *
 * 行为：
 *   - capture=false      直接放行
 *   - autoReport=false   仅本地保存 ydyp_data 并弹窗提示
 *   - autoReport=true    经青龙 Open API 自动写入并启用 YDYP_AUTH（JSON 数组格式）
 *   - triggerSign=true   当 Authorization 与 deviceToken 均齐备时，自动启用并触发青龙移动云盘签到任务验证
 *
 * 安全说明：脚本日志与通知不输出完整 Authorization / deviceToken / Client Secret / Bearer 令牌。
 */

const STORE_KEYS = {
  data: 'ydyp_data',
  deviceToken: 'ydyp_device_token',
  ua: 'ydyp_ua',
  bearer: 'ydyp_ql_bearer',
  lastSync: 'ydyp_ql_last_sync',
  lastLocalNotify: 'ydyp_local_last_notify',
  lastRunTrigger: 'ydyp_ql_last_run_trigger',
};

const HTTP_TIMEOUT_MS = 5000;
const SYNC_DEDUPE_MS = 5 * 60 * 1000;
const LOCAL_NOTIFY_DEDUPE_MS = 15 * 1000;
const RUN_TRIGGER_DEDUPE_MS = 5 * 60 * 1000;
const BEARER_REFRESH_BUFFER_SEC = 300;
const DEFAULT_REMARKS = '移动云盘凭据（Loon 自动上报，含 Authorization/deviceToken/UA）';
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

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

function getHeader(headers, name) {
  const target = String(name).toLowerCase();
  for (const key in headers || {}) {
    if (String(key).toLowerCase() === target) return String(headers[key] || '').trim();
  }
  return '';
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

function maskPhone(phone) {
  const value = String(phone || '');
  return value.length >= 11 ? `${value.slice(0, 3)}****${value.slice(-4)}` : value || '未识别';
}

function readJson(key, fallback = null) {
  try {
    const raw = $persistentStore.read(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  $persistentStore.write(JSON.stringify(value), key);
}

function notify(subtitle, body) {
  if (typeof $notification !== 'undefined' && $notification && $notification.post) {
    $notification.post('移动云盘 · 凭据同步', subtitle, body);
  }
}

function readConfig() {
  const arg = typeof $argument === 'object' && $argument !== null ? $argument : {};
  return {
    capture: toBool(arg.capture, true),
    autoReport: toBool(arg.autoReport, true),
    triggerSign: toBool(arg.triggerSign, true),
    qlUrl: toStr(arg.qlUrl, '').replace(/\/+$/, ''),
    qlClientId: toStr(arg.qlClientId, ''),
    qlClientSecret: toStr(arg.qlClientSecret, ''),
    qlEnvName: toStr(arg.qlEnvName, 'YDYP_AUTH') || 'YDYP_AUTH',
    qlCronKeyword: toStr(arg.qlCronKeyword, '移动云盘签到'),
    qlNode: toStr(arg.qlNode, ''),
  };
}

function decodeBase64Ascii(value) {
  const raw = String(value || '').trim().replace(/^Basic(?:\s+|%20)/i, '');
  const clean = raw.replace(/[^A-Za-z0-9+/]/g, '');
  const total = Math.floor((clean.length * 6) / 8);
  const bytes = new Uint8Array(total);
  let write = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean[i]);
    const c1 = BASE64_CHARS.indexOf(i + 1 < clean.length ? clean[i + 1] : 'A');
    const c2 = BASE64_CHARS.indexOf(i + 2 < clean.length ? clean[i + 2] : 'A');
    const c3 = BASE64_CHARS.indexOf(i + 3 < clean.length ? clean[i + 3] : 'A');
    const triple = ((c0 & 63) << 18) | ((c1 & 63) << 12) | ((c2 & 63) << 6) | (c3 & 63);
    if (write < total) bytes[write++] = (triple >>> 16) & 0xff;
    if (write < total) bytes[write++] = (triple >>> 8) & 0xff;
    if (write < total) bytes[write++] = triple & 0xff;
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function normalizeAuthorization(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (/^Basic%20/i.test(trimmed)) return `Basic ${trimmed.slice(8)}`;
  if (/^Basic\s+/i.test(trimmed)) return `Basic ${trimmed.replace(/^Basic\s+/i, '')}`;
  return `Basic ${trimmed}`;
}

function parseAuthorizationRecord(authorization) {
  const normalized = normalizeAuthorization(authorization);
  if (!normalized) return null;
  const decoded = decodeBase64Ascii(normalized);
  const parts = decoded.split(':');
  if (parts.length < 3 || !/^1\d{10}$/.test(parts[1])) return null;
  return {
    phone: parts[1],
    Authorization: normalized,
    deviceToken: '',
    ua: '',
  };
}

function parseDeviceTokenFromBody(body) {
  const text = String(body || '');
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.deviceId === 'string' && parsed.deviceId.trim()) {
      return parsed.deviceId.trim();
    }
  } catch {
    // 非标准 JSON 时回退正则提取
  }
  const match = text.match(/["']deviceId["']\s*:\s*["']([^"']+)["']/);
  return match ? match[1].trim() : '';
}

function getStoredList() {
  const parsed = readJson(STORE_KEYS.data, []);
  return Array.isArray(parsed) ? parsed : [];
}

function saveAuthorizationRecord(record) {
  const list = getStoredList();
  const cachedToken = toStr($persistentStore.read(STORE_KEYS.deviceToken), '');
  const cachedUa = toStr($persistentStore.read(STORE_KEYS.ua), '');
  const index = list.findIndex((item) => item && item.phone === record.phone);

  if (index >= 0) {
    const existing = list[index];
    const merged = {
      phone: record.phone,
      Authorization: record.Authorization || existing.Authorization || '',
      deviceToken: record.deviceToken || existing.deviceToken || cachedToken || '',
      ua: record.ua || existing.ua || cachedUa || '',
    };
    const changed =
      merged.Authorization !== existing.Authorization ||
      merged.deviceToken !== existing.deviceToken ||
      merged.ua !== existing.ua;
    list[index] = merged;
    writeJson(STORE_KEYS.data, list);
    return { changed, list, record: merged };
  }

  const created = {
    phone: record.phone,
    Authorization: record.Authorization,
    deviceToken: record.deviceToken || cachedToken || '',
    ua: record.ua || cachedUa || '',
  };
  list.push(created);
  writeJson(STORE_KEYS.data, list);
  return { changed: true, list, record: created };
}

function backfillDeviceInfo(deviceToken, ua) {
  if (deviceToken) $persistentStore.write(deviceToken, STORE_KEYS.deviceToken);
  if (ua) $persistentStore.write(ua, STORE_KEYS.ua);

  const list = getStoredList();
  if (!list.length) return { changed: false, list, record: null };

  let changed = false;
  const updatedList = list.map((item) => {
    if (!item || !item.phone) return item;
    const nextToken = deviceToken || item.deviceToken || '';
    const nextUa = ua || item.ua || '';
    if (nextToken !== (item.deviceToken || '') || nextUa !== (item.ua || '')) {
      changed = true;
    }
    return {
      phone: item.phone,
      Authorization: item.Authorization || '',
      deviceToken: nextToken,
      ua: nextUa,
    };
  });
  writeJson(STORE_KEYS.data, updatedList);
  return { changed, list: updatedList, record: updatedList[0] || null };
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
        reject(new Error(typeof error === 'string' ? error : error.message || '网络请求失败'));
        return;
      }
      const status = response ? response.status || response.statusCode || 0 : 0;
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

async function upsertEnv(cfg, envValue) {
  const listRes = await qlApi(cfg, 'get', `/open/envs?searchValue=${encodeURIComponent(cfg.qlEnvName)}`);
  const list = Array.isArray(listRes.data) ? listRes.data : [];
  const existing = list.find((item) => item && item.name === cfg.qlEnvName);

  if (!existing) {
    await qlApi(cfg, 'post', '/open/envs', [
      { name: cfg.qlEnvName, value: envValue, remarks: DEFAULT_REMARKS },
    ]);
    return 'created';
  }

  let status = 'unchanged';
  if (existing.value !== envValue) {
    const payload = {
      id: existing.id,
      name: cfg.qlEnvName,
      value: envValue,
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

async function enableAndRunSignCron(cfg) {
  const keyword = cfg.qlCronKeyword;
  if (!keyword) return { triggered: false, reason: '未设关键词' };

  const res = await qlApi(cfg, 'get', `/open/crons?searchValue=${encodeURIComponent(keyword)}`);
  const items = Array.isArray(res.data)
    ? res.data
    : res.data && Array.isArray(res.data.data)
      ? res.data.data
      : [];
  const lower = keyword.toLowerCase();
  const target = items.find(
    (c) =>
      c &&
      (String(c.name || '').toLowerCase().includes(lower) ||
        String(c.command || '').toLowerCase().includes(lower))
  );
  if (!target) {
    return { triggered: false, reason: `未找到任务(${keyword})` };
  }

  let autoEnabled = false;
  if (target.isDisabled === 1) {
    await qlApi(cfg, 'put', '/open/crons/enable', [target.id]);
    autoEnabled = true;
  }

  await qlApi(cfg, 'put', '/open/crons/run', [target.id]);
  return { triggered: true, autoEnabled, id: target.id, name: target.name || String(target.id) };
}

function shouldLocalNotify(fp, now) {
  const prev = readJson(STORE_KEYS.lastLocalNotify);
  if (prev && prev.fp === fp && now - Number(prev.ts || 0) < LOCAL_NOTIFY_DEDUPE_MS) {
    return false;
  }
  writeJson(STORE_KEYS.lastLocalNotify, { fp, ts: now });
  return true;
}

async function syncToQinglong(cfg, list, record, capturedParts) {
  const payloadStr = JSON.stringify(list);
  const fp = fingerprint(payloadStr);
  const now = Date.now();
  const hasDeviceToken = Boolean(record && record.deviceToken);
  const hasUa = Boolean(record && record.ua);
  const partText = capturedParts.length ? `已捕获 ${capturedParts.join('+')}` : '凭据已更新';

  if (!cfg.autoReport) {
    if (shouldLocalNotify(fp, now)) {
      notify(
        '已本地保存（未开启自动上报）',
        `${maskPhone(record.phone)}｜${partText}｜设备令牌:${hasDeviceToken ? '✅' : '待补'} UA:${hasUa ? '✅' : '待补'}`
      );
    }
    console.log(`[YunDisk] 已本地保存 ${maskPhone(record.phone)}（自动上报关闭）`);
    return;
  }

  if (!cfg.qlUrl || !/^https?:\/\//i.test(cfg.qlUrl) || !cfg.qlClientId || !cfg.qlClientSecret) {
    if (shouldLocalNotify(`nocfg:${fp}`, now)) {
      notify('青龙未配置', `${maskPhone(record.phone)}｜${partText}，请补全青龙地址与 Client 凭据。`);
    }
    console.log('[YunDisk] 青龙地址或 Client 凭据缺失，跳过自动上报');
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
    console.log('[YunDisk] 5 分钟内已成功同步相同凭据，跳过重复上报');
    return;
  }

  const envAction = await upsertEnv(cfg, payloadStr);
  writeJson(STORE_KEYS.lastSync, { fp, url: cfg.qlUrl, env: cfg.qlEnvName, ts: now });

  const actionLabel =
    {
      created: '已新建',
      updated: '已更新',
      enabled: '已启用',
      unchanged: '已是最新',
    }[envAction] || '已同步';

  if (!hasDeviceToken) {
    const msg = `${maskPhone(record.phone)}｜${cfg.qlEnvName} ${actionLabel}，还缺设备令牌，请点进「签到领云朵」领一次云朵补齐。`;
    console.log(`[YunDisk] ${msg}`);
    notify('Authorization 已同步青龙（待补设备令牌）', msg);
    return;
  }

  let cronNote = '';
  if (cfg.triggerSign && cfg.qlCronKeyword) {
    const lastTrigger = readJson(STORE_KEYS.lastRunTrigger);
    const triggerDedupeHit =
      lastTrigger && lastTrigger.fp === fp && now - Number(lastTrigger.ts || 0) < RUN_TRIGGER_DEDUPE_MS;
    if (!triggerDedupeHit) {
      try {
        const res = await enableAndRunSignCron(cfg);
        if (res.triggered) {
          writeJson(STORE_KEYS.lastRunTrigger, { fp, ts: now });
          cronNote = res.autoEnabled
            ? `；已自动启用并触发「${res.name}」`
            : `；已触发「${res.name}」验证`;
        } else {
          cronNote = `；未触发签到(${res.reason})`;
        }
      } catch (err) {
        cronNote = `；触发签到失败(${err.message || err})`;
      }
    }
  }

  const msg = `${maskPhone(record.phone)}｜${cfg.qlEnvName} ${actionLabel}（设备令牌✅ UA:${hasUa ? '✅' : '无'}）${cronNote}`;
  console.log(`[YunDisk] 自动上报成功：${msg}`);
  notify('自动上报青龙成功', msg);
}

async function main() {
  const cfg = readConfig();
  if (!cfg.capture) return;
  if (typeof $request === 'undefined' || !$request || $request.method === 'OPTIONS') return;

  const url = String($request.url || '');
  const ua = getHeader($request.headers, 'User-Agent');

  if (url.includes('/ycloud/signin/page/receiveV3')) {
    const deviceToken = parseDeviceTokenFromBody($request.body) || getHeader($request.headers, 'deviceId');
    if (!deviceToken && !ua) {
      console.log('[YunDisk] receiveV3 请求未提取到 deviceId 或 UA，跳过');
      return;
    }

    const parts = [];
    if (deviceToken) parts.push('设备令牌');
    if (ua) parts.push('UA');

    const { list, record } = backfillDeviceInfo(deviceToken, ua);
    if (!record) {
      const now = Date.now();
      if (shouldLocalNotify(`devonly:${fingerprint(deviceToken + ua)}`, now)) {
        notify('已捕获设备令牌（待补账号凭据）', `已保存${parts.join('+')}，请返回移动云盘 App 首页刷新即可自动同步青龙。`);
      }
      console.log('[YunDisk] 已暂存设备令牌，等待首页捕获 Authorization 后合并上报');
      return;
    }

    await syncToQinglong(cfg, list, record, parts);
    return;
  }

  const authorization = getHeader($request.headers, 'Authorization');
  const parsed = parseAuthorizationRecord(authorization);
  if (!parsed) {
    console.log('[YunDisk] Authorization 缺失或格式无效，跳过');
    return;
  }

  if (ua) {
    $persistentStore.write(ua, STORE_KEYS.ua);
    parsed.ua = ua;
  }
  const { list, record } = saveAuthorizationRecord(parsed);
  const parts = ['Authorization'];
  if (record.ua) parts.push('UA');
  if (record.deviceToken) parts.push('设备令牌');

  await syncToQinglong(cfg, list, record, parts);
}

main()
  .catch((err) => {
    const reason = (err && err.message) || String(err);
    console.log(`[YunDisk] 自动上报失败: ${reason}`);
    notify('自动上报青龙失败', `${reason}（凭据已暂存本地）`);
  })
  .finally(() => {
    if (typeof $done === 'function') {
      $done({});
    }
  });
