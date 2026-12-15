import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createPostgresPool } from "@hoox/persistence/postgres";
import {
  bootstrapDatabase,
  createDatabaseObserver,
  integrationIdentity,
  readRunAttempts,
} from "./database.mjs";
import { modelId, startMockOpenAi } from "./mock-openai.mjs";
import { startRealOpenAi } from "./real-model.mjs";
import { startSandboxStandIn } from "./sandbox-standin.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));
const localEnvironment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
};
const secret = () => randomBytes(32).toString("hex");

function command(executable, args, { env = localEnvironment, input, label = executable } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    });
    const output = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.on("error", () => reject(new Error(`${label} 无法启动`)));
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(output).toString("utf8").trim());
      else reject(new Error(`${label} 失败（退出码 ${code}）`));
    });
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

function parsePsCpuMicros(value) {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+(?:\.\d+)?)$/u.exec(value.trim());
  if (!match) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return Math.round((((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1_000_000);
}

async function sampleProcessTreeCpu(rootPid) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0 || process.platform === "win32") return null;
  try {
    const output = await command("ps", ["-A", "-o", "pid=,ppid=,time="], {
      label: "采样进程树 CPU",
    });
    const rows = output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [pid, ppid, time] = line.split(/\s+/u);
        return { pid: Number(pid), ppid: Number(ppid), cpuMicros: parsePsCpuMicros(time ?? "") };
      })
      .filter((row) => Number.isSafeInteger(row.pid) && Number.isSafeInteger(row.ppid));
    const included = new Set([rootPid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const row of rows) {
        if (!included.has(row.pid) && included.has(row.ppid)) {
          included.add(row.pid);
          grew = true;
        }
      }
    }
    let totalMicros = 0;
    let processes = 0;
    for (const row of rows) {
      if (included.has(row.pid)) {
        totalMicros += row.cpuMicros;
        processes++;
      }
    }
    return processes > 0 ? { totalMicros, processes } : null;
  } catch {
    return null;
  }
}

async function localPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function childProcess(executable, args, env, cleanup, label, ipc = false) {
  const child = spawn(executable, args, {
    env,
    stdio: ["ignore", "ignore", "ignore", ...(ipc ? ["ipc"] : [])],
  });
  const finished = new Promise((resolve) => {
    child.once("error", () => resolve(true));
    child.once("exit", () => resolve(true));
  });
  async function stop(signal = "SIGTERM") {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    child.kill(signal);
    const timeout = setTimeout(() => child.kill("SIGKILL"), 8_000);
    try {
      await finished;
    } finally {
      clearTimeout(timeout);
    }
  }
  cleanup.push(stop);
  return { child, finished, label, stop };
}

async function waitForService({ child, finished, label }) {
  const ready = new Promise((resolve, reject) => {
    child.on("message", (message) => {
      if (message === "ready") resolve();
      else if (message?.error) reject(new Error(`${label} 启动失败（${message.error}）`));
    });
  });
  const timer = new AbortController();
  try {
    await Promise.race([
      ready,
      finished.then(() => {
        throw new Error(`${label} 提前退出`);
      }),
      sleep(60_000, undefined, { signal: timer.signal }).then(() => {
        throw new Error(`${label} 启动超时`);
      }),
    ]);
  } finally {
    timer.abort();
  }
}

async function waitFor(check, process) {
  const ready = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await check()) return;
      if (
        process.child.exitCode !== null ||
        process.child.signalCode !== null ||
        process.child.pid === undefined
      )
        break;
      await sleep(200);
    }
    throw new Error(`${process.label} 就绪检查失败`);
  };
  await ready();
}

async function provisionBucket(mc, policy, credentials) {
  await mc(["mb", "bench/benchmark"]);
  await mc(["admin", "policy", "create", "bench", "benchmark", policy]);
  await mc(["admin", "user", "add", "bench", credentials.user, credentials.password]);
  await mc(["admin", "policy", "attach", "bench", "benchmark", "--user", credentials.user]);
}

