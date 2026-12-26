# Connect your own backend to Hoox

English · [中文](public-api-integration.md)

For developers who keep their own login, backend and UI. Send a message and stream the reply, then try the optional file example.

## 1. Install the SDK

In an empty directory, use Node.js LTS. Once the package is published to npm:

```sh
npm init -y
npm install @hooxing/sdk
```

Before publication, [build the tarball](sdk-typescript.md#构建与发布-npm-包) and replace the install command with `npm install /absolute/path/to/hooxing-sdk-0.2.0.tgz`.

## 2. Publish an agent and send a message

1. On a deployment with the API and worker running, configure a model and publish an agent (see [getting started](../getting-started.en.md)). Note its ID, or list agents with `GET /v1/agents`. The first example needs no client tools.
2. In the Admin Console under **API access → API keys**, choose the workspace for this integration and **Create API key** with these permissions: `threads:read`, `threads:create`, `runs:create`, `runs:read` and `end-users:represent`. Keep the plaintext key from the response in your backend's secret store. A key is scoped to a workspace and actions, not to one agent.
3. In your backend, map the signed-in user to a stable ID without personal information (for example `customer:42`) and send it as `Hoox-End-User` on every call. Hoox gives each ID its own personal workspace under the key's workspace. Never let the front end choose who it represents. Integrations that shouldn't share users need keys from different workspaces.

Download [`run.mjs`](../../examples/npm-consumer/run.mjs) into the install directory. `HOOX_API_ORIGIN` is the API root, including any proxy prefix, without `/v1`. A local quick start serves it at `http://127.0.0.1:3001`.

```sh
export HOOX_API_ORIGIN='http://127.0.0.1:3001'
export HOOX_AGENT_ID='REPLACE_WITH_PUBLISHED_AGENT_ID'
# Inject HOOX_API_KEY from your secret manager; don't put a real key in scripts or shell history.
node run.mjs
```

The example uses a fixed demo user. The terminal shows the streamed reply and run status.

## 3. Upload a file and save a deliverable

For this example, configure sandbox and object storage, and use an agent that can read and write files in the sandbox and call `deliver_file`. Download [`main.mjs`](../../examples/api-backend/main.mjs) and [`sales.csv`](../../examples/api-backend/sales.csv) into the install directory. Keep the same environment variables and run `node main.mjs`. Pass another CSV with `node main.mjs ./another.csv`.

The terminal shows the reply, then the local path of each downloaded file. If the run succeeds without a deliverable, check that the agent calls `deliver_file`; mentioning a path in the reply doesn't publish the file. The signed download URL must be reachable from whoever downloads it. If browsers can't reach your object storage, download in your backend, check the user's permission again and pass the bytes on.

## 4. Wire the calls into your product

| Your operation | SDK call | What to keep |
| --- | --- | --- |
| Start a conversation | `createThread({ title, agentDefinitionId }, options)` | The user ↔ `thread.id` binding; reuse the thread for later turns |
| Upload a file | `uploadResource({ name, mediaType, bytes }, options)` | The returned `{resourceId, versionId}`; don't derive it from a path |
| Send a message | `createRun(thread.id, { input, attachments }, options)` | This turn's `run.id`; a message with only attachments sends `input: ""` |
| Receive the reply | `streamRunEvents(thread.id, run.id, options)` | The last `run-events` frame ID; resume from it after a disconnect instead of creating a new run |
| Download deliverables | `listArtifacts(thread.id, run.id)`, then `downloadArtifact(thread.id, run.id, artifact.id)` | The artifact ID, not the signed URL; the URL needs no Hoox auth header |

Each of the three write operations needs a stable `idempotencyKey`. Retry the same operation with the same key and payload, attachment order included; use a new key for a new message. The example starts a new conversation on every run, so a production system should persist its own operation IDs and session state.

Your front end calls only your own authenticated endpoints. You can stream the text deltas on to the browser, or use the [same-origin embed example](../../examples/chat-embed/README.md); keep same-origin and CSRF checks if you use cookies.

Reference (Chinese): [Public API v1](public-api.md) · [TypeScript SDK](sdk-typescript.md) · [OpenAPI](openapi/public-v1.json)
