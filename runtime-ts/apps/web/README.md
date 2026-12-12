# 用户 Web：公开首页与工作台

平台管理员可在后台「品牌设置」在线定制工作台（含登录页），无需重新构建；范围与安全约束见[品牌设置参考](../../../docs/reference/branding.md)。静态公开首页仍使用以下构建配置，不读取动态品牌。

工作台只在当前会话的最新运行读取未完成时显示恢复状态；快速读取不显示占位。登录凭据到期或当前凭据被 API 拒绝时返回登录并停止后台轮询，不自动提交草稿。云盘找不到交付文件时，可从原对话的交付卡片预览或下载。

`corepack pnpm --filter @hoox/web... build` 将中英文首页、展示组件和工作台输出到 `dist/`。浏览器可直接显示静态首页正文，并按 `@hoox/ui-theme` 的同源语言偏好切换中英文。首页展示滚到附近才加载静态 iframe，工作台和后台组件在其中读取内存数据。展示资源的来源、许可和 Word 重建方式见[官网展示资源](src/landing/preview/SOURCE.md)。`/app`、`/join` 及其他工作台入口检查安装状态。旧 OAuth 根路径 `?error=…` 回调仍进入工作台。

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
- Demo 回环代理通过 `X-Hoox-Mount: workspace` 或 `X-Hoox-Mount: admin` 选择根挂载。代理按域名覆盖或清除该头，并将两个子域名分别转发给对应应用。放在根路径的用户端使用 `/threads/<id>`、`/join` 与独立的安装清单地址，后台运行时以 `/` 为路由基路径。默认同站构建使用 `/app/threads/<id>`、`/join` 与 `/admin/`。两种挂载共用构建产物。登录、文件和事件流请求仍使用访问页面的 origin。
