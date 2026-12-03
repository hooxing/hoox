# 前端应用降熵台账

状态：进行中。本台账记录 `runtime-ts/apps/admin-web` 与用户端 Web（`runtime-ts/apps/web`）中的重复实现与规范偏离，以及每项的处理状态。读者在规划前端重构、判断某个前端工具函数是否已有单一实现时使用。

## 约束

- 结构性重构不得改变外观和交互；会改变外观的发现只记录，并标注“需设计稿”。
- 团队、邀请、功能开关相关前端文件，以及测试接入 CI 门禁相关文件，暂不改动，待对应 PR 合并后再处理。
- 权限与会话相关逻辑只做行为等价的整理，安全测试不得放宽。

## 已完成

| 问题 | 原实现与调用方 | 所选方案 | 状态 |
| --- | --- | --- | --- |
| 时间戳格式化重复实现，且两份语义完全相同（缺失值显示 `—`，非法值原样返回） | `evaluation-redesign-session.tsx` 的 `formatTimestamp`；`agent-harness.ts` 的 `formatAgentTimestamp`。调用方：`agent-definitions`、`agent-evaluation-gates`、`evaluation-matrix-panel`、`evaluation-result-drawer`、`evaluation-suites-page`、`start-page`、`user-app-settings` | 唯一实现迁入 `format-time.ts`，两处旧定义删除，全部调用方改为引用它 | 已完成 |
| 管理端通用操作失败文案在多个页面各自抄写（`reason instanceof AdminApiError ? reason.message : "操作未完成，请刷新后重试。"`） | `control-console.tsx`、`run-explorer.tsx`、`sandbox-configuration-panel.tsx`、`external-tool-forms.tsx`（保留 400 专用文案）、`app.tsx` 的 `presentError` | 唯一实现为 `admin-error-message.ts` 中的 `adminErrorMessage`，文案常量单独导出 | 已完成 |

防回归：`admin-error-message.test.ts` 的契约测试禁止在其他源文件中重新出现通用失败文案字面量，以及 `errorMessage`、`formatTimestamp`、`formatAgentTimestamp` 的函数定义。

## 待处理

| 问题 | 调用方 | 计划 | 状态 |
| --- | --- | --- | --- |
| 日期格式化语义不一致：`formatDate` 在 `operations-console.tsx` 中对缺失值显示“尚无活动”，在 `run-explorer.tsx` 中对非法值显示 `—`；`app.tsx`、`admin-access-tokens.tsx` 与 `control-console.tsx` 内联的格式化各不相同 | 见上 | 需先决定统一语义（非法值是否显示 `—`）。统一后若改变页面可见文字，需设计确认 | 待决定 |
| API 客户端各自实现信封解析与错误映射：`api.ts`（`AdminApiError`）、`control-api.ts`（`AdminControlApi`）、`evaluation-redesign-api.ts`（`EvaluationRedesignApi`）、`integration-api.ts`、`run-explorer-api.ts` 各有 `fetcher` 与成功信封处理；`playground-api.ts` 直接调用 `fetch` | 各 API 类 | 高价值但风险高。先为错误映射与信封解析补行为基线测试，再抽取共享的请求函数 | 待做 |
| `admin-access.tsx` 的安装/登录 `request` 与其他 API 的错误映射不同，文案面向首次登录场景 | `admin-access.tsx` | 语义不同，暂保留；需先确认安装页文案是否允许统一 | 待评估 |
| 字节大小格式化：管理端 `app.tsx` 的 `formatBytes`（B / KiB / MiB），用户端 `workspace-view.tsx` 的 `formatArtifactSize` | 两个应用 | 跨应用共享需要进入 packages 层，超出前端应用范围 | 等 packages 降熵任务 |
| 用户端 `cloud-drive.tsx` 的 `formatDate`、`account-access.tsx` 的 `accountErrorMessage` 尚未与管理端做对照 | 用户端 Web | 逐项核对语义后决定 | 待扫描 |
| 未使用导出与死代码尚未系统扫描 | 两个应用 | 用工具扫描后逐项确认，删除前确认无测试或动态引用 | 待扫描 |
| 团队改版与用户端功能开关相关前端文件 | 团队、邀请、功能开关页面 | 不在本轮处理 | 等 PR #176 合并后 |
| CI 与测试配置接入门禁 | CI 配置、测试配置 | 不在本轮处理 | 等 PR #172 合并后 |
