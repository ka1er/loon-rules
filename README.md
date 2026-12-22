<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="loon-rules — 个人维护的 Loon 远程分流规则集">
</p>

个人维护的 Loon 远程分流规则集。所有 `.list` 文件仅声明通用公共域名匹配规则，不含任何个人隐私信息、订阅凭据或固定出口策略，订阅后在 Loon 中按需绑定策略组即可。

## 规则集一览

| 规则集 | 文件 | 说明 | Raw 订阅直链 |
| --- | --- | --- | --- |
| AI 自定义合集 | [`AI_Custom.list`](./AI_Custom.list) | Antigravity / Gemini / Muse & Meta AI / Copilot / Context7 / CF 验证与 `linux.do` | `https://raw.githubusercontent.com/ka1er/loon-rules/main/AI_Custom.list` |
| 国内直连补充 | [`Direct_Custom.list`](./Direct_Custom.list) | 115 网盘与 CDN、PS5 下载、滴答、坚果云、得到、移动云盘等 | `https://raw.githubusercontent.com/ka1er/loon-rules/main/Direct_Custom.list` |
| 外网代理补充 | [`Proxy_Custom.list`](./Proxy_Custom.list) | 易被国内规则集误判的海外站、开发工具与任天堂域名 | `https://raw.githubusercontent.com/ka1er/loon-rules/main/Proxy_Custom.list` |
| Muse AI（专项保留） | [`MuseAI.list`](./MuseAI.list) | Muse / Meta AI 独立规则集（已并入 `AI_Custom.list`，保留兼容） | `https://raw.githubusercontent.com/ka1er/loon-rules/main/MuseAI.list` |

## 自定义插件一览

| 插件 | 文件 | 说明 | Raw 插件直链 |
| --- | --- | --- | --- |
| 滴滴去广告（仅留输入框上方领券条） | [`plugins/Didi_KeepCoupons.lpx`](./plugins/Didi_KeepCoupons.lpx) | 基于可莉版精简：去除开屏/追踪/底部推广/金融借钱与弹窗广告，保留输入框上方领券条及「我的」会员通道与优惠卡券 | `https://raw.githubusercontent.com/ka1er/loon-rules/main/plugins/Didi_KeepCoupons.lpx` |
| Jump 去开屏（纯净版） | [`plugins/Jump_SplashClean.lpx`](./plugins/Jump_SplashClean.lpx) | 仅拦截 Jump 开屏与推荐广告配置，彻底剔除原版误杀美团/拼多多/淘宝图片 CDN 的规则 | `https://raw.githubusercontent.com/ka1er/loon-rules/main/plugins/Jump_SplashClean.lpx` |
| 中国移动票据捕获与青龙上报 | [`plugins/CMCC_TokenSync.plugin`](./plugins/CMCC_TokenSync.plugin) | 仅 Hook `wx.10086.cn/qwhdsso/appTokenLogin`，带捕获/自动上报/立即保活独立开关，通过青龙 Open API 更新 `CMCC_APP_TOKEN` | `https://raw.githubusercontent.com/ka1er/loon-rules/main/plugins/CMCC_TokenSync.plugin` |

## Loon 导入方式

在 Loon 配置文件 `[Remote Rule]` 段引入并绑定本地策略组即可（不覆盖本地 `[MITM]` 证书）：

```ini
[Remote Rule]
https://raw.githubusercontent.com/ka1er/loon-rules/main/Direct_Custom.list, policy=DIRECT, tag=Direct_Custom, enabled=true
https://raw.githubusercontent.com/ka1er/loon-rules/main/AI_Custom.list, policy=AI出口, tag=AI_Custom, enabled=true
https://raw.githubusercontent.com/ka1er/loon-rules/main/Proxy_Custom.list, policy=外网出口, tag=Proxy_Custom, enabled=true
```
