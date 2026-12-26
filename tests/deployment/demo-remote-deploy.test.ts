import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const temporaryRoots: string[] = [];
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const deployScript = fileURLToPath(new URL("../../deploy/demo/remote-deploy.sh", import.meta.url));
const mockScript = fileURLToPath(new URL("./fixtures/demo-deploy-mocks.sh", import.meta.url));

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const webhookKey = "webhook-root-placeholder-at-least-32-bytes";
const publicOrigins = [
  "hooxing.cv",
  "www.hooxing.cv",
  "hoox.hooxing.cv",
  "app.hooxing.cv",
  "admin.hooxing.cv",
  "hoox.aisay.cc",
].map((host) => `https://${host}`);
const demoPublicOrigin = "DEMO_PUBLIC_ORIGIN=https://app.hooxing.cv\n";
const externalS3Endpoint = "https://s3.example.invalid";
const externalS3PublicEndpoint = "https://downloads.example.invalid";
const s3Configuration = [
  `S3_ENDPOINT=${externalS3Endpoint}`,
  "S3_BUCKET=demo-fixture-bucket",
  "S3_REGION=us-east-1",
  "S3_ACCESS_KEY_ID=s3-access-placeholder",
  "S3_SECRET_ACCESS_KEY=s3-secret-placeholder",
  "S3_FORCE_PATH_STYLE=false",
  "",
].join("\n");
const workerS3Env = `S3_ENDPOINT=${externalS3Endpoint}\n`;
const applicationServices = ["api", "web", "admin-control", "admin-web", "scheduler", "worker"];
const baseServices = ["postgres", ...applicationServices];

function composeFixture(services: readonly string[]): string {
  return [`services:`, ...services.map((service) => `  ${service}: {}`), ""].join("\n");
}
const webhookFiles = {
  infra:
    "DATABASE_WEBHOOK_DISPATCHER_ROLE=hoox_demo_webhook_dispatcher\nDATABASE_WEBHOOK_DISPATCHER_PASSWORD=placeholder-password\nDATABASE_TRAJECTORY_DIRECTORY_ROLE=trajectory_directory\nDATABASE_TRAJECTORY_DIRECTORY_PASSWORD=directory-placeholder\n",
  migration:
    "DATABASE_WEBHOOK_DISPATCHER_ROLE=hoox_demo_webhook_dispatcher\nDATABASE_TRAJECTORY_DIRECTORY_ROLE=trajectory_directory\n",
  api: [
    demoPublicOrigin.trimEnd(),
    `S3_ENDPOINT=${externalS3Endpoint}`,
    `S3_PUBLIC_ENDPOINT=${externalS3PublicEndpoint}`,
    "S3_FORCE_PATH_STYLE=false",
    `BETTER_AUTH_TRUSTED_ORIGINS=${publicOrigins.join(",")}`,
    `WEBHOOK_SECRET_ENCRYPTION_KEY=${webhookKey}`,
    "",
  ].join("\n"),
  scheduler:
    s3Configuration +
    [
      `WEBHOOK_SECRET_ENCRYPTION_KEY=${webhookKey}`,
      "DATABASE_WEBHOOK_DISPATCHER_ROLE=hoox_demo_webhook_dispatcher",
      "WEBHOOK_DISPATCHER_DATABASE_URL=postgresql://hoox_demo_webhook_dispatcher:placeholder-password@127.0.0.1:15432/test_db",
      "DATABASE_TRAJECTORY_DIRECTORY_ROLE=trajectory_directory",
      "DATABASE_TRAJECTORY_DIRECTORY_URL=postgresql://trajectory_directory:directory-placeholder@127.0.0.1:15432/test_db",
      "",
    ].join("\n"),
};

function setupDeployRoot(
  directories: readonly string[],
  rootPrefix = "hoox-demo-deploy-test-",
): string {
  const root = mkdtempSync(join(tmpdir(), rootPrefix));
  temporaryRoots.push(root);
  for (const directory of directories) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  const schedulerPackage = join(root, "runtime-ts/apps/scheduler");
  mkdirSync(join(schedulerPackage, "node_modules/pg"), { recursive: true });
  writeFileSync(join(schedulerPackage, "package.json"), "{}");
  writeFileSync(
    join(schedulerPackage, "node_modules/pg/index.js"),
    `const { appendFileSync } = require("node:fs");
exports.Client = class {
  constructor(options) {
    this.options = options;
  }
  async connect() {
    appendFileSync(process.env.MOCK_LOG, "dispatcher connect\\n");
    if (![process.env.WEBHOOK_DISPATCHER_DATABASE_URL,process.env.DATABASE_TRAJECTORY_DIRECTORY_URL].includes(this.options.connectionString) ||
        !this.options.connectionString || !this.options.connectionTimeoutMillis) {
      throw new Error("探针必须使用 Scheduler DSN 和有限连接超时");
    }
    if (process.env.MOCK_MODE === "dispatcher-auth-failure" || (process.env.MOCK_MODE === "directory-auth-failure" && this.options.connectionString === process.env.DATABASE_TRAJECTORY_DIRECTORY_URL)) {
      throw new Error(this.options.connectionString);
    }
  }
  async query(sql) {
    appendFileSync(process.env.MOCK_LOG, "dispatcher query " + sql + "\\n");
    if (sql !== "SELECT 1" || !this.options.query_timeout ||
        process.env.MOCK_MODE === "dispatcher-query-failure") {
      throw new Error(this.options.connectionString);
    }
  }
  async end() {
    appendFileSync(process.env.MOCK_LOG, "dispatcher end\\n");
  }
};\n`,
  );
  return root;
}

function baseSharedEnvFiles(): Record<string, string> {
  return {
    "infra.env": `POSTGRES_USER=test_user\nPOSTGRES_DB=test_db\nDATABASE_SCHEMA=test_schema\n${webhookFiles.infra}`,
    "migration.env": webhookFiles.migration,
    "api.env": webhookFiles.api,
    "admin-control.env": `${s3Configuration}SKILL_PUBLISHER_S3_ENDPOINT=${externalS3Endpoint}\n${demoPublicOrigin}DEV_ADMIN_CONTROL_TOKEN=test-placeholder-token-with-at-least-32-characters\n`,
    "scheduler.env": webhookFiles.scheduler,
    "worker.env": workerS3Env,
    "demo-account.env": "DEMO_ACCOUNT_EMAIL=demo@example.invalid\n",
  };
}

function writeReleaseFiles(releaseDir: string): void {
  mkdirSync(releaseDir, { recursive: true });
  writeFileSync(join(releaseDir, "docker-compose.yml"), composeFixture(baseServices));
  for (const file of ["postgres-init.sh", "nginx.conf.template", "nginx-https.conf.template"]) {
    writeFileSync(
      join(releaseDir, file),
      readFileSync(new URL(`../../deploy/demo/${file}`, import.meta.url)),
    );
  }
}

