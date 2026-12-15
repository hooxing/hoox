import { createHash } from "node:crypto";
import { data } from "./load-driver.mjs";

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function runEvidence() {
  const ids = new Set();
  const tools = new Map();
  let attempt;
  let text = "";
  let reply = "";
  let unique = true;
  return {
    onEvent(event, attemptId) {
      if (attempt !== attemptId) {
        attempt = attemptId;
        text = "";
        reply = "";
      }
      if (ids.has(event.eventId)) unique = false;
      ids.add(event.eventId);
      if (event.type === "message.delta") text += event.payload.delta;
      if (event.type === "message.completed") {
        if (event.payload.stopReason === "stop") reply = text;
        text = "";
      }
      if (event.type === "tool.completed") tools.set(event.payload.callId, event.payload);
    },
    replyMatches: (expected) => reply.trim() === expected,
    toolSucceeded: (name, callId) =>
      callId === undefined
        ? [...tools.values()].some((tool) => tool.name === name && tool.isError === false)
        : tools.get(callId)?.name === name && tools.get(callId)?.isError === false,
    uniqueEvents: () => unique,
  };
}

export async function verifyArtifact(client, path, user, signal, expected) {
  const { items } = await data(await client(`${path}/artifacts`, user, signal));
  if (items.length !== 1 || items[0].name !== expected.name) return null;
  const response = await client(
    `${path}/artifacts/${encodeURIComponent(items[0].id)}/content`,
    user,
    signal,
  );
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.equals(Buffer.from(expected.text)) ? digest(bytes) : null;
}

export function measuredStep(step) {
  const start = performance.now();
  const startedAt = new Date().toISOString();
  const samples = [];
  return {
    samples,
    schedule: (index) => ({ index, phaseStart: start, offset: null, at: performance.now() }),
    finish() {
      const elapsedMs = performance.now() - start;
      return {
        step,
        warmup: null,
        measure: {
          startedAt,
          windowMs: elapsedMs,
          elapsedMs,
          scheduledCount: step.count,
          samples: samples.sort((left, right) => left.index - right.index),
        },
      };
    },
  };
}
