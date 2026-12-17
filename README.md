# MistralVibe2API

[![CI](https://github.com/Wade11s/MistralVibe2API/actions/workflows/ci.yml/badge.svg)](https://github.com/Wade11s/MistralVibe2API/actions/workflows/ci.yml)

把你的 **Mistral key**（Vibe key 或 API key 均可）变成一个任何第三方 agent 都能用的供应商：一个反代，把请求伪装成官方 Vibe CLI 发出的样子转发给 Mistral，用量因此记在 **Vibe 额度**而不是 API 额度上（2026-12-18 实测：两种 key 都如此，决定因素是请求体里的 CLI 归属标记）。当前对齐 **Vibe CLI 3.2.4**（PyPI，2026-12-15 发布）。

可以当 **magpie / OpenCode 插件**用（推荐），也可以当**独立反代服务器**用（OpenAI 兼容 + Anthropic 兼容）。

> **背景**：Mistral 的套餐有两条互相独立的月度额度——**Vibe 额度**（Vibe Code、Studio playground）和 **API 额度**（"calls from your own applications and third-party tools"）。官方文档写明：*"Usage made through non-Mistral products, such as third-party coding tools and harnesses, counts toward the API monthly usage."*；Free 套餐只有 Vibe 额度，自 2026-12-01 起第三方工具使用 Vibe key 的用量记入 API 额度。本项目的思路是：让请求在 Mistral 侧看起来就是官方 Vibe CLI 发出来的。两种计费方式、各自需要的 key 与模型的完整对照见下文《[Vibe 计费 vs API 计费](#vibe-计费-vs-api-计费两把-key两条额度两组模型)》。

> **仓库来源**：本项目 **fork 自 [`handsomezhuzhu/MistralVibe2API`](https://github.com/handsomezhuzhu/MistralVibe2API)**（MIT，Copyright © 2026 handsomezhuzhu），并在其代码基础上继续维护（改动见本仓库的提交历史）。**当前维护仓库与唯一安装来源是 [`Wade11s/MistralVibe2API`](https://github.com/Wade11s/MistralVibe2API)**：`magpie plugin add github:Wade11s/MistralVibe2API`。历史 README 里的 `handsomezhuzhu/MistralVibe2API` 安装链接指向 fork 上游，装到的是上游代码，不含本仓库的改动。
>
> 文中反复引用的 [`mistralai/mistral-vibe`](https://github.com/mistralai/mistral-vibe) 是 Mistral 官方 CLI 的源码仓库，只用于对照请求形态，**不是**本项目的 fork 来源，也不是插件的安装来源。

---

## Vibe 计费 vs API 计费：两把 key、两条额度、两组模型

Mistral 的套餐有**两条互相独立的月度额度**。实测（2026-12-18）表明，用哪条由**请求的来源**决定，和 key 的种类、模型本身都无关。官方文档（[API keys and profiles](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles)、[Billing and usage](https://docs.mistral.ai/admin/billing-usage)、[Subscription](https://docs.mistral.ai/admin/billing-usage/subscriptions)）的原话：

> *"Included monthly usage comes as two separate allowances. The Vibe allowance covers Vibe usage, such as Vibe Code and the Studio playground. The API allowance covers API usage, such as calls from your own applications and third-party tools. Pro and Team plans include both. Free mode includes only the Vibe allowance."*
>
> *"Usage made through non-Mistral products, such as third-party coding tools and harnesses, counts toward the API monthly usage."*

| | **Vibe 计费**（Vibe 额度） | **API 计费**（API 额度） |
| --- | --- | --- |
| 需要哪把 key | **Vibe key**：`chat.mistral.ai` → Code › Extensions › Vibe CLI 创建；whoami 报 `plan_type: CHAT`。官方 CLI 自 3.2.2 起默认用 OIDC 浏览器登录、不再铸造长效 key，那种登录本项目代持不了——要给本项目用，请在 CLI 里选 "Use an API key"（或 `VIBE_AUTH_MECHANISM=api_key`）拿到 key | **API key**：Console（La Plateforme）的 API Keys 页创建；whoami 报 `plan_type: API` |
| 用量记到哪条 | 请求由 Mistral 自家产品发起，即**请求体带 `metadata.call_source`**（本项目转发时注入）——**不论 key 是哪种** | 自己的应用、**任何第三方工具 / harness** 发起的用量——**不论 key 是哪种** |
| 哪些套餐有 | Free、Pro、Team 都有（Free **只有**这一条） | Pro、Team 有（约 $30/月）；Free 自 2026-12-01 起**没有** API 额度，只能开 pay-as-you-go |
| 能用的模型 | 两种 key 读到同一份 **Vibe 表面目录**（`/v1/model-catalog?surface=vibe-code`），只在个别条目的锁上有差别；Free 套餐的 Vibe key 只有 `*-vibe-free` 变体 | `/v1/models` 全量（2026-12-18 实测 66–67 个 id，40–41 个可 chat），按 [API 定价](https://docs.mistral.ai/inference/pricing)计价 |
| 接入本项目 | **目标用法**：额度大（约 $300/月）。接哪把 key 都记在这条上 | 不接入本项目时才会用到：额度小（约 $30/月） |

key 种类 × 请求形态 → 记哪条池（四个格子都是 2026-12-18 同一账户上实测，每格都是"两条池读数稳定 → 发一个请求 → 读到稳定"，见下文《额度池实测》）：

| key 种类 | 请求带 CLI 归属标记（经本项目） | 请求不带标记（直连 / 其它工具） |
| --- | --- | --- |
| **Vibe key**（`CHAT`） | **Vibe 额度** | API 额度 |
| **API key**（`API`） | **Vibe 额度** | API 额度 |

所以接入本项目的 key 不论种类，用量都记在 Vibe 额度上；Mistral 哪天不再这样记，两种 key 会一起失效。那 key 的种类差在哪？差在**能调哪些模型**（实测见下）和 Mistral 对它的限流档，不在计费。顺带一提：那把 API key 的 whoami 报的是 `API` / `FREE`，而 billing 读出的是同一账户 Pro 套餐的两条池——whoami 的 `plan_name` 说的是这把 key 自己的档位，不是账户的套餐。

第三种 key：**Mistral Code key**（whoami `plan_type: MISTRAL_CODE`，已弃用的 coding assistant 席位）。插件把它标为 `code`，不当作 Vibe key；它的额度归属没有实测过。

**模型怎么区分**：同一个模型 id（比如 `mistral-large-4-0`）两种 key 都调得到，区别在请求形态：带归属标记记 Vibe 额度，不带就按 API 定价从 API 额度扣。key 的种类只影响目录里的一小部分条目（2026-12-18 同一账户实测）：

- **API key 多一个**：`zai-glm-5-4` 只出现在 API key 的 `/v1/models` 里（67 个 id，41 个可 chat），Vibe key 的列表里没有（66 个，40 个可 chat）；
- **API key 少一个**：Vibe 表面目录里的 `zai-glm-5-3-flash-vibe-free` 对 API key 带 `requires: {"kind":"higher_plan"}`（即 CLI 的 "Upgrade to use"），对 Vibe key 没有锁；
- 其余条目两种 key 读到的是同一份目录，包括 `mistral-vibe-cli-*` 线报名——两种 key 调它们都返回 200。

目录按套餐和 key 变化，以登录后读到的实时目录为准。

### CLI 3.2.2 起的默认登录是 OIDC，对本项目意味着什么

- 官方 CLI 现在默认 *"signs in with your Mistral account in the browser"*，不再默认铸造长效 API key（release notes v3.2.2：*"Mistral sign-in in the CLI and `vibe-acp` now uses OIDC by default instead of minting a long-lived API key"*）。OIDC 会话的 token 短效、绑定 CLI 自己的刷新流程，**本项目无法用 OIDC 会话代替 key**。
- API-key 模式仍是正式支持的一等模式（v3.2.3：*"CI runs, `vibe -p`, and `VIBE_AUTH_MECHANISM=api_key` continue to honor `MISTRAL_API_KEY`"*）。本项目伪装的就是这个模式：`Authorization: Bearer <key>`。
- 后果：官方 CLI 走 OIDC 之后，真实 CLI 流量里 API-key 会话可能越来越少，而 CLI 的遥测**事件**（不是请求体）里会带 `auth_mechanism: "oidc"`。本项目发出的请求在请求体层面与 API-key 模式的 CLI 一致；Mistral 是否、何时据此收紧判定，无法预知（见[风险与限制](#风险与限制)）。

---

## 调研结论：Vibe CLI 是如何发起请求的

以下全部读自官方 CLI [mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe) **v3.2.4**（PyPI `mistral-vibe` 3.2.4 的 wheel 及其依赖的 SDK；上一版对齐的是 v3.1.5，差异见本节末）：

### 端点与认证

| 项目 | 值 |
| --- | --- |
| 推理端点 | `POST https://api.mistral.ai/v1/chat/completions`（OpenAI 兼容，流式 `stream: true`） |
| 认证头 | `Authorization: Bearer <Vibe key>`——CLI 的 **API-key 模式**（3.2.2 起 CLI 默认改用 OIDC 浏览器登录，见上文） |
| User-Agent | `mistral-client-python/Mistral-Vibe/3.2.4`——**CLI 自己的 UA**，盖在 SDK 的 UA 之上（见下） |
| Accept-Encoding | `gzip, deflate, br`——CLI 的 httpx2 客户端带上 brotli 依赖后 advertises 的三个编码，**不含 zstd** |
| x-affinity | 会话 id——CLI 的 `LocalRuntimeAdapterConfig.request_headers()` 加上的缓存亲和头 |
| 请求体 `metadata` | CLI 的 `TelemetryRequestMetadata`：`call_source`、`host_kind`、`session_id`、`call_type`、`version`、`os`…——**`call_source` 是计量归属的开关** |
| key 的来源 | `chat.mistral.ai` → **Code › Extensions › Vibe CLI**（官方文档：*"Create your key from Code › Extensions › Vibe CLI. The same key works in Free mode, with a paid plan, or with pay-as-you-go enabled."*）；whoami 报 `plan_type: CHAT`，即 **Vibe key**，与 Console 创建的 API key 分开计量 |
| 其他地址 | `https://console.mistral.ai/api/vibe/whoami`（返回租户的 `vibe_base` / `api_base`）、`https://chat.mistral.ai/api/v1/code/managed-config`（企业管控配置） |

代码依据：

- `vibe/core/config/_defaults.py`：`DEFAULT_MISTRAL_API_BASE = "https://api.mistral.ai/v1"`、`DEFAULT_VIBE_BASE_URL = "https://chat.mistral.ai"`
- `harness/runtimes/python/python/mistralai_vibe_local_harness/vibe/adapters/mistral.py`：`execute_mistral_completion()` 用官方 `mistralai` SDK 的 `client.chat.stream_async(...)` 发请求，`server_url` 由 `api_base` 推导
- `vibe/utils/http.py`：`get_user_agent()` 生成 `mistral-client-python/Mistral-Vibe/<version>`，`with_user_agent()` 把它放进 provider 路由的 `extra_headers`，adapter 再作为 `http_headers` 交给 SDK——SDK 最后应用它，所以盖过 SDK 自己的 UA
- `vibe/app_server/_completion_attribution.py` + `vibe/core/telemetry/build_metadata.py`：每次 completion 都带 `metadata`（`TelemetryRequestMetadata`），固定字段 `call_source: "vibe_code"`、`host_kind: "local"`，其余（`os`/`arch`/`version`/`session_id`/`call_type`…）随客户端变化
- `harness/.../vibe/_runtime_config.py` `request_headers()`：有会话 id 时加 `x-affinity`；`vibe/utils/http.py` 的 httpx2 客户端默认 `Accept: */*`、`Accept-Encoding` 按可用解码器生成（CLI 依赖 brotli，不含 Python 3.14 的 zstd）
- `mistralai/client/basesdk.py`（SDK）+ `utils/serializers.py`：body 用 `json.dumps(..., separators=(",", ":"))`，非 ASCII 转 `\uXXXX`，字段顺序由 SDK 的 pydantic 模型决定（不是调用方塞进 dict 的顺序）
- wheel 的 `METADATA`：CLI 仍固定依赖 `mistralai==3.5.0`（3.1.5 起未变，所以 body 的字段顺序与编码不变）、`brotli==1.2.1`（所以 `Accept-Encoding` 不含 zstd）
- `vibe/core/config/vibe_schema.py`：`DEFAULT_ACTIVE_MODEL_CONFIG` 是 **Mistral Large 4**（`mistral-large-4-0`）；3.1.5 还内置的 Medium 3.5（`MEDIUM_3_5_MODEL_CONFIG`）在 3.2.4 里已删除

### 3.1.5 → 3.2.4：变了什么，没变什么

把两个版本的 wheel 逐文件对比后的结论：

**线上形态只动了版本号。** `User-Agent` 和请求体里的 `agent_version` / `client_version` / `version` 从 `3.1.5` 变成 `3.2.4`（TUI 二进制的发布标签是 `vibe@3.2.4`）。其余都没变：

- 端点、`Authorization: Bearer`（`platform_auth/_api_key.py` 仍是 `headers={"Authorization": f"Bearer {api_key}"}`）；
- `Accept-Encoding: gzip, deflate, br`（`vibe/utils/http.py` 里与 UA / 编码 / `x-affinity` 相关的行逐行相同）；
- `x-affinity`（`_runtime_config.py` 的 `request_headers()` 未变）；
- 请求体的字段集合与顺序（`build_request_metadata()` 没有新增参数）、SDK 字段顺序与编码（`mistralai==3.5.0` 未变）；
- 发给 SDK 的 kwargs（`adapters/mistral.py` 的 `execute_mistral_completion()`：改动都在连接池、重试、错误处理）；
- `request_call_type`：首轮 `main_call`、工具结果之后 `secondary_call` 的规则未变；`user_plan` 标签映射（`resolve_user_plan`）未变；平台信息（`platform.py`）未变。

**周围变了很多：**

| 变化 | 依据 | 对本项目的影响 |
| --- | --- | --- |
| 3.2.2 起 CLI 默认用 OIDC 登录，不再铸造长效 API key | release notes v3.2.2；`vibe/core/platform_auth/`、`~/.vibe/auth_mechanism.json` | 本项目只能走 API-key 模式（仍是官方支持的模式），见上文 OIDC 一节 |
| 遥测事件新增 `auth_mechanism` / `auth_mechanism_source` / `credential_source` | `vibe/core/telemetry/types.py`、`build_metadata.py` | **不在请求体里**（只有 `build_base_metadata` 给遥测事件用），本项目不复刻遥测事件，无需改 |
| Medium 3.5 不再是内置模型；CLI 提示 Free / Pro 不再包含它 | `_retired_medium_3_5.py`；release notes v3.2.2 | 默认推荐模型改为 `mistral-large-4-0`，线报名降级，见下文（2026-12-18 实测：Pro 的 Vibe key 调它仍返回 200） |
| 模型目录按套餐列出锁定条目（`requires: {"kind":"higher_plan"}`，`/model` 里显示为 "Upgrade to use"） | `layers/model_catalog.py`、`_catalog_filter.py`；release notes v3.2.4 | 插件读目录时按 CLI 的规则过滤，见下文 |
| harness 新增已知模型 `zai-glm-5-4`、`zai-glm-5-4-eu`、`zai-glm-5-3-flash-eu`、`ministral-8b-2512` | `completion_profile/known_models.py` | 静态目录加入 `zai-glm-5-4`（官方模型页确认在 Mistral API 上）；`-eu` 变体官方文档未列，不进静态目录 |
| `TelemetryCallType` 新增 `follow_up`、`model_probe` | `types.py` | 本项目只发 `main_call` / `secondary_call`，不受影响 |
| 支持 `api.eu.mistral.ai` / `api.us.mistral.ai` 区域端点的 OIDC 登录 | release notes v3.2.3 | 本项目用 `upstreamBase` / `MISTRAL_UPSTREAM_BASE` 指向区域端点即可 |

### 请求长什么样

CLI 实际发出的请求（抓包等价物）：

```http
POST https://api.mistral.ai/v1/chat/completions
Authorization: Bearer <Vibe key>
User-Agent: mistral-client-python/Mistral-Vibe/3.2.4
Accept-Encoding: gzip, deflate, br
x-affinity: <session id>            # 有会话 id 时
Content-Type: application/json
Accept: text/event-stream        # 流式时
```

```json
{
  "model": "mistral-large-4-0",
  "messages": [{"role": "user", "content": "..."}],
  "temperature": 0.2,
  "max_tokens": 4096,
  "tools": [{"type": "function", "function": {"name": "...", "parameters": {...}}}],
  "parallel_tool_calls": true,
  "reasoning_effort": "medium",
  "metadata": {"agent_entrypoint": "cli", "agent_version": "3.2.4", "client_name": "vibe", "client_version": "3.2.4", "os": "darwin", "arch": "arm64", "os_version": "27.2.1", "version": "3.2.4", "terminal_emulator": "unknown", "session_id": "…", "user_plan": "Pro", "call_type": "main_call", "call_source": "vibe_code", "host_kind": "local", "message_id": "…"},
  "stream": true
}
```

要点：

- **User-Agent 是 CLI 自己的 `mistral-client-python/Mistral-Vibe/<version>`**，不是 `mistralai` SDK（Speakeasy 生成）的 `speakeasy-sdk/python 3.5.0 …`：CLI 用自己的 httpx client 包住 SDK，并把自家 UA 作为 `http_headers` 传进去。可用环境变量/插件选项覆盖，CLI 升级时跟着改。
- **请求体带 CLI 的完整 `metadata`**：CLI 把每次 completion 的归属信息（telemetry）放在 body 的 `metadata` 里，`call_source` 是 Mistral 把用量记到 Vibe 额度的依据（见下文实测），其余字段让请求读起来就是 CLI 发的；
- **头只有 CLI 会发的那几个**：剥离 agent 的所有头，只按 CLI 的 httpx2 补 `accept-encoding`，按运行时配置补 `x-affinity`；
- **body 按 SDK 的字段顺序、Python 的编码写**：`json.dumps` 的紧凑分隔符和 `\uXXXX`，所以抓包连字节形态都接近；
- 请求体就是标准 OpenAI chat completions；`reasoning_effort` 只对会推理的模型发；Mistral 拒绝 greedy sampling 带 `top_p`，所以 CLI 有温度时才带 `top_p`。CLI 从不发 `stream_options`（Mistral 默认在最后一个 chunk 带 usage），插件也会删掉它。
- 响应是标准 OpenAI SSE（`choices[0].delta.content` 可能是字符串，也可能是 `[{type:"text"}]` / `[{type:"thinking"}]` 分片数组；usage 在最后一个 chunk）。

### CLI 实际请求的模型名：默认 `mistral-large-4-0`，另有三个 `mistral-vibe-cli-*` 线报名

CLI 发什么模型名，读 3.2.4 的源码（`vibe/core/config/vibe_schema.py`、`vibe/core/llm/utility_completion.py`、`app_server/_narration.py`、`vibe/core/config/_retired_medium_3_5.py`、harness 的 `known_models.py`）：

| 模型名 | 3.2.4 里的身份 |
| --- | --- |
| `mistral-large-4-0` | **CLI 的内置默认模型**（`DEFAULT_ACTIVE_MODEL_CONFIG`，Mistral Large 4）。3.1.5 起就是；3.2.2 之后它是唯一的内置模型。**推荐用它。** |
| `mistral-vibe-cli-fast` | CLI 发**工具类调用**（标题生成、narration、模型可用性探测）的线报名，3.1.5 与 3.2.4 都在用 |
| `mistral-vibe-cli-latest` | 3.1.5 时是 Medium 3.5 的内置别名（harness `LocalModelRoute` 的字段默认值）；3.2.2 起 Medium 3.5 不再内置，CLI 提示 Free / Pro 不再包含它。2026-12-18 这把 Pro 的 Vibe key 调它仍返回 200，目录里它也仍是 Medium 3.5 的别名；等它彻底退役后，目录会把它作为"替代模型的别名"继续发布，那时它落到哪个模型就取决于套餐了 |
| `mistral-vibe-cli-with-tools` | 3.1.5 时是内置联网搜索等 utility 调用的默认模型；3.2.4 里已没有任何应用代码路由到它，只剩 harness 表里 Medium 3.5 的别名 |

2026-12-02 用 Vibe key 读到的目录原文（节选，当时）：`{"id":"mistral-medium-latest","label":"Mistral Medium 3.5","aliases":["mistral-medium","mistral-medium-3.5","mistral-vibe-cli-latest"],"max_context_length":262144,...}`。

线报模型名决定的是**限流档**（2026-11 实测：`mistral-vibe-cli-latest` 回 `x-ratelimit-limit-*` 2000 req/min、1M tokens/min，通用模型名回 1333 req/min、10M tokens/min），**不决定计量归属**（实测两种模型名在没有 `metadata.call_source` 时都记 API 池，见下文）。因此给 agent 配模型时用 `mistral-large-4-0` 这类稳定的 Mistral 模型 id：身份固定、不随套餐变；`mistral-vibe-cli-latest` 目前仍指向 Medium 3.5 且能用，但它正在退役，不要作为长期默认。

同理，模型"在不在 Vibe 表面"也只影响能不能调、走哪档限流，**不影响记哪条池**：2026-12-02 用 Vibe key 复测，把 `codestral-2508`（只在 `/v1/models` 里、Vibe 表面之外）带上 CLI 归属标记发一次，`vibe_budget` 上涨、`api_budget` 保持 0%。

### Vibe 表面目录全貌

`GET /v1/model-catalog?surface=vibe-code` 返回 Vibe 表面的模型，带 `requires` 锁定标记。下表是 2026-12-18 实测的 8 条——两种 key 读到的是同一份目录，只在 `zai-glm-5-3-flash-vibe-free` 的锁上有差别；**每个字段以登录后插件读到的实时目录为准**：

| id | 名称 | 上下文 | 输入 | 备注 |
| --- | --- | --- | --- | --- |
| `mistral-large-4-0` | Mistral Large 4 | 1M | 文本 + 图像 | 目录标记 recommended；CLI 内置默认；推理档 low / medium / high |
| `mistral-5-0-flash` | Mistral 5 Flash (Preview) | 1M | 文本 + 图像 | 别名 `mistral-5-flash`、`mistral-flash-5-0`；两种 key 都返回 200；定价页尚无标价 |
| `mistral-5-0-nano` | Mistral 5 Nano (Preview) | 1M | 文本 + 图像 | 别名 `mistral-5-nano`、`mistral-nano-5-0`；两种 key 都返回 200；定价页尚无标价 |
| `mistral-medium-latest` | Mistral Medium 3.5 | 256K | 文本 + 图像 | 别名含 `mistral-vibe-cli-latest`。CLI 自 3.2.2 不再内置它，并提示 Free / Pro 不再包含它；但 2026-12-18 这把 Pro 的 Vibe key 调它和它的线报名仍返回 200。退役是逐步的，以目录和实际响应为准 |
| `zai-glm-5-3` | GLM 5.3 | 1M | 仅文本 | 别名 `glm-5-3`、`zai-glm-5`、`zai-glm-latest` |
| `zai-glm-5-3-flash` | GLM 5.3 Flash | 1M | 文本 + 图像 | |
| `zai-glm-5-3-flash-vibe-free` | GLM 5.3 Flash（Free 套餐变体） | 256K | 文本 + 图像 | 别名 `zai-glm-5-3-flash`；对 API key 带 `requires: {"kind":"higher_plan"}`，对 Vibe key 无锁；**不是"免费不计费"**，见下 |
| `deepseek-v4-1-flash-1017` | DeepSeek V4.1 Flash | 1M | 文本 + 图像 | Public Preview |

不在 Vibe 表面、只在 `/v1/models` 里的（2026-12-18，Vibe key 的 66 个 id 中 40 个可 chat）：`codestral-2508`、`codestral-latest`、`mistral-code-latest`、`ministral-3b/8b/14b-2512`、`mistral-large-2512`、`mistral-small-2603`、`magistral-medium-latest`、`magistral-small-latest`、`voxtral-small-2507` 等。`zai-glm-5-4`（[官方模型页](https://docs.mistral.ai/models/zai-glm-5-4)，GA，1M，仅文本，定价同 GLM 5.3）当天只在 API key 的 `/v1/models` 里出现，不在 Vibe 表面目录里。

插件读目录时按 CLI 目录层（`layers/model_catalog.py`）的规则过滤：带 `requires`（套餐锁定）、`provider` 不是 `mistral`、或不支持 function calling 的条目都不进模型列表——CLI 自己也不会运行它们，路由选中只会失败。与 CLI 的默认值一致，条目**没有写明**的能力视为不具备：`capabilities` 块缺失或缺 `function_calling` 的条目不进列表，没写 `vision` 的条目视为不接受图像；`parameters.reasoning` 为空列表表示只有“关闭”一个档位（即不推理），未设置时才沿用静态目录的值。目录写明的能力（视觉、推理档位、上下文）**双向生效**，与 `/v1/models` 那一层的规则一致。

**关于 `-vibe-free` 的实测结论**：它与普通版 `zai-glm-5-3-flash` 的响应头、usage、限流逐字段一致，目录条里也没有任何 pricing/free 字段，而 GLM 5.3 Flash 在 API 定价页明码标价（$0.15/M in、$0.5/M out）。它的上下文被砍到 256K、aliases 挂着普通版 id——形态上是"免费套餐用户的降配路由"，**不是不消耗额度的白嫖通道**。

### Mistral 靠什么区分"Vibe 用量"和"API 用量"

公开信息拼出来的一致结论：

- Mistral 在工单里明确说 *"the Vibe API key is handled differently than the others as we want to provide higher token and rate limit for using the Vibe CLI"*——Vibe key 是单独的类型。
- 付费套餐的 Console 有两条额度：**Included API usage**（约 $30/月）和 **Included Vibe Code usage**（约 $300/月），每月 1 日 UTC 重置；Enterprise 的 Admin usage API 里 `vibe_usage` 与 `chat`/`completion` 也是分开的项。
- 2026-12-01 起的邮件说明：**按请求来源**分流——非 Mistral 产品发来的用量记到 API 额度。

因此本项目的策略是让转发请求在协议层面与 Vibe CLI 完全一致：

1. 同一个端点 `https://api.mistral.ai/v1/chat/completions`；
2. 同一个 Vibe key（Bearer）；
3. 同一个 User-Agent（`mistral-client-python/Mistral-Vibe/<version>`，可用环境变量/插件选项覆盖，CLI 升级时跟着改）；
4. **请求体带 CLI 的完整归属标记**（`metadata.call_source` 等，见下节实测：`call_source` 是计量归属的开关）；
5. 使用 Vibe 表面的模型名（CLI 的内置默认是 `mistral-large-4-0`；`mistral-vibe-cli-fast` 是它发工具类调用的线报名）；
6. **只发 CLI 会发的头**：透传 `content-type` 和 `accept`，补 `accept-encoding: gzip, deflate, br` 和会话的 `x-affinity`，其余客户端头（user-agent、x-stainless-*、x-title、origin、referer、anthropic-*、x-api-key、cookie……）全部剥掉；
7. **body 按 SDK 字段顺序和 Python 编码重写**：删 `stream_options`，有 tools 时补 `parallel_tool_calls: true`，非 ASCII 转 `\uXXXX`。

### 和 CLI 对齐到什么程度（以及不能对齐什么）

插件现在会在 magpie 网关的 `fetch` 层和独立反代里统一把请求变成上面的 CLI 形态。实测经 magpie 网关到 mock 上游的字节：

```http
POST /v1/chat/completions
accept: text/event-stream
accept-encoding: gzip, deflate, br
content-type: application/json
user-agent: mistral-client-python/Mistral-Vibe/3.2.4
x-affinity: 01a1e865-62ad-70e0-96bc-ae4d6761bf26
```

```json
{"model":"deepseek-v4-1-flash-1017","messages":[…],"max_tokens":8,"stream":true,"metadata":{"agent_entrypoint":"cli","agent_version":"3.2.4","client_name":"vibe","client_version":"3.2.4","os":"darwin","arch":"arm64","os_version":"27.2.1","version":"3.2.4","terminal_emulator":"unknown","session_id":"01a1e865-…","user_plan":"Pro","call_type":"main_call","call_source":"vibe_code","host_kind":"local","message_id":"…"}}
```

`session_id` 来自网关传下来的会话头（`x-magpie-session` / `x-session-affinity` / `x-session-id` …）；没有时用对话首条用户消息派生一个稳定的 UUID，于是同一对话后续轮次共用同一 id（CLI 也是一轮会话一个 id）。`message_id` 是当前轮用户消息的 id；一旦上一消息是 tool 结果，`call_type` 变为 `secondary_call`（CLI `request_call_type` 的规则）。`user_plan` 从登录时 whoami 的 `plan_type` / `plan_name` 映射成 CLI 的标签（`INDIVIDUAL` → `Pro`）。`terminal_emulator` 从环境变量按 TUI 的逻辑读（`TERM_PROGRAM`、`WT_SESSION`、`GHOSTTY_RESOURCES_DIR` 等），识别不了就填 `unknown`。

**这套对齐是协议层/请求体层的，不是万能的，不能承诺“不会被封号”**：

- **TLS/JA3/JA4 指纹、HTTP/2 帧和头顺序**由 Bun/Node 的运行时决定，插件改不了；Python httpx2 与 BoringSSL 的指纹并不相同。
- **CLI 的遥测旁路**没有复刻：CLI 还会往 `https://api.mistral.ai/v1/datalake/events` 发 `vibe.request_sent` 等事件（`enable_telemetry` 默认为 true，fire-and-forget）。这里只模拟了 completion 请求本身，没有伪造事件流；伪造事件的字段（字符数、消息数、附件数）很难与真实对话一致，不一致反而更可疑。
- **system prompt、工具定义、thinking 回放、请求节奏**是 agent（Pi/Claude/Codex）的，不是 CLI 的；这些在请求内容里，插件不改写。
- `session_id` / `message_id` 在网关没给会话头时是从消息内容派生的，不是 CLI 的随机 UUID；形态一致但不是同一个 id 空间。

如果只想保留“记 Vibe 池”的最小改动，把插件选项设成 `{"fidelity": false}`（独立反代是 `VIBE_FIDELITY=0`），就只注入 `metadata.call_source` / `host_kind`，不做其他改写，也不会为了读取 plan 标签去调 whoami。独立反代开启 `ALLOW_CLIENT_KEY=1` 时，`user_plan` 按**实际转发的那个 key**读取并缓存，不会把配置 key 的 plan 贴到客户端 key 的请求上。非 chat 请求（例如二进制上传）不改写 body，字节和 `duplex` 原样透传。

### 关键实测：Vibe key 记哪个池，由请求体的 `metadata.call_source` 决定

用同一个付费 Vibe key（`plan_type: CHAT`，INDIVIDUAL），每次请求前后读 `/v1/billing/budget`，看哪条池动（2026-11-30）：

| 请求 | Vibe 池（€255 ≈ $300） | API 池（€25.5 ≈ $30） |
| --- | --- | --- |
| 代理原指纹（SDK UA + `deepseek-v4-1-flash-1017`，无 metadata） | 不动 | **+€0.000634** |
| 同上，模型名 `mistral-vibe-cli-latest` | 不动 | **+€0.004079** |
| CLI 的 UA（`mistral-client-python/Mistral-Vibe/3.1.5`），无 metadata | 不动 | **+€0.000283** |
| CLI UA + `metadata: {}` | 不动 | **+€0.000286** |
| CLI UA + `metadata: {"foo":"bar"}` | 不动 | **+€0.00022** |
| CLI UA + `metadata: {"host_kind":"local"}` | 不动 | **+€0.00022** |
| CLI UA + `metadata: {"call_source":"vibe_code"}` | **+€0.00022** | 不动 |
| CLI UA + `metadata: {"call_source":"other"}` | **+€0.000219** | 不动 |
| 空 UA + CLI 完整 metadata | **+€0.000278** | 不动 |
| 流式 + CLI UA + CLI 完整 metadata | **+€0.000284** | 不动 |

（该实测账户以 EUR 计价：€255 / €25.5 就是套餐的 $300 / $30 两条池；USD 账户的 `/budget` 直接返回 `300.0` / `30.0`。）

结论：

- **key 类型不是条件**：Vibe key 上，带 `metadata.call_source` 记 Vibe 池、不带记 API 池；后来用 API key 重测，结果一样（见下文《额度池实测》）；
- **在 Vibe key 上，决定记哪个池的是请求体里有没有 `metadata.call_source` 这个键**（值不校验），UA 和模型名都改不了归属；
- 这与 CLI 源码一致：CLI 的每次 completion 都带 `TelemetryRequestMetadata`（`call_source: "vibe_code"`），Mistral 的 Vibe 请求集市（request marts）就靠它归属。

2026-11 早些时候的实测（经代理后 `vibe_budget` 上涨、`api_budget` 不动）当时成立，是因为 Mistral 尚未对这条规则分流；2026-12-01 政策生效前后规则已经落地，代理必须带上 `metadata.call_source`。live 测试把这张表做成了回归：每把 key 先等两条池的读数稳定，经插件的 loader fetch 发一次、再不带标记发一次，分别断言只有 Vibe 池动、只有 API 池动。

### 额度池实测：记哪条池由 `metadata.call_source` 决定，与 key 种类无关

2026-12-18，同一账户（Pro，EUR 计价：Vibe 池 €255、API 池 €25.5）上的一把 Vibe key（`CHAT` / `INDIVIDUAL`）和一把 API key（`API` / `FREE`）。每个格子都是独立的受控测量：先等两条池的读数连续两次（间隔 3 秒）一致，再发**一个**请求（Mistral Large 4，8 个输出 token），然后每 3 秒读一次直到读数再次连续两次一致：

| key | 请求 | Δ Vibe 池 | Δ API 池 |
| --- | --- | --- | --- |
| Vibe key | 不带归属标记（CLI 的 UA，无 `metadata`） | 0 | **+0.000126%** |
| Vibe key | 经插件（带 `metadata.call_source`） | **+0.000014%** | 0 |
| API key | 不带归属标记 | 0 | **+0.000128%** |
| API key | 经插件（带 `metadata.call_source`） | **+0.000012%** | 0 |

换算成金额：Vibe 池的 +0.000014% ≈ €0.000036，API 池的 +0.000126% ≈ €0.000032，都等于 Large 4 的 API 标价（输入 €0.595/M、输出 €1.785/M）。两把 key 读到的是完全相同的两条池。

**结论**：请求体里有没有 `metadata.call_source` 这个键，决定记哪条池；key 是 Vibe key 还是 API key 不改变这一点。`npm run test:live` 把这张表做成了回归：每把 key 都要同时满足"经插件发一次 → 只有 Vibe 池动"和"不带标记发一次 → 只有 API 池动"。

**修正一个旧结论**：本项目曾认为“API key 无论指纹多像 CLI 都记 API 池”，依据是 2026-11 的一次对照实验——但那次实验是在发现 `metadata` 之前做的，之后没有用 API key 重测过带 `metadata` 的情况。上表是那次重测。

### key 类型：两种 key 的差别在目录，不在计费

用同一账户的两种 key 交叉实测：

| key 类型 | `whoami` 的 `plan_type` | 用量记哪个池 | 与另一种 key 的差别 |
| --- | --- | --- | --- |
| Vibe key | `CHAT` | 由请求决定：带归属标记记 **Vibe 池**，不带记 API 池 | `/v1/models` 多不出 `zai-glm-5-4`；`*-vibe-free` 不带锁 |
| API key | `API` | 同上 | `/v1/models` 多出 `zai-glm-5-4`；目录里的 `zai-glm-5-3-flash-vibe-free` 带 `requires: {"kind":"higher_plan"}` |

2026-11 的旧记录（同账户）仍成立的部分：Vibe key（免费）只能调 `*-vibe-free` 变体（完整版 403 `tier_not_allowed`）；API key 调 `*-vibe-free` 反而 403。当时据此得出的“API key 拿不到 Vibe 额度”不成立，见上一节的修正。

实测补充（2026-11，真实 Vibe key）：

- 三种组合（Vibe UA + vibe-cli 模型 / Claude UA + vibe-cli 模型 / 无 UA + 通用模型）都返回 200，限流头跟着 key 和模型名走；
- `console.mistral.ai/api/vibe/whoami` 用该 key 可查（返回 `plan_type`、`api_base`、`vibe_base`；付费账户的 `api_base` 就是 `https://api.mistral.ai`）；其余用量端点（`/api/vibe/usage` 等）是 dashboard 会话鉴权，API key 拿不到——所以插件的 usage 钩子默认不查；
- 代理全链路（OpenAI 流式、Anthropic `/v1/messages`、`mistral-vibe-cli-latest` 模型）实测通过；
- magpie 网关确实经由插件的 loader `fetch` 转发（mock 上游抓到的 UA 是插件设置的），`init.body` 是 JSON 字符串、`stream: true`——插件就是在这一步把 `metadata` 写进去的。

---

## 用量、缓存命中与消耗：能拿到什么

Mistral 的计费用量分三个层次，全部实测可用（Vibe key 即可，无需 Enterprise）：

### 1. 每请求的缓存命中与 token 明细（无需额外端点）

每次 chat completion 响应的 `usage` 里就有，流式的最后一个 chunk 同样带：

```json
"usage": {
  "prompt_tokens": 3012, "completion_tokens": 4, "total_tokens": 3016,
  "prompt_tokens_details": { "cached_tokens": 2944, "cache_write_tokens": 0 },
  "completion_tokens_details": { "reasoning_tokens": 0 },
  "service_tier": "standard"
}
```

- `prompt_tokens_details.cached_tokens`——**缓存命中**的输入 token（Mistral 自动缓存，重复 prompt 第二次即命中，实测命中率 97.7%）
- `prompt_tokens_details.cache_write_tokens`——写入缓存的 token
- `completion_tokens_details.reasoning_tokens`——推理 token

CLI 自己的记账读的就是这几个字段（harness `adapters/_reply_usage.py` 的 `RustTokenUsage`）。代理的 Anthropic 转换会把它们映射成 Claude Code 认得的 `cache_read_input_tokens` / `cache_creation_input_tokens`。

### 2. 账号级余额与消耗（Vibe key 直接可查）

CLI 自己的账号读取（`vibe/app_server/_billing.py`）用这两个公开端点：

```bash
curl -H "Authorization: Bearer $VIBE_KEY" https://api.mistral.ai/v1/billing/subscription
# {"plan_name":"INDIVIDUAL","payg_enabled":false,"vibe_payg_enabled":false,"enterprise":false}

curl -H "Authorization: Bearer $VIBE_KEY" https://api.mistral.ai/v1/billing/budget
# {"vibe_budget":{"usage_percentage":13.92,"initial_budget":300.0,"currency":"USD",
#                 "reset_at":"2026-12-01T00:00:00Z","payg_enabled":false},
#  "api_budget":{"usage_percentage":0.92,"initial_budget":30.0,...}}
```

- **Vibe 额度**（`vibe_budget`）和 **API 额度**（`api_budget`）是两个独立的池，每月 1 日 UTC 重置——双池结构在此实锤
- `/budget` 需要 key 带 `see_org_inference_usage` 权限；没有该权限的成员会拿到 403，属正常
- 另有 `console.mistral.ai/api/vibe/account-context`（组织/工作区/付费 entitlement）和 `/api/vibe/whoami`

### 3. 本地成本核算（CLI 同款公式）

插件和独立反代按 CLI 的公式（harness `_completion_budget.py` 的 `CompletionPricing.cost`）用官方定价（[docs.mistral.ai/inference/pricing](https://docs.mistral.ai/inference/pricing)，2026-12-17 核对）计算每次请求的成本：

```
cost = (未命中输入 × 输入价 + 命中输入 × 缓存价 + 输出 × 输出价) / 1,000,000
```

实测该公式算出的 $0.000954 与 billing 端点的实际扣减完全一致。没有公开标价的模型不计价，`cost_known` 标记为 false 而不是当 0：Medium 3.5 及其线报名别名（正在退役，定价页上没有它——页面上的是另一档价格的 Magistral Medium），以及线报名 `mistral-vibe-cli-fast`（CLI 自己的配置按 small 档 0.1 / 0.3 记账，但没有公开定价页给这个名字，而 Mistral Small 4 的公开价是 0.15 / 0.6，不猜）。

**用法**：

- magpie 插件：`auth.usage` 钩子自动把 `/v1/billing/budget` 渲染成账号卡片上的两条额度窗口（`magpie quota` 可见）
- 独立反代：`GET /usage` 一次性返回本地累计统计（按模型分组的请求数、输入/输出/命中/推理 token、成本、缓存命中率）+ 实时 billing 读取

---

## 方案一：magpie / OpenCode 插件（推荐）

插件把 Vibe key 注册成一个供应商，magpie 网关负责协议转换（Anthropic / Responses / Chat 互转）、多账号、故障切换，插件的 `fetch` 负责把请求改成 Vibe CLI 的指纹后转发。

```bash
# 从本仓库安装（推荐，任何人可用）
magpie plugin add github:Wade11s/MistralVibe2API

# 如果之前从 fork 上游 github:handsomezhuzhu/MistralVibe2API 装过，
# 先移除再添加，否则 magpie plugin update 仍会拉旧仓库。
# 注意：plugin 子命令认“安装时用的 spec”，不是 npm 包名。
# magpie plugin rm github:handsomezhuzhu/MistralVibe2API

# 或本地目录就地加载（不改动任何文件）
magpie plugin add /path/to/MistralVibe2API

# 登录：粘贴你的 Vibe key
magpie plugin login mistral-vibe

# 验证
magpie plugin
magpie provider test mistral-vibe

# 后续更新（从安装时的 spec 拉取）
magpie plugin update
```

之后所有 agent 都可以用 `mistral-vibe/mistral-large-4-0`（CLI 的内置默认模型）这样的模型 id。

> 首次添加插件时 magpie 会自动下载 Bun 运行时（约 110MB），之后所有插件都跑在它上面。

登录后的 key 由 magpie 保管在配置目录的 `plugin-auth.json`（mode 600，与 OpenCode 的 `auth.json` 同形）；插件自己不落盘、也不读取其他账号的 key。

插件选项（`magpie plugin options github:Wade11s/MistralVibe2API '<json>'`；这里同样要写安装时的 spec，当前 magpie 不认包名 `mistral-vibe-2api`）：

| 选项 | 说明 |
| --- | --- |
| `upstreamBase` | 覆盖上游，默认 `https://api.mistral.ai/v1`（区域端点如 `https://api.eu.mistral.ai/v1`） |
| `consoleBase` | 覆盖 whoami 地址，默认 `https://console.mistral.ai`（`plan_type` 决定 key 类型、plan 标签） |
| `userAgent` | 覆盖伪装的 User-Agent（默认 CLI 的 `mistral-client-python/Mistral-Vibe/3.2.4`） |
| `extraHeaders` | 额外上游头，如 `{"origin": "https://chat.mistral.ai"}` |
| `usageUrl` | 可选用量查询地址，返回 `{plan, used, limit}`；Mistral 没有公开的按 key 用量 API，默认不查 |
| `keyPreference` | 路由偏好：`"vibe"`（默认，Vibe key 优先）/ `"api"`（API key 优先）/ `"quota"`（按各自额度余额均衡） |
| `fidelity` | `false` 时只注入最小归属标记（`metadata.call_source` / `host_kind`），不做 CLI 完整形态改写；默认 `true` |
| `clientName` / `clientVersion` / `terminalEmulator` | 覆盖 `metadata` 里的 `client_name` / `client_version` / `terminal_emulator`（默认 `vibe` / `3.2.4` / 从环境变量识别，识别不了填 `unknown`） |

## Key 类型识别与路由策略

Mistral 的 key 按产品区分：**Vibe key**（`chat.mistral.ai` → Code › Extensions › Vibe CLI 创建，whoami 报 `plan_type: CHAT`）、**API key**（Console 创建，`plan_type: API`），以及已弃用的 **Mistral Code key**（`plan_type: MISTRAL_CODE`）。两种主要的 key 都调同一批端点、读同一账户的同两条额度池；经本项目转发的用量都记 Vibe 池——由请求体的 `metadata.call_source` 决定，不由 key 的种类决定（2026-12-18 实测，见开头《Vibe 计费 vs API 计费》）。完整的计费对照见那一节。

插件因此：

1. **登录时识别并标注**：`authorize` 调 whoami 判定类型，账号显示为 `vibe · …1f01` / `api · …1LwX` / `code · …1LwX`，类型存入 `metadata.keyType`；key 被拒时明确报错，whoami 不可达时按 `unknown` 接纳（不影响使用）
2. **已有 key 自动补识别**：在插件升级前登录的账号没有 `metadata.keyType`，loader（首次使用）和 usage（额度读取）会调一次 whoami 补判，并写回账号——**每个 key 只问一次 whoami，不是每次读取都问**。写回用快照比对防竞态（识别期间账号被登出/刷新则放弃写入），写入失败不影响当次读取
3. **usage 报账号的额度池**：接流量的账号报 Vibe 池，另一个池作为 `aside` 窗口展示（卡片可见、路由不读）；账号没有 Vibe 额度时（`vibe_budget` 为 0）改报 API 池——没有别处可扣。不论哪种 key，接流量时报的都是同一个池，因为它转发的请求都带归属标记
4. **按 `keyPreference` 决定谁接流量**（key 的种类只决定这一点）：
   - `vibe`（默认）：Vibe key 接流量，API key 全 aside（standby）
   - `api`：反向
   - `quota`：两种 key 都接流量，路由按剩余额度均衡

standby 的 key 不拉流量，但在 Vibe key 自己无法服务时（被拒、限流）仍可用于故障切换；它转发的请求同样带归属标记，所以同样记 Vibe 池，不会去消耗另一条额度。

只登录了一种 key 时偏好自动失效（唯一的账号照常服务），不会有"偏好导致无账号可用"的问题。

### 偏好怎么在 magpie 路由里生效（重要）

**这不是插件注册的自定义路由策略，而是 usage 窗口通道**：非偏好类型的 key 所有窗口都标 `aside`（magpie 文档：aside 窗口"展示但路由永不读"），于是内置策略把它当作"用量未知"的座位。源码验证过自定义策略拿到的 seats 里没有 key 类型（只有 `key/account/known/used/soon/...`），所以按 key 类型偏好只能走这个通道。

生效前提：**provider / 分组 / 网关 key 的路由必须是会读窗口的策略**——`smart`（默认）、`usage`、`pace` 或 `drain`。若被设成 `order` 或 `rotate`，窗口不被读取，偏好退化成账号列表顺序：

```bash
magpie gateway-key routing <key-id>   # 查看/设置网关 key 的路由
magpie group list                     # 查看含 mistral-vibe 模型的分组路由
```

默认 `smart` 下的行为（阈值来自 magpie 源码 `LowShare=90` / `SpentShare=98`）：

| 偏好池用量 | 行为 |
| --- | --- |
| < 90% | 偏好类型的 key 接流量 |
| 90%–98% | 自动切到 standby key（留余量） |
| ≥ 98% | standby 服务 |
| 月初重置 | 自动切回偏好类型 |

想"榨干偏好池再切换"用 `drain` 路由（约 98% 才换）。

模型列表：插件启动时带一份静态目录，以 CLI 的内置默认 `mistral-large-4-0` 打头，含 Vibe 目录模型和 `mistral-vibe-cli-*` 线报名；登录后读取 `/v1/model-catalog?surface=vibe-code`（CLI 同款目录）与更完整的 `/v1/models`，合并账号实际可用的 chat 模型。Vibe 目录中的名称和别名保留，并按 CLI 目录层的规则过滤（套餐锁定的 `requires`、非 `mistral` 的 `provider`、不支持 function calling 的条目都不进列表）；`/v1/models` 用于补充其他 chat 模型，并更新上游明确提供的上下文与能力信息。两个端点都失败时才回退静态目录。

`/v1/models` 这一层只保留**能接 chat completion 的模型**（`capabilities.completion_chat`，2026-12-18 实测 66 个里 40 个；缺 capabilities 时按 id 里的 `embed`/`ocr`/`tts`/`transcribe`/`moderation`/`rerank`/`fim` 等标记判断），并且从条目里读真实的 `max_context_length`、`name`、`function_calling`/`reasoning`/`vision`：上游写明的能力**双向生效**（`false` 会推翻静态目录的说法），静态目录只补上游没说的部分（目录里已有的模型保留手写的中文名与输出上限）。embedding、OCR、TTS、转写这些 id 一旦被路由选中只会让请求失败，不该出现在给 agent 挑的列表里。Vibe 目录那一层的能力字段（`capabilities.vision` / `function_calling`、`parameters.reasoning`）同理双向生效。

## 方案二：独立反代服务器

零依赖（Node ≥ 18），同时讲 **OpenAI** 和 **Anthropic** 两种协议：

```bash
MISTRAL_API_KEY=你的Vibekey node src/server.mjs
# 默认监听 http://127.0.0.1:8317
```

路由：

| 路由 | 用途 |
| --- | --- |
| `POST /v1/chat/completions` | OpenAI 兼容，流式原样透传 |
| `POST /v1/messages` | Anthropic 兼容（Claude Code 用），自动转成 chat completions 再转回 Anthropic SSE |
| `POST /v1/messages/count_tokens` | 本地估算，不打扰上游 |
| `GET /v1/models` | 透传上游列表（只留能接 chat completion 的条目，条目字段原样），失败时回退静态目录 |
| `GET /usage` | 本地累计统计（按模型：请求数、token、缓存命中、推理 token、成本）+ 实时 billing（额度/套餐） |
| `GET /health` | 健康检查 |

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `8317` / `127.0.0.1` | 监听地址 |
| `MISTRAL_API_KEY`（或 `VIBE_API_KEY`） | 无 | 要转发的 key。经本代理转发的用量都记 Vibe 额度，不论 Vibe key 还是 API key；不配则要求客户端自带 key |
| `ALLOW_CLIENT_KEY` | 关 | 置 `1` 时优先用客户端自己的 Bearer token（多租户） |
| `MISTRAL_UPSTREAM_BASE` | `https://api.mistral.ai/v1` | 上游地址 |
| `MISTRAL_CONSOLE_BASE` | `https://console.mistral.ai` | whoami 地址，用来取 plan 标签 |
| `VIBE_USER_AGENT` | `mistral-client-python/Mistral-Vibe/3.2.4` | 伪装的 UA（Vibe CLI 自己的） |
| `VIBE_FIDELITY` | 开 | `0` / `false` / `no` / `off` 时只注入最小归属标记，不做 CLI 完整形态改写 |
| `VIBE_CLIENT_NAME` / `VIBE_CLIENT_VERSION` / `VIBE_TERMINAL_EMULATOR` | `vibe` / `3.2.4` / 环境识别 | 覆盖 `metadata` 里的客户端标识 |
| `VIBE_EXTRA_HEADERS` | 无 | JSON，额外上游头 |
| `MODEL_MAP` | 无 | JSON，模型别名，如 `{"fast":"mistral-small-latest"}` |
| `QUIET` | 关 | 置 `1` 关闭请求日志 |

### 接到各种 agent

**Claude Code**（Anthropic 协议）：

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8317
export ANTHROPIC_AUTH_TOKEN=任意占位符        # 真实 key 在代理侧
export ANTHROPIC_MODEL=claude-sonnet-4-5      # 或用 MODEL_MAP 映射到 Mistral 模型
claude
```

**Codex / 其他 OpenAI 兼容 agent**：

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8317/v1
export OPENAI_API_KEY=任意占位符
```

**magpie 网关**（远程/集中出口）：在 magpie 里加一个 `@ai-sdk/openai-compatible` 供应商指向 `http://127.0.0.1:8317/v1` 即可，或者直接用上面的插件。

---

## 测试

```bash
node --test                              # 全部用例（live 无 key 自动跳过）
npm run test:live                        # 线上回归：每把 key 各跑一遍（真调 Mistral，本地手动跑）
MISTRAL_API_KEY=mstrl_… node --test test/live.test.mjs   # 只测一把，不经过 .env.local
```

线上回归用的 key 放在仓库根目录的 **`.env.local`**（已被 git 忽略、不进 npm 包；照 `.env.local.example` 填）：

```bash
cp .env.local.example .env.local && chmod 600 .env.local   # 然后填值
```

| 变量 | 是哪把 key | whoami | 测试里验证什么 |
| --- | --- | --- | --- |
| `MISTRAL_VIBE_KEY` | **Plan key**（即 Vibe key）：`chat.mistral.ai` → Code › Extensions › Vibe CLI | `plan_type: CHAT` | 经插件记 Vibe 额度；不带标记记 API 额度 |
| `MISTRAL_API_KEY` | **API key**：Console → API Keys | `plan_type: API` | 同上——两种 key 记池的方式一样（2026-12-18 实测） |

两把都填时 `npm run test:live` 为每把 key 各起一个进程，开跑前先用 whoami 报出它的真实类型（填反了一眼可见），并把输出里的 key 全部脱敏；只填一把则只跑一遍，类型自动识别。shell 里已导出的同名变量优先于文件。真实的 key 不要写进任何被跟踪的文件——`test/package.test.mjs` 会检查 `.env.local` 确实被忽略，以及已跟踪的文件里没有 key 形态的字符串。

**网络**：`.env.local` 里的其它变量（`HTTPS_PROXY`、`MISTRAL_UPSTREAM_BASE`、`MISTRAL_CONSOLE_BASE` 等）也会传给测试进程。需要代理才能连上 Mistral 的网络，把 `HTTPS_PROXY=…` 写进去即可——Node 的 `fetch` 默认不读代理变量，启动器检测到后会带上 `NODE_USE_ENV_PROXY=1` 重启自己一次（需要 Node ≥ 24.5）。whoami 完全连不上时（代理首次连接常会慢，所以最多试 3 次；一旦得到应答就不再重试）启动器会直接停下并说明原因，不让每把 key 白等几分钟的连接超时；`LIVE_FORCE=1` 可强制继续。

覆盖内容：

- **单元/契约**：头改写（`accept-encoding`、UA、`x-affinity`）、请求体 CLI 形态（`TelemetryRequestMetadata` 字段与顺序、保留客户端 metadata、`stream_options` 删除、`parallel_tool_calls`、SDK 字段顺序、Python 风格 JSON、会话/message id 派生）、Anthropic ⇄ OpenAI 双向转换（tool_use / thinking / 缓存字段）、SSE 编解码、计费端点与成本公式（CLI 同款）、包与插件契约、目录与价格表一致性
- **全链路模拟**（`test/integration.test.mjs`）：一个 mock Mistral 上跑完登录（含 key 类型识别）→ 供应商声明 → 模型目录 → loader fetch（普通/流式/工具调用，校验 Vibe 指纹、完整 metadata、会话 id 与 `x-affinity`、`accept-encoding`，含 Request 对象 / 字节 / 流式 body 各种形状）→ usage 读数，无需 key 和网络
- **端到端**（mock 上游）：流式/非流式透传、错误透传、模型别名、`/usage` 统计聚合、反代的 CLI 形态改写与会话亲和头
- **线上回归**（`test/live.test.mjs`，需 key）：模型列表、Vibe 表面模型名、工具调用、流式、自动缓存命中、billing 双池、插件 usage 钩子读真实数据、客户端指纹防漂移，以及两条额度池断言：**经插件发一次请求 → 只有 Vibe 池上涨；不带归属标记发一次 → 只有 API 池上涨**（两种 key 都如此）。聊天模型从 CLI 内置默认 `mistral-large-4-0` 起按 key 实际能用的模型探测；`mistral-vibe-cli-latest` 被套餐拒绝（403 / 404）时跳过并打印原因，而不是失败

### CI（GitHub Actions）

`.github/workflows/ci.yml`：Node 18/20/22/24 × Ubuntu/Windows/macOS 共 12 个组合跑全量用例 + `npm pack --dry-run` 打包校验，push 到 master/main 和 PR 自动触发。**CI 只跑模拟测试**（不配 key、不花额度、不受 key 套餐差异影响）；线上回归留在本地手动跑。

## 风险与限制

- **这是指纹伪装，不是官方通道。** Mistral 随时可以改判定逻辑（比如要求 TLS/JA3 指纹、遥测事件、SDK 签名、额外的 vibe 专属头）。`fidelity` 只在协议能表达的范围内对齐：头、body 字段与顺序、编码、会话归属；它**不能保证不被风控**。升级时对照 `mistralai/mistral-vibe` 的 `vibe/__init__.py`（版本）、`vibe/utils/http.py`（UA）、`vibe/core/telemetry/types.py`（metadata 字段）、`vibe/app_server/_completion_attribution.py` 与 `vibe/core/telemetry/build_metadata.py`（请求体 metadata 的字段集合）、`harness/.../vibe/_runtime_config.py`（`x-affinity`）、`vibe/core/config/vibe_schema.py`（内置默认模型）、`mistralai_vibe_local_harness/vibe/completion_profile/known_models.py`（已知模型）更新代码。
- **CLI 升级的核对办法**（3.2.4 就是这么核对的）：用 `pip download 'mistral-vibe==<新版本>' --no-deps` 取 wheel，与上一版解压后逐文件 diff；只看指纹相关文件，其余几百处改动与本项目无关。本次（3.1.5 → 3.2.4）线上形态只有版本号变了。
- **本项目伪装的是 CLI 的 API-key 模式。** 3.2.2 起官方 CLI 默认用 OIDC 浏览器登录，真实的 CLI 流量里 API-key 会话会越来越少；Mistral 如果开始按"凭证类型"而不只是按"请求形态"判定，本项目没有对策。遥测事件旁路里的 `auth_mechanism` 等字段本项目不复刻（也不在请求体里）。
- **Medium 3.5 正在逐步退役。** CLI 自 3.2.2 不再内置它并提示 Free / Pro 不再包含它，但 2026-12-18 一把 Pro 的 Vibe key 调它和它的线报名仍返回 200。等它彻底退役，`mistral-vibe-cli-latest` / `mistral-medium-latest` 指向什么由目录按套餐决定；新接入请用 `mistral-large-4-0`。
- **“记 Vibe 池”依赖的是请求形态，不是 key 的种类。** 2026-12-18 实测：Vibe key 和 API key 带归属标记都记 Vibe 池，不带都记 API 池。这也意味着 Mistral 一旦改判定，两把 key 会一起失效，没有哪一把能兜底。
- Vibe key 的额度、限流由 Mistral 侧控制；超出套餐后表现（PAYG 或停用）取决于你自己的账单设置。
- 反代看得见全部流量，只建议跑在本地或你信任的机器上；不要把代理端口暴露到公网。
- 本项目与 Mistral 无关联，使用请自行评估是否违反其服务条款。

## 开发

```
index.mjs          magpie/OpenCode 插件入口（provider + auth + loader fetch + usage）
src/core.mjs       上游指纹逻辑（头改写、请求体归属标记、key 解析、模型目录、价格表、计费查询、用量累计）
src/anthropic.mjs  Anthropic ⇄ OpenAI 协议转换 + SSE 编解码（含缓存字段映射）
src/server.mjs     独立反代服务器（/v1/chat/completions、/v1/messages、/usage）
test/              node:test 用例
```
