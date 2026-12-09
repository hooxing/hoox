# 样式删除核对

后台全部源 CSS 12,684 → 11,918 行，净减 766 行；其中 pages/*.css 为 10,458 → 10,118 行，净减 340 行。

比对删除 121 个选择器分支；68 个已失效的限定类名均未出现在构建后的 JS 中。另删除 42 个相同选择器、相同条件及优先级下被后续同名属性覆盖的声明。

以 8a8b2217 为基线，只统计应用 src 目录中的 .css 源文件；不含依赖和 dist。核对 React/TS 源码、共享包和动态类名前缀。选择器中的条件分支不作为判死依据。动态状态、组件库运行时类以及无法证明的规则保留。

| 文件 | 选择器 | 无渲染来源的类名 |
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
| ../base.css | `.admin-hl` | `admin-hl` |
| ../base.css | `.visually-hidden` | `visually-hidden` |
| ../components.css | `.admin-btn-outline-strong` | `admin-btn-outline-strong` |
| ../components.css | `.admin-btn-ghost` | `admin-btn-ghost` |
| ../components.css | `.admin-btn-ghost:hover:not(:disabled)` | `admin-btn-ghost` |
| ../components.css | `.admin-btn-icon` | `admin-btn-icon` |
| ../components.css | `.admin-btn-icon.admin-btn-sm` | `admin-btn-icon` |
| ../components.css | `.admin-btn-link` | `admin-btn-link` |
| ../components.css | `.admin-btn-link:hover:not(:disabled)` | `admin-btn-link` |
| ../components.css | `.admin-btn-danger` | `admin-btn-danger` |
| ../components.css | `.admin-btn-danger:hover:not(:disabled)` | `admin-btn-danger` |
| ../components.css | `.admin-btn-link.is-danger` | `admin-btn-link` |
| ../components.css | `.admin-btn-link.is-danger:hover:not(:disabled)` | `admin-btn-link` |
| ../components.css | `.admin-pill-sm` | `admin-pill-sm` |
| ../components.css | `.admin-pill-alert` | `admin-pill-alert` |
| ../components.css | `.admin-dot-alert` | `admin-dot-alert` |
| ../components.css | `.admin-page-title-row` | `admin-page-title-row` |
| ../components.css | `.admin-id-copy` | `admin-id-copy` |
| ../components.css | `.admin-id-copy:hover` | `admin-id-copy` |
| ../components.css | `.admin-toolbar` | `admin-toolbar` |
| ../components.css | `.admin-search-input` | `admin-search-input` |
| ../components.css | `.admin-search-input:focus` | `admin-search-input` |
| ../components.css | `.admin-filter-pills` | `admin-filter-pills` |
| ../components.css | `.admin-filter-pill` | `admin-filter-pill` |
| ../components.css | `.admin-filter-pill:hover` | `admin-filter-pill` |
| ../components.css | `.admin-filter-pill.is-on` | `admin-filter-pill` |
| ../components.css | `[data-theme="dark"] .admin-filter-pill.is-on` | `admin-filter-pill` |
| ../components.css | `[data-theme="dark"] .admin-kpi-card` | `admin-kpi-card` |
| ../components.css | `[data-theme="dark"] .admin-draft-bar` | `admin-draft-bar` |
| ../components.css | `.admin-draft-bar` | `admin-draft-bar` |
| ../components.css | `.admin-kpi-grid` | `admin-kpi-grid` |
| ../components.css | `.admin-kpi-card` | `admin-kpi-card` |
| ../components.css | `.admin-kpi-top` | `admin-kpi-top` |
| ../components.css | `.admin-kpi-num` | `admin-kpi-num` |
| ../components.css | `.admin-kpi-num-split` | `admin-kpi-num-split` |
| ../components.css | `.admin-kpi-num-split small` | `admin-kpi-num-split` |
| ../components.css | `.admin-kpi-sep` | `admin-kpi-sep` |
| ../components.css | `.admin-kpi-foot` | `admin-kpi-foot` |
| ../components.css | `.admin-grid-2` | `admin-grid-2` |
| ../components.css | `.admin-stack` | `admin-stack` |
| ../components.css | `.admin-row-list` | `admin-row-list` |
| ../components.css | `.admin-row-item` | `admin-row-item` |
| ../components.css | `.admin-row-item:last-child` | `admin-row-item` |
| ../components.css | `.admin-kv-row` | `admin-kv-row` |
| ../components.css | `.admin-kv-row dt` | `admin-kv-row` |
| ../components.css | `.admin-kv-row dd` | `admin-kv-row` |
| ../components.css | `.admin-kv-row dd strong` | `admin-kv-row` |
| ../components.css | `.admin-kv-row dd small` | `admin-kv-row` |
| ../components.css | `.admin-entity-avatar` | `admin-entity-avatar` |
| ../components.css | `.admin-select` | `admin-select` |
| ../components.css | `.admin-textarea` | `admin-textarea` |
| ../components.css | `.admin-select:focus` | `admin-select` |
| ../components.css | `.admin-textarea:focus` | `admin-textarea` |
| ../components.css | `.admin-switch` | `admin-switch` |
| ../components.css | `.admin-switch::after` | `admin-switch` |
| ../components.css | `.admin-switch[aria-checked="true"]` | `admin-switch` |
| ../components.css | `.admin-switch[aria-checked="true"]::after` | `admin-switch` |
| ../components.css | `.admin-toast` | `admin-toast` |
| ../components.css | `.control-hero` | `control-hero` |
| ../components.css | `.control-hero p` | `control-hero` |
| ../components.css | `.control-hero .eyebrow` | `control-hero` |
| ../components.css | `.control-hero h2` | `control-hero` |
| ../components.css | `.active-stack span` | `active-stack` |
| ../components.css | `.trajectory-viewer-link` | `trajectory-viewer-link` |
| ../components.css | `.trajectory-viewer-link:hover` | `trajectory-viewer-link` |
| ../components.css | `.revision-actions input` | `revision-actions` |
| ../components.css | `.user-directory-note` | `user-directory-note` |
| ../components.css | `.admin-kpi-grid` | `admin-kpi-grid` |
| ../components.css | `.admin-grid-2` | `admin-grid-2` |
| ../components.css | `.admin-kv-row` | `admin-kv-row` |

## 同条件覆盖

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
