<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="loon-rules — 个人维护的 Loon 远程分流规则集，当前收录 MuseAI.list">
</p>

个人维护的 Loon 远程分流规则集。所有 `.list` 文件仅声明域名匹配规则，不写死出口策略，订阅后在 Loon 中按需绑定策略组即可。

## 规则集一览

| 规则集 | 文件 | 条目数 | 规则类型 | Raw 订阅直链 |
| --- | --- | ---: | --- | --- |
| Muse AI | [`MuseAI.list`](./MuseAI.list) | 12 | `DOMAIN-SUFFIX` ×9、`DOMAIN` ×3 | `https://raw.githubusercontent.com/ka1er/loon-rules/main/MuseAI.list` |

> `MuseAI.list` 涵盖 `muse.ai`、`museai.com`、`meta.ai`、`meta.com`（认证/账户中心）、`metaaiusercontent.com`、`ecto1usercontent.com`、`meta-agents-apps.workers.dev` 以及相关的 `facebook.com`、`fbcdn.net`、`connect.facebook.net` 与 Meta OHTTP Fastly 域名（建议绑定日本、美国或台湾等 Muse 官方支持区出口，避免跨地区出口分裂）。

## Loon 导入方式

### 1. 配置文件引入（`[Remote Rule]`）

将下面配置加入 Loon 配置文件的 `[Remote Rule]` 段，把 `PROXY` 替换为你实际使用的策略或策略组名称：

```ini
[Remote Rule]
https://raw.githubusercontent.com/ka1er/loon-rules/main/MuseAI.list, policy=PROXY, tag=MuseAI, enabled=true
```

### 2. App 内直接订阅

在 Loon 中打开 **配置 → 规则 → 远程规则 → 添加**，粘贴上方对应规则集的 Raw 订阅直链，并选择目标策略即可。

## 更新说明

- 规则集随个人使用场景按需增补与修正，订阅 `main` 分支 Raw 链接即可在 Loon 内拉取最新内容。
- 新增或调整域名时仅修改对应 `.list` 文件，不引入固定策略名，避免覆盖本地分流配置。
