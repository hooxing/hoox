# 用户 Web：公开首页与工作台

平台管理员可在后台「品牌设置」在线定制工作台（含登录页），无需重新构建；范围与安全约束见[品牌设置参考](../../../docs/reference/branding.md)。静态公开首页仍使用以下构建配置，不读取动态品牌。

打开工作台根路径（`/` 或 `/app`）时默认展示空白新会话，发送首条输入后才创建会话并切到 `/threads/<id>`；打开或刷新具体会话地址 `/threads/<id>` 时按当前路由恢复该会话及其最新运行。工作台只在当前会话的最新运行读取未完成时显示恢复状态；快速读取不显示占位。侧栏为存在排队中或运行中任务的会话显示运行标识，点击即可进入续看。登录凭据到期或当前凭据被 API 拒绝时返回登录并停止后台轮询，不自动提交草稿。云盘找不到交付文件时，可从原对话的交付卡片预览或下载。交付与云盘文件用同页链接下载，不开新窗口。超过单文件大小或单条消息数量上限的附件在挂载时拒绝，上限与 API 共用 `@hoox/protocol/upload-limits`。浏览器离线时，执行中任务的状态栏提示网络已断开，恢复后立即对账，不重复提交。运行中追加的输入并入同一次运行，对话里标记为已并入；刚提交的输入尚无回复时状态栏不显示「已完成」。属于多个团队时，可从侧栏团队名旁切换。发送带附件的消息时，上传期间发送按钮显示忙碌并注明正在上传（接口不提供进度，不显示百分比）；上传失败时不发送消息，保留文字和附件。点赞、点踩点击即保存，附言是对同一条反馈的选填更新，保存失败时按钮恢复原状。云盘长文件名换行，分组标题跟随对话改名（Agent 可见的目录路径不变）；交付卡片与云盘文件显示生成时间；定时任务卡片写明执行对话并可打开，时间按界面语言显示并带时区。运行状态只按事件类别给出通俗说法（不含工具名、文件名），模型组织工具参数时提示对应类别；没有信号时显示“正在处理…”，有任务清单时仍显示已运行时间。

`corepack pnpm --filter @hoox/web... build` 将中英文首页、展示组件和工作台输出到 `dist/`。浏览器可直接显示静态首页正文，并按 `@hoox/ui-theme` 的同源语言偏好切换中英文。首页展示滚到附近才加载静态 iframe，工作台和后台组件在其中读取内存数据。展示资源的来源、许可和 Word 重建方式见[官网展示资源](src/landing/preview/SOURCE.md)。首屏的机械马是预先渲染的影片，由脚本按屏幕大小只下载一版，用 WebCodecs 解码，不受浏览器自动播放限制；数据够播完时马从右侧跑入，播完停止渲染。样式表生效约 2.5 秒后还没起跑，就显示静图并不再自动起跑，这一步不依赖脚本，访问者仍可点播放。减少动态效果、没有 WebGL 或 WebCodecs、影片加载失败时只显示静图。首页展示等马停下或访问者开始滚动才加载。影片来源和重新生成方法见[首页机械马](src/landing/horse/SOURCE.md)。`/app`、`/join` 及其他工作台入口检查安装状态。旧 OAuth 根路径 `?error=…` 回调仍进入工作台。

自托管时先构建工作区依赖，再运行以下命令提供公开站点源和可选的页脚链接：

```sh
corepack pnpm --filter @hoox/web^... build
corepack pnpm --filter @hoox/web build --site-origin https://hoox.example.org \
  --privacy-url https://hoox.example.org/privacy --terms-url https://hoox.example.org/terms
```

- `--site-origin` 是 HTTP(S) 源，不含路径、查询、片段和凭据。省略时不发布 canonical，且 sitemap 不列出 URL；Demo 的 Nginx 使用部署域名为此类构建补齐站点元数据和 sitemap，不使用访问者提供的 Host。该 Demo 上游只应监听回环。
- `--privacy-url` 和 `--terms-url` 分别接受不含凭据的 HTTP(S) 链接；未配置的入口不显示。应用不提供隐私或条款正文。
- 官网体验链接默认使用 `/app`、`/admin/`。用户端账号菜单和后台的用户端入口默认分别使用 `/admin/start` 和 `/app`。使用 `scripts/demo-static-server.mjs` 提供静态页面时，回环代理可通过 `X-Hoox-User-Origin` 和 `X-Hoox-Admin-Origin` 注入两个入口的 HTTP(S) origin，值只包含协议、主机和可选端口。代理应覆盖或清除客户端传入的同名头。Demo 在 hooxing.cv 系列域名配置两个应用子域名，备用域名使用同站路径。
- 静态服务为 `/` 和 `/index.html` 提供 `index.html`，为 `/en/` 提供英文首页，按实际文件提供 `/landing-preview/` 下的文档和资源。`/app`、`/join` 及其他工作台页面路由（包括旧 OAuth 错误回调）进入带 `noindex` 的 `workspace.html`。`robots.txt` 使用 `text/plain`，`sitemap.xml` 使用 `application/xml`。Demo 静态服务已实现这些规则。
- 构建另将免登录示例后台输出到 `admin-demo/`。静态服务以 `noindex` 提供 `/admin-demo/`，页面深链回退到其 `index.html`，缺失的资源返回 404，且不受用户端开关影响。
- 构建为 `assets/` 下的脚本和样式生成 Brotli 副本（`.br`）。静态服务在请求支持 `br` 时应返回副本，并带上原文件类型、`Content-Encoding: br` 和 `Vary: Accept-Encoding`。静态服务发送 `.mp4` 时必须支持 Range 请求，否则 Safari 不播放首屏影片。带哈希的资源可长期缓存。Demo 静态服务已实现这些规则。
- Demo 回环代理通过 `X-Hoox-Mount: workspace` 或 `X-Hoox-Mount: admin` 选择根挂载。代理按域名覆盖或清除该头，并将两个子域名分别转发给对应应用。放在根路径的用户端使用 `/threads/<id>`、`/join` 与独立的安装清单地址，后台运行时以 `/` 为路由基路径。默认同站构建使用 `/app/threads/<id>`、`/join` 与 `/admin/`。两种挂载共用构建产物。登录、文件和事件流请求仍使用访问页面的 origin。