function deploy(
  mode: string,
  prepare?: (root: string) => void,
  overrides: Readonly<Record<string, string>> = {},
  environment: Readonly<Record<string, string>> = {},
) {
  const root = setupDeployRoot(["releases/candidate", "releases/previous", "shared", "tmp"]);
  writeReleaseFiles(join(root, "releases/candidate"));
  writeReleaseFiles(join(root, "releases/previous"));
  symlinkSync(
    join(root, "releases/previous"),
    join(root, "current"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const files: Record<string, string> = {
    ...baseSharedEnvFiles(),
    "compose.env": "HOOX_DEMO_IMAGE=test/previous@sha256:previous\n",
    "accepted-release.env": [
      "HOOX_DEMO_IMAGE=test/previous@sha256:previous",
      `HOOX_DEMO_RELEASE_DIR=${realpathSync(join(root, "releases/previous"))}`,
      "HOOX_DEMO_RELEASE_ID=previous",
      "DEMO_TENANT_ID=tenant_previous",
      "DEMO_ADMIN_USER_ID=user_previous",
      "",
    ].join("\n"),
    ...overrides,
  };
  for (const [file, value] of Object.entries(files)) {
    if (mode !== "missing-config" || file !== "api.env") {
      writeFileSync(join(root, "shared", file), value);
    }
  }
  writeFileSync(join(root, "nginx-site"), "old config\n");
  writeFileSync(join(root, "nginx-token"), "old token config\n");
  writeFileSync(join(root, "nginx-https"), "old shared routes\n");
  prepare?.(root);
  return deployInRoot(root, mode, environment);
}

function deployFresh(
  mode: string,
  overrides: Readonly<Record<string, string>> = {},
  environment: Readonly<Record<string, string>> = {},
) {
  const root = setupDeployRoot(["releases/candidate", "shared", "tmp"]);
  writeReleaseFiles(join(root, "releases/candidate"));
  for (const [file, value] of Object.entries({ ...baseSharedEnvFiles(), ...overrides })) {
    writeFileSync(join(root, "shared", file), value);
  }
  writeFileSync(join(root, "nginx-bootstrap"), "old bootstrap config\n");
  return deployInRoot(root, mode, environment);
}

function deployInRoot(
  root: string,
  mode: string,
  environment: Readonly<Record<string, string>> = {},
) {
  const log = join(root, "commands.log");
  rmSync(log, { force: true });
  const result = spawnSync(bash, [mockScript], {
    env: {
      ...process.env,
      FIXTURE_ROOT: root,
      DEPLOY_SCRIPT: deployScript,
      RELEASE_ID: "candidate",
      HOOX_DEMO_IMAGE: "test/candidate@sha256:candidate",
      HOOX_DEMO_RELEASE_DIR: join(root, "releases/candidate"),
      HOOX_DEMO_RELEASE_ID: "candidate",
      DEMO_TENANT_ID: "tenant_from_caller",
      DEMO_ADMIN_USER_ID: "user_from_caller",
      MOCK_MODE: mode,
      MOCK_LOG: log,
      ...environment,
    },
    encoding: "utf8",
    timeout: mode === "worker-never-started" ? 60_000 : 15_000,
  });
  if (result.error) throw result.error;
  const composeEnvPath = join(root, "shared/compose.env");
  return {
    ...result,
    root,
    log: existsSync(log) ? readFileSync(log, "utf8") : "",
    composeEnv: existsSync(composeEnvPath) ? readFileSync(composeEnvPath, "utf8") : "",
  };
}

// Git Bash 的 60 轮启动探测在并发负载下较慢；不启动场景受 60 秒硬超时约束，其余场景为 15 秒。
describe("Demo 远端发布失败恢复", { timeout: 70_000 }, () => {
  it.each([
    ["alias-chain-missing", "fullchain.pem"],
    ["alias-key-missing", "privkey.pem"],
  ])("缺少主域名证书文件时保留线上配置（%s）", (mode, file) => {
    const result = deploy(mode);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(`/etc/letsencrypt/live/hooxing.cv/${file}`);
    expect(result.log).toBe("");
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(readFileSync(join(result.root, "nginx-https"), "utf8")).toBe("old shared routes\n");
    expect(readFileSync(join(result.root, "nginx-token"), "utf8")).toBe("old token config\n");
  });

  it.each([
    ["certificate-host-mismatch", 2, "Demo Nginx TLS 证书链或域名校验失败：admin.hooxing.cv"],
    ["nginx-preflight-failure", 2, "Demo Nginx 候选配置预检失败"],
  ])("候选 TLS 或 Nginx 配置无效时在接管前停止（%s）", (mode, code, diagnostic) => {
    const result = deploy(mode);
    expect(result.status).toBe(code);
    expect(result.stderr).toContain(diagnostic);
    expect(result.log).not.toMatch(/docker|nginx (install|reload|restore)/u);
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
  });

  it("fs.protected_regular=2 时 Nginx PID 和备份写入私有目录内的未创建文件", () => {
    const result = deploy("protected-regular");
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).toContain("nginx preflight pid\n");
    expect(result.log.match(/^nginx backup destination$/gmu)).toHaveLength(3);
    expect(readdirSync(join(result.root, "tmp"))).toEqual([]);
  });

  it.each([
    ["api.env", "DEMO_PUBLIC_ORIGIN", "https://hoox.aisay.cc"],
    ["admin-control.env", "DEMO_PUBLIC_ORIGIN", "https://hooxing.cv"],
    ["api.env", "S3_PUBLIC_ENDPOINT", "https://hooxing.cv"],
    ["api.env", "S3_PUBLIC_ENDPOINT", "https://hoox.aisay.cc"],
    ["api.env", "S3_PUBLIC_ENDPOINT", "http://127.0.0.1:19000"],
    ["api.env", "BETTER_AUTH_TRUSTED_ORIGINS", publicOrigins.slice(0, -1).join(",")],
    ["api.env", "BETTER_AUTH_TRUSTED_ORIGINS", `${publicOrigins.join(",")},https://*.hooxing.cv`],
    [
      "api.env",
      "BETTER_AUTH_TRUSTED_ORIGINS",
      `${publicOrigins.join(",")},https://hooxing.cv www.hooxing.cv`,
    ],
  ])("%s 的 %s 域名配置不符时停止发布", (file, key, value) => {
    const env = baseSharedEnvFiles()[file] as string;
    const configuration = env.replace(new RegExp(`^${key}=.*$`, "mu"), `${key}=${value}`);
    const result = deploy("success", undefined, { [file]: configuration });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(key);
    expect(result.log).toBe("");
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
  });

  it("外部云对象存储的 virtual-hosted 配置通过部署预检并原样交给 API", () => {
    const ossEndpoint = "https://s3.oss-ap-northeast-2.aliyuncs.com";
    const apiEnv = webhookFiles.api
      .replace(`S3_ENDPOINT=${externalS3Endpoint}`, `S3_ENDPOINT=${ossEndpoint}`)
      .replace(
        `S3_PUBLIC_ENDPOINT=${externalS3PublicEndpoint}`,
        `S3_PUBLIC_ENDPOINT=${ossEndpoint}`,
      );
    const configuration = `${apiEnv}S3_BUCKET=demo-fixture\n`;
    const result = deploy("success", undefined, { "api.env": configuration });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(result.root, "shared/api.env"), "utf8")).toBe(configuration);
  });

  it.each([
    ["api.env", "S3_ENDPOINT", "missing"],
    ["worker.env", "S3_ENDPOINT", "missing"],
    ["scheduler.env", "S3_ENDPOINT", "missing"],
    ["admin-control.env", "S3_ENDPOINT", "missing"],
    ["admin-control.env", "SKILL_PUBLISHER_S3_ENDPOINT", "missing"],
    ["api.env", "S3_PUBLIC_ENDPOINT", "missing"],
    ["api.env", "S3_ENDPOINT", "http://127.0.0.1:19000"],
    ["worker.env", "S3_ENDPOINT", "http://127.0.0.1:19000/"],
    ["scheduler.env", "S3_ENDPOINT", "http://localhost:19000"],
    ["admin-control.env", "S3_ENDPOINT", "http://[::1]:19000"],
    ["admin-control.env", "SKILL_PUBLISHER_S3_ENDPOINT", "http://minio:9000"],
    ["api.env", "S3_ENDPOINT", "HTTP://MINIO:9000/"],
  ])("%s 的 %s 为 %s 时在停服务前明确报错", (file, key, badValue) => {
    const base = baseSharedEnvFiles()[file] as string;
    const updated =
      badValue === "missing"
        ? base.replace(new RegExp(`^${key}=.*\\n?`, "mu"), "")
        : base.replace(new RegExp(`^${key}=.*$`, "mu"), `${key}=${badValue}`);
    const result = deploy("success", undefined, { [file]: updated });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain(file);
    expect(result.stderr).toContain(key);
    expect(result.log).toBe("");
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
  });

  it("服务器保留旧 infra.env 中的 MINIO_* 变量时正常部署，并停掉旧 MinIO 孤儿容器而不删卷", () => {
    const legacyInfra = `${baseSharedEnvFiles()["infra.env"]}MINIO_ROOT_USER=legacy-root\nMINIO_ROOT_PASSWORD=legacy-secret\nS3_ACCESS_KEY_ID=legacy-s3\nS3_SECRET_ACCESS_KEY=legacy-s3-secret\nSKILL_PUBLISHER_S3_ACCESS_KEY_ID=legacy-skill\nSKILL_PUBLISHER_S3_SECRET_ACCESS_KEY=legacy-skill-secret\nS3_BUCKET=legacy-bucket\n`;
    const result = deploy(
      "success",
      (root) => {
        writeFileSync(join(root, "minio.running"), "legacy-minio-container");
      },
      { "infra.env": legacyInfra },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).toContain("orphan removed minio\n");
    expect(result.log).not.toMatch(/down\s+(?:-v|--volumes)|volume rm|prune/u);
    expect(existsSync(join(result.root, "minio.running"))).toBe(false);
  });

  it.each(["pre-migration-failure", "scheduler-startup-failure"])(
    "新版本部署失败（%s）时自动退回上一个仍带 MinIO 的版本，且退回时不拉取旧镜像",
    (mode) => {
      const result = deploy(mode, (root) => {
        writeFileSync(
          join(root, "releases/previous/docker-compose.yml"),
          composeFixture(["postgres", "minio", ...applicationServices]),
        );
        writeFileSync(join(root, "minio.running"), "legacy-minio-container");
      });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("已尝试恢复上一应用版本");
      // 回滚阶段绝不能调用 compose pull，且 up 必须显式带 --pull never。
      const rollbackStart = result.log.indexOf(
        `-f ${realpathSync(join(result.root, "releases/previous/docker-compose.yml"))}`,
      );
      expect(rollbackStart, result.log).toBeGreaterThan(0);
      const rollbackLog = result.log.slice(rollbackStart);
      expect(rollbackLog).not.toContain(" pull ");
      expect(rollbackLog).toContain(
        "up -d --pull never --force-recreate postgres api web scheduler worker admin-control admin-web",
      );
      expect(rollbackLog).toContain("restored cached minio without pull\n");
      expect(rollbackLog).not.toContain("rejected pull-allowed rollback minio");
      expect(existsSync(join(result.root, "minio.running"))).toBe(true);
      for (const service of applicationServices) {
        expect(readFileSync(join(result.root, `${service}.image`), "utf8")).toContain(
          "test/previous@sha256:previous",
        );
      }
      expect(realpathSync(join(result.root, "current"))).toBe(
        realpathSync(join(result.root, "releases/previous")),
      );
    },
  );

  it("可以在更新线上共享配置前仅预检暂存文件", () => {
    const result = deploy(
      "success",
      (root) => {
        mkdirSync(join(root, "staged"));
        for (const [file, env] of Object.entries(baseSharedEnvFiles())) {
          writeFileSync(join(root, "staged", file), env);
        }
        writeFileSync(join(root, "shared/api.env"), "DEMO_PUBLIC_ORIGIN=https://hoox.aisay.cc\n");
      },
      {},
      { MOCK_PREFLIGHT_ONLY: "1" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("预检通过");
    expect(result.log).not.toMatch(/docker|nginx (install|reload|restore)/u);
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(readFileSync(join(result.root, "shared/api.env"), "utf8")).toBe(
      "DEMO_PUBLIC_ORIGIN=https://hoox.aisay.cc\n",
    );
    expect(readdirSync(join(result.root, "tmp"))).toEqual([]);
  });

  it("生成两张 TLS 证书共用的路由并逐个核对公网别名", () => {
    const result = deploy("success");
    expect(result.status, result.stderr).toBe(0);
    const site = readFileSync(join(result.root, "nginx-site"), "utf8");
    const routes = readFileSync(join(result.root, "nginx-https"), "utf8");
    expect(site.match(/include \/etc\/nginx\/hoox-demo-https\.conf;/gu)).toHaveLength(2);
    expect(site).toContain("ssl_certificate /etc/letsencrypt/live/hoox.aisay.cc/fullchain.pem;");
    expect(site).toContain("ssl_certificate /etc/letsencrypt/live/hooxing.cv/fullchain.pem;");
    expect(site).toContain("default hooxing.cv;");
    expect(site).toContain(
      "server_name hooxing.cv www.hooxing.cv hoox.hooxing.cv app.hooxing.cv admin.hooxing.cv;",
    );
    expect(site).toContain("server_name hoox.aisay.cc;");
    for (const origin of publicOrigins) {
      const host = new URL(origin).hostname;
      expect(site).toContain(`${host} $host;`);
      expect(result.log).toContain(`ingress http://${host}/\n`);
      const legacyPaths = ["app.hooxing.cv", "admin.hooxing.cv"].includes(host)
        ? ["/app/threads/thread_probe?mode=root", "/admin/runs?mode=root"]
        : ["/app", "/admin/"];
      for (const path of [
        "/",
        ...legacyPaths,
        "/api/ready",
        "/v1/admin/control/overview",
        "/api/api/auth/sign-out",
      ]) {
        expect(result.log).toContain(`ingress https://${host}${path}\n`);
      }
    }
    expect(routes).toContain("proxy_set_header X-Hoox-Public-Origin https://hooxing.cv;");
    expect(routes).not.toContain("127.0.0.1:19000");
    expect(site + routes).not.toContain("@@");
  });

  it.each([
    ["alias-tls-failure", "TLS 或内部路由隔离检查未通过：www.hooxing.cv"],
    ["alias-root-failure", "HTTPS 根入口与预期不符：app.hooxing.cv"],
    ["root-mount-failure", "静态服务根挂载检查失败：workspace"],
  ])("别名自检失败时恢复当前站点与共用路由（%s）", (mode, diagnostic) => {
    const result = deploy(mode);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(diagnostic);
    expect(result.log).toContain("nginx restore");
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(readFileSync(join(result.root, "nginx-https"), "utf8")).toBe("old shared routes\n");
  });
  it.each([{ name: "域名注入", environment: { HOOX_DEMO_DOMAIN: "demo.invalid;return" } }])(
    "$name 在发布动作前被拒绝",
    ({ environment }) => {
      const result = deploy("success", undefined, {}, environment);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).not.toContain("demo.invalid;return");
      expect(result.log).toBe("");
      expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
    },
  );

  it.each(
    ["scheduler.env", "admin-control.env"].flatMap((file) =>
      s3Configuration
        .trim()
        .split("\n")
        .flatMap((line) => {
          const key = line.split("=")[0] as string;
          return ["missing", "empty", "blank"].map((state) => ({ file, key, state }));
        }),
    ),
  )("$file 的 $key $state 时在任何发布动作前失败且不泄露配置", ({ file, key, state }) => {
    const result = deploy("success", (root) => {
      const path = join(root, "shared", file);
      const configuration = readFileSync(path, "utf8").replace(
        new RegExp(`^${key}=.*$`, "mu"),
        state === "missing" ? "" : `${key}=${state === "blank" ? "   " : ""}`,
      );
      writeFileSync(path, configuration);
    });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain(file);
    expect(result.stderr).toContain(key);
    expect(result.stdout + result.stderr).not.toContain("s3-secret-placeholder");
    expect(result.log).toBe("");
    expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
    expect(realpathSync(join(result.root, "current"))).toBe(
      realpathSync(join(result.root, "releases/previous")),
    );
  });

  it.each(["scheduler.env", "admin-control.env"])("%s 拒绝非法 S3 布尔值且不回显", (file) => {
    const result = deploy("success", (root) => {
      const path = join(root, "shared", file);
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace(
          "S3_FORCE_PATH_STYLE=false",
          "S3_FORCE_PATH_STYLE=invalid-placeholder",
        ),
      );
    });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain("S3_FORCE_PATH_STYLE");
    expect(result.stderr).not.toContain("invalid-placeholder");
    expect(result.log).toBe("");
  });

  it.each(["scheduler.env", "admin-control.env"])(
    "%s 只接受不加引号的单行 S3 值，其他写法在发布前拒绝",
    (file) => {
      for (const replacement of [
        'S3_BUCKET="demo-fixture-bucket"',
        "S3_BUCKET='demo-fixture-bucket'",
        "S3_BUCKET=demo-fixture-bucket # bucket",
        "S3_BUCKET=demo-fixture-bucket\r",
        "S3_BUCKET=demo-fixture-bucket\nS3_BUCKET=demo-fixture-bucket",
        " S3_BUCKET=demo-fixture-bucket",
      ]) {
        const result = deploy("success", (root) => {
          const path = join(root, "shared", file);
          writeFileSync(
            path,
            readFileSync(path, "utf8").replace("S3_BUCKET=demo-fixture-bucket", replacement),
          );
        });
        expect(result.status, replacement).toBe(2);
        expect(result.stderr).toContain("S3_BUCKET");
        expect(result.stderr).not.toContain("demo-fixture-bucket");
        expect(result.log).toBe("");
      }
    },
  );

  it.each(["scheduler.env", "admin-control.env"])(
    "%s 将引号内空白解析为空配置并在发布前拒绝",
    (file) => {
      const result = deploy("success", (root) => {
        const path = join(root, "shared", file);
        writeFileSync(
          path,
          readFileSync(path, "utf8").replace(
            "S3_SECRET_ACCESS_KEY=s3-secret-placeholder",
            'S3_SECRET_ACCESS_KEY="   " # blank secret',
          ),
        );
      });
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain("S3_SECRET_ACCESS_KEY");
      expect(result.log).toBe("");
    },
  );

  it.each(["scheduler.env", "admin-control.env"])(
    "%s 拒绝 S3 字符串首尾空白与未闭合/尾随垃圾引号",
    (file) => {
      for (const [replacement, key] of [
        ['S3_BUCKET=" demo-fixture-bucket "', "S3_BUCKET"],
        ['S3_BUCKET="demo-fixture-bucket"suffix', "S3_BUCKET"],
      ] as const) {
        const result = deploy("success", (root) => {
          const path = join(root, "shared", file);
          writeFileSync(
            path,
            readFileSync(path, "utf8").replace("S3_BUCKET=demo-fixture-bucket", replacement),
          );
        });
        expect(result.status, result.stderr).toBe(2);
        expect(result.stderr).toContain(key);
        expect(result.log).toBe("");
      }
    },
  );

  it.each(["scheduler.env", "admin-control.env"])(
    "%s 拒绝 Compose 插值语法与引号包裹的字面值",
    (file) => {
      const invalid = deploy("success", (root) => {
        const path = join(root, "shared", file);
        writeFileSync(
          path,
          readFileSync(path, "utf8").replace(
            "S3_SECRET_ACCESS_KEY=s3-secret-placeholder",
            "S3_SECRET_ACCESS_KEY=$UNDEFINED_SECRET",
          ),
        );
      });
      expect(invalid.status, invalid.stderr).toBe(2);
      expect(invalid.stderr).toContain("S3_SECRET_ACCESS_KEY");
      expect(invalid.log).toBe("");

      const literal = deploy("success", (root) => {
        const path = join(root, "shared", file);
        writeFileSync(
          path,
          readFileSync(path, "utf8").replace(
            "S3_SECRET_ACCESS_KEY=s3-secret-placeholder",
            "S3_SECRET_ACCESS_KEY='$literal-secret'",
          ),
        );
      });
      expect(literal.status, literal.stderr).toBe(2);
      expect(literal.log).toBe("");
    },
  );

  it.each(["pre-migration-failure", "scheduler-startup-failure"])(
    "%s（迁移前失败或空操作迁移后失败）后同拓扑所有应用容器回滚到上一版镜像与发布目录，不受调用方环境覆盖",
    (mode) => {
      const result = deploy(mode, (root) => {
        writeFileSync(
          join(root, "shared/compose.env"),
          [
            "HOOX_DEMO_IMAGE=test/previous@sha256:previous",
            "DEMO_TENANT_ID=tenant_previous",
            "DEMO_ADMIN_USER_ID=user_previous",
            "",
          ].join("\n"),
        );
      });
      expect(result.status, result.stderr).toBe(1);
      for (const service of applicationServices) {
        const imagePath = join(result.root, `${service}.image`);
        expect(existsSync(imagePath), `${service}: ${result.log}`).toBe(true);
        expect(readFileSync(imagePath, "utf8"), `${service}: ${result.log}`).toBe(
          `test/previous@sha256:previous|${realpathSync(join(result.root, "releases/previous"))}|previous|tenant_previous|user_previous`,
        );
      }
      expect(existsSync(join(result.root, "trajectory.image"))).toBe(false);
      expect(result.log).not.toContain("config --services");
      if (mode.includes("pre-migration")) {
        expect(result.log).not.toContain("run --rm migrate");
      } else {
        expect(result.log).toContain("run --rm migrate");
        expect(result.log).toContain("up image=test/candidate@sha256:candidate");
      }
      expect(result.log).toContain("up image=test/previous@sha256:previous");
      expect(result.log).toContain(
        `-f ${realpathSync(join(result.root, "releases/previous/docker-compose.yml"))} up`,
      );
      expect(result.stderr).toContain("已尝试恢复上一应用版本");
      expect(result.stdout).not.toContain("Hoox Demo 发布完成");
      expect(realpathSync(join(result.root, "current"))).toBe(
        realpathSync(join(result.root, "releases/previous")),
      );
    },
  );

  it.each([
    "migrate-failure",
    "scheduler-startup-failure-with-new-migration",
    "fresh-db-new-migration-failure",
    "migration-report-missing-startup-failure",
    "migration-report-malformed-startup-failure",
    "migration-report-duplicate-startup-failure",
  ])(
    "%s（应用新迁移、迁移失败或结果不确定）停止候选容器但不自动回滚旧镜像，并提示前向修复",
    (mode) => {
      const result = deploy(mode, (root) => {
        writeFileSync(
          join(root, "shared/compose.env"),
          [
            "HOOX_DEMO_IMAGE=test/previous@sha256:previous",
            "DEMO_TENANT_ID=tenant_previous",
            "DEMO_ADMIN_USER_ID=user_previous",
            "",
          ].join("\n"),
        );
      });
      expect(result.status, result.stderr).toBe(1);
      expect(result.log).toContain("run --rm migrate");
      expect(result.log).toContain(" stop admin-control admin-web");
      expect(result.log).toContain(" stop api web scheduler worker");
      expect(result.log).not.toContain("up image=test/previous@sha256:previous");
      expect(result.log).not.toContain(
        `-f ${realpathSync(join(result.root, "releases/previous/docker-compose.yml"))} up`,
      );
      expect(existsSync(join(result.root, "trajectory.image"))).toBe(false);
      expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");
      expect(result.stderr).toContain("不再自动回滚旧镜像");
      expect(result.stderr).toContain("前向修复");
      expect(result.stderr).not.toContain("已尝试恢复上一应用版本");
      expect(result.stdout + result.stderr).not.toContain("placeholder-password");
      expect(result.stdout).not.toContain("Hoox Demo 发布完成");
      expect(realpathSync(join(result.root, "current"))).toBe(
        realpathSync(join(result.root, "releases/previous")),
      );
    },
  );

  it.each([
    ["legacy-run-present", "3 个无队列行的非终态 Run"],
    ["legacy-inventory-error", "无法验证 Demo 的历史 Run 已排空"],
    ["legacy-inventory-invalid", "无法验证 Demo 的历史 Run 已排空"],
  ])("历史 Run 门禁失败时不启动迁移，恢复旧应用：%s", (mode, message) => {
    const result = deploy(mode);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    const stopsRemainingWriters = result.log.indexOf("stop api admin-control scheduler");
    expect(stopsRemainingWriters).toBeGreaterThanOrEqual(0);
    expect(stopsRemainingWriters).toBeLessThan(result.log.indexOf("legacy inventory"));
    expect(result.log).not.toContain("run --rm migrate");
    expect(result.log).toContain("up image=test/previous");
    expect(existsSync(join(result.root, "shared/forward-repair-required"))).toBe(false);
  });

  it("首次空库通过历史 Run 门禁后才开始迁移", () => {
    const result = deployFresh("first-install-success");
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).toContain("legacy inventory");
    expect(result.log.indexOf("legacy inventory")).toBeLessThan(
      result.log.indexOf("run --rm migrate"),
    );
  });

  it("只根据真实 migrate 的结果阻止回滚，不查询 infra.env 指向的旧 Schema", () => {
    const result = deploy("mismatched-migration-target-startup-failure", undefined, {
      "migration.env": `${webhookFiles.migration}DATABASE_SCHEMA=another_schema\n`,
    });
    expect(result.status).toBe(1);
    expect(result.log).toContain("migrate schema=another_schema");
    expect(result.log).not.toContain("obsolete migration probe");
    expect(result.log).not.toContain("up image=test/previous");
    expect(result.stderr).toContain("前向修复");
  });

  it("同一部署目录两次失败不拼接回滚目标；验收后才清除待修复标记并更新记录", () => {
    const first = deploy("worker-restarting-with-new-migration");
    const marker = join(first.root, "shared/forward-repair-required");
    const accepted = join(first.root, "shared/accepted-release.env");
    expect(first.status).toBe(1);
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(accepted, "utf8")).toContain("HOOX_DEMO_IMAGE=test/previous");
    const second = deployInRoot(first.root, "worker-restarting", {
      HOOX_DEMO_IMAGE: "test/repair@sha256:repair",
    });
    expect(second.status).toBe(1);
    expect(second.log).toContain("migrate schema=");
    expect(second.log).not.toContain("up image=test/previous");
    expect(second.log).not.toContain("up image=test/candidate");
    expect(second.stderr).toContain("前向修复");
    expect(existsSync(marker)).toBe(true);
    const success = deployInRoot(first.root, "success", {
      HOOX_DEMO_IMAGE: "test/repair@sha256:repair",
    });
    expect(success.status, success.stderr).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(accepted, "utf8")).toBe(success.composeEnv);
    expect(success.composeEnv).toContain("HOOX_DEMO_IMAGE=test/repair@sha256:repair");
  });

  it("首次安装成功时写入已验收记录与 current，替换引导 Nginx 并清除待修复标记", () => {
    const result = deployFresh("first-install-success");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Hoox Demo 发布完成：candidate");
    expect(result.log).toContain("curl signup");
    expect(result.log).toContain("curl signin");
    expect(existsSync(join(result.root, "shared/forward-repair-required"))).toBe(false);
    expect(existsSync(join(result.root, "nginx-bootstrap"))).toBe(false);
    expect(existsSync(join(result.root, "nginx-site"))).toBe(true);
    expect(existsSync(join(result.root, "nginx-token"))).toBe(true);
    expect(realpathSync(join(result.root, "current"))).toBe(
      realpathSync(join(result.root, "releases/candidate")),
    );
    const accepted = readFileSync(join(result.root, "shared/accepted-release.env"), "utf8");
    expect(accepted).toBe(result.composeEnv);
    expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");
    expect(result.composeEnv).toContain("DEMO_TENANT_ID=tenant_demo");
    expect(result.composeEnv).toContain("DEMO_ADMIN_USER_ID=user_demo");
    const expectedReleaseDir = result.composeEnv.match(/^HOOX_DEMO_RELEASE_DIR=(.*)$/mu)?.[1];
    expect(expectedReleaseDir).toBeTruthy();
    if (!expectedReleaseDir) throw new Error("缺少 HOOX_DEMO_RELEASE_DIR");
    expect(realpathSync(expectedReleaseDir)).toBe(
      realpathSync(join(result.root, "releases/candidate")),
    );
    expect(readFileSync(join(result.root, "web.image"), "utf8")).toBe(
      `test/candidate@sha256:candidate|${expectedReleaseDir}|candidate||`,
    );
    for (const service of applicationServices.filter((name) => name !== "web")) {
      expect(readFileSync(join(result.root, `${service}.image`), "utf8")).toBe(
        `test/candidate@sha256:candidate|${expectedReleaseDir}|candidate|tenant_demo|user_demo`,
      );
    }
  });

  it("首次安装接管前失败恢复引导 Nginx 且不写入 compose.env、accepted-release.env 或 current", () => {
    const result = deployFresh("nginx-gate-failure");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("内部路由隔离未生效");
    expect(result.log).not.toMatch(/ stop | up | exec |run --rm migrate/u);
    expect(readFileSync(join(result.root, "nginx-bootstrap"), "utf8")).toBe(
      "old bootstrap config\n",
    );
    expect(existsSync(join(result.root, "nginx-site"))).toBe(false);
    expect(existsSync(join(result.root, "nginx-token"))).toBe(false);
    expect(existsSync(join(result.root, "shared/compose.env"))).toBe(false);
    expect(existsSync(join(result.root, "shared/accepted-release.env"))).toBe(false);
    expect(existsSync(join(result.root, "shared/forward-repair-required"))).toBe(false);
    expect(existsSync(join(result.root, "current"))).toBe(false);
  });

  it("首次安装接管后、迁移前失败停止候选容器并恢复引导 Nginx，不尝试回滚旧镜像", () => {
    const result = deployFresh("first-install-pre-migration-failure");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("没有可用的已验收版本记录，不再自动回滚旧镜像");
    expect(result.log).toContain(" stop admin-control admin-web");
    expect(result.log).toContain(" stop api web scheduler worker");
    expect(result.log).not.toContain("run --rm migrate");
    expect(result.log).not.toContain("up image=test/previous");
    expect(readFileSync(join(result.root, "nginx-bootstrap"), "utf8")).toBe(
      "old bootstrap config\n",
    );
    expect(existsSync(join(result.root, "nginx-site"))).toBe(false);
    expect(existsSync(join(result.root, "nginx-token"))).toBe(false);
    expect(existsSync(join(result.root, "shared/accepted-release.env"))).toBe(false);
    expect(existsSync(join(result.root, "shared/forward-repair-required"))).toBe(false);
    expect(existsSync(join(result.root, "current"))).toBe(false);
  });

  it("首次安装应用新迁移后失败保留前向修复标记与引导 Nginx，前向修复成功后再验收", () => {
    const first = deployFresh("first-install-startup-failure-with-new-migration");
    const marker = join(first.root, "shared/forward-repair-required");
    const accepted = join(first.root, "shared/accepted-release.env");
    expect(first.status).toBe(1);
    expect(first.stderr).toContain("不再自动回滚旧镜像");
    expect(first.stderr).toContain("前向修复");
    expect(first.log).toContain(" stop admin-control admin-web");
    expect(first.log).toContain(" stop api web scheduler worker");
    expect(first.log).not.toContain("up image=test/previous");
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(accepted)).toBe(false);
    expect(existsSync(join(first.root, "current"))).toBe(false);
    expect(readFileSync(join(first.root, "nginx-bootstrap"), "utf8")).toBe(
      "old bootstrap config\n",
    );
    expect(existsSync(join(first.root, "nginx-site"))).toBe(false);
    expect(existsSync(join(first.root, "nginx-token"))).toBe(false);
    expect(first.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");

    const repairDir = join(first.root, "releases/repair");
    writeReleaseFiles(repairDir);
    const repair = deployInRoot(first.root, "success", {
      RELEASE_ID: "repair",
      HOOX_DEMO_IMAGE: "test/repair@sha256:repair",
      HOOX_DEMO_RELEASE_DIR: repairDir,
      HOOX_DEMO_RELEASE_ID: "repair",
    });
    expect(repair.status, repair.stderr).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(first.root, "nginx-bootstrap"))).toBe(false);
    expect(existsSync(join(first.root, "nginx-site"))).toBe(true);
    expect(existsSync(join(first.root, "nginx-token"))).toBe(true);
    expect(readFileSync(accepted, "utf8")).toBe(repair.composeEnv);
    expect(repair.composeEnv).toContain("HOOX_DEMO_IMAGE=test/repair@sha256:repair");
    expect(realpathSync(join(first.root, "current"))).toBe(realpathSync(repairDir));
  });

  it.each([
    ["command-failure", 37],
    ["sandbox-key-preflight-failure", 38],
  ] as const)("首次接管时 %s 不停止旧应用或改动现用配置", (mode, status) => {
    const oldCompose = "HOOX_DEMO_IMAGE=test/previous@sha256:previous\n";
    const result = deploy(mode, (root) => {
      rmSync(join(root, "shared/accepted-release.env"));
      writeFileSync(join(root, "api.image"), "test/previous@sha256:previous");
    });
    expect(result.status, result.stderr).toBe(status);
    expect(result.log).toContain("pull image=test/candidate@sha256:candidate");
    expect(result.log).not.toMatch(/ stop | up |nginx (install|reload|restore)|run --rm migrate/u);
    expect(result.stderr).not.toContain("没有可用的已验收版本记录");
    expect(result.composeEnv).toBe(oldCompose);
    expect(readFileSync(join(result.root, "shared/worker.env"), "utf8")).toBe(workerS3Env);
    expect(readFileSync(join(result.root, "api.image"), "utf8")).toBe(
      "test/previous@sha256:previous",
    );
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(
      readdirSync(join(result.root, "shared")).filter((name) => /\.env\./u.test(name)),
    ).toEqual([]);
  });

  it("升级先确认入口隔离，在重建基础设施前等待旧 Worker 停止；失败先停候选再恢复旧站点", () => {
    const result = deploy("explicit-failure");
    expect(result.status).toBe(1);
    expect(result.log).toMatch(
      /nginx install[\s\S]*nginx reload[\s\S]*nginx probe[\s\S]*stop --timeout 20 worker[\s\S]*up -d --force-recreate postgres[\s\S]*stop api admin-control scheduler[\s\S]*run --rm migrate[\s\S]*up -d api web[\s\S]*stop admin-control admin-web[\s\S]*stop api web scheduler worker[\s\S]*nginx restore[\s\S]*nginx reload[\s\S]*up image=test\/previous/u,
    );
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
  });

  it.each([
    ["nginx-gate-failure", "内部路由隔离未生效"],
    ["nginx-old-worker-hung", "旧 worker 未在期限内退出"],
  ] as const)("%s 只恢复旧 Nginx，不停止旧应用、重建基础设施或迁移", (mode, diagnostic) => {
    const result = deploy(mode, (root) => {
      rmSync(join(root, "shared/accepted-release.env"));
      writeFileSync(join(root, "api.image"), "test/previous@sha256:previous");
    });
    expect(result.status).toBe(1);
    expect(result.log).toMatch(
      /nginx install[\s\S]*nginx reload[\s\S]*nginx probe[\s\S]*nginx restore[\s\S]*nginx reload/u,
    );
    expect(result.log).not.toMatch(/ stop | up | exec |run --rm migrate/u);
    expect(result.stderr).toContain(diagnostic);
    expect(existsSync(join(result.root, "shared/forward-repair-required"))).toBe(false);
    expect(readFileSync(join(result.root, "shared/worker.env"), "utf8")).toBe(workerS3Env);
    expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
    expect(readFileSync(join(result.root, "api.image"), "utf8")).toBe(
      "test/previous@sha256:previous",
    );
    expect(readFileSync(join(result.root, "nginx-site"), "utf8")).toBe("old config\n");
    expect(readFileSync(join(result.root, "nginx-token"), "utf8")).toBe("old token config\n");
  });

  it("备份 Nginx 文件时不把配置或令牌送入 sudo 输出审计", () => {
    const oldToken = "test-placeholder-previous-admin-control-token";
    const tokenConfiguration = `proxy_set_header Authorization "Bearer ${oldToken}";\n`;
    const result = deploy(
      "nginx-gate-failure",
      (root) => {
        writeFileSync(join(root, "nginx-token"), tokenConfiguration);
        writeFileSync(join(root, "nginx-bootstrap"), "old bootstrap config\n");
      },
      {},
      { MOCK_SUDO_AUDIT: "1" },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("内部路由隔离未生效");
    const commands = readFileSync(join(result.root, "sudo.commands"), "utf8");
    expect(commands).not.toContain("sudo cat ");
    expect(commands).not.toContain(oldToken);
    expect(readFileSync(join(result.root, "sudo.stdout"), "utf8")).toBe("");
    const backups = commands.matchAll(
      /^sudo install -o \d+ -g \d+ -m 0600 -- (\/etc\/nginx\/\S+) .+$/gmu,
    );
    expect(Array.from(backups, ([, source]) => source)).toEqual([
      "/etc/nginx/conf.d/hoox-demo.conf",
      "/etc/nginx/conf.d/hoox-demo-bootstrap.conf",
      "/etc/nginx/hoox-demo-admin-token.conf",
      "/etc/nginx/hoox-demo-https.conf",
    ]);
    expect(readFileSync(join(result.root, "nginx-token"), "utf8")).toBe(tokenConfiguration);
    expect(readFileSync(join(result.root, "nginx-bootstrap"), "utf8")).toBe(
      "old bootstrap config\n",
    );
    expect(readdirSync(join(result.root, "tmp"))).toEqual([]);
  });

  it("接管后才固化预检生成的沙箱配置", () => {
    const result = deploy("sandbox-key-persist");
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(result.root, "shared/worker.env"), "utf8")).toBe(
      `${workerS3Env}MODEL_CREDENTIAL_ENCRYPTION_KEY=test-placeholder\n`,
    );
  });

  it("候选停止未经确认时保留 Nginx 隔离，不启动旧镜像", () => {
    const result = deploy("candidate-stop-failure");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("无法确认候选服务已停止");
    expect(result.log).not.toContain("nginx restore");
    expect(result.log).not.toContain("up image=test/previous");
  });

  it("共享配置缺失时不启动或回滚应用，也不改发布配置", () => {
    const result = deploy("missing-config");
    expect(result.status, result.stderr).toBe(2);
    expect(result.log).toBe("");
    expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
  });

  it.each([
    ["infra.env", "POSTGRES_DB=test_db\n", "infra.env"],
    ["migration.env", "", "migration.env"],
    [
      "scheduler.env",
      webhookFiles.scheduler.replace(/^DATABASE_TRAJECTORY_DIRECTORY_URL=.*$/mu, ""),
      "scheduler.env",
    ],
    [
      "scheduler.env",
      `${webhookFiles.scheduler}DATABASE_WORKER_COORDINATOR_URL=forbidden\n`,
      "scheduler.env",
    ],
    ["migration.env", "DATABASE_WEBHOOK_DISPATCHER_ROLE=other_role\n", "migration.env"],
    [
      "scheduler.env",
      webhookFiles.scheduler.replace(
        "DATABASE_WEBHOOK_DISPATCHER_ROLE=hoox_demo_webhook_dispatcher",
        "DATABASE_WEBHOOK_DISPATCHER_ROLE=other_role",
      ),
      "scheduler.env",
    ],
    [
      "scheduler.env",
      webhookFiles.scheduler.replace(/^WEBHOOK_DISPATCHER_DATABASE_URL=.*$/mu, ""),
      "scheduler.env",
    ],
    [
      "scheduler.env",
      webhookFiles.scheduler.replace(
        "postgresql://hoox_demo_webhook_dispatcher:",
        "postgresql://other_role:",
      ),
      "scheduler.env",
    ],
    [
      "scheduler.env",
      webhookFiles.scheduler.replace("127.0.0.1:15432", "other.example.invalid"),
      "scheduler.env",
    ],
    [
      "scheduler.env",
      webhookFiles.scheduler.replace("placeholder-password@", "wrong-placeholder@"),
      "scheduler.env",
    ],
    ["scheduler.env", webhookFiles.scheduler.replace("/test_db", "/other_db"), "scheduler.env"],
    [
      "api.env",
      webhookFiles.api.replace(webhookKey, "different-key-placeholder-at-least-32-bytes"),
      "api.env",
    ],
  ])("Scheduler 配置 %s 缺失或不一致时在任何发布动作前失败", (file, value, message) => {
    const result = deploy("success", undefined, { [file]: value });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain(message);
    expect(result.log).toBe("");
    expect(result.composeEnv).toBe("HOOX_DEMO_IMAGE=test/previous@sha256:previous\n");
  });

  it.each(["dispatcher-auth-failure", "dispatcher-query-failure", "directory-auth-failure"])(
    "%s 时关闭 Scheduler 探针连接、隐藏凭据并在迁移前停止",
    (mode) => {
      const result = deploy(mode);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("数据库认证探针失败，已停止迁移");
      expect(result.log).toContain("--entrypoint node scheduler --input-type=module -e");
      expect(result.log).toContain("dispatcher connect");
      expect(result.log).toContain("dispatcher end");
      expect(result.log).not.toContain("run --rm migrate");
      expect(result.stdout + result.stderr + result.log).not.toContain("placeholder-password");
      expect(result.stdout).not.toContain("Hoox Demo 发布完成");
      expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/previous@sha256:previous");
    },
  );

  it("数据库初始化脚本可在已有数据卷上重复执行，并包含 Webhook Dispatcher 角色", () => {
    const script = readFileSync(
      fileURLToPath(new URL("../../deploy/demo/postgres-init.sh", import.meta.url)),
      "utf8",
    );
    // 已有角色或 Schema 时不能报错，也不得改写已有角色的密码。
    expect(script).not.toMatch(/^CREATE ROLE /mu);
    expect(script).not.toMatch(/ALTER ROLE/u);
    expect(script).toContain(
      "WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = wanted.role_name)",
    );
    expect(script).toContain("CREATE SCHEMA IF NOT EXISTS");
    expect(script).toContain("(:'webhook_role', :'webhook_password')");
  });

  it("认证探针复用真实 Scheduler 服务的环境文件和宿主网络，不注入连接覆盖值", () => {
    const compose = readFileSync(
      new URL("../../deploy/demo/docker-compose.yml", import.meta.url),
      "utf8",
    );
    const scheduler = compose.match(/^ {2}scheduler:\n([\s\S]*?)(?=^ {2}\w)/mu)?.[1];
    expect(compose).toMatch(/x-runtime: &runtime\n[\s\S]*?network_mode: host/u);
    expect(scheduler).toContain("<<: *runtime");
    expect(scheduler).toContain("/shared/scheduler.env");
    expect(scheduler).not.toMatch(/network_mode:|WEBHOOK_DISPATCHER_DATABASE_URL:/u);
    const script = readFileSync(deployScript, "utf8");
    const command = script.split("\n").find((line) => line.includes("--entrypoint node scheduler"));
    expect(command).toBe(
      "compose --profile ops run --rm --no-deps --entrypoint node scheduler --input-type=module -e '",
    );
  });

  it("保留数据卷升级时在迁移前幂等补齐数据库角色", () => {
    const result = deploy("success", undefined, {
      "scheduler.env": webhookFiles.scheduler.replace(
        "placeholder-password@",
        "placeholder%2Dpassword@",
      ),
    });
    expect(result.status, result.stderr).toBe(0);
    const started = result.log.indexOf("up -d --force-recreate postgres");
    const ready = result.log.indexOf("exec -T postgres sh -c pg_isready");
    const provisioned = result.log.indexOf(
      "exec -T postgres sh /docker-entrypoint-initdb.d/10-hoox-demo.sh",
    );
    expect(started).toBeGreaterThanOrEqual(0);
    expect(ready).toBeGreaterThan(started);
    expect(provisioned).toBeGreaterThan(ready);
    const probe = result.log.indexOf(
      "--no-deps --entrypoint node scheduler --input-type=module -e",
    );
    expect(probe).toBeGreaterThan(provisioned);
    expect(probe).toBeLessThan(result.log.indexOf("run --rm migrate"));
    expect(result.log).toContain("WEBHOOK_DISPATCHER_DATABASE_URL");
    expect(result.log.indexOf("dispatcher query SELECT 1")).toBeGreaterThan(probe);
    expect(result.log.indexOf("dispatcher end")).toBeLessThan(
      result.log.indexOf("run --rm migrate"),
    );
  });

  it.each([
    ["subshell-failure", 41, true],
    ["explicit-failure", 1, true],
    ["cleanup-failure", 1, true],
    ["subshell-failure-with-new-migration", 41, false],
    ["cleanup-failure-with-new-migration", 1, false],
  ])(
    "%s 保留原始退出码且只执行一次失败处理（未应用新迁移回滚，已应用新迁移不回滚旧镜像）",
    (mode, status, rollsBack) => {
      const result = deploy(String(mode));
      expect(result.status, result.stderr).toBe(status);
      expect(result.log.match(/ stop api web scheduler worker/gu)).toHaveLength(1);
      if (rollsBack) {
        expect(result.stderr.match(/已尝试恢复上一应用版本/gu)).toHaveLength(1);
        expect(result.log).toContain(
          "up -d --pull never --force-recreate postgres api web scheduler worker admin-control admin-web",
        );
        expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/previous@sha256:previous");
      } else {
        expect(result.stderr.match(/不再自动回滚旧镜像/gu)).toHaveLength(1);
        expect(result.stderr).toContain("前向修复");
        expect(result.stderr).not.toContain("已尝试恢复上一应用版本");
        expect(result.log).not.toContain(
          "up -d --pull never --force-recreate postgres api web scheduler worker admin-control admin-web",
        );
        expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");
      }
      const leftovers = readdirSync(join(result.root, "tmp"));
      if (String(mode).startsWith("cleanup-failure")) {
        expect(leftovers.length).toBeGreaterThan(0);
        expect(result.stderr).toContain("临时文件清理失败");
        expect(result.stdout + result.stderr).not.toContain("test-placeholder-token");
      } else {
        expect(leftovers).toEqual([]);
      }
    },
  );

  it.each([
    ["worker-restarting", true],
    ["worker-never-started", true],
    ["worker-restarting-with-new-migration", false],
  ])(
    "%s 即使 API 就绪也拒绝候选发布（未应用新迁移回滚，已应用新迁移不回滚旧镜像）",
    (mode, rollsBack) => {
      const result = deploy(mode);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("Demo Worker");
      expect(result.stdout).not.toContain("Hoox Demo 发布完成：candidate");
      expect(result.log.match(/ stop api web scheduler worker/gu)).toHaveLength(1);
      if (rollsBack) {
        expect(result.stderr).toContain("已尝试恢复上一应用版本");
        expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/previous@sha256:previous");
      } else {
        expect(result.stderr).toContain("不再自动回滚旧镜像");
        expect(result.stderr).toContain("前向修复");
        expect(result.stderr).not.toContain("已尝试恢复上一应用版本");
        expect(result.log).not.toContain("up image=test/previous@sha256:previous");
        expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");
      }
    },
  );

  it("发布成功时清理临时凭据且不触发回滚", () => {
    const result = deploy("success");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Hoox Demo 发布完成：candidate");
    expect(result.log.match(/ stop [^\n]+/gu)).toEqual([
      " stop --timeout 20 worker",
      " stop api admin-control scheduler",
    ]);
    expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");
    expect(readdirSync(join(result.root, "tmp"))).toEqual([]);
    expect(result.log).toContain("curl signup");
    expect(result.log).toContain("curl signin");
  });

  describe("Demo 本地镜像保留", () => {
    const repository = "ghcr.io/hooxing/hoox-demo";
    const sha = (digit: string) => `sha256:${digit.repeat(64)}`;
    const current = `${repository}@${sha("a")}`;
    const previous = `${repository}@${sha("b")}`;
    const inventory = [
      `2026-12-01|${repository}|<none>|${sha("d")}|${sha("4")}`,
      `2026-12-02|${repository}|expired|<none>|${sha("5")}`,
      `2026-12-03|${repository}|newest|<none>|${sha("3")}`,
      `2026-11-17|${repository}|previous-alias|${sha("b")}|${sha("2")}`,
      `2026-12-03|${repository}|newest-alias|<none>|${sha("3")}`,
      `2026-11-18|${repository}|current-alias|${sha("e")}|${sha("1")}`,
      `2026-12-04|${repository}-other|untouched|<none>|${sha("5")}`,
      `2026-12-04|<none>|<none>|<none>|${sha("6")}`,
    ].join("\n");
    const environment = {
      HOOX_DEMO_IMAGE: current,
      MOCK_CURRENT_IMAGE_ID: sha("1"),
      MOCK_PREVIOUS_IMAGE_ID: sha("2"),
      MOCK_IMAGE_ROWS: inventory,
    };
    const deployWithImages = (mode: string, cleanup = "") =>
      deploy(
        mode,
        (root) => {
          for (const file of ["compose.env", "accepted-release.env"]) {
            const path = join(root, "shared", file);
            writeFileSync(
              path,
              readFileSync(path, "utf8").replace("test/previous@sha256:previous", previous),
            );
          }
        },
        {},
        { ...environment, MOCK_IMAGE_CLEANUP: cleanup },
      );
    const expectedRemovals = [
      `docker image rm --no-prune ${repository}:expired`,
      `docker image rm --no-prune ${repository}@${sha("d")}`,
    ].sort();
    const removals = (log: string) =>
      log
        .split("\n")
        .filter((line) => line.startsWith("docker image rm "))
        .sort();

    it("只清理超出三个不同镜像的 Demo 引用，保留较早的现行和回滚镜像及其别名", () => {
      const result = deployWithImages("success");
      expect(result.status, result.stderr).toBe(0);
      expect(result.log).toContain(`docker image inspect --format {{.Id}} ${previous}`);
      expect(result.log).toContain(`HOOX_DEMO_IMAGE=${current}`);
      expect(removals(result.log)).toEqual(expectedRemovals);
    });

    it("首发没有回滚镜像，第三个保留名额不被当前镜像的重复引用占用", () => {
      const result = deployFresh("success", {}, environment);
      expect(result.status, result.stderr).toBe(0);
      expect(removals(result.log)).toEqual(
        [
          `docker image rm --no-prune ${repository}:previous-alias`,
          `docker image rm --no-prune ${repository}@${sha("d")}`,
        ].sort(),
      );
    });

    it.each(["list-failure", "previous-missing"])("%s 时跳过镜像清理并保留发布成功", (cleanup) => {
      const result = deployWithImages("success", cleanup);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("无法确认 Demo 镜像保留范围");
      expect(result.stdout).toContain("Hoox Demo 发布完成：candidate");
      expect(removals(result.log)).toEqual([]);
    });

    it("某个镜像无法删除时告警，仍尝试其他旧镜像并保留发布成功", () => {
      const result = deployWithImages("success", "remove-failure");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain(`无法清理旧 Demo 镜像：${repository}:expired`);
      expect(result.stdout).toContain("Hoox Demo 发布完成：candidate");
      expect(removals(result.log)).toEqual(expectedRemovals);
    });

    it("候选接管后失败并回滚时不扫描或删除镜像", () => {
      const result = deployWithImages("scheduler-startup-failure");
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("已尝试恢复上一应用版本");
      expect(result.log).not.toContain("docker image ");
    });
  });

  it("已有 Demo 账号跳过注册并继续验证登录，不受重复注册失败影响", () => {
    const result = deploy("existing-account");
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).not.toContain("curl signup");
    expect(result.log).toContain("curl signin");
    expect(result.log.match(/ stop [^\n]+/gu)).toEqual([
      " stop --timeout 20 worker",
      " stop api admin-control scheduler",
    ]);
    expect(result.stdout).toContain("Hoox Demo 发布完成：candidate");
  });

  it("账号查询结果无效或已有凭据不能登录时失败关闭（未应用新迁移回滚，已应用新迁移不回滚旧镜像）", () => {
    for (const [mode, rollsBack] of [
      ["account-lookup-invalid", true],
      ["existing-account-signin-failure", true],
      ["account-lookup-invalid-with-new-migration", false],
      ["existing-account-signin-failure-with-new-migration", false],
    ] as const) {
      const result = deploy(mode);
      expect(result.status, result.stderr).toBe(1);
      expect(result.log).not.toContain("curl signup");
      expect(result.log).toContain(" stop ");
      expect(result.stdout).not.toContain("Hoox Demo 发布完成：candidate");
      expect(result.stderr).toContain(
        mode.startsWith("account-lookup-invalid") ? "账号存在性检查失败" : "HTTP 401",
      );
      if (rollsBack) {
        expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/previous@sha256:previous");
        expect(result.stderr).toContain("已尝试恢复上一应用版本");
      } else {
        expect(result.log).not.toContain("up image=test/previous@sha256:previous");
        expect(result.composeEnv).toContain("HOOX_DEMO_IMAGE=test/candidate@sha256:candidate");
        expect(result.stderr).toContain("不再自动回滚旧镜像");
        expect(result.stderr).toContain("前向修复");
      }
    }
  });

  it("发布前后备份已有运行配置，只保留完整快照且权限受限", () => {
    const result = deploy("config-export");
    expect(result.status, result.stderr).toBe(0);
    const directory = join(result.root, "shared/runtime-config");
    const latest = readFileSync(join(directory, "latest.sql"), "utf8");
    expect(latest).toBe(
      [
        "INSERT INTO test_schema.app_users VALUES (1);",
        "INSERT INTO test_schema.admin_control_config_revisions VALUES (1);",
        "UPDATE test_schema.admin_control_generation SET generation=5;",
        "",
      ].join("\n"),
    );
    expect(result.stdout).toContain("已备份 Demo 运行配置：before-deploy");
    expect(result.stdout).toContain("已备份 Demo 运行配置：after-deploy");
    expect(readdirSync(directory).filter((name) => name.startsWith(".candidate"))).toEqual([]);
    if (process.platform !== "win32") {
      expect(statSync(join(directory, "latest.sql")).mode & 0o777).toBe(0o600);
    }
    expect(result.log).not.toContain("config restore");
  });

  it("备份导出失败时告警并保留上一份备份，不阻断发布", () => {
    const result = deploy("config-export-dump-failure", (root) => {
      mkdirSync(join(root, "shared/runtime-config"));
      writeFileSync(join(root, "shared/runtime-config/latest.sql"), "previous\n");
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("运行配置备份失败");
    expect(readFileSync(join(result.root, "shared/runtime-config/latest.sql"), "utf8")).toBe(
      "previous\n",
    );
    expect(result.stdout).toContain("Hoox Demo 发布完成：candidate");
  });

  it("迁移后新库没有配置时在启动应用前单事务恢复备份", () => {
    const result = deploy("config-restore", (root) => {
      mkdirSync(join(root, "shared/runtime-config"));
      writeFileSync(join(root, "shared/runtime-config/latest.sql"), "SELECT 'restored';\n");
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("已从备份恢复 Demo 运行配置");
    const restore = result.log.indexOf("config restore SELECT 'restored';");
    expect(restore).toBeGreaterThan(result.log.indexOf("run --rm migrate"));
    expect(restore).toBeLessThan(result.log.indexOf("up -d api web"));
  });

  it("新库已有配置或没有备份时不执行恢复", () => {
    for (const mode of ["config-export", "success"]) {
      const result = deploy(mode, (root) => {
        mkdirSync(join(root, "shared/runtime-config"));
        writeFileSync(join(root, "shared/runtime-config/latest.sql"), "SELECT 1;\n");
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.log).not.toContain("config restore");
    }
  });

  it.each([0, 31])("远端 logout 返回 %i 后仍清理临时 Docker 配置与 Runner 私钥", (logoutStatus) => {
    const root = mkdtempSync(join(tmpdir(), "hoox-demo-cleanup-test-"));
    temporaryRoots.push(root);
    const sshDirectory = join(root, ".ssh");
    const dockerDirectory = join(root, "docker");
    mkdirSync(sshDirectory);
    mkdirSync(dockerDirectory);
    const key = join(sshDirectory, "hoox-demo");
    writeFileSync(key, "test-placeholder-key");
    writeFileSync(join(dockerDirectory, "config.json"), '{"auths":{"ghcr.io":{}}}');
    const workflow = readFileSync(
      new URL("../../.github/workflows/cd-demo.yml", import.meta.url),
      "utf8",
    );
    const cleanup = workflow
      .match(/ {6}- name: 清理发布凭据[\s\S]*? {8}run: \|\n([\s\S]*)$/u)?.[1]
      ?.replace(/^ {10}/gmu, "")
      .replaceAll("$HOME", "$FIXTURE_HOME");
    expect(cleanup).toBeDefined();
    const script = join(root, "cleanup.sh");
    writeFileSync(
      script,
      `docker() { return "$MOCK_LOGOUT_STATUS"; }
export -f docker
ssh() { shift 3; "$@"; }
${cleanup}`,
    );
    const result = spawnSync(bash, [script], {
      env: {
        ...process.env,
        FIXTURE_HOME: root,
        SSH_HOST: "example.invalid",
        SSH_USER: "test_user",
        REMOTE_DOCKER_CONFIG: dockerDirectory,
        MOCK_LOGOUT_STATUS: String(logoutStatus),
      },
      encoding: "utf8",
      timeout: 15_000,
    });
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(logoutStatus);
    expect(existsSync(key)).toBe(false);
    expect(existsSync(dockerDirectory)).toBe(false);
  });
});
