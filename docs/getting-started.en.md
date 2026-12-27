# Getting started: from quick start to a published agent

English · [中文](development.md)

This page takes you from a fresh clone to your own published agent. Next steps: [improve it with the CLI](reference/cli.en.md), then [call it from your backend](reference/public-api-integration.en.md).

You need Git, Node.js `24.18.0`, pnpm `10.15.1` (through Corepack), Docker Compose v2, an API key for an OpenAI-compatible model and a sandbox account ([E2B](https://e2b.dev/), CubeSandbox, Tencent Cloud AGS or Alibaba Cloud Agent Sandbox).

## 1. Start Hoox

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm quickstart
```

The first run takes 10–30 minutes. The script's progress messages are in Chinese; when it is ready it prints the Admin Console address, `http://127.0.0.1:4174/admin/`. Create the local administrator there.

## 2. Add a model and a sandbox

1. Under **Models**, choose **Add model provider**. Enter the provider URL, key and at least one model, test the connection, save, and make it the platform default.
2. Under **Runtime → Sandboxes**, fill in your sandbox provider (E2B and AGS take a bare domain, CubeSandbox takes a full URL, Alibaba Cloud Agent Sandbox selects a region), the key and the default template. For Alibaba Cloud Agent Sandbox, create a MicroVM (Gen 2) template (2 vCPU, 4 GB RAM, 15 GB disk, custom image `ghcr.io/hooxing/hoox-office-browser-aliyun:<tag>` with GHCR registry credentials, start command left blank; mirror the image to Alibaba Cloud ACR if pulling from GHCR in Mainland China is slow or times out — exact console field layout is subject to the console UI), then enter the same template ID for both **Template ID** and the optional **Browser template ID** (instance lifetime ≥ 300 s; full guide in Chinese: [`deploy/sandbox/README.md`](../deploy/sandbox/README.md#4-阿里云-agent-sandbox-极速版providersaliyun)). Save, choose **Verify connection** (this creates and releases a real sandbox), then **Apply distribution**.

Runs stay queued until both are in place. Open `http://127.0.0.1:4173/app` to chat with the built-in assistant. It replies in Chinese unless you ask for another language.

## 3. Create and publish your agent

1. Under **Agents**, choose **Import YAML** and select [`examples/agents/general-work-assistant.en.yaml`](../examples/agents/general-work-assistant.en.yaml), or choose **New agent** and write your own instructions.
2. Open the agent. Check the draft under **Configuration**, and try it under **Verify**.
3. Under **Publish & deliver**, publish the version, then choose **Set as user app agent** and confirm.

Reload `http://127.0.0.1:4173/app`: you are now talking to your agent.

To remove the containers and data created by this run, use `corepack pnpm quickstart:clean`. It asks you to type `yes`, and the deletion is permanent.

## Next

- [Improve the agent with the `hoox` CLI](reference/cli.en.md)
- [Call it through the Public API](reference/public-api-integration.en.md)
