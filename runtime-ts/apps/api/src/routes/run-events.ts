import { runId, threadId } from "@hoox/domain";
import { headerValues } from "@hoox/process-runtime";
import {
  ErrorEnvelopeSchema,
  type RunEventListQuery,
  RunEventListQuerySchema,
  RunEventPageSuccessEnvelopeSchema,
  type RunEventStreamQuery,
  RunEventStreamQuerySchema,
  type RunPath,
  RunPathSchema,
} from "@hoox/protocol";
import { toRunDto } from "@hoox/protocol-mapper";
import type { FastifyInstance } from "fastify";
import type { ApiDependencies } from "../dependencies.js";
import { success } from "../http.js";
import type {
  AuthenticateRequest,
  AuthenticateRunEventPage,
  TryAuthenticateExistingRunEventEndUser,
} from "../request-auth.js";
import { openRunEventStream } from "../run-event-stream.js";
import { ApiFailure, type ApiService } from "../service.js";

export function registerRunEventRoutes(
  app: FastifyInstance,
  dependencies: Pick<ApiDependencies, "experience">,
  service: ApiService,
  authenticate: AuthenticateRequest,
  authenticateRunEventPage: AuthenticateRunEventPage,
  tryAuthenticateExistingRunEventEndUser?: TryAuthenticateExistingRunEventEndUser,
): void {
  const eventStreams = new Set<AbortController>();
  let eventStreamsClosing = false;
  // 在 Fastify 等待连接关闭前中止 SSE，并阻止仍在鉴权的请求开启新流。
  app.addHook("preClose", async () => {
    eventStreamsClosing = true;
    for (const controller of eventStreams) controller.abort();
  });

  if (dependencies.experience !== undefined) {
    app.get<{ Params: RunPath; Querystring: RunEventStreamQuery }>(
      "/v1/threads/:threadId/runs/:runId/events/stream",
      {
        handlerTimeout: 45_000,
        schema: { params: RunPathSchema, querystring: RunEventStreamQuerySchema },
      },
      async (request, reply) => {
        const experience = dependencies.experience;
        if (experience === undefined) throw new ApiFailure("not_found");
        const cursor = streamCursor(request.query, headerValues(request, "last-event-id"));
        const initialScope =
          experience.readEventStreamPage !== undefined &&
          tryAuthenticateExistingRunEventEndUser !== undefined
            ? ((await tryAuthenticateExistingRunEventEndUser(request)) ??
              (await authenticate(request, "runs:read")).scope)
            : (await authenticate(request, "runs:read")).scope;
        const targetRun = runId(request.params.runId);
        const targetThread = threadId(request.params.threadId);
        if (eventStreamsClosing) throw new ApiFailure("dependency_unavailable");
        const controller = new AbortController();
        const abort = () => controller.abort();
        eventStreams.add(controller);
        reply.raw.once("close", abort);
        try {
          const hasWatch =
            experience.watchEvents !== undefined && experience.hasEventWake !== false;
          let initialRead = true;
          const stream = await openRunEventStream({
            cursor,
            signal: controller.signal,
            watch: (wake) =>
              experience.watchEvents?.({ scope: initialScope, runId: targetRun }, wake) ??
              (() => {}),
            retryMs: hasWatch ? 15_000 : 1_000,
            retryJitterRatio: hasWatch ? 0.2 : 0,
            lifetimeJitterRatio: hasWatch ? 0.15 : 0,
            read: async (after) => {
              if (experience.readEventStreamPage !== undefined) {
                let scope = initialScope;
                if (initialRead) {
                  initialRead = false;
                } else {
                  scope = await authenticateRunEventPage(request);
                }
                if (
                  scope.tenantId !== initialScope.tenantId ||
                  scope.userId !== initialScope.userId
                )
                  throw new ApiFailure("not_found");
                const page = await experience.readEventStreamPage({
                  scope,
                  runId: targetRun,
                  threadId: targetThread,
                  after,
                  limit: 32,
                });
                if (page.outcome === "not_found") throw new ApiFailure("not_found");
                return { run: toRunDto(page.run), page };
              }
              const currentAuth = await authenticate(request, "runs:read");
              const run = await service.getRun(
                currentAuth,
                request.params.threadId,
                request.params.runId,
              );
              const page = await experience.listEvents({
                scope: currentAuth.scope,
                runId: runId(run.id),
                after,
                limit: 32,
              });
              if (page.outcome === "not_found") throw new ApiFailure("not_found");
              return { run, page };
            },
            publicType: publicEventType,
          });
          stream.once("close", () => {
            eventStreams.delete(controller);
            reply.raw.removeListener("close", abort);
          });
          reply.raw.setTimeout(0, abort);
          return reply
            .header("Content-Type", "text/event-stream; charset=utf-8")
            .header("Cache-Control", "no-cache, no-transform")
            .header("X-Accel-Buffering", "no")
            .send(stream);
        } catch (error) {
          eventStreams.delete(controller);
          reply.raw.removeListener("close", abort);
          throw error;
        }
      },
    );
    app.get<{ Params: RunPath; Querystring: RunEventListQuery }>(
      "/v1/threads/:threadId/runs/:runId/events",
      {
        schema: {
          params: RunPathSchema,
          querystring: RunEventListQuerySchema,
          response: {
            200: RunEventPageSuccessEnvelopeSchema,
            400: ErrorEnvelopeSchema,
            401: ErrorEnvelopeSchema,
            403: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) => {
        const auth = await authenticate(request, "runs:read");
        const run = await service.getRun(auth, request.params.threadId, request.params.runId);
        const read = await dependencies.experience?.listEvents({
          scope: auth.scope,
          runId: runId(run.id),
          after: request.query.after ?? -1,
          limit: request.query.limit ?? 100,
        });
        if (read === undefined || read.outcome === "not_found") throw new ApiFailure("not_found");
        return success(request, {
          ...(read.attemptId === undefined ? {} : { attemptId: read.attemptId }),
          hasMore: read.hasMore,
          items: read.events.map((event) => ({
            eventId: `${read.attemptId ?? "pending"}-${event.sequence}`,
            sequence: event.sequence,
            type: publicEventType(event.kind, event.payload),
            kind: event.kind,
            payload: event.payload,
            occurredAt: event.occurredAt,
          })),
        });
      },
    );
  }
}

function streamCursor(
  query: RunEventStreamQuery,
  lastEventIds: readonly string[],
): RunEventStreamQuery {
  if (lastEventIds.length === 0) return query;
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]{2,127})-(start|0|[1-9][0-9]*)$/u.exec(
    lastEventIds.length === 1 ? (lastEventIds[0] ?? "") : "",
  );
  const after = match?.[2] === "start" ? -1 : Number(match?.[2]);
  const attemptId = match?.[1];
  if (!Number.isSafeInteger(after) || attemptId === undefined)
    throw new ApiFailure("bad_request", "Last-Event-ID 请求头无效；应为 attemptId-sequence");
  return { after, attemptId };
}

const publicAgentEventTypes = new Set([
  "agent.started",
  "agent.settled",
  "thinking.started",
  "thinking.delta",
  "thinking.completed",
  "activity.preparing",
  "tool.arguments.preview",
  "milestone.recorded",
  "message.delta",
  "message.completed",
  "tool.started",
  "tool.updated",
  "tool.completed",
  "finalization.started",
  "finalization.cancelled",
  "final_answer.committed",
  "todo.updated",
  "queue.updated",
  "runtime.notice",
  "compaction.forbidden",
  "error",
]);

/** 仅透传已由 RuntimeAgentEvent 协议声明的 agent 子类型，未知 payload 不能伪造公开事件类型。 */
function publicEventType(kind: string, payload: Readonly<Record<string, unknown>>): string {
  if (kind === "run_waiting" && typeof payload.callId === "string") return "requires_action";
  if (kind !== "agent_event") return kind;
  const candidate = payload.type;
  return typeof candidate === "string" && publicAgentEventTypes.has(candidate) ? candidate : kind;
}
