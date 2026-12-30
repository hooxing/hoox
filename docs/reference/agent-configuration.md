# Agent 配置文件

本文面向通过管理页面或后台接口迁移 Agent 的平台管理员和自动化客户端，定义当前 YAML 文件字段、引用边界和导入导出行为。当前 Revision 字段以共享协议 `AgentRevisionContentSchema` 为准。

终端与 CI 调用方式见 [`hoox` 命令行参考](cli.md)：支持离线或远程校验、推送草稿和拉取 YAML，使用后台凭据，不使用公开 API Key。

## 文件格式

文件使用 UTF-8 YAML 1.2，恰好包含一个文档，最大 1 MiB。自定义 Tag、别名、重复键和超过 64 层或 100,000 个节点的结构会被拒绝。未知字段、字段值越界、非法引用和未知 `schemaVersion` 均返回带 JSON Pointer 风格路径的校验错误。

| 路径 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 整数，固定为 `1` | 配置文件格式版本，与 Agent Revision 版本无关。 |
| `definition.id` | Agent ID | 新建 Definition 时的 ID；导入新 Definition 时不能与现有 ID 冲突。 |
| `revision.content.displayName` | 字符串，1–200 字符 | Agent 展示名称。 |
| `revision.content.description` | 字符串，最多 2048 字符 | Agent 简介。 |
| `revision.content.avatarRef` | 可选字符串，最多 512 字符 | 展示头像引用。 |
| `revision.content.welcomeMessage` | 可选字符串，最多 2048 字符 | 欢迎语，保存在版本中。 |
| `revision.content.suggestedQuestions` | 字符串数组，最多 12 项；每项 1–500 字符 | 新对话和后台「工作台展示预览」只展示建议问题，去除首尾空白、空项和重复项。 |
| `revision.content.operatorInstructions` | 字符串，1–32768 UTF-8 字节 | 平台管理员提供的 Agent 指令。 |
| `revision.content.harnessPrompt` | 可选字符串，1–16384 UTF-8 字节 | 完整替换 Harness 正文；省略使用平台默认。 |
| `revision.content.model` | `platform_default` 或 `pinned` | 固定模型时使用已保存模型版本引用，不能内嵌凭据。 |
| `revision.content.tools` | `platform_default` 或 `configured` | 内置工具、已发布 MCP/HTTP 工具版本、客户端工具声明和调用模式。 |
| `revision.content.skillVersions` | 最多 64 个版本引用 | Agent 自带 Skill 的精确 `skillId` 与版本。 |
| `revision.content.includeTenantSkills` | 布尔值 | 是否叠加 Tenant 已安装 Skill。为 `false` 时用户端技能中心安装的 Skill 不会进入运行；用户端绑定这样的 Agent 时不展示技能中心。空间里停用的 Skill 也不会出现在运行的 `/resources/skills` 目录，Agent 自带的同名 Skill 除外。 |
| `revision.content.sandboxTemplateId` | 可选 ID | Sandbox 模板引用。 |
| `revision.content.sandboxIdleAction` | `pause` 或 `kill` | Sandbox 空闲策略。 |
| `revision.content.browserEnabled` | 可选布尔值 | 是否启用沙箱浏览器能力（开启时自动挂载内置 `browser` Skill，要求显式工具包含 `exec_command` 和 `skill`，且发布/运行时要求内存 ≥ 2 GiB 的浏览器版沙箱模板如 `hoox-office-browser`）。 |
| `revision.content.memory` | `platform_default` 或 `configured` | 平台默认长期记忆策略或显式开关。 |
| `revision.versionNotes` | 可选字符串，最多 2000 字符 | 后台版本说明，不会进入模型上下文。 |

固定模型的 `pinned` 字段为 `providerKey`、正整数 `providerRevision` 和 `modelId`。`configured` 工具配置字段为 `builtinTools`（最多 64 个唯一名称）、`externalTools`（最多 64 个 `{kind, versionId}` 引用）、`clientTools`（最多 64 个名称、描述、JSON Schema 和可选等待时限）以及 `toolCallingMode`（`native` 或 `ptc`）。等待时限为 1000–86400000 毫秒。评测只供发布参考，不属于 AgentRevision 配置。 `builtinTools` 可选择 `web_search` 和 `web_fetch`；实际装配受[网页工具平台配置](web-tools.md)约束。

