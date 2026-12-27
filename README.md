<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="runtime-ts/public/brand/hoox-horizontal-dark.svg" />
    <img src="runtime-ts/public/brand/hoox-horizontal.svg" alt="Hoox" width="260" />
  </picture>
</p>

<h3 align="center">通用型、更好评测、能持续迭代的云端 Agent 平台</h3>

<p align="center">
  <a href="https://hooxing.cv/admin-demo/"><strong>看看后台（免登录）</strong></a> ·
  <a href="https://app.hooxing.cv/"><strong>试用用户端</strong></a> ·
  <a href="docs/README.md"><strong>文档</strong></a> ·
  <a href="https://hooxing.cv/">官网</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/hooxing/hoox/actions/workflows/ci.yml"><img src="https://github.com/hooxing/hoox/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/hooxing/hoox/releases"><img src="https://img.shields.io/github/v/release/hooxing/hoox?label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
</p>

Hoox 帮你做出自己的 AI Agent，再交给团队或客户使用。你在后台写指令、选模型、接工具，用评测确认效果，然后发布。Agent 在云端的隔离沙箱里读写文件、运行代码，不会碰到用户的电脑。

Hoox 开源，可以部署在自己的服务器上，也可以换成你的品牌。

![在 Hoox 后台配置一个 Agent](docs/images/readme-admin-zh.webp)

## 能做什么

- **创建 Agent**：写指令，选择模型，接入 MCP 工具和 Skill。每次发布都会留下一个版本，随时可以回看。
- **评测**：把真实对话存成评测集，改完就跑一遍，对比新旧版本的效果、成本和耗时。
- **发布**：直接用自带的用户端，或者接进你自己的产品。
- **持续迭代**：查看每次运行的过程，找出问题。也可以让 Claude Code、Codex 通过 `hoox` 命令行帮你改。

![用户在 Hoox 里交代任务，Agent 在沙箱中处理文件](docs/images/readme-app-zh.webp)

## 部署到自己的机器

需要 Docker Compose v2：

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
docker compose -f deploy/selfhost/docker-compose.yml up -d --build --wait
deploy/selfhost/hoox.sh setup-token
```

1. 打开 `http://localhost:8080/admin/`，用上面得到的安装令牌创建管理员。
2. 按页面提示配置模型和沙箱。沙箱支持 [E2B](https://e2b.dev/)、CubeSandbox、腾讯云 AGS 和阿里云 Agent Sandbox。
3. 打开 `http://localhost:8080/app`，开始对话。

升级、备份和对外访问见[自托管指南](docs/operations/self-hosting.md)。想改源码，见[本地开发](docs/development.md)。

## 交给用户使用

| 方式 | 适合 | 开始 |
| --- | --- | --- |
| 自带用户端 | 不想写前端，换上名称、Logo 和颜色就能用 | [品牌设置](docs/reference/branding.md) |
| 聊天组件 | 在自己的网页里加一个对话窗口 | `npm install @hooxing/chat-ui` · [文档](docs/reference/chat-embed.md) |
| TypeScript SDK | 从 Node.js 后端调用 | `npm install @hooxing/sdk` · [文档](docs/reference/sdk-typescript.md) |
| HTTP API | 从其他语言调用 | [接入指南](docs/reference/public-api-integration.md) |

## 用命令行管理 Agent

```sh
npm install -g @hooxing/hoox-cli
hoox login https://你的后台地址
```

登录后，你或你的编程 Agent 可以创建、评测和发布 Agent。见[命令行文档](docs/reference/cli.md)。

## 选用前请了解

- Hoox 还在 `0.x` 阶段，接口和数据库结构可能调整，也还没有完成真实生产环境的验收。见[项目状态](docs/project-status.md)和[上线前检查](docs/operations/production-readiness.md)。
- 没有拖拽式流程画布，也没有内置知识库。如果主要需要这两样，Dify、FastGPT 更合适。

## 更多

- [架构概览](docs/architecture/overview.md)：系统怎么组成，任务中断后怎么恢复
- [配置参考](docs/reference/configuration.md) · [变更记录](CHANGELOG.md)
- [参与贡献](CONTRIBUTING.md) · [讨论区](https://github.com/hooxing/hoox/discussions) · [报告安全问题](SECURITY.md)

## 许可证

[Apache License 2.0](LICENSE)，可以商用。第三方组件的许可见 [NOTICE](NOTICE) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
