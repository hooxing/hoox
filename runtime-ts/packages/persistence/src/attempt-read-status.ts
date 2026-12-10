export function readAttemptStatus(status: string): string {
  return status === "recovery_required" ? "abandoned" : status;
}

export function readAttemptEventPayload<T>(kind: string, payload: T): T {
  if (
    kind !== "attempt_state_changed" ||
    typeof payload !== "object" ||
    payload === null ||
    !("status" in payload) ||
    typeof payload.status !== "string"
  ) {
    return payload;
  }
  const status = readAttemptStatus(payload.status);
  return status === payload.status ? payload : { ...payload, status };
}
