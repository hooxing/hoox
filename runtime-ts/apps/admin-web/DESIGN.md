# Hoox 管理后台设计规范

本规范定义 `runtime-ts/apps/admin-web` 的统一视觉与交互语言（亮色 **浅栏克制 Crisp Ivory** + 暗色 **中性石墨 Neutral Graphite**）。改版或新增后台页面时，只遵循本文件与 `src/styles/` 令牌，不引入第二套配色或重复样式。

> 适用边界：本规范仅作用于管理后台（`runtime-ts/apps/admin-web`），不改变用户端（`runtime-ts/apps/web`）或 `@hoox/ui-theme` 外观。用户端界面始终不显示后台 Agent 名称与描述。

## 1. 核心原则

- **克制、一屏一个重点**：页面只突出一个核心操作或主内容区；去掉装饰性元素、渐变背景与无用信息。
- **唯一一套颜色**：深墨绿（`#0B3D2E`）+ 亮黄绿（`#DCE66A`）+ 暖橙警示（`#F26B3A`）+ 中性灰阶。禁止引入中间调杂绿（如 `#176b4d`、`#21875f`）、杂蓝、杂黄。
- **亮黄绿严格克制（面积 < 3%）**：亮色下只用于侧栏激活 8px 信号点、已上线/使用中状态胶囊、当前绑定行极淡底色；暗色下接管唯一实心主按钮与激活信号点。**黄绿底上文字永远是 `#0B3D2E`**（`--color-on-accent`）。
- **单层大圆角卡片，禁止套娃**：卡片内部分区全部使用 `1px solid var(--border-hairline)` 细线分隔，禁止在白卡/石墨卡内再嵌套独立白卡。
- **真实数据与完整能力**：只呈现产品真实字段、操作与权限控制，不删减业务功能，不引入示例切换器或虚构指标。

## 2. 颜色令牌（亮色 / 暗色）

唯一色源位于 [tokens.css](./src/styles/tokens.css) 与 [theme-tokens.ts](./src/styles/theme-tokens.ts)。**规范文件以外严禁写死 `#hex`、`rgb()`、`rgba()`、`hsl()`、`hsla()`**，自动检查脚本会拦截违规。

### 2.1 品牌色与警示色

| CSS 变量 | 亮色（Crisp Ivory） | 暗色（Neutral Graphite） | 什么时候用 | 什么时候不用 |
| --- | --- | --- | --- | --- |
| `--color-primary` | `#0B3D2E` | `#DCE66A` | 全屏唯一实心主按钮、亮色筛选激活态 | 禁止用于表格每行按钮、次级操作、大面积横幅 |
| `--color-primary-hover` | `#082E22` | `#E5EE82` | 主按钮悬停态 | 禁止作静态底色 |
| `--color-on-primary` | `#FFFFFF` | `#0B3D2E` | 主按钮文字 | 禁止用于普通画布正文 |
| `--color-brand-pine` | `#0B3D2E` | `#0E4A38` | 头像圆章底色、供应商徽标底色、已启用开关轨 | 禁止大面积铺底（暗色画布为中性石墨，不用墨绿底） |
| `--color-accent` | `#DCE66A` | `#DCE66A` | 侧栏当前项 8px 信号点、已上线/使用中/连通正常胶囊、暗色绑定行左侧 3px 指示条 | 禁止用于标题横幅、次要说明、普通标签、图表装饰 |
| `--color-accent-soft` | `#F2F6C8` | `rgba(220, 230, 106, 0.065)` | 当前生效/已绑定用户端的表格整行微亮 | 禁止用于普通悬停态或常规卡片底 |
| `--color-on-accent` | `#0B3D2E` | `#0B3D2E` | 一切 `--color-accent` 表面上的文字与图标（对比度 `9.05:1`） | 禁止在黄绿底上使用白色或浅灰文字 |
| `--color-alert` | `#F26B3A` | `#F26B3A` | 异常胶囊圆点、错误描边 | 禁止用于成功态、提示态或主操作 |
| `--color-alert-soft` | `#FEF0EB` | `rgba(242, 107, 58, 0.16)` | 异常胶囊、告警条、危险确认背景 | 禁止用于普通信息说明 |
| `--color-alert-text` | `#A63811` | `#FF9F7D` | 异常文字、高危文字链（如「删除供应商」） | 禁止把低对比度的 `#F26B3A` 直接当正文色 |