async function composeStorage(credentials, cleanup, recovery) {
  const project = `hoox-benchmark-${randomUUID()}`;
  const env = {
    ...localEnvironment,
    ...(recovery ? { BENCHMARK_PG_PORT: String(await localPort()) } : {}),
    POSTGRES_PASSWORD: credentials.pg,
    MINIO_ROOT_USER: credentials.root.user,
    MINIO_ROOT_PASSWORD: credentials.root.password,
    MC_HOST_bench: `http://${credentials.root.user}:${credentials.root.password}@minio:9000`,
  };
  const endpoint = await command(
    "docker",
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    { label: "本机 Docker context" },
  );
  if (!endpoint.startsWith("unix://"))
    throw new Error("基准测试要求通过 Unix socket 使用本机 Docker");
  const docker = (args) =>
    command(
      "docker",
      [
        "--host",
        endpoint,
        "compose",
        "--project-name",
        project,
        "--env-file",
        "/dev/null",
        "--file",
        join(directory, "compose.yaml"),
        "--profile",
        "setup",
        ...args,
      ],
      { env, label: `Docker Compose ${args[0]}` },
    );
  cleanup.push(() => docker(["down", "--volumes"]));
  await docker(["up", "-d", "--wait", "--wait-timeout", "90", "postgres", "minio"]);
  async function port(service, containerPort) {
    const host = await docker(["port", service, String(containerPort)]);
    const mapped = /^127\.0\.0\.1:(\d+)$/u.exec(host)?.[1];
    if (!mapped) throw new Error(`${service} 缺少回环端口`);
    return Number(mapped);
  }
  const [pgPort, minioPort] = await Promise.all([port("postgres", 5432), port("minio", 9000)]);
  await provisionBucket(
    (args) => docker(["run", "--rm", "--no-deps", "mc", ...args]),
    "/benchmark-policy.json",
    credentials.app,
  );
  const images = (await docker(["config", "--images"])).split("\n").sort();
  return {
    pgPort,
    minioPort,
    topology: "compose-storage+host-runtime",
    images,
    minioVersion: images.find((image) => image.startsWith("dappros/minio@")),
    containerLimits: { cpu: null, memoryBytes: null },
    stopPostgres: () => docker(["stop", "--timeout", "2", "postgres"]),
    startPostgres: () => docker(["up", "-d", "--wait", "--wait-timeout", "90", "postgres"]),
  };
}

