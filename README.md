# dsh-jointpilot-pool

Pool JointPilot (New API) access tokens so DeepSeek Harness (DSH) can call models through them in bulk, automatically switching to the next token on auth, quota, or rate-limit failures, with per-token balances and a click-to-select current token.

DSH 插件：聚合 JointPilot（New API）访问令牌批量调用模型，失败自动切换，按令牌显示余额，支持点选"当前令牌"。

## Install 安装

**From GitHub 从 GitHub 安装** (after you push this repo 推送到 GitHub 后):

In the DSH GUI: **Plugins → Add plugin** → paste the repository URL `https://github.com/<your-name>/dsh-jointpilot-pool` → install, then enable the bundle.

在 DSH 界面：**插件 → 添加插件** → 粘贴仓库地址 → 安装并启用。

**Local development 本地开发**:

```bash
dsh plugin --profile web add /path/to/dsh-jointpilot-pool
# or let an agent run plugin_manager install_bundle with the directory
```

## Features 功能

- **Sidebar entry 侧边栏入口** — a footer action beside Settings opens a live popover: aggregate balance, per-token status and balance, click a row to pin the **current token** (or "Auto (round-robin)"), refresh button.
- **Settings page 设置页** — Settings → JointPilot 令牌池: add/remove tokens (validated on add), inline-editable labels, per-token balance/quota used/group, base URL, and the auto-switch toggle.
- **Balance readout 余额显示** — below the composer in active conversations and in the New Session row; shows the selected token's balance, or the aggregate in auto mode.
- **Agent tools 智能体工具**:
  - `jointpilot_balance` — refresh and report pool balances (USD).
  - `jointpilot_models` — list models available through the pool.
  - `jointpilot_chat` — OpenAI-style chat completion through the pool, with automatic token switching.

## Configuration 配置

All settings have working defaults; override them in the plugin row config if needed:

| Field | Default | Meaning |
| --- | --- | --- |
| `baseUrl` | `https://new-api.jointpilot.com/v1` | New API compatible base URL. |
| `autoSwitch` | `true` | Retry a failed model call with the next pool token. |
| `requestTimeoutMs` | `60000` | Timeout for balance and model requests. |
| `refreshMinIntervalMs` | `30000` | Per-token balance refresh throttle. |

## How tokens are stored 令牌存储

Token secrets live in the DSH credential store (one `api-key` record per token, scope `jointpilot-pool`), never in `cordis.patch.yml`. Pool order, labels, and the selected token live in one owner-defined grant record. Removing the plugin does not delete stored tokens.

令牌密钥存于 DSH 凭据库（每令牌一条记录），绝不写入配置文件；备注与当前令牌选择在元数据记录中，卸载插件不会删除已存令牌。

## Balance semantics 余额语义

Balances come from New API. API keys (`sk-…`) are queried through the OpenAI-compatible billing endpoints (`/v1/dashboard/billing/subscription` + `/usage`, usage in cents); user access tokens use `/api/user/self`. Displayed in USD (`quota / 500000` or `hard_limit − total_usage / 100`). A token shown as "Error" failed its last balance or model call; model calls skip it automatically when auto-switch is on.

## Limitations 限制

- Model calls are exposed through the three agent tools, not through the model selector in the composer.
- Streaming responses are not supported yet; `jointpilot_chat` returns the complete reply.
- The browser UI talks to the Host over owner-only `/api/jointpilot-pool/*` routes; other peers are rejected by the connection layer.

## License

MIT