### 2.2 表面、文字与细线

| CSS 变量 | 亮色（Crisp Ivory） | 暗色（Neutral Graphite） | 什么时候用 | 什么时候不用 |
| --- | --- | --- | --- | --- |
| `--surface-canvas` | `#F4F5F3` | `#111214` | 页面主工作区画布、顶栏磨砂底 | 禁止直接作卡片表面 |
| `--surface-sidebar` | `#FFFFFF` | `#0C0D0F` | 左侧导航栏容器 | 禁止与画布同色导致边界模糊 |
| `--surface-card` | `#FFFFFF` | `#181A1D` | 单层业务卡片、输入控件底色、弹窗表面 | 禁止卡内再叠一层 `--surface-card` |
| `--surface-subtle` | `#F5F7F5` | `#202328` | 中性胶囊、只读代码槽、暗色筛选激活态、表格空槽 | 禁止替代 `--surface-card` 作主卡片 |
| `--surface-hover` | `#EEF1EE` | `#252930` | 导航项、Ghost 按钮、列表行悬停态 | 禁止作常驻背景 |
| `--surface-nav-active` | `#F1F4F1` | `#1F2227` | 侧栏当前激活导航项底色 | 禁止用彩色高亮整条侧栏项 |
| `--ink-primary` | `#0B3D2E` | `#F5F6F7` | 页标题 H1、卡片标题 H2、巨型数字、关键实体名、描边按钮字 | 禁止用于长段辅助说明 |
| `--ink-body` | `#1E2E28` | `#E1E4E8` | 正文、表格主体、表单输入值（对比度 ≥ `13:1`） | 禁止用于表头或弱元数据 |
| `--ink-secondary` | `#4E5E58` | `#A5ACB6` | 副标题、描述文案、表单标签、次级说明（≥ `6.2:1`） | 禁止与 `--ink-primary` 混用作主标题 |
| `--ink-subtle` | `#5D6C66` | `#8E96A2` | 表头、时间戳、ID、字节计数、辅助提示（≥ `5.0:1`） | 禁止低于 `4.5:1` 对比度 |
| `--ink-sidebar` / `-active` / `-muted` | `#4E5E58` / `#0B3D2E` / `#6A7872` | `#B0B7C1` / `#F5F6F7` / `#878F9B` | 仅限左侧导航栏默认 / 选中 / 分组标题与版本号 | 禁止用于主画布卡片内容 |
| `--border-hairline` | `#E6EAE7` | `#262930` | 卡片内部分割线、表头/行分割线、顶栏底线、暗色卡片外描边 | 禁止作表单输入框描边（过弱） |
| `--border-control` | `#CFD7D3` | `#363A43` | 描边按钮、输入框、下拉框、开关关闭轨 | 禁止作卡片内高频分割线（过重） |
| `--border-sidebar` | `#E8ECE9` | `#1E2025` | 侧栏右边界 `1px` 分隔线 | 禁止用于主区卡片 |

## 3. 字体与字号层级

字体通过 `@fontsource-variable/geist` 与 `@fontsource-variable/jetbrains-mono` 随包构建，**禁止从 Google Fonts 或任何外网 CDN 加载字体**。

- **标题 / 展示（`--font-display`）**：`"Geist Variable", "Geist", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif`
- **正文（`--font-body`）**：`"Geist Variable", "Geist", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif`
- **代码 / ID / 摘要（`--font-mono`）**：`"JetBrains Mono Variable", "JetBrains Mono", "SFMono-Regular", ui-monospace, monospace`（配合 `.mono`）
- **数字对齐**：一切统计数、百分比、版本号、时间戳、耗时、价格必须加 `font-variant-numeric: tabular-nums`（`.tnum`）。

