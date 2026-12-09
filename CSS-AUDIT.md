# 页面 CSS 删除核对

取 8a8b2217 的全部 pages/*.css 与 PR 分支逐文件计数：10458 → 10133 行，净减少 325 行。

按选择器比对删除 51 项。候选必须含有源码缺失的限定类名。保留 Ant Design 类、动态状态类和无法判定的条件分支；校对字符串插值所在的属性，区分 DOM ID 与 className。

复核产物：29 个候选类名，构建后 JS 中出现完整同名词的有 0 个。

| 文件 | 移除的选择器 | 缺失类名 |
| --- | --- | --- |
| agents.css | `.statistics-grid-4x2` | `statistics-grid-4x2` |
| evaluations.css | `.eval-redesign-breadcrumb` | `eval-redesign-breadcrumb` |
| evaluations.css | `.eval-redesign-head` | `eval-redesign-head` |
| evaluations.css | `.eval-redesign-config-strip` | `eval-redesign-config-strip` |
| evaluations.css | `.eval-redesign-config-strip` | `eval-redesign-config-strip` |
| evaluations.css | `.eval-phase2-placeholder` | `eval-phase2-placeholder` |
| evaluations.css | `.eval-redesign-head h1.ant-typography` | `eval-redesign-head` |
| models.css | `.mc-tag-success` | `mc-tag-success` |
| models.css | `.mc-modal-copy` | `mc-modal-copy` |
| platform-control.css | `.user-usage` | `user-usage` |
| platform-control.css | `.user-activity` | `user-activity` |
| platform-control.css | `.user-usage small` | `user-usage` |
| platform-control.css | `.user-activity` | `user-activity` |
| platform-control.css | `.mem0-mark` | `mem0-mark` |
| platform-control.css | `.memory-provider-hero .mem0-mark` | `mem0-mark` |
| platform-control.css | `.user-activity` | `user-activity` |
| runs.css | `.run-attempt-select` | `run-attempt-select` |
| runs.css | `.run-attempt-select select` | `run-attempt-select` |
| runs.css | `.run-attempt-select` | `run-attempt-select` |
| runs.css | `.run-content-boundary` | `run-content-boundary` |
| runs.css | `.run-header-meta` | `run-header-meta` |
| runs.css | `.run-detail-heading` | `run-detail-heading` |
| runs.css | `.run-detail-heading-copy` | `run-detail-heading-copy` |
| runs.css | `.run-detail-title-row` | `run-detail-title-row` |
| runs.css | `.run-detail .run-detail-heading .run-detail-subline` | `run-detail-heading` |
| runs.css | `.run-detail-heading-actions` | `run-detail-heading-actions` |
| runs.css | `.run-back-btn` | `run-back-btn` |
| runs.css | `.run-header-meta` | `run-header-meta` |
| runs.css | `.run-detail .run-detail-title-row h2` | `run-detail-title-row` |
| runs.css | `.run-detail .run-detail-heading` | `run-detail-heading` |
| runs.css | `.run-detail-heading-actions` | `run-detail-heading-actions` |
| skills.css | `.checkbox-label` | `checkbox-label` |
| skills.css | `.checkbox-label input` | `checkbox-label` |
| start.css | `.start-muted` | `start-muted` |
| web-tools.css | `.wt-stage .mc-tag-success` | `mc-tag-success` |
| agents.css | `.agent-metrics-filters` | `agent-metrics-filters` |
| agents.css | `.agent-metrics-filters button` | `agent-metrics-filters` |
| agents.css | `.agent-metrics-trend` | `agent-metrics-trend` |
| agents.css | `.agent-metrics-trend span` | `agent-metrics-trend` |
| agents.css | `.agent-metrics-dashboard .table-scroll` | `agent-metrics-dashboard` |
| agents.css | `.agent-metrics-dashboard table` | `agent-metrics-dashboard` |
| agents.css | `.agent-metrics-dashboard th` | `agent-metrics-dashboard` |
| agents.css | `.agent-metrics-dashboard td` | `agent-metrics-dashboard` |
| agents.css | `.agent-tenant-ids` | `agent-tenant-ids` |
| agents.css | `.agent-compare-select` | `agent-compare-select` |
| agents.css | `.agent-scope-filter select` | `agent-scope-filter` |
| agents.css | `.agent-tabs` | `agent-tabs` |
| agents.css | `.agent-tenant-chips` | `agent-tenant-chips` |
| agents.css | `.agent-tenant-chips code` | `agent-tenant-chips` |
| agents.css | `.wt-save-foot` | `wt-save-foot` |
| agents.css | `.wt-save-foot .mc-editor-foot-right` | `wt-save-foot` |

## 同条件覆盖

只比较相同选择器、相同媒体条件及相同优先级的同一属性。

| 文件 | 选择器 | 属性 | 原值 → 最终值 |
| --- | --- | --- | --- |
| agents.css | `.agent-tool-list` | border-radius | `8px` → `var(--radius-sm)` |
| agents.css | `.agent-page` | gap | `24px` → `var(--space-5)` |
| integrations.css | `.credential-scope-card.is-selected` | background | `var(--surface-subtle)` → `transparent` |
| integrations.css | `.credential-scope-card` | background | `var(--surface-raised)` → `transparent` |
| integrations.css | `.credential-scope-card` | border-radius | `var(--radius-md)` → `0` |
| integrations.css | `.credential-scope-card` | border | `1px solid var(--border-subtle)` → `0` |
| integrations.css | `.integration-tenant-select` | width | `min(100%, 36rem)` → `min(280px, 100%)` |
| integrations.css | `.integration-tenant-field` | display | `grid` → `flex` |
| integrations.css | `.integration-page,
.access-token-page` | grid-template-columns | `minmax(0, 1fr)` → `minmax(0, 1fr)` |
| models.css | `.mc-probe-inline.is-healthy svg` | color | `var(--success-500)` → `currentColor` |
| models.css | `.mc-probe-inline.is-healthy` | color | `var(--success-800)` → `var(--color-on-accent)` |
| models.css | `.mc-tag-brand` | color | `var(--admin-select-text)` → `var(--ink-secondary)` |
| models.css | `.mc-tag-brand` | background | `var(--admin-select-bg)` → `var(--surface-subtle)` |
| models.css | `.mc-page-head h1` | color | `var(--text-primary)` → `var(--ink-primary)` |
| models.css | `.mc-page-head h1` | font-weight | `var(--weight-semibold)` → `var(--weight-bold)` |
| platform-control.css | `.audit-list article` | grid-template-columns | `minmax(0, 1fr)` → `1fr auto` |
| platform-control.css | `.sandbox-configuration table` | min-width | `730px` → `100%` |
| platform-control.css | `.platform-workspace .count,
.metric-window,
.memory-active-state,
.audit-outcome,
.user-status,
.sandbox-browser-badge,
.sandbox-browser-requirement-pill` | font-weight | `600` → `400` |
| runs.css | `.run-detail .run-detail-metrics` | padding | `0 26px 16px` → `20px 0` |
| runs.css | `.run-detail .run-detail-metrics` | gap | `12px` → `16px` |
| runs.css | `.trajectory-entry-toggle` | grid-template-columns | `72px minmax(0, 1fr)` → `18px 90px minmax(0, 1fr)` |
| runs.css | `.trajectory-entry-toggle` | grid-template-columns | `88px minmax(0, 1fr) 80px` → `18px minmax(110px, 168px) minmax(0, 1fr) 80px` |
| user-app.css | `.identity-method-card` | gap | `8px` → `16px` |
| user-app.css | `.identity-method-card` | align-items | `start` → `center` |
| user-app.css | `.identity-method-card` | grid-template-columns | `auto 1fr auto` → `auto minmax(0, 1fr) auto` |
| user-app.css | `.identity-method-card,
.identity-provider-card,
.identity-sms-settings,
.identity-mail-settings` | border-radius | `var(--radius-input)` → `0` |
| user-app.css | `.identity-method-card,
.identity-provider-card,
.identity-sms-settings,
.identity-mail-settings` | border | `1px solid var(--border-hairline)` → `0` |
| user-app.css | `.user-app-page .user-app-mode-card.is-selected` | border-color | `var(--ink-primary)` → `var(--ink-primary)` |
| user-app.css | `.user-app-mail-callout.is-ready` | background | `var(--surface-subtle)` → `transparent` |
| user-app.css | `.user-app-mail-callout.is-ready` | border | `1px solid var(--border-hairline)` → `0` |
| user-app.css | `.user-app-mail-callout.is-warning` | background | `var(--surface-subtle)` → `transparent` |
| user-app.css | `.user-app-mail-callout.is-warning` | border | `1px solid var(--border-hairline)` → `0` |
| user-app.css | `.user-app-team-subpanel` | background | `var(--surface-page)` → `transparent` |
| user-app.css | `.user-app-team-subpanel` | border-radius | `11px` → `0` |
| user-app.css | `.user-app-team-subpanel` | border | `1px solid var(--border-subtle)` → `0` |
| user-app.css | `.user-app-team-subpanel` | padding | `16px` → `12px 0` |
| user-app.css | `.user-app-team-subpanel` | margin | `0 18px 18px 64px` → `0 24px 12px` |
| user-app.css | `.user-app-feature-list` | border-radius | `12px` → `var(--radius-card)` |
| user-app.css | `.user-app-agent-option.is-bound` | border-color | `var(--border-hairline)` → `var(--border-hairline)` |
| user-app.css | `.user-app-agent-option.is-bound` | background | `var(--surface-subtle)` → `var(--color-accent-soft)` |
| user-app.css | `.user-app-agent-option` | border-radius | `10px` → `0` |
| user-app.css | `.user-app-agent-option` | border | `1px solid var(--border-subtle)` → `0` |
