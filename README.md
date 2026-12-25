# dsh-jointpilot-pool

**[English](./README.en.md) | 中文**

聚合 JointPilot（New API）访问令牌，让 DeepSeek Harness（DSH）批量用令牌调用模型：某个令牌鉴权失败、额度不足或被限流时自动切换到下一个令牌；支持批量导入、按令牌显示余额、点选"当前令牌"，并在输入框附近实时显示余额。插件在模型目录中注册 **JointPilot** 提供方，按官方参数为 Kimi K3 系列模型提供上下文、输出上限和思考强度配置。

## 安装

**从 GitHub 安装**（推荐）：

DSH 界面：**插件 → 添加插件** → 粘贴 `https://github.com/pj131/dsh-jointpilot-pool` → 安装后启用该 bundle。

也可使用 Gitee 镜像：`https://gitee.com/pjie131/dsh-jointpilot-pool.git`。

**本地目录安装**（开发用）：

```bash
dsh plugin --profile web add /path/to/dsh-jointpilot-pool
```

需要 DSH Web 配置文件（插件带有浏览器界面）。令牌密钥存放在 DSH 凭据库中，绝不写入配置文件。

## 使用说明

### 1. 添加令牌

打开 **设置 → 侧栏「JointPilot 令牌池」**，把令牌（`sk-…`）粘贴在添加行，备注可选。每个令牌都会先向所配置的 New API 站点校验，通过后才入库；无效令牌会带上游报错被拒绝。

- 上游两类凭据都支持：API key（`sk-…`，余额走 OpenAI 兼容账单端点）和用户访问令牌（余额走 `/api/user/self`）。
- 同一个上游令牌只能添加一次。
- **批量导入**：展开令牌卡片中的「批量导入」，每行一个令牌，支持 `备注A: sk-…`、`备注A:` 后换行写令牌，或纯令牌行；逐个校验后给出成功/失败条数与原因，不因个别失败中断。
- **备注与删除**：令牌行的备注可直接点击编辑（失焦或回车保存）；每行右侧有删除按钮；汇总卡上的「刷新」会强制重新查询所有令牌余额。

### 2. 查看余额

所有余额视图均每 **90 秒**自动刷新，且**仅在当前模型属于 JointPilot 提供方时显示**（其他提供方不显示，避免误导）：

- **设置页**：顶部汇总卡显示池总额、健康令牌数、最近查询时间及最近一次承担调用的令牌；下方每行显示单个令牌的余额（美元）、已用额度、分组、状态或最近查询时间。
- **输入框工具行余额条**：位于模型选择器同一排，显示**选中令牌**的余额；自动模式显示池总额。点击弹出实时池面板——池总余额、健康数、当前令牌、各令牌余额与状态、刷新按钮，以及点选入口。
- **只读余额提示**：新会话页顶部行与会话输入框下方显示精简余额（选中令牌的「余额 · 备注」，自动模式的「总额 · 健康数」）。

### 3. 点选当前令牌

在输入框的池弹层中点击任意令牌行，将其设为**当前令牌**（打勾）；点击**自动（轮询）**恢复轮转。当前令牌优先承担每次模型调用；开启自动切换时，若当前令牌失败（鉴权、额度、限流、无可用渠道），调用会透明地顺延到下一个令牌。弹层同时显示最近一次实际承担调用的令牌（与手动选中的当前令牌可能不同）。

### 4. 用池内模型对话（模型选择器）

插件在模型目录中注册了 **JointPilot** 提供方（设置 → 模型与输入框的模型菜单中可见）。选中任意 JointPilot 模型即可正常对话：请求流经令牌池，**当前令牌**优先承担；开启自动切换时，当前令牌失败（鉴权、额度、限流、无可用渠道）会透明顺延到下一个令牌。在池弹层中切换当前令牌后，下一条消息即生效。设置页配置的参数（上下文窗口、默认最大输出、默认思考强度）在该模型的对话中自动生效。

### 5. 管理模型列表

设置 → JointPilot 令牌池 → **模型**，列出服务端 `/v1/models` 上报的模型，以及你手工添加的模型（适用于服务端未上报某模型的情况）。

- **刷新列表**：跳过 60 秒上游缓存，直接拉取服务端当前上报的模型。
- **添加**：手工登记一个模型 ID；手工模型排在最前，且可以移除。
- **图片**：把该模型标记为支持图片。标记后，该模型在输入模态中声明 `image`，图片会以 OpenAI `image_url` 形式发送；未标记的模型会拒绝图片，并提示到这里开启。
- **设置**：每个模型一行"设置"按钮，展开内联编辑器配置参数覆盖；有覆盖的模型会显示"已配置"徽标：
  - **上下文窗口**：下拉选择，档位 `200k` / `500k` / `1m`（即 1,048,576，K3 官方上下文），默认最高档。
  - **默认最大输出**：下拉选择，档位 `32k` / `64k` / `128k`（即 131,072，Kimi 官方默认输出上限），默认最高档。
  - **默认思考强度**：按该模型官方档位生成的下拉（`kimi-k3`、`kimi-k3.1-pro` 为 `low` / `high` / `max`；`kimi-k3.2-flash` 为 `low` / `medium` / `high` / `xhigh` / `max`），原样以 `reasoning_effort` 发送给上游。上游默认 `max`；选「无」则不发送该参数。temperature 上游固定为 `1.0`，不提供修改。
- `/v1/models` 不可达时，列表保留上一次成功结果与手工条目，不会变空。
- 通过配置 `excludeModels` 隐藏的模型（例如即将下线的旧系列）不会出现在设置页列表或 `jointpilot_models` 工具结果中；隐藏不影响已在途会话。

