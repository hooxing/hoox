import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { HooxClient, HooxError } from "@hooxing/sdk";
import { HooxAdminClient } from "@hooxing/sdk/admin";
import { verifyWebhookSignature } from "@hooxing/sdk/verify";

const baseUrl = process.env.HOOX_API_ORIGIN;
new HooxAdminClient({ baseUrl, token: "unused-placeholder" });
const client = new HooxClient({ baseUrl });
await assert.rejects(client.listAgents(), (error) => {
  assert.ok(error instanceof HooxError);
  assert.equal(error.status, 401);
  assert.equal(error.code, "UNAUTHORIZED");
  assert.equal(error.requestId, "req-fixture");
  return true;
});

const body = Buffer.from('{"type":"run.completed"}');
const secret = "fixture-signing-key";
const timestamp = "1798300800000";
const eventId = "event-fixture";
const digest = createHash("sha256").update(body).digest("hex");
const mac = createHmac("sha256", secret)
  .update(`hoox-webhook-v1\n${timestamp}\n${eventId}\n${digest}`)
  .digest("hex");
const valid = { body, secret, timestamp, eventId, signature: `v1=${mac}` };
assert.equal(verifyWebhookSignature(valid), true);
assert.equal(verifyWebhookSignature({ ...valid, body: Buffer.from("{}") }), false);