async function nativeStorage(paths, credentials, cleanup) {
  const root = await mkdtemp(join(tmpdir(), "hoox-benchmark-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const pgDir = join(root, "pg");
  const pg = (name) => resolve(paths.pgBin, name);
  const pgPort = await localPort();
  const postgresArgs = ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "benchmark_admin"];
  const pgEnv = { ...localEnvironment, PGPASSWORD: credentials.pg };
  await command(
    pg("initdb"),
    ["-D", pgDir, "-U", "benchmark_admin", "--auth=scram-sha-256", "--pwfile=/dev/stdin"],
    { input: `${credentials.pg}\n`, label: "隔离 initdb" },
  );
  let postgres;
  async function startPostgres() {
    postgres = childProcess(
      pg("postgres"),
      [
        "-D",
        pgDir,
        "-h",
        "127.0.0.1",
        "-p",
        String(pgPort),
        "-k",
        root,
        "-c",
        "log_min_error_statement=panic",
        "-c",
        "track_commit_timestamp=on",
      ],
      localEnvironment,
      cleanup,
      "PostgreSQL",
    );
    await waitFor(
      () =>
        command(pg("pg_isready"), [...postgresArgs, "-d", "postgres"], { env: pgEnv }).then(
          () => true,
          () => false,
        ),
      postgres,
    );
  }
  await startPostgres();
  await command(pg("createdb"), [...postgresArgs, "benchmark"], { env: pgEnv });

  const minioPort = await localPort();
  const consolePort = await localPort();
  const store = join(root, "s3");
  await mkdir(store);
  const minio = childProcess(
    resolve(paths.minio),
    [
      "server",
      store,
      "--address",
      `127.0.0.1:${minioPort}`,
      "--console-address",
      `127.0.0.1:${consolePort}`,
    ],
    {
      ...localEnvironment,
      MINIO_ROOT_USER: credentials.root.user,
      MINIO_ROOT_PASSWORD: credentials.root.password,
    },
    cleanup,
    "MinIO",
  );
  const origin = `http://127.0.0.1:${minioPort}`;
  await waitFor(
    () =>
      fetch(`${origin}/minio/health/ready`, {
        signal: AbortSignal.timeout(1_000),
        redirect: "error",
      }).then(
        (response) => response.ok,
        () => false,
      ),
    minio,
  );
  const mc = (args) =>
    command(resolve(paths.mc), ["--config-dir", join(root, "mc"), ...args], {
      env: {
        ...localEnvironment,
        MC_HOST_bench: `http://${credentials.root.user}:${credentials.root.password}@127.0.0.1:${minioPort}`,
      },
      label: `MinIO Client ${args.slice(0, 3).join(" ")}`,
    });
  await provisionBucket(mc, join(directory, "minio-policy.json"), credentials.app);
  const minioVersion = (await command(resolve(paths.minio), ["--version"])).split("\n")[0];
  return {
    pgPort,
    minioPort,
    topology: "native-loopback",
    images: [],
    minioVersion,
    containerLimits: null,
    startPostgres,
    stopPostgres: () => postgres.stop("SIGINT"),
    postgresCpu: () => sampleProcessTreeCpu(postgres?.child?.pid),
  };
}

function ciStorage() {
  const { DATABASE_BOOTSTRAP_URL, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_BUCKET } =
    process.env;
  const postgres = URL.parse(DATABASE_BOOTSTRAP_URL ?? "");
  if (
    postgres?.protocol !== "postgresql:" ||
    postgres.hostname !== "127.0.0.1" ||
    postgres.pathname !== "/benchmark" ||
    postgres.search ||
    postgres.hash ||
    !postgres.username ||
    !postgres.password ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(S3_ENDPOINT ?? "") ||
    !S3_ACCESS_KEY_ID ||
    !S3_SECRET_ACCESS_KEY ||
    !S3_BUCKET
  ) {
    throw new Error("CI 冒烟需要回环 benchmark 数据库和回环对象存储");
  }
  return {
    connectionString: postgres.href,
    s3Origin: S3_ENDPOINT,
    s3Credentials: { user: S3_ACCESS_KEY_ID, password: S3_SECRET_ACCESS_KEY },
    bucket: S3_BUCKET,
    minioVersion: null,
    images: [],
    topology: "ci-postgres+seaweedfs+host-runtime",
    containerLimits: null,
  };
}

export async function withStack(options, use) {
  const cleanup = [];
  const credentials = {
    pg: secret(),
    root: { user: `bench-${secret().slice(0, 12)}`, password: secret() },
    app: { user: `bench-${secret().slice(0, 12)}`, password: secret() },
  };
  let failure;
  try {
    const storage =
      options.suite === "ci-smoke"
        ? ciStorage()
        : options.native
          ? await nativeStorage(options.native, credentials, cleanup)
          : await composeStorage(credentials, cleanup, options.suite === "recovery");
    const connectionString =
      storage.connectionString ??
      `postgresql://benchmark_admin:${credentials.pg}@127.0.0.1:${storage.pgPort}/benchmark`;
    const { environment, apiKey, pgVersion, migrationVersion, postgresCommitTimestamps } =
      await bootstrapDatabase(connectionString, secret);
    const database = createDatabaseObserver(connectionString);
    cleanup.push(() => database.close());
    const localModelKey = secret();
    const model = options.realModel
      ? await startRealOpenAi(options.realModel, localModelKey)
      : await startMockOpenAi(options.model);
    cleanup.push(() => model.close());
    const sandboxKey = secret();
    const sandbox = await startSandboxStandIn(sandboxKey);
    cleanup.push(() => sandbox.close());
    const apiPort = await localPort();
    const origin = `http://127.0.0.1:${apiPort}`;
    const s3Origin = storage.s3Origin ?? `http://127.0.0.1:${storage.minioPort}`;
    const s3Credentials = storage.s3Credentials ?? credentials.app;
    const shared = {
      PATH: localEnvironment.PATH,
      TMPDIR: localEnvironment.TMPDIR,
      NODE_ENV: "development",
      RUNTIME_ENV: "development",
      DATABASE_URL: environment.DATABASE_URL,
      DATABASE_RUNTIME_ROLE: environment.DATABASE_RUNTIME_ROLE,
      DATABASE_SCHEMA: environment.DATABASE_SCHEMA,
      S3_ENDPOINT: s3Origin,
      S3_PUBLIC_ENDPOINT: s3Origin,
      S3_ACCESS_KEY_ID: s3Credentials.user,
      S3_SECRET_ACCESS_KEY: s3Credentials.password,
      S3_BUCKET: storage.bucket ?? "benchmark",
      S3_REGION: "us-east-1",
      S3_FORCE_PATH_STYLE: "true",
      PROCESS_SHUTDOWN_TIMEOUT_MS: "5000",
      HISTORY_FILESYSTEM_ENABLED: "false",
      HISTORY_TITLE_GENERATION_ENABLED: "false",
      MODEL_CREDENTIAL_ENCRYPTION_KEY: secret(),
    };
    const cube = {
      SANDBOX_DEFAULT_PROVIDER: "cube",
      SANDBOX_ENABLED_PROVIDERS: "cube",
      CUBESANDBOX_API_URL: sandbox.origin,
      CUBESANDBOX_TEMPLATE_ID: "benchmark-fixed",
      CUBESANDBOX_API_KEY: sandboxKey,
      CUBESANDBOX_PROXY_NODE_IP: "127.0.0.1",
      CUBESANDBOX_PROXY_PORT: String(sandbox.port),
      CUBESANDBOX_PROXY_SCHEME: "http",
      CUBESANDBOX_SESSION_TTL_SECONDS: "86400",
    };
    const service = (name, env) =>
      childProcess(
        process.execPath,
        [join(directory, "service.mjs"), env.AGENT_WORKER_ID ? "worker" : name],
        { ...shared, ...env },
        cleanup,
        name,
        true,
      );
    const configs = {
      api: {
        API_LISTEN_HOST: "127.0.0.1",
        API_LISTEN_PORT: String(apiPort),
        BETTER_AUTH_SECRET: secret(),
        THREAD_CURSOR_ACTIVE_KID: "benchmark",
        THREAD_CURSOR_SIGNING_KEYS: `benchmark:${secret()}`,
        RESOURCE_FILESYSTEM_SIGNING_KEY: secret(),
        DEV_AUTH_ENABLED: "false",
        DATABASE_TEAM_COORDINATOR_URL: environment.DATABASE_TEAM_COORDINATOR_URL,
        DATABASE_TEAM_COORDINATOR_ROLE: environment.DATABASE_TEAM_COORDINATOR_ROLE,
      },
      worker: {
        ...cube,
        DATABASE_WORKER_COORDINATOR_URL: environment.DATABASE_WORKER_COORDINATOR_URL,
        DATABASE_WORKER_COORDINATOR_ROLE: environment.DATABASE_WORKER_COORDINATOR_ROLE,
        DATABASE_TRAJECTORY_DIRECTORY_URL: environment.DATABASE_TRAJECTORY_DIRECTORY_URL,
        DATABASE_TRAJECTORY_DIRECTORY_ROLE: environment.DATABASE_TRAJECTORY_DIRECTORY_ROLE,
        AGENT_WORKER_ID: "benchmark-worker",
        AGENT_WORKER_TENANT_ID: integrationIdentity.tenantId,
        AGENT_WORKER_POLL_INTERVAL_MS: "100",
        AGENT_WORKER_DISPATCH_LEASE_MS: String(options.leaseMs),
        AGENT_WORKER_RUN_LEASE_MS: String(options.leaseMs),
        AGENT_WORKER_RUN_TIMEOUT_MS: "43200000",
        AGENT_WORKER_MAX_CONCURRENT_RUNS: String(options.workerSlots),
        AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT: "2",
        DEV_AUTH_ENABLED: "false",
        DEV_AUTH_USER_A_TENANT_ID: integrationIdentity.tenantId,
        MODEL_BASE_URL: `${model.origin}/v1`,
        MODEL_API_KEY: localModelKey,
        MODEL_ID: options.realModel?.id ?? modelId,
        MODEL_SUPPORTS_IMAGES: "false",
        MODEL_CONTEXT_WINDOW: "32768",
        MODEL_MAX_OUTPUT_TOKENS: "1024",
        MODEL_WIRE_TRACE_ENABLED: "false",
        MODEL_WIRE_TRACE_RETENTION_DAYS: "7",
        MODEL_WIRE_TRACE_MAX_BYTES: "65536",
        EXTERNAL_TOOL_IDENTITY_ROOT_KEY: secret(),
        OTEL_EXPORT_ENABLED: "false",
        OTEL_EXPORT_CONTENT_ENABLED: "false",
        MEM0_MEMORY_ENABLED: "false",
        THREAD_CONTEXT_COMPACTION_ENABLED: "false",
        THREAD_SANDBOX_SESSION_REUSE_ENABLED: "true",
        THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS: "5000",
        SUBAGENTS_ENABLED: "false",
      },
      scheduler: {
        ...cube,
        DATABASE_TRAJECTORY_DIRECTORY_URL: environment.DATABASE_TRAJECTORY_DIRECTORY_URL,
        DATABASE_TRAJECTORY_DIRECTORY_ROLE: environment.DATABASE_TRAJECTORY_DIRECTORY_ROLE,
        SCHEDULER_WORKER_ID: "benchmark-scheduler",
        CLEANUP_POLL_INTERVAL_MS: "1000",
        CLEANUP_LEASE_MS: "210000",
        THREAD_SANDBOX_RETENTION_SCHEDULER_ENABLED: "true",
      },
    };
    for (let number = 2; number <= (options.workerCount ?? 1); number++) {
      configs[`worker-${number}`] = {
        ...configs.worker,
        AGENT_WORKER_ID: `benchmark-worker-${number}`,
      };
    }
    const services = {};
    const observers = new Set();
    const workerSlots = new Map();
    function totalSlots() {
      if (workerSlots.size === 0) return null;
      return [...workerSlots.values()].reduce(
        (total, { used, limit }) => ({ used: total.used + used, limit: total.limit + limit }),
        { used: 0, limit: 0 },
      );
    }
    async function start(name) {
      const handle = service(name, configs[name]);
      services[name] = handle;
      workerSlots.delete(name);
      handle.child.once("exit", (code, signal) => {
        if (options.diagnoseExits) console.log(`基准子进程 ${name} 退出（${code ?? signal}）`);
      });
      handle.child.on("message", (message) => {
        if (message?.fatalErrorName && options.diagnoseExits)
          console.log(`基准子进程 ${name} 异常分类 ${message.fatalErrorName}`);
        if (Array.isArray(message?.observations)) {
          for (const observation of message.observations) {
            if (observation.kind === "slots") workerSlots.set(name, observation);
            const event =
              observation.kind === "slots" ? { ...observation, ...totalSlots() } : observation;
            for (const observer of observers) observer(event);
          }
        }
      });
      await waitForService(handle);
    }
    await Promise.all(Object.keys(configs).map(start));
    const observer =
      options.suite === "recovery"
        ? createPostgresPool({
            connectionString: environment.DATABASE_URL,
            schema: environment.DATABASE_SCHEMA,
            applicationName: "hoox-bench-recovery",
            maxConnections: 1,
          })
        : null;
    if (observer) cleanup.push(() => observer.end());
    let checkpoint = 0;
    const checkpointServices = async (resources = false) => {
      const request = ++checkpoint;
      return Promise.all(
        Object.entries(services).map(
          ([name, { child, finished }]) =>
            new Promise((resolve) => {
              if (!child.connected) {
                resolve(false);
                return;
              }
              function done(flushed) {
                clearTimeout(timer);
                child.off("message", receive);
                resolve(flushed);
              }
              function receive(message) {
                if (message?.checkpoint === request)
                  done(resources ? [name, message.memory] : true);
              }
              const timer = setTimeout(done, 1_000, false);
              child.on("message", receive);
              child.send({ checkpoint: request, resources }, (error) => {
                if (error) done(false);
              });
              void finished.then(() => done(false));
            }),
        ),
      );
    };
    await use({
      api: { origin, apiKey },
      database,
      async flushObservations() {
        return (await checkpointServices()).filter((flushed) => !flushed).length;
      },
      async resourceSnapshot() {
        const atMs = Date.now();
        const [entries, connections, pgStats, postgresCpu] = await Promise.all([
          checkpointServices(true),
          database.connections(),
          database.pgStats().catch(() => null),
          storage.postgresCpu ? storage.postgresCpu() : Promise.resolve(null),
        ]);
        const { rss, heapUsed } = process.memoryUsage();
        return {
          atMs,
          processes: {
            ...Object.fromEntries(entries.filter(Boolean)),
            driver: {
              rss,
              heapUsed,
              cpuMicros: process.cpuUsage(),
            },
          },
          connections,
          ...(pgStats ? { pgStats } : {}),
          ...(postgresCpu ? { postgresCpu } : {}),
        };
      },
      observers,
      get slots() {
        return totalSlots();
      },
      versions: {
        pg: pgVersion,
        migration: migrationVersion,
        minio: storage.minioVersion,
        images: storage.images,
      },
      topology: storage.topology,
      containerLimits: storage.containerLimits,
      postgresCommitTimestamps,
      modelStats: model.stats,
      sandboxStats: sandbox.stats,
      model,
      sandbox,
      async restart(name, signal) {
        await services[name].stop(signal);
        await start(name);
      },
      stopPostgres: storage.stopPostgres,
      startPostgres: storage.startPostgres,
      readAttempts: (run) => readRunAttempts(observer, run),
      async restartExitedServices() {
        // 模拟进程监督器，只接回因 PG 断连已经退出的进程。
        const exited = Object.entries(services)
          .filter(([, { child }]) => child.exitCode !== null || child.signalCode !== null)
          .map(([name]) => name);
        await Promise.all(exited.map(start));
        return exited;
      },
    });
  } catch (error) {
    failure = error;
  }
  for (const close of cleanup.reverse()) {
    try {
      await close();
    } catch {
      console.error("基准测试资源清理失败");
      failure ??= new Error("基准测试资源清理失败");
    }
  }
  if (failure) throw failure;
}
