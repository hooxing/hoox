# Hoox

<p align="center">
  <img src="runtime-ts/public/brand/hoox-primary-horizontal.png" alt="Hoox" width="720" />
</p>

[![CI](https://github.com/hooxing/hoox/actions/workflows/ci.yml/badge.svg)](https://github.com/hooxing/hoox/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

English · [简体中文](README.md)

**Hoox is an open-source, self-hostable cloud Agent platform. Write the instructions, plug in your tools, publish your Skills, and you have your own dedicated Agent.**

Public entry points: [Hoox](https://hoox.aisay.cc/) · [Workbench](https://hoox.aisay.cc/app) (sign-in required). The demo environment is not a production-readiness claim.

> [!NOTE]
> Issues, discussions, pull requests and commit messages may be written in Chinese or English. The maintainers' own code comments, documentation and commits are mostly in Chinese, so the Chinese documentation is more complete. This English README is a condensed version of the Chinese one.

## Who it is for and what you get

Hoox is for developers and companies who want to hand an Agent to their team or users. The Agent works inside an isolated sandbox on the server. It does not run on the end user's computer and cannot read their local files.

Available today:

- **Deliver Agent work through the workbench.** Users upload material and describe a task; the Agent reads files, runs code and calls tools in a cloud sandbox, then delivers the result as files in the conversation, ready to preview and download.
- **Continuous work.** Keep adding requests in the same conversation. The Agent remembers earlier messages and files, and a long task that is interrupted can resume.
- **Reusable Skills.** Package a proven way of working as a Skill, publish it in the Skill center, and let your team enable it when needed.
- **Team collaboration.** Personal and team spaces are separate. A conversation can be branched into a team task; files and Skills stay in the team space.
- **Under your control.** Bring any OpenAI-compatible model endpoint and a sandbox service (E2B, CubeSandbox or Tencent Cloud AGS), deploy on your own infrastructure, and read the Apache-2.0 source.
- **See every step.** Task progress, tool calls and delivered results are recorded, so problems can be traced.

## Why it is safe to put real work on it

- **Recoverable failures.** Persisted execution records, leases and side-effect receipts let a task resume after a crash without repeating external operations.
- **Files have clear owners.** Scratch files, reusable material and final deliverables are kept apart.
- **Sandbox isolation.** All host and file access goes through one tool router that applications cannot bypass.
- **Tenant isolation.** Membership permissions and PostgreSQL row-level security together limit unauthorized access.
- **Traceable supply chain.** Dependencies are pinned exactly, vendored sources keep their origin and licenses, and CI audits production dependencies.

> [!IMPORTANT]
> Hoox is at the `0.x` development stage. The development environment and engineering gates cover many core boundaries, but real production infrastructure, external identity systems, capacity planning and full disaster recovery are not yet verified. Public APIs and the database schema may still change. Do not treat this repository as a complete product that is ready to go live unconditionally.

## Customization and integration

- **Build an Agent.** Administrators configure instructions, models, tools, and Skills in the admin console, try drafts in the Playground, and publish Agents for the workbench. Each run pins an Agent revision. The console can publish remote MCP tools; for [HTTP tools](docs/reference/http-tools.md), it only previews imports.
- **Integrate with your product.** Use an API key to call the [public API v1](docs/reference/public-api.md), which supports end-user mapping and client-side tools. Hoox also provides a [TypeScript SDK](docs/reference/sdk-typescript.md), [Webhooks](docs/reference/webhooks.md), and an [embeddable chat component](docs/reference/chat-embed.md).
- **Evaluate and monitor.** Run rule-based [evaluation suites](docs/reference/admin-evaluations.md) to compare revisions, and view Agent metrics, costs, and user feedback in the admin console. Workers can optionally [export OpenTelemetry data](docs/reference/configuration.md#worker-opentelemetry-配置).
- **Configure and publish.** Manage Agent YAML in the admin console or with the [`hoox` CLI](docs/reference/cli.md), customize [workbench and admin branding](docs/reference/branding.md), and [publish Skills](docs/reference/skill-publishing.md) in namespaces where you have publishing access.

See the [roadmap](docs/roadmap.md) for remaining work and the [v0.1.0 release notes](docs/releases/v0.1.0.md) for release scope and upgrade guidance (both in Chinese).

## Quick start

Try the [online demo](https://hoox.aisay.cc) (visitor accounts are not currently available).

**Requirements:** Git, Node.js `24.18.0`, Corepack/pnpm `10.15.1`, and a running Docker Compose v2. First build and image downloads usually take 10–30 minutes; with dependencies cached, allow 5–15 minutes. Model calls require an OpenAI-compatible API key. Generating and delivering files also requires a Sandbox account (for example, [E2B](https://e2b.dev/)); add its credentials under **Settings → Sandbox** in the admin console. Without a Sandbox, you can create an administrator, import an Agent, configure a model, and try text conversations that do not require sandbox tools, but file tools are unavailable.

1. Clone the repository and install dependencies:
   ```sh
   git clone https://github.com/hooxing/hoox.git
   cd hoox
   corepack pnpm install --frozen-lockfile
   ```
2. Start isolated PostgreSQL, MinIO, and all application services:
   ```sh
   corepack pnpm quickstart
   ```
   The first run writes random local credentials and the Compose project name to a permission-restricted `.env`. The project name is derived from the absolute repository path and remains fixed there, so each clone/worktree gets separate project resources and volumes. Existing containers/volumes in this clone’s project or a host-port conflict stop startup; the script never takes over or removes existing resources or kills processes. Containers and volumes created by each run carry a unique ownership marker. Services bind to loopback.
3. Open `http://127.0.0.1:4174/admin/`, create the local administrator using the existing first-run setup, then configure a model provider, model, and API key. Loopback setup does not require an installation token.
4. In **Agent Configuration**, choose **Import YAML** and import `examples/agents/general-work-assistant.yaml`; publish it as needed and start a conversation. Import is explicit and does not modify existing Agents. Configure a Sandbox before requesting generated/downloadable files.

### FAQ

- **Port conflict:** The script reports the occupied port and does not terminate processes. Stop only a service you recognize and own, then retry. Do not stop existing PostgreSQL, MinIO, or SeaweedFS services just to start Hoox.
- **Docker is not ready:** Start Docker Desktop/Engine and verify `docker compose version`, then retry.
- **Migration failed:** Review the error and check that `.env` has not been manually corrupted, then retry migrations with `corepack pnpm db:migrate:up`; if role bootstrap did not finish, run `corepack pnpm db:roles:bootstrap` first. Never edit an applied migration or checksum.
- **Model does not respond:** Check the provider endpoint, model ID, API key, and network access in the admin console. Do not commit keys or put them in logs.
- **Sandbox/files failed:** Check the provider and credentials under Sandbox settings. Text conversations that do not require sandbox tools remain available without a Sandbox; sandbox file generation/delivery does not.
- **Safely remove this quickstart:** Run `corepack pnpm quickstart:clean`. It lists containers and volumes with this run’s ownership marker and deletes them only after you type `yes`; unmarked resources in the same project are retained. This permanently deletes this run’s PostgreSQL/MinIO data, so do not confirm if you need it. Back up or remove the local `.env` separately.

See [development setup](docs/development.md) for manual configuration and [command reference](docs/reference/commands.md) for engineering checks.

## Architecture in brief

Web and API sit in front of PostgreSQL and S3-compatible storage; an Agent Worker calls the model provider and reaches the sandbox and files only through the Tool Router; a Scheduler handles cleanup and recovery. See the [architecture overview](docs/architecture/overview.md) and the [repository map](docs/architecture/repository-map.md) (Chinese).

## Documentation, contributing and security

- Start from the [documentation hub](docs/README.md) and the [project status](docs/project-status.md).
- Read the [contributing guide](CONTRIBUTING.md) before opening a pull request. Report vulnerabilities privately following the [security policy](SECURITY.md), not in public issues.
- Production use requires the checks in the [production readiness notes](docs/operations/production-readiness.md) and your own release records.

## License

Hoox is released under the [Apache License 2.0](LICENSE). Third-party components, vendored sources and development-only restricted assets may carry different terms; see [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
