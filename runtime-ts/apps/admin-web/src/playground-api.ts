import { legacy } from "./i18n/message.js";
import { adminAuthorizationHeader } from "./admin-session.js";
import { AdminApiError, throwIfWriteDiscarded } from "./api.js";

export interface PlaygroundInput {
  readonly definitionId: string;
  readonly revisionId: string;
  readonly message: string;
  readonly mocks?: Readonly<Record<string, unknown>>;
  /** 传入已创建的试跑对话 ID 以续聊；省略则开启新对话。 */
  readonly threadId?: string | undefined;
}

export interface PlaygroundReceipt {
  readonly tenantId: string;
  readonly threadId: string;
  readonly runId: string;
}

function isReceipt(value: unknown): value is PlaygroundReceipt {
  return (
    typeof value === "object" &&
    value !== null &&
    "tenantId" in value &&
    typeof value.tenantId === "string" &&
    value.tenantId !== "" &&
    "threadId" in value &&
    typeof value.threadId === "string" &&
    value.threadId !== "" &&
    "runId" in value &&
    typeof value.runId === "string" &&
    value.runId !== ""
  );
}

export async function startPlaygroundRun(
  { definitionId, revisionId, message, mocks = {}, threadId }: PlaygroundInput,
  idempotencyKey: string,
): Promise<PlaygroundReceipt> {
  const authorization = adminAuthorizationHeader();
  if (!authorization) throw new AdminApiError(legacy("adminSessionExpired"), 401, false);
  let response: Response;
  try {
    response = await fetch("/api/v1/playground/runs", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        definitionId,
        revisionId,
        message,
        mocks,
        ...(threadId ? { threadId } : {}),
      }),
    });
  } catch {
    throw new AdminApiError(legacy("runAcceptanceUnconfirmed"), 0, true);
  }
  if (!response.ok) {
    await throwIfWriteDiscarded(response);
    const reason =
      response.status === 401 || response.status === 403
        ? legacy("noPermissionPlayground")
        : response.status === 404 || response.status === 409
          ? legacy("versionNotRunnable")
          : response.status === 400
            ? legacy("messageRejected")
            : legacy("runAcceptanceUnconfirmed");
    throw new AdminApiError(reason, response.status, response.status >= 500);
  }
  const envelope: unknown = await response.json().catch(() => undefined);
  if (
    typeof envelope !== "object" ||
    envelope === null ||
    !("data" in envelope) ||
    !isReceipt(envelope.data)
  ) {
    throw new AdminApiError(legacy("incompleteRunId"), 502, true);
  }
  return envelope.data;
}
