<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="runtime-ts/public/brand/hoox-horizontal-dark.svg" />
    <img src="runtime-ts/public/brand/hoox-horizontal.svg" alt="Hoox" width="260" />
  </picture>
</p>

<h3 align="center">A general-purpose cloud agent platform with better evals, built to keep improving</h3>

<p align="center">
  <a href="https://hooxing.cv/admin-demo/?lang=en"><strong>Try Admin Console (No Login)</strong></a> ·
  <a href="https://app.hooxing.cv/"><strong>Try User App</strong></a> ·
  <a href="docs/README.md"><strong>Docs (ZH)</strong></a> ·
  <a href="https://hooxing.cv/en/">Website</a> ·
  <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/hooxing/hoox/actions/workflows/ci.yml"><img src="https://github.com/hooxing/hoox/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/hooxing/hoox/releases"><img src="https://img.shields.io/github/v/release/hooxing/hoox?label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
</p>

Hoox lets you build AI agents and ship them to your team or customers. Write instructions, choose a model, connect tools, verify changes with evals, and publish from the admin console. Agents read files and run code inside isolated cloud sandboxes—never on end users' machines.

Open-source, self-hostable, and ready to white-label with your own brand.

![Configuring an agent in the Hoox admin console](docs/images/readme-admin-en.webp)

## What it does

- **Build agents**: Write instructions, pick a model, and connect MCP tools and Skills. Every release is an immutable revision you can inspect or roll back anytime.
- **Evaluate changes**: Turn real conversations into eval suites, rerun them after edits, and compare pass rate, cost, and latency across revisions.
- **Ship to users**: Use the built-in user app out of the box, or integrate Hoox into your own product.
- **Keep improving**: Inspect every run's trace to spot failures—or let Claude Code and Codex iterate via the `hoox` CLI.

![A user assigning a task in Hoox while the agent works in a cloud sandbox](docs/images/readme-app-en.webp)

## Self-host on your machine

Requires Docker Compose v2:

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
docker compose -f deploy/selfhost/docker-compose.yml up -d --build --wait
deploy/selfhost/hoox.sh setup-token
```

1. Open `http://localhost:8080/admin/` and create an admin account with the setup token.
2. Follow the setup prompts to configure a model and a sandbox ([E2B](https://e2b.dev/), CubeSandbox, Tencent Cloud AGS, or Alibaba Cloud Agent Sandbox).
3. Open `http://localhost:8080/app` and start chatting.

For upgrades, backups, and HTTPS access, see the [self-hosting guide (ZH)](docs/operations/self-hosting.md). To develop locally, see [getting started](docs/getting-started.en.md) or the [development guide (ZH)](docs/development.md).

## Ship to your users

| Option | Best for | Get started |
| --- | --- | --- |
| Built-in user app | Shipping without writing a frontend—just add your name, logo, and colors | [Branding (ZH)](docs/reference/branding.md) |
| Chat widget | Embedding a chat window in your own web app | `npm install @hooxing/chat-ui` · [Docs](docs/reference/chat-embed.en.md) |
| TypeScript SDK | Calling Hoox from a Node.js backend | `npm install @hooxing/sdk` · [Docs (ZH)](docs/reference/sdk-typescript.md) |
| HTTP API | Integrating from any other language | [Integration guide](docs/reference/public-api-integration.en.md) |

## Manage agents from the CLI

```sh
npm install -g @hooxing/hoox-cli
hoox login https://your-admin-url
```

Once signed in, you—or your coding agent—can create, evaluate, and publish agents from the terminal. See the [CLI docs](docs/reference/cli.en.md).

## Good to know before adopting

- Hoox is in `0.x`: APIs and database schemas may still change, and full production validation is not yet complete. See [project status (ZH)](docs/project-status.md) and [production readiness (ZH)](docs/operations/production-readiness.md).
- No drag-and-drop workflow canvas and no built-in RAG knowledge base. If those are your primary requirements, Dify or FastGPT is a better fit.

## More

- [Architecture overview (ZH)](docs/architecture/overview.md): system components and run recovery
- [Configuration reference (ZH)](docs/reference/configuration.md) · [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md) · [Discussions](https://github.com/hooxing/hoox/discussions) · [Security policy](SECURITY.md)

## License

[Apache License 2.0](LICENSE) — commercial use permitted. Third-party notices live in [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