自定义 Harness 须保持字节稳定且不得注入请求级动态数据（见[架构概览](../architecture/overview.md#run-执行与恢复)）。离线校验检查 YAML 和协议形状；服务端另校验 UTF-8 字节上限及正文语义。导入旧 YAML 前须删除 `replyLanguage`；如需指定语言，在指令正文中描述。`GET /v1/admin/control/agent-definitions` 返回 `data.defaultHarnessPrompt`（不含外层标记）；恢复默认时省略 `harnessPrompt`，不传空字符串或 `null`。

保存新草稿时，后台去除 `operatorInstructions` 和显式设置的 `harnessPrompt` 首尾空白，保留字段内部的换行与缩进。校验和导入使用相同规则。读回和导出已保存的 Revision 时，保留原有提示词字节。

示例只使用公开引用和占位信息，不包含任何秘密：

```yaml
schemaVersion: 1
definition:
  id: agent_example
revision:
  content:
    displayName: 示例助手
    description: 面向示例业务的助手
    suggestedQuestions:
      - 如何开始？
    operatorInstructions: 使用中文回答，并在不确定时说明限制。
    model:
      mode: pinned
      providerKey: provider_example
      providerRevision: 1
      modelId: example-model
    tools:
      mode: configured
      builtinTools:
        - read
      externalTools:
        - kind: http
          versionId: tool_version_example
      clientTools: []
      toolCallingMode: native
    skillVersions:
      - skillId: skill_example
        version: 1.0.0
    includeTenantSkills: true
    sandboxIdleAction: pause
    memory:
      mode: platform_default
  versionNotes: 初始配置
```

`model` 只包含平台已保存的 `providerKey + providerRevision + modelId` 引用；`externalTools` 只包含类型（`mcp` 或 `http`）和已发布 `versionId`；Skill 使用 `skillId + version`。HTTP 工具在后台网页选择鉴权方式、试用和发布。公开接口可选择无需鉴权，无需填写密钥。需要对接两个系统时直接建两个工具。新发布的 HTTP 工具仅对成功响应按返回字段（`resultPaths`）筛选。完整的 4xx、5xx 错误正文通过凭据回显检查后，按大小上限将原文交给 Agent。请确保接口的成功和错误响应都不返回密钥。API Key、MCP/HTTP Header、凭据密文及其明文均不属于文件 Schema。导出不会读取或回显这些秘密。导入时模型、外部工具和 Tenant 引用必须仍然有效；不匹配或已撤销的引用会被拒绝。导出使用稳定字段序和格式，同一配置再次序列化得到字节相同的 YAML。

在后台新建或编辑 HTTP 工具时，`POST`、`PUT`、`PATCH` 正文中由模型填写的参数可以选「对象」或「数组」。例如，把 `data` 设成对象，在里面添加必填的整数 `amount` 和 `term`，Agent 就能发送 `{"data":{"amount":100000,"term":12}}`。对象的每个字段都可设置类型、说明和是否必填；数组可将元素设为对象，再为元素添加字段。试用时在对象或数组的输入框填写对应的 JSON。路径、查询和固定值参数仍为单层标量，原有单层正文参数可照常编辑。

## 管理接口

所有接口沿用 AgentDefinition 管理权限。请求需要管理会话或后台服务凭据、JSON 内容类型；写入接口需要 `Idempotency-Key`。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}/export` | 导出该 Revision 为 `application/yaml` 附件；写入导出审计。 |
| `POST /v1/admin/control/agent-definitions/import` | 校验或新建 Definition 草稿及其首个 Revision。 |
| `POST /v1/admin/control/agent-definitions/{definitionId}/import` | 校验或向现有 Definition 追加草稿 Revision。 |

导入请求 JSON：

```json
{
  "yaml": "schemaVersion: 1\n...",
  "dryRun": true,
  "expectedGeneration": 3
}
```

`expectedGeneration` 对新 Definition 可省略或为 `0`；向已有 Definition 追加时必填。文件中的 Definition ID 必须和目标一致。`dryRun: true` 校验格式、管理权限、Agent ID/目标状态、模型凭据引用和外部工具版本，不创建草稿、不写导入审计。校验成功返回 `data.valid: true`；失败返回 `data.valid: false` 和带 `path`、`code`、`message` 的 `errors`。实际导入将 `dryRun` 设为 `false`，成功响应包含新草稿；已发布 Revision 不变，导入不会自动发布。实际失败以 `400` 和 `validationErrors` 返回结构化字段错误。

导入旧 YAML 前须删去 `definition.availability`。后台导入在 `/definition/availability` 返回 `UNKNOWN_FIELD`；CLI 在发送请求前拒绝该文件，并以通用校验失败报告未知字段，不回显字段路径。导出不包含该字段。

### 版本摘要和验证接口

Agent 列表返回所选版本的简介及待发布草稿的 ID 和版本号。两个草稿字段在没有待发布草稿、Agent 已撤销或调用方无管理权限时为 `null`。版本列表的 `hasEvaluations` 表示该版本有评测批次，包含尚未结算的批次。

`POST /v1/playground/runs` 可带 `threadId` 续聊。指定的对话须是本人个人空间里由本人发起的试跑，续聊版本须属于同一个 Agent。找不到符合条件的对话返回 `404 NOT_FOUND`，上一轮尚未结束返回 `409 CONFLICT`。新开与续聊都在入队前拒绝已撤销的版本，返回 `409 AGENT_REVISION_UNAVAILABLE`。每轮使用新的 `Idempotency-Key`，重试该轮时复用原键。

请求里的 `mocks` 按轮生效。客户端工具用 `name` 作键，HTTP 和 MCP 工具用 `toolVersionId` 作键。填了模拟返回的工具不调用。未填的 HTTP 和 MCP 工具与正式运行走同一条路径真的调用，读写都一样，写操作会改动目标系统。客户端工具由接入方执行，试跑里未填模拟返回时调用失败。

具备评测读取权限的后台会话可用 `GET /v1/admin/control/evaluations/batches` 读取指定 `definitionId` 的跨评测集批次，并按 `suiteId`、`revisionId` 筛选。 `GET /v1/admin/control/evaluation-suites/{suiteId}/agents` 为该评测集的每个 Agent 返回累计批次数及最近完成的批次。筛查批次和批次组列表可按 `agentDefinitionId` 保留包含该 Agent 运行的条目，数量仍按整批或整组计算。请求参数和响应类型见[管理端 OpenAPI](openapi/admin-v1.json)。
