import { observationKeys } from "./load-driver.mjs";

export const capacityIntervalMs = 100;
const externalPhases = new Set(["sandbox_create", "sandbox_connect", "tool_execute"]);
const timestamp = (value) => (typeof value === "number" ? value : Date.parse(value));
const difference = (end, start) => {
  const duration = timestamp(end) - timestamp(start);
  return Number.isFinite(duration) ? duration : null;
};

export async function attachTimings(samples, database, observations) {
  let failedDatabaseReads = 0;
  for (let offset = 0; offset < samples.length; offset += 250) {
    const batch = samples.slice(offset, offset + 250);
    const rows = await database
      .runFacts(
        batch.flatMap((sample) => {
          const { runId, firstEvent, firstText } = sample[observationKeys];
          if (!runId) return [];
          return [
            {
              runId,
              firstEventAttempt: firstEvent?.[0],
              firstEventSequence: firstEvent?.[1],
              firstTextAttempt: firstText?.[0],
              firstTextSequence: firstText?.[1],
            },
          ];
        }),
      )
      .catch(() => {
        failedDatabaseReads++;
        return [];
      });
    const byId = new Map(rows.map((row) => [row.runId, row]));
    for (const sample of batch) {
      const { runId, firstEvent, firstText } = sample[observationKeys];
      const row = byId.get(runId);
      const events = observations.get(runId) ?? [];
      observations.delete(runId);
      const retries = row?.attempts
        ?.slice(1)
        .map((attempt, index) => difference(attempt.claimedAt, row.attempts[index].finishedAt));
      const latestReadyToFirstClaim = difference(
        row?.attempts?.[0]?.claimedAt,
        row?.dispatchLatestReadyAt,
      );
      const firstClaimUsedLatestDispatch =
        latestReadyToFirstClaim !== null && latestReadyToFirstClaim >= 0;
      sample.databaseTimingsMs = {
        threadQueue: difference(row?.activatedAt, row?.queuedAt),
        dispatchToFirstClaim: difference(row?.attempts?.[0]?.claimedAt, row?.dispatchReadyAt),
        latestReadyToFirstClaim: firstClaimUsedLatestDispatch ? latestReadyToFirstClaim : null,
        firstReadyToLatestReady:
          firstClaimUsedLatestDispatch && row.dispatchAttempts > 1
            ? difference(row.dispatchLatestReadyAt, row.dispatchReadyAt)
            : null,
        firstClaimToFirstEventCommit: difference(
          row?.firstEventCommittedAt,
          row?.attempts?.[0]?.claimedAt,
        ),
        firstPersistedEventToClient: difference(firstEvent?.[2], row?.firstEventCommittedAt),
        firstPersistedTextToClient: difference(firstText?.[2], row?.firstTextCommittedAt),
        runCreatedToTerminal: difference(sample.terminalAt, row?.createdAt),
        betweenAttempts: retries ?? [],
      };
      sample.dispatchAttempts = row?.dispatchAttempts ?? null;
      sample.claimFailures = events
        .filter(({ kind }) => kind === "claim_failure")
        .map(({ reason }) => reason);
      const models = events
        .filter((event) => event.kind === "model")
        .sort((a, b) => a.startMs - b.startMs);
      const stages = events.filter((event) => event.kind === "stage");
      const firstModelText = models.find(
        (event) => event.attemptId === firstText?.[0] && Number.isFinite(event.firstTextMs),
      );
      const start = Date.parse(sample.startedAt);
      const observed = new Set(stages.map((stage) => stage.attemptId));
      const covered = row?.attempts?.every((attempt) => observed.has(attempt.id)) === true;
      const terminalMs = sample.timingsMs.terminalMs;
      const textMs = sample.timingsMs.firstTextDeltaMs;
      const untilText =
        firstModelText && textMs !== null
          ? [
              ...models.filter((model) => model.startMs < firstModelText.startMs),
              { ...firstModelText, durationMs: firstModelText.firstTextMs },
            ]
          : null;
      sample.systemTimingsMs = {
        toFirstText:
          covered && untilText ? textMs - intervalUnionMs(untilText, start, start + textMs) : null,
        toTerminal:
          covered && terminalMs !== null
            ? terminalMs - intervalUnionMs(models, start, start + terminalMs)
            : null,
        toTerminalExcludingToolAndSandbox:
          covered && terminalMs !== null
            ? terminalMs -
              intervalUnionMs(
                [...models, ...stages.filter((stage) => externalPhases.has(stage.phase))],
                start,
                start + terminalMs,
              )
            : null,
      };
      sample.modelCalls = models.map(
        ({ startMs, durationMs, firstTextMs, outcome, saturation }) => ({
          offsetMs: difference(startMs, start),
          durationMs,
          firstTextMs: firstTextMs ?? null,
          outcome,
          saturation: saturation ?? null,
        }),
      );
      sample.stages = stages.map(
        ({ group, phase, startMs, durationMs, outcome, sandboxSource }) => ({
          group,
          phase,
          offsetMs: difference(startMs, start),
          durationMs,
          outcome: outcome ?? null,
          sandboxSource: sandboxSource ?? null,
        }),
      );
      sample.sandboxTerminalErrors = events.filter(({ kind }) => kind === "sandbox_error").length;
      sample.sandboxToolErrors = events.filter(({ kind }) => kind === "sandbox_tool_error").length;
      sample.sandboxErrors = sample.sandboxTerminalErrors + sample.sandboxToolErrors;
    }
  }
  return failedDatabaseReads;
}

