import { randomUUID } from "node:crypto";
import { HooxClient } from "@hooxing/sdk";

const { HOOX_API_ORIGIN, HOOX_API_KEY, HOOX_AGENT_ID } = process.env;
if (!HOOX_API_ORIGIN || !HOOX_API_KEY || !HOOX_AGENT_ID) {
  throw new Error("Set HOOX_API_ORIGIN, HOOX_API_KEY and HOOX_AGENT_ID on the server");
}

const client = new HooxClient({
  baseUrl: HOOX_API_ORIGIN,
  apiKey: HOOX_API_KEY,
  endUser: "example:quickstart",
});
const thread = await client.createThread(
  { agentDefinitionId: HOOX_AGENT_ID, title: "SDK quickstart" },
  { idempotencyKey: randomUUID() },
);
const run = await client.createRun(
  thread.id,
  { input: "Reply with a short hello." },
  { idempotencyKey: randomUUID() },
);
for await (const frame of client.streamRunEvents(thread.id, run.id, {
  signal: AbortSignal.timeout(60_000),
})) {
  if (frame.event !== "run-events") continue;
  for (const event of frame.data.page.items) {
    if (event.type === "message.delta" && typeof event.payload.delta === "string") {
      process.stdout.write(event.payload.delta);
    }
  }
}
const completed = await client.getRun(thread.id, run.id);
console.log(`\n${completed.status}`);
if (completed.status !== "succeeded") process.exitCode = 1;
