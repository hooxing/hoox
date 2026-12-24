# Hoox

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="runtime-ts/public/brand/hoox-reversed-horizontal.png" />
    <source media="(prefers-color-scheme: light)" srcset="runtime-ts/public/brand/hoox-primary-horizontal.png" />
    <img src="runtime-ts/public/brand/hoox-primary-horizontal.png" alt="Hoox" width="280" />
  </picture>
</p>

<h3 align="center">Open-source, self-hostable cloud Agent platform — build in the console, ship to your customers</h3>

<p align="center">
  Standard <strong>Apache-2.0</strong> (white-label &amp; multi-tenant friendly) · TypeScript · Cloud Sandboxes · Workbench &amp; API / SDK / Embed
</p>

<p align="center">
  <a href="https://github.com/hooxing/hoox/actions/workflows/ci.yml"><img src="https://github.com/hooxing/hoox/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/hooxing/hoox/releases"><img src="https://img.shields.io/github/v/release/hooxing/hoox?label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-24.18.0-339933?logo=node.js&logoColor=white" alt="Node.js" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/pnpm-10.15.1-F69220?logo=pnpm&logoColor=white" alt="pnpm" /></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.md">简体中文</a> ·
  <a href="https://hooxing.cv/">Website (ZH)</a> ·
  <a href="https://app.hooxing.cv/">Live Demo</a> (email sign-up) ·
  <a href="https://admin.hooxing.cv/">Admin Console</a> (admin access required) · API origin <code>https://hooxing.cv/api</code> ·
  <a href="docs/README.md">Docs (ZH)</a> ·
  <a href="https://github.com/hooxing/hoox/discussions">Discussions</a>
</p>

Hoox is built for **developers shipping AI agents to teams or external customers**. Configure instructions, connect remote MCP tools, publish Skills, evaluate revisions, and ship via a **white-label workbench**, an **embeddable chat widget** (`@hoox/chat-ui`), or **Public API v1 / TypeScript SDK** (`@hoox/sdk`). Agents read files, run code, and deliver downloadable artifacts inside isolated server-side sandboxes (E2B, CubeSandbox, or Tencent Cloud AGS)—never touching end users' local machines.

> [!NOTE]
> **Status (`v0.1.7`, `0.x`)**: Active development. Core state machines, PostgreSQL RLS multi-tenancy, and CI gates cover key boundaries, but real production validation (external IdP, capacity, DR) is still incomplete and public APIs / DB schemas may change. The live demo is not a production-readiness claim. Issues and PRs are welcome in English or Chinese; detailed docs under `docs/` are primarily in Chinese. See [project status](docs/project-status.md), [deployment & production readiness](docs/operations/production-readiness.md), and [changelog](CHANGELOG.md).

## Self-host with one command

Requires Docker Compose v2. Builds and starts every service on one amd64 or arm64 machine; secrets and database migrations are handled automatically:

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
docker compose -f deploy/selfhost/docker-compose.yml up -d --build --wait
deploy/selfhost/hoox.sh setup-token
```

Open `http://localhost:8080/admin/`, create the administrator with that setup token, configure a model and a sandbox, then chat at `http://localhost:8080/app`. Upgrades, backups and remote access: [single-machine self-hosting (ZH)](docs/operations/self-hosting.md).

## What you get today

