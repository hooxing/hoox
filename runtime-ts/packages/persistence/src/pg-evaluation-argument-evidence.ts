import { assertEvaluationArguments } from "@hoox/admin-control";
import type { PoolClient } from "./postgres.js";

const secretKey =
  /authorization|credential|password|passwd|secret|token|cookie|header|api[_-]?key|private[_-]?key|signature/i;
function restricted(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.entries(value).some(([key, nested]) => secretKey.test(key) || restricted(nested))
  );
}

function decodedJson(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return value.isWellFormed() && !value.includes("\0");
  if (typeof value === "number")
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (typeof value !== "object") return false;
  if (Array.isArray(value))
    return value.length <= 32 && Array.from(value).every((v) => decodedJson(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === null || proto === Object.prototype) &&
    Object.keys(value).length <= 32 &&
    Object.values(value).every((v) => decodedJson(v, depth + 1))
  );
}

export function captureEvaluationArguments(value: unknown) {
  try {
    if (value === null || typeof value !== "object" || Array.isArray(value) || !decodedJson(value))
      throw new TypeError();
    if (Object.keys(value).length)
      assertEvaluationArguments({
        assertions: [
          {
            kind: "tool_called_args",
            toolName: "evidence",
            expectedArgs: value as Record<string, unknown>,
          },
        ],
      });
    const entries = Object.entries(value as Record<string, unknown>);
    const allowed = entries.filter(([key, nested]) => !secretKey.test(key) && !restricted(nested));
    return {
      status: entries.length === allowed.length ? "available" : "partial",
      json: JSON.stringify(Object.fromEntries(allowed)),
    };
  } catch {
    return { status: "limit", json: null };
  }
}

export async function appendEvaluationArguments(
  client: PoolClient,
  input: {
    tenantId: string;
    runId: string;
    attemptId: string;
    callId: string;
    toolName: string;
    value: unknown;
    retentionDays: number;
  },
) {
  const { status, json } = captureEvaluationArguments(input.value);
  await client.query(
    `WITH budget AS (
       SELECT count(*) AS calls,coalesce(sum(argument_bytes),0) AS bytes
       FROM evaluation_tool_argument_evidence WHERE tenant_id=$1 AND attempt_id=$3
     ), candidate AS (
       SELECT e.sequence, (budget.calls>=128 OR budget.bytes+$7>32768 OR $6::jsonb IS NULL) AS limited
       FROM budget JOIN run_events e ON e.tenant_id=$1 AND e.attempt_id=$3
         AND e.kind='agent_event' AND e.payload->>'type'='tool.started'
         AND e.payload->>'callId'=$4 AND e.payload->>'name'=$5
       WHERE budget.calls<=128
     ) INSERT INTO evaluation_tool_argument_evidence
       (tenant_id,run_id,attempt_id,call_id,tool_name,event_sequence,capture_status,arguments,argument_bytes,expires_at)
     SELECT $1,$2,$3,$4,$5,sequence,CASE WHEN limited THEN 'limit' ELSE $8 END,
       CASE WHEN NOT limited THEN $6::jsonb END,CASE WHEN limited THEN 0 ELSE $7 END,
       clock_timestamp()+$9*interval '1 day' FROM candidate ON CONFLICT DO NOTHING`,
    [
      input.tenantId,
      input.runId,
      input.attemptId,
      input.callId,
      input.toolName,
      json,
      Buffer.byteLength(json ?? ""),
      status,
      input.retentionDays,
    ],
  );
}
