import { stripVTControlCharacters } from "node:util";
import { type EvaluationRedesignRequest, isLocalGraderVerdict } from "@hoox/protocol";
import { runCliGrader } from "@hoox/tool-router/cli-grader";
import { invalidResponse, record } from "./client.js";
import { CliError } from "./errors.js";
import type { ResilientAdminClient } from "./gateway.js";
import { messages } from "./i18n/index.js";
import { materialReader } from "./local-grader-materials.js";

export type GraderContext = {
  readonly env: NodeJS.ProcessEnv;
  readonly notify: (message: string) => void;
  readonly redact: (value: string) => string;
};

type Launch = EvaluationRedesignRequest<"launchBatches">["body"];
type Verdict = EvaluationRedesignRequest<"submitLocalGraderVerdict">["body"];

function readVerdict(stdout: Buffer): Verdict | undefined {
  try {
    const verdict: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout));
    return isLocalGraderVerdict(verdict)
      ? { ...verdict, reason: verdict.reason.trim() }
      : undefined;
  } catch {
    return undefined;
  }
}

function errorStatus(error: unknown) {
  return error instanceof Error && error.name === "HooxError" && "status" in error
    ? error.status
    : undefined;
}

export async function gradeEvaluationBatch(
  options: {
    readonly agent?: string | undefined;
    readonly revision?: string | undefined;
    readonly batch?: string | undefined;
    readonly script: readonly [string, ...string[]];
  },
  suiteId: string,
  client: ResilientAdminClient,
  { notify, env, redact }: GraderContext,
  operations: {
    start: (body: Launch) => Promise<unknown>;
    wait: (batchId: string) => Promise<{ data: unknown; waitTimedOut?: boolean }>;
  },
) {
  try {
    const path = { suiteId };
    const [command, ...args] = options.script;
    let batchId = options.batch;
    if (batchId === undefined) {
      const definitionId = String(options.agent);
      const revisionId = options.revision ?? (await loadCurrentRevision(client, definitionId));
      const { data: suite } = await client.request("getEvaluationSuite", {
        path,
        signal: AbortSignal.timeout(30_000),
      });
      if (!Number.isSafeInteger(suite.contentVersion)) return invalidResponse();
      const launch = record(
        await operations.start({
          expectedContentVersion: suite.contentVersion,
          targets: [{ definitionId, revisionId }],
          maxConcurrency: 1,
        }),
      );
      if (typeof launch.batchId !== "string") return invalidResponse();
      batchId = launch.batchId;
    }
    notify(messages().graderBatch(suiteId, batchId));
    const settled = await operations.wait(batchId);
    client.deadline = undefined;
    if (settled.waitTimedOut) return { data: settled.data, waitTimedOut: true };

    const readMaterials = materialReader(client, { suiteId, batchId }, notify);
    const items = [];
    let ungraded = 0;
    let keptPrevious = 0;
    let cursor: string | undefined;
    do {
      const { data: matrix } = await client.request("getEvaluationMatrix", {
        path,
        query: { batchIds: batchId, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
        signal: AbortSignal.timeout(30_000),
      });
      for (const row of matrix.rows) {
        const cell = row.cells.find((item) => item.batchId === batchId);
        if (!cell || cell.outcome === "not_in_batch") continue;
        const previous = {
          caseId: row.caseId,
          name: row.name,
          outcome: cell.outcome,
          ...(cell.score === undefined ? {} : { score: cell.score }),
        };
        if (cell.outcome === "cancelled") {
          items.push(previous);
          continue;
        }
        const casePath = { suiteId, batchId, caseId: row.caseId };
        const evidence = await client
          .request("getEvaluationLocalGraderEvidence", {
            path: casePath,
            signal: AbortSignal.timeout(30_000),
          })
          .catch((error: unknown) => {
            const status = errorStatus(error);
            if (status === 403 && error instanceof Error) {
              return {
                status,
                code: "code" in error && typeof error.code === "string" ? error.code : "HTTP_403",
                ...("serverMessage" in error && typeof error.serverMessage === "string"
                  ? { message: error.serverMessage }
                  : {}),
              };
            }
            if (status === 404 || status === 409) return status;
            throw error;
          });
        if (evidence === 404) {
          items.push(previous);
          continue;
        }
        if (evidence === 409 || "status" in evidence) {
          const notice = messages().graderNoEvidence(row.name);
          notify(
            evidence === 409
              ? notice
              : `${notice} · HTTP ${evidence.status} ${evidence.code}${evidence.message ? ` · ${evidence.message}` : ""}`,
          );
          ungraded += 1;
          if (cell.outcome === "passed" || cell.outcome === "failed") keptPrevious += 1;
          items.push({
            ...previous,
            scriptOutcome: "unknown",
            ...(evidence === 409 ? {} : { evidenceError: evidence }),
          });
          continue;
        }
        const materials = await readMaterials(casePath, row.name, evidence.data.turns.length);
        const run = await runCliGrader(
          command,
          args,
          JSON.stringify({ ...evidence.data, ...materials.data }),
          env,
        ).finally(materials.release);
        const verdict = run.status === "ok" ? readVerdict(run.stdout) : undefined;
        if (!verdict) {
          const failure = run.status === "ok" ? "format" : run.status;
          notify(messages().graderFailed(row.name, failure, run.code));
          if (run.stderr)
            notify(
              stripVTControlCharacters(run.stderr)
                // biome-ignore lint/suspicious/noControlCharactersInRegex: 保留换行和制表符，移除其他终端控制字符。
                .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "")
                .trimEnd(),
            );
          ungraded += 1;
          if (cell.outcome === "passed" || cell.outcome === "failed") keptPrevious += 1;
          items.push({ ...previous, scriptOutcome: "unknown", scriptError: failure });
          continue;
        }
        const safeVerdict = { ...verdict, reason: redact(verdict.reason) };
        const { data } = await client.request("submitEvaluationLocalGraderVerdict", {
          path: casePath,
          body: safeVerdict,
          signal: AbortSignal.timeout(30_000),
        });
        items.push({ caseId: row.caseId, name: row.name, ...data, scriptVerdict: safeVerdict });
      }
      cursor = matrix.nextCursor;
    } while (cursor);
    if (ungraded > 0) notify(messages().graderIncomplete(ungraded, keptPrevious));
    return {
      data: { suiteId, batchId, items },
      ...(ungraded > 0 ? { graderFailed: true as const } : {}),
    };
  } catch (error) {
    const status = errorStatus(error);
    if (typeof status !== "number" || !(error instanceof Error)) throw error;
    throw new CliError(
      status === 401 || status === 403 ? "authentication" : status < 500 ? "validation" : "service",
      "code" in error && typeof error.code === "string" ? error.code : `HTTP_${status}`,
      error.message,
    );
  }
}

async function loadCurrentRevision(client: ResilientAdminClient, definitionId: string) {
  const { data } = await client.request("listAgentRevisions", {
    path: { definitionId },
    signal: AbortSignal.timeout(30_000),
  });
  const { currentRevisionId, status } = data.definition;
  if (status !== "published" || !currentRevisionId)
    throw new CliError("validation", "NO_PUBLISHED_REVISION", messages().graderNoRevision);
  return currentRevisionId;
}