| 令牌 | 字号 | 字重 | 行高 | 什么时候用 | 什么时候不用 |
| --- | --- | --- | --- | --- | --- |
| `--text-xs` | `12px` | `400` / `600` | `1.4` | 表头、时间戳、ID、状态胶囊、表单下方说明、字节计数 | 禁止作正文段落或按钮文字 |
| `--text-sm` | `14px` | `400` / `500` / `600` | `1.55` | 正文、表单输入、列表项、按钮（`13.5px–14px`） | 禁止作页面主标题 |
| `--text-md` | `16px` | `700` | `1.35` | 卡片主标题 `h2` | 禁止作列表内小标题 |
| `--text-lg` | `20px` | `700` | `1.3` | 二级区块标题、次级数字指标 | 禁止替代页主标题 H1 |
| `--text-xl` | `28px` | `700` | `1.2` | 页面唯一主标题 `h1`（紧字距 `-0.03em`） | 一页仅出现 1 次 |
| `--text-2xl` / `--text-metric` | `40px` / `44px` | `700` | `1.05` | 数据 KPI 卡里的单一焦点大数字（紧字距 `-0.04em`） | 禁止在一张卡片里并排多个 44px 数字 |

## 4. 间距、圆角与壳层尺寸

- **间距**：严格使用 4px 网格令牌 `--space-1`（`4px`）、`--space-2`（`8px`）、`--space-3`（`12px`）、`--space-4`（`16px`）、`--space-5`（`20px`）、`--space-6`（`24px`）、`--space-8`（`32px`）、`--space-10`（`40px`）。卡片之间统一 `18px–20px`（`--space-5`），页头到底部内容 `24px`（`--space-6`）。
- **圆角**：
  - `--radius-input: 12px`：输入框、下拉框、文本域、供应商方形徽标（`10px–12px`）。
  - `--radius-card: 20px`：主卡片、KPI 卡、待发布提示条、弹窗与抽屉主表面。
  - `--radius-pill: 9999px`：按钮、状态胶囊、筛选胶囊、搜索框、页签、侧栏导航项、开关、Toast。
- **阴影**：仅用于卡片 `--shadow-card` 与浮层 `--shadow-popover`；暗色模式下卡片额外配 `1px solid var(--border-hairline)` 保持轮廓清晰。
- **壳层**：`--sidebar-w: 232px`（收起 `72px`）、`--topbar-h: 56px`、`--content-max: 1160px`（宽表/矩阵页可放宽至 `1360px`）、`--btn-h: 38px`、`--btn-h-sm: 32px`、`--control-h: 40px`。

## 5. 核心组件用法（何时用 / 何时不该用）

公共类定义在 [components.css](./src/styles/components.css) 与 [shell.css](./src/styles/shell.css)，同时自动覆写 Ant Design 同类组件。

### 5.1 侧栏与顶栏（壳层）

- **侧栏**：固定宽度 `232px`，浅白（亮）/ 深石墨（暗）；顶部保留产品原 Logo（`BrandLogo` + `HOOX_APP_ICON_PATH`）；激活导航项用 `--surface-nav-active` 底色加右侧 `8px` 亮黄绿圆点，不用整条彩底；「平台管理」折叠分组位于底部分隔线下方。
- **顶栏**：高 `56px` 粘性磨砂栏，左侧为折叠按钮与当前页面标题/面包屑；右侧只保留主题切换（深色/浅色）、打开用户端、当前操作者头像与退出入口。**禁止**在顶栏堆放业务筛选器或告警横幅。

### 5.2 按钮

所有按钮均为 `9999px` 胶囊；已全局配置 AntD `Button.autoInsertSpace = false`（禁用两字中文自动插空格）。

