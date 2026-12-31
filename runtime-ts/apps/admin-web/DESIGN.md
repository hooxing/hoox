# 后台页面设计规范

后台使用亮色 Crisp Ivory 和暗色 Graphite，保留产品 Logo。两套调色板及尺寸见 [tokens.css](./src/styles/tokens.css)，Ant Design 的颜色映射见 [theme-tokens.ts](./src/styles/theme-tokens.ts)。

## 页面骨架

- 侧栏宽 232px，折叠后 72px，顶栏高 56px。沿用现有外壳，在内容区使用 `.admin-page`、`.admin-page-head`、`.admin-head-actions`。每页一个 28px 标题，附一行必要说明。主内容最大宽度 1160px。
- 页头只放新建、整页保存、刷新等页面级操作，同一视图只留一个刷新入口。筛选与查询紧邻输入框，提交表单的按钮放在表单内。实心主操作高 38px，每屏一个。次操作用描边胶囊，行内操作用 32px 小按钮或文字链接。危险操作沿用确认流程。
- 内容用一层 `.admin-card`，圆角 20px、内边距 24px，卡间留 20px。卡内用细线分行。统计卡只突出一个 40–44px 数字，其余信息用文字补充。
- 表格放进可横向滚动的 `.admin-table-wrap`。用 `.admin-table` 的 12px 表头、细线与约 56px 数据行。窄屏先换行工具栏和页头操作，再将多列卡片叠为一列，保持页面本身可纵向阅读。

## 颜色与排版

- 画布、卡片、分隔线分别用 `--surface-canvas`、`--surface-card`、`--border-hairline`。主按钮使用 `--color-primary` 和 `--color-on-primary`（亮色深墨绿、暗色深松绿），未设置品牌主色时随主题一起切换。部署者指定主色后，亮暗主题均采用该颜色，普通态与悬停态均使用满足 4.5∶1 的前景色。
- 平时只用黑白灰加一个主绿：侧栏选中圆点用 `--color-green-dot`，使用中/变好轻标签用 `--color-green-soft` 与 `--color-green-ink`。亮黄绿 `--color-accent` 严格只用于「线上」版本标签，文字取 `--color-on-accent`。异常与变差用 `--color-alert-soft` 配 `--color-alert-text`，同时写明状态。
- 标题、正文、说明、时间与 ID 分别取 `--ink-primary`、`--ink-body`、`--ink-secondary`、`--ink-subtle`。正文及辅助文字对实际背景的对比度至少 4.5∶1。
- Geist 与 JetBrains Mono 随应用分发，中文回退系统黑体。正文 14px，卡标题 16px，说明 13px、次要色，与标题相距 8px，二级指标 20px。ID 用 `.mono`，统计、价格和时间用 `.tnum`。
- 页签用胶囊；开启的开关使用主绿轨道与白色圆点。表单控件高 40px、圆角 12px，说明放在控件下方。所有按钮与字段保留键盘焦点环，图标按钮提供可读名称。弹窗沿用 Ant Design 的焦点管理。

## 按页实现与验收

优先复用 [公共组件样式](./src/styles/components.css)。页面布局归入 `src/styles/pages/` 对应文件，选择器限定在本页；页面内使用语义变量。硬编码颜色的历史豁免在 [color-allowlist.json](./src/styles/color-allowlist.json)，页面迁移完成即移除该项。

用同一份测试数据检查亮暗、桌面与 390px 窄屏，覆盖正常、空、错误和只读状态。验证 Tab 可达全部操作、弹窗关闭能回到触发按钮，并运行 `pnpm --filter @hoox/admin-web check:colors`、后台单测和 `pnpm test:admin-web:browser`。