export function intervalUnionMs(intervals, start, end) {
  const clipped = intervals
    .map(({ startMs, durationMs }) => [
      Math.max(start, startMs),
      Math.min(end, startMs + durationMs),
    ])
    .filter(([left, right]) => right > left)
    .sort(([left], [right]) => left - right);
  let total = 0;
  let cursor = start;
  for (const [left, right] of clipped) {
    total += Math.max(0, right - Math.max(left, cursor));
    cursor = Math.max(cursor, right);
  }
  return total;
}

export function createPhaseObserver(stack, resourceIntervalMs) {
  return async (streams, run) => {
    const samples = [];
    const observations = new Map();
    const pools = new Map();
    const pgQueries = new Map();
    const heartbeats = [];
    const sseAuth = [];
    const modelBefore = { ...stack.modelStats };
    let peakSlots = stack.slots?.used ?? null;
    let samplingFailures = 0;
    const resources = [];
    let resourceFailures = 0;
    let nextResourceAt = 0;
    const startedAt = Date.now();
    let finishedAt = Infinity;
    function observe(event) {
      if (event.kind === "slots") {
        if (event.atMs >= startedAt && event.atMs <= finishedAt)
          peakSlots = Math.max(peakSlots ?? 0, event.used);
      } else if (event.kind === "heartbeat") {
        if (event.atMs >= startedAt && event.atMs <= finishedAt) heartbeats.push(event);
      } else if (event.kind === "sse_auth") {
        if (event.atMs >= startedAt && event.atMs <= finishedAt) sseAuth.push(event);
      } else if (event.kind === "pg_query") {
        if (event.atMs < startedAt || event.atMs > finishedAt) return;
        const poolName = event.name ?? "unknown";
        if (!pgQueries.has(poolName)) pgQueries.set(poolName, new Map());
        const byCategory = pgQueries.get(poolName);
        const category = event.category ?? "other";
        if (!byCategory.has(category)) byCategory.set(category, { durationMs: [], failed: 0 });
        const bucket = byCategory.get(category);
        bucket.durationMs.push(event.durationMs);
        if (event.outcome === "failed") bucket.failed++;
      } else if (event.kind === "pool") {
        if (event.atMs < startedAt || event.atMs > finishedAt) return;
        if (!pools.has(event.name))
          pools.set(event.name, {
            durationMs: [],
            queuedDurationMs: [],
            peakWaiters: 0,
            failed: 0,
          });
        const pool = pools.get(event.name);
        if (event.waiters !== undefined)
          pool.peakWaiters = Math.max(pool.peakWaiters, event.waiters);
        else {
          pool.durationMs.push(event.durationMs);
          if (event.queued) pool.queuedDurationMs.push(event.durationMs);
          if (event.outcome === "failed") pool.failed++;
        }
      } else if (event.runId) {
        if (!observations.has(event.runId)) observations.set(event.runId, []);
        observations.get(event.runId).push(event);
      }
    }
    async function snapshot() {
      try {
        const system = {
          sseConnections: streams.active,
          workerSlotsUsed: stack.slots?.used ?? null,
          workerSlotLimit: stack.slots?.limit ?? null,
        };
        samples.push({ ...(await stack.database.snapshot()), ...system });
      } catch {
        samplingFailures++;
      }
      if (resourceIntervalMs && Date.now() >= nextResourceAt) {
        nextResourceAt = Date.now() + resourceIntervalMs;
        try {
          resources.push(await stack.resourceSnapshot());
        } catch {
          resourceFailures++;
        }
      }
    }
    stack.observers.add(observe);
    await snapshot();
    let pending;
    const timer = setInterval(() => {
      pending ??= snapshot().finally(() => {
        pending = undefined;
      });
    }, capacityIntervalMs);
    try {
      const phase = await run();
      finishedAt = Date.now();
      clearInterval(timer);
      const mock429 =
        modelBefore.timedWrites === undefined
          ? null
          : stack.modelStats.rateLimited - modelBefore.rateLimited;
      const [, unflushedProcesses] = await Promise.all([pending, stack.flushObservations()]);
      await snapshot();
      const failedDatabaseReads = await attachTimings(phase.samples, stack.database, observations);
      return {
        ...phase,
        ...(resourceIntervalMs ? { resources, resourceFailures } : {}),
        capacity: {
          samples,
          pools: Object.fromEntries(pools),
          peakSlots,
          samplingFailures,
          unflushedProcesses,
          failedDatabaseReads,
          heartbeats,
          sseAuth,
          pgQueries: Object.fromEntries(
            [...pgQueries].map(([poolName, byCategory]) => [
              poolName,
              Object.fromEntries(byCategory),
            ]),
          ),
        },
        mock429,
      };
    } finally {
      clearInterval(timer);
      stack.observers.delete(observe);
    }
  };
}
