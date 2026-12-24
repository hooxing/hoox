# 用户端接口

## 历史对话搜索

`POST /v1/user-app/threads/search` 使用用户端会话和 `Content-Type: application/json`。正文包含 `q` 和可选的 `limit`。`q` 最长 120 个字符，去掉首尾空白后须非空。子串按字面匹配，英文字母忽略大小写。`limit` 默认 20，可取 1 至 50。客户端可在部署的 API 前缀下使用该路径。

搜索覆盖当前可打开的个人和团队对话标题，以及该用户本人发过、发送者可核实的正文。已归档对话、后台试跑、评测、助手回复、工具输出和附加的文件事实不进入匹配。退出团队、被移除或团队解散后，后续查询按新的成员状态执行。

成功响应的 `data.items` 每条对应一个对话，标题命中排在正文命中之前，同级按对话更新时间降序排列。`space` 标识个人或团队空间，`hasActiveRun` 表示对话有排队或运行中的 Run。`hasMore` 为真时，可细化搜索词或提高 `limit`。

`titleHighlight` 标记标题的首处命中。若本人正文也有命中，`message` 返回最近命中的纯文本摘录、摘录的首处高亮和定位信息。高亮偏移以 UTF-16 代码单元表示，起点包含、终点排除。跳转使用 `threadId` 和对应空间，消息优先用 `message.anchor.sequence` 定位。尚无上下文序号时可用 `runId` 和可选的 `receiptId` 查找相应输入。只有标题命中时直接打开对话。

用户端工作台在侧栏提供搜索入口，苹果设备用 ⌘K、其他设备用 Ctrl+K 打开。打开结果前按对应空间读取对话，读不到时留在搜索面板并说明。尚未进入上下文的待处理输入无法定位，只打开对话。

无有效会话返回 `401 UNAUTHORIZED`，非用户端凭据返回 `403 FORBIDDEN`，个人空间已失权时返回 `404 NOT_FOUND`。输入格式或范围无效返回 `400 BAD_REQUEST`，正文过大返回 `413 PAYLOAD_TOO_LARGE`，正文媒体类型无效返回 `415 UNSUPPORTED_MEDIA_TYPE`。每个 API 进程对每名用户每分钟最多受理 120 次，超过后返回 `429 RATE_LIMITED` 及 `Retry-After`。查询超时或依赖不可用返回 `503 DEPENDENCY_UNAVAILABLE`。