| Area | Shipped capabilities | Docs (ZH) |
| --- | --- | --- |
| **Build & version** | Admin editor for instructions / harness prompt, model & Skill binding, immutable revision snapshots (updates do not alter in-flight runs), revoke & restore, YAML import/export, `hoox` CLI | [Agent YAML](docs/reference/agent-configuration.md) · [`hoox` CLI](docs/reference/cli.md) |
| **Tools & sandboxes** | Remote MCP (Streamable HTTP) publishing with pinned versions; runtime HMAC signing for HTTP tools; any OpenAI-compatible model; pluggable E2B / CubeSandbox / Tencent Cloud AGS sandboxes; native tool calling + experimental QuickJS WASM programmatic orchestration (PTC) | [Architecture](docs/architecture/overview.md#工具调用模式与-sandbox) · [Configuration](docs/reference/configuration.md#后台沙箱配置) |
| **Verify & observe** | Under **Verify**, try drafts in **Playground** with optional tool mocks or run evaluations. Shared evaluation sets support rule and tool argument assertions, real thread imports with protected attachment copies, model scoring and revision comparisons. View metrics, costs, feedback and traces. Optional OpenTelemetry export via OTLP/HTTP. | [OTel config](docs/reference/configuration.md#worker-opentelemetry-配置) · [Project status](docs/project-status.md) |
| **Ship: Workbench** | Single-Agent binding, **white-label branding** (name, logo, accent color, footer), 5 per-feature toggles (personalization, cloud drive, scheduled tasks, skill center, teams), personal-to-team conversation branching & invite links/email, Better Auth + custom OIDC | [Branding](docs/reference/branding.md) · [Architecture](docs/architecture/overview.md#协作与-skill-边界) |
| **Ship: Embed & API** | Public API v1 (`Hoox-End-User` mapping, resumable SSE, client-side tools), zero-dependency TypeScript SDK, React / vanilla `@hoox/chat-ui` widget, signed Webhooks (`@hoox/sdk/verify`) | [Public API](docs/reference/public-api.md) · [TS SDK](docs/reference/sdk-typescript.md) · [Chat embed](docs/reference/chat-embed.md) · [Webhooks](docs/reference/webhooks.md) |
| **Reliability & isolation** | Run / ExecutionAttempt layering with lease recovery, idempotency keys & `TRANSACTION_OUTCOME_UNKNOWN` (`retryable: false`), separated Workspace / Resource / Artifact storage, PostgreSQL `FORCE RLS` multi-tenancy, unified `tool-router` boundary | [Architecture](docs/architecture/overview.md#run-执行与恢复) |

## How Hoox differs

| Dimension | **Hoox** | Dify / FastGPT | Coze Studio | Mastra |
| --- | --- | --- | --- | --- |
| **License** | **Standard Apache-2.0** (no multi-tenant / white-label restrictions) | Modified Apache-2.0 (multi-tenant / branding limits) | Standard Apache-2.0 | Apache-2.0 + Enterprise dual license |
| **Core focus** | Cloud sandbox Agent + control plane + workbench/API delivery | Visual workflow + RAG platform | Visual bot / workflow platform | TypeScript Agent framework |
| **Stack** | TypeScript (Node.js 24) + PostgreSQL 17 + S3 | Python/Next.js or TS/Mongo/PG | Go + React microservices | TypeScript |
| **Cloud file sandbox** | Native (E2B / CubeSandbox / Tencent Cloud AGS) | Lightweight code node | Plugin / sandbox | Bring your own |
| **Maturity** | `0.1.7` (no drag-and-drop canvas, no built-in RAG, pre-production) | Mature, large ecosystem | Established ecosystem | Active |

> If you need a **visual drag-and-drop workflow builder or built-in RAG**, Dify or FastGPT is more mature today. Hoox focuses on **standard Apache-2.0 white-label delivery, isolated cloud sandboxes that produce files, PostgreSQL RLS multi-tenancy, and recoverable execution**.

## Local development: 3-step quick start

**Requirements** include Git, Node.js `24.18.0`, Corepack / pnpm `10.15.1`, and Docker Compose v2. The first build and image downloads typically take **10–30 minutes** (5–15 minutes cached). To try chat, have a model API key and a Sandbox configuration ready ([E2B](https://e2b.dev/), CubeSandbox, or Tencent Cloud AGS).

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
corepack pnpm install --frozen-lockfile
corepack pnpm quickstart
```

1. Open `http://127.0.0.1:4174/admin/`, create the local administrator (loopback setup needs no installation token), and follow the prompts to configure a model provider, model, API key and [sandbox](docs/reference/configuration.md#后台沙箱配置).
2. Open `http://127.0.0.1:4173/app` and chat. A new instance already ships with a published default assistant.
3. To use your own agent: choose **Agent → New agent → Import YAML** and import `examples/agents/general-work-assistant.yaml` (or start from scratch), publish it under **Publish & deliver**, then select **Set as user app agent** and confirm.

Step-by-step in English: [from quick start to a published agent](docs/getting-started.en.md) (use [`general-work-assistant.en.yaml`](examples/agents/general-work-assistant.en.yaml) for an English agent) → [improve it with the CLI](docs/reference/cli.en.md) → [connect your backend through the API](docs/reference/public-api-integration.en.md).

To remove containers and volumes created by this run, execute `corepack pnpm quickstart:clean` (asks for `yes` confirmation and permanently deletes this run's PostgreSQL / MinIO data).

<details>
<summary>FAQ and isolation details</summary>

- **Isolation:** First run writes random local credentials to a permission-restricted `.env` with a Compose project name pinned to the repository path and a per-run ownership marker; PostgreSQL and MinIO bind to loopback. Existing project resources or port conflicts stop startup without killing processes or taking over existing services.
- **Migration failed:** Review the error and check the database configuration. Follow the [development database setup](docs/development.md#postgresql-bootstrap-与迁移) to select development mode (`RUNTIME_ENV=development`) explicitly before retrying. Never edit an applied migration or checksum.
- **Runs stay queued:** The admin console works during setup. The Worker starts claiming runs once both the model and Sandbox are configured.
- See [quick start & development guide](docs/development.md) for manual setup and command reference.

</details>

## Minimal integration snippets

> Note: `@hoox/sdk` and `@hoox/chat-ui` are built from source in this repository (not yet published to npm). Run `corepack pnpm --filter @hoox/chat-ui... build` first to build `@hoox/sdk` and `@hoox/chat-ui`. To manage Agent configuration, see the [hoox CLI reference](docs/reference/cli.md).

**Server-side SDK (Node.js 20+, end-to-end file example in the [integration guide](docs/reference/public-api-integration.md)):**

```ts
import { randomUUID } from "node:crypto";
import { HooxClient } from "@hoox/sdk";

const client = new HooxClient({
  baseUrl: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
  apiKey: process.env.HOOX_API_KEY, // Keep server-side only; never expose to browsers
  endUser: "Customer:42",
});

const thread = await client.createThread(
  { title: "Vendor research", agentDefinitionId: process.env.HOOX_AGENT_ID },
  { idempotencyKey: `thread-${randomUUID()}` },
);
const run = await client.createRun(
  thread.id,
  { input: "Compare these three options and write a Markdown memo" },
  { idempotencyKey: `run-${randomUUID()}` },
);
```

**Embeddable chat widget (`@hoox/chat-ui` via same-origin backend proxy, full example in [`examples/chat-embed/`](examples/chat-embed/README.md)):**

```tsx
import { HooxClient } from "@hoox/sdk";
import { ChatWidget } from "@hoox/chat-ui";
import "@hoox/ui-theme/theme.css";
import "@hoox/chat-ui/styles.css";

const client = new HooxClient({ baseUrl: `${location.origin}/hoox` });

<ChatWidget
  client={client}
  agentDefinitionId="agent_REPLACE_WITH_PUBLISHED_ID"
  locale="en"
  theme={{ accentColor: "#177654", borderRadius: "12px" }}
/>;
```

## Architecture in brief

Web and API sit in front of PostgreSQL 17 and S3-compatible storage; `agent-worker` drives models and reaches sandboxes/files solely through `tool-router`; `scheduler` handles sandbox cleanup/lifecycle, trace/blob GC, webhook outbox delivery, scheduled tasks, and title generation; `admin-control-api` serves the isolated control plane. See the one-page [architecture overview](docs/architecture/overview.md) (Chinese).

## Documentation

Pages marked EN are in English; the rest are in Chinese.

| Role | Links |
| --- | --- |
| **In English (EN)** | [Getting started](docs/getting-started.en.md) · [CLI loop](docs/reference/cli.en.md) · [Backend integration](docs/reference/public-api-integration.en.md) |
| **Quick start & local dev** | [Quick start & dev guide](docs/development.md) · [Commands](docs/development.md#常用命令) · [Docs hub](docs/README.md) |
| **Product integration** | [Public API v1](docs/reference/public-api.md) · [TypeScript SDK](docs/reference/sdk-typescript.md) · [Chat widget](docs/reference/chat-embed.md) · [Webhooks](docs/reference/webhooks.md) · [OpenAPI JSON](docs/reference/openapi/public-v1.json) |
| **Configuration & branding** | [Configuration reference](docs/reference/configuration.md) · [Agent YAML](docs/reference/agent-configuration.md) · [`hoox` CLI](docs/reference/cli.md) · [Branding](docs/reference/branding.md) |
| **Self-hosting & evaluation** | [Project status & roadmap](docs/project-status.md) · [Deployment & readiness](docs/operations/production-readiness.md) · [Changelog](CHANGELOG.md) |
| **Contributing & security** | [Architecture overview](docs/architecture/overview.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Support](SUPPORT.md) |

## License

Hoox is released under the [Apache License 2.0](LICENSE). Third-party components and vendored sources carry their own terms; see [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