| 样式类 / 变体 | 视觉 | 什么时候用 | 什么时候不用 |
| --- | --- | --- | --- |
| `.admin-btn.admin-btn-primary` / `.primary-button` / `ant-btn-primary` | 亮：实心 `#0B3D2E` 白字；暗：实心 `#DCE66A` 墨绿字；高 `38px` | **一屏严格限 1 枚**：当前视图最主要的提交或创建动作（如「新建 Agent」「发布第 N 版」「添加供应商」） | 禁止在表格每行放主按钮；禁止同一屏并排两个实心主按钮 |
| `.admin-btn.admin-btn-outline` / `.quiet-button` / 默认 `ant-btn` | `--surface-card` 底 + `1.5px solid var(--border-control)` 描边；悬停变 `--ink-primary` | 次级动作（编辑、试跑、刷新、导入 YAML、查看详情、取消） | 禁止用于破坏性确认的最终主提交 |
| `.admin-btn.admin-btn-ghost` | 透明底、悬停 `--surface-hover` | 行内轻量辅助操作（如「设为用户端」「验证连接」「去评测」） | 禁止在复杂背景上单独充当主动作 |
| `.admin-btn.admin-btn-link` / `.text-button` | 无底无框下划线文字链 | 卡片头跳转（「完整配置」「全部版本」「+ 手工添加模型」） | 禁止与实心主按钮混排造成层级混乱 |
| `.admin-btn.admin-btn-danger` / `.danger-button` | 暖橙警示描边或 `--color-alert-text` 文字链 | 删除供应商、撤销、停用、下架等高危动作；高危最终确认放弹窗内 | 禁止用亮红或把删除做成实心大按钮抢焦点 |
| `.admin-btn.admin-btn-icon` + `···` 溢出菜单 | `38×38px` 圆形描边按钮 | 收纳 3 个以上的低频或危险操作（导出 YAML、停用、紧急撤销） | 禁止把高频核心动作藏进溢出菜单 |

### 5.3 卡片与 KPI 大数字卡

- **标准业务卡（`.admin-card`）**：`20px` 圆角、`--surface-card`、`--shadow-card`、内边距 `24px 26px`；卡片头 `.admin-card-head` 下方用 `1px solid var(--border-hairline)` 分隔，内部分区用 `.admin-row-list` / `.admin-kv-row` 细线分行。**禁止卡内套白卡**。
- **KPI 数据卡（`.admin-kpi-grid` + `.admin-kpi-card`）**：3 列等宽（`<= 1060px` 自动退化为 1 列），每卡只放 **1 个** `44px` 焦点大数字（`.admin-kpi-num.tnum`）配 1 行顶部标题与 1 行底部分割事实。**禁止**在 KPI 卡里塞图表、多行说明或多枚按钮。
- **提示条卡（`.admin-draft-bar`）**：单层卡片承接待发布草稿或状态提示，左侧 2 行摘要，右侧 1–2 个小胶囊按钮；不铺整条黄绿底。

### 5.4 表格与列表

- 直接铺在单层 `.admin-card` 内，不外包双层边框。
- 表头 `12px` `--ink-subtle`，透明底 + `1px solid var(--border-hairline)` 底线；行高约 `56px`，单元格纵向居中。
- 当前被用户端绑定或当前生效的行加 `.is-active-row`（`--color-accent-soft` 微亮，暗色追加左侧 `3px` `--color-accent` 内阴影指示条）。
- 行内操作统一右对齐，只用 `.admin-btn-sm` 描边小胶囊或 `.admin-btn-ghost` 文字按钮，**绝不在每行放实心主按钮**。

### 5.5 表单与开关

- 文本输入 / 下拉控件高 `40px`（`--control-h`）、圆角 `12px`（`--radius-input`）、边框 `1.5px solid var(--border-control)`；搜索框可用 `9999px` 胶囊（`38px` 高）。
- 聚焦态统一 `border-color: var(--ink-primary)` + 清晰外环 `box-shadow: 0 0 0 3px var(--focus-halo)`（键盘 `focus-visible` 对按钮、链接、开关均保持 `2px solid var(--ink-primary)` + `2px` 偏移）。
- 表单标签 `12.5px–13px` `--ink-secondary`；辅助说明放在控件下方，`12px` `--ink-subtle`；字数/字节计数放单处右对齐 `.mono.tnum`。
- 布尔配置与工具开关使用细线分行 + 胶囊开关（`38×22px`，亮色开启 `#0B3D2E` 白圆点；暗色开启 `--color-brand-pine` 轨 + `#DCE66A` 圆点），**禁止**给每个开关画独立彩框卡片。

