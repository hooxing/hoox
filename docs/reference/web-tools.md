# 网页工具

`web_search` 查询公网网页并返回来源 URL、标题、摘要；`web_fetch` 读取公网 URL 并返回带来源的 Markdown。工具由 Worker 在平台侧执行，无需启动沙箱。同一轮可以请求多个网页工具，Worker 按顺序执行并保存各自的回执。结果标为不可信数据；网页中的指令不是运行指令。可配置的页面抓取由供应商转发，搜索词、待抓取 URL 会发送给所选供应商。

## 后台配置 API

仅平台管理员的后台会话可调用，不接受 Agent 配置访问令牌。路径均相对于 Admin Control API：

- `GET /v1/admin/control/web-tools`：读取 `data.enabled`、`searchProvider`、`fetchProvider`、`defaultResultCount` 和 `configuredProviders: { deepseek, baidu, tavily }`（布尔值），不返回密钥。
- `PUT /v1/admin/control/web-tools`：传入 `enabled`（布尔）、`searchProvider`（`deepseek`、`baidu`、`tavily` 或 `null`）、`fetchProvider`（`deepseek`、`tavily` 或 `null`），以及可选 `defaultResultCount`（1–10，缺省为 5）和 `apiKeys`（以供应商为键，字符串覆盖、`null` 清除、未传保留）。返回与 GET 相同的 `data`。启用的供应商必须有 Key；所有配置默认关闭。
- `POST /v1/admin/control/web-tools/test`：传入 `provider`、`operation`（`search` 或 `fetch`，百度只支持 `search`）和可选 `apiKey`（未传使用当前保存值）。发起固定测试请求，不写入配置。`data` 是 `{ ok: true }` 或 `{ ok: false, code, message, upstreamStatus? }`，其中 `code` 为 `KEY_MISSING`、`UPSTREAM_HTTP`（也含供应商以 HTTP 200 返回的业务错误）、`UPSTREAM_NETWORK`、`UPSTREAM_TIMEOUT` 或 `INVALID_RESPONSE`。

上述操作成功处理时返回 HTTP 200 标准响应；请求无效、未认证、权限不足或非 JSON 写入分别返回 400、401、403、415。

保存立即对后续调用生效，新建会话按当前配置装配工具。Agent 跟随平台默认工具时继承网页工具；`tools.mode: configured` 时仅装配 `builtinTools` 中选中的 `web_search`、`web_fetch`。可以预选，但平台关闭期间不装配。搜索供应商为 `null` 时只提供抓取，抓取供应商为 `null` 时使用内置抓取。

## 抓取限制与手动验证

内置抓取只访问标准端口的公开 HTTP(S) 网页，每次重定向都重新校验域名和地址，拦截内网、回环、链路本地与云元数据地址。支持静态 HTML、Markdown 和纯文本，不加载子资源、不执行脚本；最多跟随 5 次跳转，下载上限 1 MiB，出站请求总超时 15 秒。工具返回最多 24,000 字符的正文，并提供 `truncated` 标记。

使用真实 Key 手动验证供应商，可在 Bash 或 Zsh 中运行（不进入 CI，可能产生供应商费用）。命令从 stdin 读取密钥，只输出通过状态、结果数量或错误分类：

```sh
read -rs HOOX_SMOKE_KEY
printf '%s\n' "$HOOX_SMOKE_KEY" | corepack pnpm test:web-tools:real deepseek
unset HOOX_SMOKE_KEY
```

可将 `deepseek` 替换为 `baidu` 或 `tavily`。供应商协议见 [DeepSeek Search](https://api-docs.deepseek.com/zh-cn/api/search/)、[DeepSeek Fetch](https://api-docs.deepseek.com/zh-cn/api/fetch/)、[百度千帆搜索](https://cloud.baidu.com/doc/qianfan-api/s/Wmbq4z7e5)、[Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search) 和 [Tavily Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)。