模型标记与参数覆盖存放在凭据存储（`jointpilot-pool/models`）中，重启后保留，卸载时随令牌池一并清除。

### 6. 在智能体中调用模型

注册了三个智能体工具：

| 工具 | 用途 |
| --- | --- |
| `jointpilot_balance` | 刷新/查询池余额（美元）；传 `{"refresh": true}` 强制刷新。 |
| `jointpilot_models` | 列出池可达的模型（已应用 `excludeModels` 过滤）。 |
| `jointpilot_chat` | OpenAI 风格一次性对话补全（参数 `model`、`messages`，可选 `temperature` / `maxTokens` / `tokenId`）。 |

典型流程：先调 `jointpilot_models` 发现模型 id，再调 `jointpilot_chat`，如 `{"model": "kimi-k3.2-flash", "messages": [{"role": "user", "content": "hi"}]}`。非流式，返回完整回复、用量和实际承担调用的池令牌。`jointpilot_chat` 对 Kimi K3 系列模型会自动忽略传入的 `temperature`（上游固定 `1.0`）；`tokenId` 可指定某个池令牌承担本次调用。

## 配置

所有配置都有可用默认值；需要时在插件行配置中覆盖：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `baseUrl` | `https://new-api.jointpilot.com/v1` | New API 兼容的基础地址。 |
| `autoSwitch` | `true` | 调用失败时用池中下一个令牌重试。 |
| `contextWindow` | `128000` | 全局上下文窗口兜底；仅对未在模型设置中覆盖上下文的模型生效。 |
| `requestTimeoutMs` | `60000` | 模型请求超时。 |
| `refreshMinIntervalMs` | `30000` | 每令牌余额刷新节流。 |
| `balanceRetries` | `3` | 单令牌余额查询的最大尝试次数。 |
| `balanceRetryDelayMs` | `400` | 重试间隔，按尝试次数线性增长（次数 × 该值）。 |
| `balanceTimeoutMs` | `15000` | 单次余额探测的超时。 |
| `balanceRetryBudgetMs` | `20000` | 单令牌重试的总时间预算。 |
| `excludeModels` | `["kimi-k2.*", "kimi-k2"]` | 从模型列表中隐藏的模型 ID，支持 `*` 通配；默认屏蔽官方已宣布下线的 Kimi K2 系列（上游仍会上报）。设为空数组 `[]` 可恢复显示。 |

暂时性失败（连接错误、超时、`408`/`425`/`429`/`5xx`）会自动重试，最多 `balanceRetries` 次，因此冷启动抖动不会再让健康令牌被误标为异常。上游明确拒绝该凭据时立即报告、不重试——重复同样的请求只会得到同样的拒绝。

## 令牌存储方式

令牌密钥存于 DSH 凭据库（每令牌一条 `api-key` 记录，scope `jointpilot-pool`），绝不写入 `cordis.patch.yml`。池顺序、备注和当前令牌选择保存在一条插件自定义的 grant 记录中。**卸载**插件会删除其全部凭据记录；仅禁用则保留。

## 余额语义

- API key（`sk-…`）：`GET /v1/dashboard/billing/subscription`（硬上限）减 `GET /v1/dashboard/billing/usage`（单位美分）→ 剩余美元。
- 用户访问令牌：`GET /api/user/self` → `quota / 500000` 美元。
- 显示为"异常"的令牌是最近一次余额查询或模型调用失败；开启自动切换时模型调用会自动跳过它。

## 限制

- 仅在你标记为**图片**的模型上支持图片输入；其余模型会收到明确报错。
- Kimi K3 系列上游固定 `temperature = 1.0`：插件不提供 temperature 设置项，且发送请求时对该系列模型一律省略 `temperature` 字段（上游默认即为 1.0），因此提示词优化等第三方工具传入自定义 temperature 也不会报错。
- 思考强度通过 OpenAI 兼容的 `reasoning_effort` 字段发送，下拉档位来自官方模型参数表；选「无」时不发送该参数，此时由上游默认值决定（K3 官方默认 `max`）。如果接入的 New API 渠道不支持该字段，请选择「无」。
- `jointpilot_chat`（智能体工具）为非流式；模型选择器路径正常流式输出。
- 浏览器界面通过仅属主（owner）可访问的 `/api/jointpilot-pool/*` 路由与 Host 通信，其他 peer 会被连接层拒绝。

## 发布与更新（维护者）

工程内提供两个零依赖 Node 脚本，默认使用官方 npm registry（`https://registry.npmjs.org/`）：

- **发版**：`node scripts/release.mjs [patch|minor|major|x.y.z]`
  - 依次检查工作树干净与 npm 身份、递增版本、检查 `index.js`/`client.js` 语法、提交并打 `vX.Y.Z` tag、推送 `origin` 与 `gitee`、执行 `npm publish`、轮询确认新版本在 npm 上线。
  - 无浏览器登录时先 `export NPM_TOKEN='你的token'`；若账号 2FA 要求一次性验证码，再 `export NPM_OTP='6位码'`。
  - `--dry-run` 仅预览步骤；`--skip-push` 跳过 git 推送。
- **更新本机安装**：`node scripts/update.mjs [--profile web]`
  - 比较 npm 最新版与本机已装版本，有更新则执行 `dsh plugin --profile <name> update dsh-jointpilot-pool`。要求该 profile 是以 npm 包名安装的。

## 许可证

[MIT](./LICENSE)