### 5.6 状态标签（胶囊）

全部使用 `9999px` 胶囊（高 `24–26px`，字号 `12px`，字重 `600`），**同一行最多 2 枚**：

- `.admin-pill-lime`：仅用于**已生效 / 当前线上 / 用户端使用中 / 连通正常**。
- `.admin-pill-muted`：常规中性态（已发布、待发草稿、历史发布、内置、全部 API Key 可用、即选即生效）。
- `.admin-pill-alert`（配 `.admin-dot-alert` 6px 暖橙点）：**仅限异常或待处理**（校验失败、超限、草稿待发布警示、已撤销、待复核）。

### 5.7 弹窗与抽屉

- 弹窗圆角 `20px`（`--radius-card`），底色 `--surface-card`，阴影 `--shadow-popover`，暗色配 `1px solid var(--border-hairline)`。
- 顶部标题 `16px` `--ink-primary`，正文区内部用 `1px` 细线分组，底部右对齐「取消（描边）+ 确认（主按钮或高危警示按钮）」。
- 必须支持 `Esc` 关闭、明确 `role="dialog"` / `aria-modal` 与清晰键盘焦点环。

### 5.8 窄屏与无障碍

- `<= 1060px`：3 列 KPI 网格与 2 栏主从网格自动折叠为单列；页头操作自动换行；表格容器允许水平滚动且不撑破视口。
- `<= 768px`：内容区左右内边距收缩至 `16px`，顶栏隐藏页面副描述，保留标题、主题切换、用户端入口与头像。
- 所有文本严格满足 WCAG AA 对比度（正文 ≥ `4.5:1`），由单元测试自动校验。

## 6. 样式目录与并行改版协作

样式入口为 [src/styles/index.css](./src/styles/index.css)，按「公共 + 页面」拆分为独立文件，多人并行改版时只修改各自页面对应的 CSS 文件即可避免冲突：

```text
src/styles/
  index.css                 # 唯一入口，按层顺序导入
  tokens.css                # 唯一 CSS 色源（亮/暗令牌 + 兼容语义别名）
  theme-tokens.ts           # AntD ConfigProvider 令牌镜像（与 tokens.css 强一致）
  base.css                  # 全局排版、tabular-nums、焦点基线
  shell.css                 # 侧栏、顶栏、登录/安装页、壳层响应式
  components.css            # 胶囊按钮、单层卡片、KPI、标签、表格、表单、开关、弹窗、Toast
  color-allowlist.json      # 尚未完成改版的旧页面临时豁免清单
  design-tokens.test.ts     # 自动守卫：色源一致、对比度、无外网字体、无硬编码颜色
  pages/
    start.css               # 开始使用
    agents.css              # Agent 列表、详情、编辑、恢复弹窗、Agent 评测
    models.css              # 模型服务
    skills.css              # Skill 管理
    web-tools.css           # 网页工具
    external-tools.css      # 外部工具
    evaluations.css         # 评测中心
    playground.css          # Playground
    user-app.css            # 用户端设置、品牌设置、身份登录
    runs.css                # 运行记录与轨迹调试
    integrations.css        # API Key、Webhook、后台访问令牌
    platform-control.css    # 平台管理（概览、数据运营、用户、记忆、沙箱、运行设置、审计）
```

### 改版一个旧页面的标准步骤

1. 打开对应页面的 TSX 与 `src/styles/pages/<page>.css`，按本规范替换为 `var(--surface-*)` / `var(--ink-*)` / `var(--border-*)` / `var(--color-*)` 与公共组件类，删除旧的重复样式和遗留色值。
2. 从 [src/styles/color-allowlist.json](./src/styles/color-allowlist.json) 删除该页面条目（若文件已无硬编码颜色但仍留在清单中，自动检查会报错提醒删除）。
3. 执行验证：

```sh
corepack pnpm --filter @hoox/admin-web check:colors
corepack pnpm exec vitest run runtime-ts/apps/admin-web/src
corepack pnpm format:check && corepack pnpm lint
```
