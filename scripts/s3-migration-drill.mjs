#!/usr/bin/env node
// MinIO → SeaweedFS 迁移演练脚本（供 GitHub Actions / 本地 Docker 运行）。
// 演练完整覆盖：
// 1. 使用固定摘要的 MinIO 等价镜像 + mc 初始化私密桶与两套凭据（runtime / skill）；
// 2. 用 Hoox 真实 S3 适配层灌入资源/产物/暂存/零字节/评测围栏/Skill 包/评测受保护副本/中文特殊键；
// 3. 启动真实 Nginx（复刻多域名 path-style 代理规则），验证迁移前签名下载与匿名 403；
// 4. 启动固定摘要的 SeaweedFS 4.53（独立卷 + 临时端口），在迁移中途发送 SIGKILL 强制中断；
// 5. 验证中断后处于部分迁移状态且 verify 必败，再重跑 sync 确认断点续传跳过已完成对象；
// 6. 全量校验（对象数、大小、正文 SHA-256、全部元数据、DB 键清单、两套凭据、条件写防覆盖围栏）；
// 7. 模拟切换端口到 SeaweedFS（不改动 Nginx 配置），验证多域名签名下载/预览与历史附件读取；
// 8. 模拟回退回未触碰的 MinIO 数据卷，验证全部原始对象与多域名签名下载立即可用。
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const MINIO_IMAGE =
  "dappros/minio@sha256:624bad2fe79a8613aa3c5c9b765ebcab365080b8445cf1b05c357cc7753725f0";
const MC_IMAGE =
  "heyvaldemar/minio-client@sha256:738912df80015b817bbd49bb8c6c0323de1b482e680098ab84b156816100954c";
const SEAWEEDFS_IMAGE =
  "chrislusf/seaweedfs:4.53@sha256:ccad23e18639c8b98cee17e7100b95830a06077b56d8e5b006d6dcf8ec5e94a0";
const NGINX_IMAGE =
  "nginx:1.24.0-alpine@sha256:77e5d4a6ad906c5d3793764085706577fa705b1dc6f244ea0241c4b5e2155385";

const BUCKET = "hoox-migration-drill";
const REGION = "us-east-1";
const MINIO_PORT = 19100;
const SEAWEED_TEMP_PORT = 19110;
const NGINX_HTTPS_PORT = 18443;
const DRILL_HOSTS = [
  "example.test",
  "app.example.test",
  "admin.example.test",
  "backup.example.test",
];

const ROOT_USER = "drill-placeholder-root";
const ROOT_PASSWORD = "drill-placeholder-root-secret";
const RUNTIME_KEY = "drill-placeholder-runtime";
const RUNTIME_SECRET = "drill-placeholder-runtime-secret";
const SKILL_KEY = "drill-placeholder-skill";
const SKILL_SECRET = "drill-placeholder-skill-secret";

const requireFromPersistence = createRequire(
  new URL("../runtime-ts/packages/persistence/package.json", import.meta.url),
);
const { PutObjectCommand, S3Client } = requireFromPersistence("@aws-sdk/client-s3");

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function runDocker(args, options = {}) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0 && !options.allowFailure) {
    const detail = options.capture ? `${result.stdout}\n${result.stderr}`.trim() : "";
    throw new Error(
      `docker ${args[0]} 失败（退出码 ${result.status}）${detail ? `：${detail}` : ""}`,
    );
  }
  return result;
}

function runCommand(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    env: options.env ?? process.env,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0 && !options.allowFailure) {
    const detail = options.capture ? `${result.stdout}\n${result.stderr}`.trim() : "";
    throw new Error(
      `${cmd} ${args[0]} 失败（退出码 ${result.status}）${detail ? `：${detail}` : ""}`,
    );
  }
  return result;
}

async function waitForHttp(url, expectedCheck, label, attempts = 60, onTimeout) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      await response.body?.cancel();
      if (expectedCheck(response.status)) return;
    } catch {
      // 等待容器监听端口就绪。
    }
    await delay(1_000);
  }
  onTimeout?.();
  throw new Error(`${label} 未在期限内就绪（${url}）`);
}

function curlHttpsThroughNginx(url, certPath, { host, expectStatus }) {
  const result = spawnSync(
    "curl",
    [
      "--silent",
      "--show-error",
      "--max-time",
      "15",
      "--cacert",
      certPath,
      "--connect-to",
      `${host}:443:127.0.0.1:${NGINX_HTTPS_PORT}`,
      "--dump-header",
      "-",
      url,
    ],
    { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new Error(`curl 访问 ${host} 失败：${result.stderr.toString("utf8").trim()}`);
  }
  const raw = result.stdout;
  const separator = Buffer.from("\r\n\r\n");
  const headerEnd = raw.indexOf(separator);
  if (headerEnd < 0) throw new Error("curl 响应缺少 HTTP 头分隔符");
  const headerBlock = raw.subarray(0, headerEnd).toString("utf8");
  const body = new Uint8Array(raw.subarray(headerEnd + separator.length));
  const [statusLine, ...headerLines] = headerBlock.split("\r\n");
  const statusMatch = /^HTTP\/\S+\s+(\d{3})/u.exec(statusLine ?? "");
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const headers = {};
  for (const line of headerLines) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
  }
  if (expectStatus !== undefined && status !== expectStatus) {
    throw new Error(`预期 HTTP ${expectStatus}（${host}），实际 HTTP ${status}`);
  }
  return { status, headers, body };
}

function createFakePromotionPort() {
  const authById = new Map();
  return {
    register(staged, stable, operationId, authorizationId) {
      const allocationId = randomUUID();
      const lifecycleId = randomUUID();
      authById.set(authorizationId, {
        tenantId: staged.tenantId,
        purpose: staged.purpose,
        sha256: staged.sha256,
        size: staged.size,
        incarnationId: stable.incarnationId,
        physicalObjectKey: stable.physicalObjectKey,
        lifecycleId,
        allocationId,
        generation: 1,
        mode: "new_after_deleted",
        authorizationId,
        operationId,
        referenceId: `ref-${operationId}`,
        stagingUploadId: staged.uploadId,
        stagingObjectKey: `agent-worker/tenants/${staged.tenantId}/staging/${staged.purpose}/${staged.uploadId}`,
      });
    },
    async claimPromotionExecution({ scope, authorization, attemptId }) {
      const record = authById.get(authorization.authorizationId);
      return {
        status: "copy_allowed",
        execution: {
          tenantId: scope.tenantId,
          operationId: authorization.operationId,
          authorizationId: authorization.authorizationId,
          executionId: randomUUID(),
          attemptId,
          generation: 1,
          phase: "claimed",
          incarnationId: record.incarnationId,
          physicalObjectKey: record.physicalObjectKey,
        },
      };
    },
    async resolveAuthorizedForCopy({ execution }) {
      return { status: "authorized", authorization: authById.get(execution.authorizationId) };
    },
    async markPromotionCopyIssued({ execution }) {
      return { status: "marked", execution: { ...execution, phase: "executing" } };
    },
    async completePromotionExecution() {},
  };
}

async function runDrill() {
  const [
    {
      RUNTIME_BLOB_OBJECT_PREFIX,
      createS3BlobStore,
      createS3EvaluationAttachmentObjectStore,
      createS3EvaluationProtectedCopyReadStore,
      probeS3BlobStore,
    },
    { S3StableSkillPublisher },
    { validateSkillPublicationPackage },
    { demoDownloadBlobsByHost },
    { listAllKeys },
  ] = await Promise.all([
    import("../runtime-ts/packages/persistence/dist/entrypoints/blob.js"),
    import("../runtime-ts/packages/persistence/dist/entrypoints/admin.js"),
    import("../runtime-ts/packages/skill/dist/index.js"),
    import("../runtime-ts/apps/api/dist/file-delivery.js"),
    import("./s3-migrate.mjs"),
  ]);

  const runSuffix = randomUUID().slice(0, 8);
  const workDir = await mkdtemp(join(tmpdir(), `hoox-s3-drill-${runSuffix}-`));
  // 容器内非 root 账号（如 SeaweedFS）需要遍历挂载目录读取只读配置文件。
  await chmod(workDir, 0o755);
  const networkName = `hoox-s3-drill-net-${runSuffix}`;
  const minioVolume = `hoox-s3-drill-minio-${runSuffix}`;
  const seaweedVolume = `hoox-s3-drill-seaweed-${runSuffix}`;
  const minioName = `hoox-drill-minio-${runSuffix}`;
  const seaweedName = `hoox-drill-seaweed-${runSuffix}`;
  const nginxName = `hoox-drill-nginx-${runSuffix}`;

  const report = {
    arch: process.arch,
    images: {
      minio: MINIO_IMAGE,
      mc: MC_IMAGE,
      seaweedfs: SEAWEEDFS_IMAGE,
      nginx: NGINX_IMAGE,
    },
    steps: {},
  };

  try {
    console.log("== 1. 创建隔离网络、双数据卷与自签多域名证书 ==");
    runDocker(["network", "create", networkName]);
    runDocker(["volume", "create", minioVolume]);
    runDocker(["volume", "create", seaweedVolume]);

    const certPath = join(workDir, "fullchain.pem");
    const keyPath = join(workDir, "privkey.pem");
    runCommand("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-subj",
      "/CN=example.test",
      "-addext",
      `subjectAltName=${DRILL_HOSTS.map((host) => `DNS:${host}`).join(",")}`,
    ]);

    const nginxConf = join(workDir, "nginx.conf");
    const hostMap = DRILL_HOSTS.map((host) => `${host} $host;`).join(" ");
    await writeFile(
      nginxConf,
      `events {}
http {
  map $host $hoox_drill_host {
    default example.test;
    ${hostMap}
  }
  server {
    listen 127.0.0.1:${NGINX_HTTPS_PORT} ssl;
    server_name ${DRILL_HOSTS.join(" ")};
    ssl_certificate /certs/fullchain.pem;
    ssl_certificate_key /certs/privkey.pem;
    location ^~ /${BUCKET}/ {
      proxy_pass http://127.0.0.1:${MINIO_PORT};
      proxy_set_header Host $hoox_drill_host;
      proxy_set_header X-Forwarded-Host "";
      proxy_set_header X-Forwarded-Proto https;
      proxy_request_buffering off;
      proxy_buffering off;
    }
  }
}
`,
    );

    const s3JsonPath = join(workDir, "s3.json");
    await writeFile(
      s3JsonPath,
      JSON.stringify({
        identities: [
          {
            name: "runtime",
            credentials: [{ accessKey: RUNTIME_KEY, secretKey: RUNTIME_SECRET }],
            actions: ["Admin", "Read", "List", "Tagging", "Write"],
          },
          {
            name: "skill",
            credentials: [{ accessKey: SKILL_KEY, secretKey: SKILL_SECRET }],
            actions: ["Admin", "Read", "List", "Tagging", "Write"],
          },
        ],
      }),
      { mode: 0o644 },
    );
    await chmod(s3JsonPath, 0o644);

    console.log("== 2. 启动 MinIO（等价旧镜像）并用 mc 初始化私密桶与两套用户 ==");
    runDocker([
      "run",
      "-d",
      "--name",
      minioName,
      "--network",
      networkName,
      "--network-alias",
      "minio",
      "-p",
      `127.0.0.1:${MINIO_PORT}:9000`,
      "-e",
      `MINIO_ROOT_USER=${ROOT_USER}`,
      "-e",
      `MINIO_ROOT_PASSWORD=${ROOT_PASSWORD}`,
      "-v",
      `${minioVolume}:/data`,
      MINIO_IMAGE,
      "server",
      "/data",
      "--console-address",
      ":9001",
    ]);
    await waitForHttp(
      `http://127.0.0.1:${MINIO_PORT}/minio/health/live`,
      (s) => s === 200,
      "MinIO",
    );

    runDocker([
      "run",
      "--rm",
      "--network",
      networkName,
      "--entrypoint",
      "/bin/sh",
      MC_IMAGE,
      "-ec",
      [
        `mc alias set runtime http://minio:9000 "${ROOT_USER}" "${ROOT_PASSWORD}"`,
        `mc mb --ignore-existing "runtime/${BUCKET}"`,
        `mc anonymous set none "runtime/${BUCKET}"`,
        `mc admin user add runtime "${RUNTIME_KEY}" "${RUNTIME_SECRET}"`,
        `mc admin policy attach runtime readwrite --user "${RUNTIME_KEY}"`,
        `mc admin user add runtime "${SKILL_KEY}" "${SKILL_SECRET}"`,
        `mc admin policy attach runtime readwrite --user "${SKILL_KEY}"`,
      ].join(" && "),
    ]);

    console.log("== 3. 使用 Hoox 真实存储适配层灌入多类对象数据 ==");
    const minioEndpoint = `http://127.0.0.1:${MINIO_PORT}`;
    const promotions = createFakePromotionPort();
    const createMinioBlobs = (publicEndpoint) =>
      createS3BlobStore(
        {
          endpoint: minioEndpoint,
          publicEndpoint,
          bucket: BUCKET,
          region: REGION,
          accessKeyId: RUNTIME_KEY,
          secretAccessKey: RUNTIME_SECRET,
          forcePathStyle: true,
          prefix: RUNTIME_BLOB_OBJECT_PREFIX,
          maxBlobSizeBytes: 16 * 1024 * 1024,
        },
        promotions,
      );
    const minioBlobs = createMinioBlobs("https://example.test");
    await probeS3BlobStore({
      endpoint: minioEndpoint,
      bucket: BUCKET,
      region: REGION,
      accessKeyId: RUNTIME_KEY,
      secretAccessKey: RUNTIME_SECRET,
      forcePathStyle: true,
      maxBlobSizeBytes: 16 * 1024 * 1024,
    });

    const expectedManifestLines = ["# physical_object_key\tsha256\tsize"];
    const tenantScope = { tenantId: "tenant_drill_alpha" };

    async function seedStable(purpose, mediaType, body, uploadSuffix) {
      const staged = await minioBlobs.putStaging({
        scope: tenantScope,
        purpose,
        uploadId: `upload-${uploadSuffix}`,
        body,
        mediaType,
      });
      const incarnationId = randomUUID();
      const physicalObjectKey = `${RUNTIME_BLOB_OBJECT_PREFIX}/stable/${tenantScope.tenantId}/${purpose}/sha256/${staged.sha256}/incarnations/${incarnationId}`;
      const stable = {
        kind: "stable",
        tenantId: tenantScope.tenantId,
        purpose,
        sha256: staged.sha256,
        size: staged.size,
        mediaType,
        incarnationId,
        physicalObjectKey,
      };
      const operationId = `op-${uploadSuffix}`;
      const authorizationId = randomUUID();
      promotions.register(staged, stable, operationId, authorizationId);
      const promoted = await minioBlobs.promote(tenantScope, staged, {
        tenantId: tenantScope.tenantId,
        operationId,
        authorizationId,
      });
      await minioBlobs.deleteStaging(tenantScope, staged);
      expectedManifestLines.push(
        `${promoted.physicalObjectKey}\t${promoted.sha256}\t${promoted.size}`,
      );
      return promoted;
    }

    // 历史对话附件（文本、PNG、大文件 4.5 MiB、零字节文件）+ 多用途 stable 对象。
    const historyAttachmentBody = Buffer.from("历史对话附件正文：包含中文与换行。\n第二行内容。\n");
    const historyAttachment = await seedStable(
      "resource",
      "text/plain",
      historyAttachmentBody,
      "hist-txt",
    );

    const pngBody = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex",
    );
    const previewImage = await seedStable("resource", "image/png", pngBody, "hist-png");

    const largeArtifactBody = randomBytes(4 * 1024 * 1024 + 321);
    const largeArtifact = await seedStable(
      "artifact",
      "application/octet-stream",
      largeArtifactBody,
      "large-art",
    );

    const zeroByteStable = await seedStable(
      "workspace",
      "application/octet-stream",
      new Uint8Array(0),
      "zero-ws",
    );
    await seedStable("trace", "application/json", Buffer.from('{"trace":"drill"}\n'), "trace-1");
    await seedStable("preview", "text/markdown", Buffer.from("# Preview\n"), "preview-1");

    // 额外批量对象（确保总对象数 >= 40，便于真实中途 SIGKILL 中断演练）。
    for (let index = 0; index < 26; index += 1) {
      await seedStable(
        "resource",
        "text/plain",
        Buffer.from(`batch-object-${index}-${randomBytes(4096).toString("hex")}`),
        `batch-${index}`,
      );
    }

    // 仅存在对象存储中的 staging 对象（模拟未提交或残留上传）+ 评测 staging 零字节围栏。
    const orphanStaging = await minioBlobs.putStaging({
      scope: tenantScope,
      purpose: "resource",
      uploadId: "orphan-staging-1",
      body: Buffer.from("staging-only-payload"),
      mediaType: "text/plain",
    });
    const evalStagingFenceRef = {
      kind: "staging",
      tenantId: tenantScope.tenantId,
      purpose: "resource",
      uploadId: `deliver-eval-${"a".repeat(64)}`,
      sha256: sha256Hex(new Uint8Array(0)),
      size: 0,
      mediaType: "application/octet-stream",
    };
    await minioBlobs.fenceEvaluationStaging(tenantScope, evalStagingFenceRef);

    // 评测受保护附件副本 + 评测保护副本围栏。
    const evalStore = createS3EvaluationAttachmentObjectStore({
      endpoint: minioEndpoint,
      bucket: BUCKET,
      region: REGION,
      accessKeyId: RUNTIME_KEY,
      secretAccessKey: RUNTIME_SECRET,
      forcePathStyle: true,
    });
    const evalIncarnation = randomUUID();
    const evalProtected = await evalStore.copyFromSource({
      sourcePhysicalObjectKey: historyAttachment.physicalObjectKey,
      expectedSourceTenantId: tenantScope.tenantId,
      sha256: historyAttachment.sha256,
      sizeBytes: historyAttachment.size,
      mediaType: historyAttachment.mediaType,
      incarnationId: evalIncarnation,
    });
    expectedManifestLines.push(
      `${evalProtected.physicalObjectKey}\t${historyAttachment.sha256}\t${historyAttachment.size}`,
    );
    const evalFenceKey = `${RUNTIME_BLOB_OBJECT_PREFIX}/stable/evaluation_catalog/evaluation/sha256/${"b".repeat(64)}/incarnations/${randomUUID()}`;
    await evalStore.fenceProtectedCopy(evalFenceKey);
    evalStore.close();

    // 使用独立 Skill Publisher 凭据发布规范 Skill 包。
    const skillPublisher = new S3StableSkillPublisher({
      endpoint: minioEndpoint,
      bucket: BUCKET,
      region: REGION,
      accessKeyId: SKILL_KEY,
      secretAccessKey: SKILL_SECRET,
      forcePathStyle: true,
    });
    const skillPackage = validateSkillPublicationPackage({
      metadata: {
        canonicalKey: "drill-skill",
        displayName: "演练 Skill",
        publisher: "Hoox",
        version: "1.0.0",
        description: "对象存储迁移演练用 Skill",
        compatibility: "runtime >= 1",
        sourceUrl: "https://example.invalid/skill",
        sourceRevision: randomUUID(),
        licenseSpdx: "Apache-2.0",
      },
      files: [
        {
          path: "SKILL.md",
          mediaType: "text/markdown",
          contentBase64: Buffer.from("# Drill Skill\n中文说明\n").toString("base64"),
        },
        {
          path: "data.txt",
          mediaType: "text/plain",
          contentBase64: Buffer.from("skill-asset-payload\n").toString("base64"),
        },
      ],
    });
    const publishedSkill = await skillPublisher.publishPackage(skillPackage);
    for (const file of publishedSkill.files) {
      const parsed = JSON.parse(file.blobRef);
      expectedManifestLines.push(
        `${parsed.physicalObjectKey}\t${file.contentDigest}\t${file.sizeBytes}`,
      );
    }
    const parsedManifestRef = JSON.parse(publishedSkill.packageBlobRef);
    expectedManifestLines.push(
      `${parsedManifestRef.physicalObjectKey}\t${skillPackage.packageDigest}\t${skillPackage.packageManifest.byteLength}`,
    );
    skillPublisher.close();

    // 额外写入一个包含中文、空格与特殊字符的对象键，验证特殊字符键迁移无损。
    const rawMinioClient = new S3Client({
      endpoint: minioEndpoint,
      region: REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: RUNTIME_KEY, secretAccessKey: RUNTIME_SECRET },
    });
    const specialKey = `${RUNTIME_BLOB_OBJECT_PREFIX}/special/中文 空格+%()_drill.txt`;
    const specialBody = Buffer.from("special-key-body\n");
    await rawMinioClient.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: specialKey,
        Body: specialBody,
        ContentLength: specialBody.byteLength,
        ContentType: "text/plain",
        CacheControl: "private, no-store",
        Metadata: { sha256: sha256Hex(specialBody) },
      }),
    );
    expectedManifestLines.push(
      `${specialKey}\t${sha256Hex(specialBody)}\t${specialBody.byteLength}`,
    );

    const expectedKeysPath = join(workDir, "expected-keys.tsv");
    await writeFile(expectedKeysPath, `${expectedManifestLines.join("\n")}\n`, "utf8");

    const initialKeys = await listAllKeys(rawMinioClient, BUCKET);
    console.log(
      `已向 MinIO 灌入 ${initialKeys.length} 个对象（含 staging/围栏/Skill/评测副本/大文件/特殊键）`,
    );
    report.steps.seed = {
      totalObjects: initialKeys.length,
      expectedManifestCount: expectedManifestLines.length - 1,
    };

    console.log(
      "== 4. 启动真实 Nginx（多域名 path-style），验证迁移前 MinIO 签名下载与匿名 403 ==",
    );
    runDocker([
      "run",
      "-d",
      "--name",
      nginxName,
      "--network",
      "host",
      "-v",
      `${nginxConf}:/etc/nginx/nginx.conf:ro`,
      "-v",
      `${workDir}:/certs:ro`,
      NGINX_IMAGE,
    ]);
    await delay(1_500);

    async function assertMultiDomainDownload(label, endpointUrl) {
      const storeFactory = (publicEndpoint) =>
        createS3BlobStore(
          {
            endpoint: endpointUrl,
            publicEndpoint,
            bucket: BUCKET,
            region: REGION,
            accessKeyId: RUNTIME_KEY,
            secretAccessKey: RUNTIME_SECRET,
            forcePathStyle: true,
            prefix: RUNTIME_BLOB_OBJECT_PREFIX,
            maxBlobSizeBytes: 16 * 1024 * 1024,
          },
          promotions,
        );
      const baseBlobs = storeFactory("https://example.test");
      const byHost = demoDownloadBlobsByHost({
        publicEndpoint: "https://example.test",
        trustedOrigins: DRILL_HOSTS.map((host) => `https://${host}`),
        create: storeFactory,
      });

      for (const host of DRILL_HOSTS) {
        const hostBlobs = byHost(host) ?? baseBlobs;
        const downloadUrl = await hostBlobs.presignDownload({
          scope: tenantScope,
          blob: historyAttachment,
          ttlSeconds: 120,
          responseMediaType: "text/plain",
          delivery: "artifact-download",
          downloadName: "历史附件'()*.txt",
        });
        const parsedDownload = new URL(downloadUrl);
        if (parsedDownload.host !== host) {
          throw new Error(`${label}：预期签名域名 ${host}，实际 ${parsedDownload.host}`);
        }
        const downloadRes = curlHttpsThroughNginx(downloadUrl, certPath, {
          host,
          expectStatus: 200,
        });
        if (sha256Hex(downloadRes.body) !== historyAttachment.sha256) {
          throw new Error(`${label}（${host}）：附件下载正文摘要不一致`);
        }
        if (downloadRes.headers["content-type"] !== "text/plain") {
          throw new Error(
            `${label}（${host}）：Content-Type 异常 ${downloadRes.headers["content-type"]}`,
          );
        }
        if (
          !(downloadRes.headers["content-disposition"] ?? "").startsWith(
            "attachment; filename*=UTF-8''",
          )
        ) {
          throw new Error(
            `${label}（${host}）：Content-Disposition 异常 ${downloadRes.headers["content-disposition"]}`,
          );
        }

        const previewUrl = await hostBlobs.presignDownload({
          scope: tenantScope,
          blob: previewImage,
          ttlSeconds: 120,
          responseMediaType: "image/png",
          delivery: "inline-preview",
        });
        const previewRes = curlHttpsThroughNginx(previewUrl, certPath, { host, expectStatus: 200 });
        if (sha256Hex(previewRes.body) !== previewImage.sha256) {
          throw new Error(`${label}（${host}）：内联预览正文摘要不一致`);
        }
        if (previewRes.headers["content-disposition"] !== "inline") {
          throw new Error(`${label}（${host}）：预览 Content-Disposition 异常`);
        }

        // 不带签名参数访问同一对象路径必须返回 403。
        const unsignedUrl = `${parsedDownload.origin}${parsedDownload.pathname}`;
        curlHttpsThroughNginx(unsignedUrl, certPath, { host, expectStatus: 403 });
      }
      console.log(
        `  [通过] ${label}：${DRILL_HOSTS.length} 个域名签名下载/预览与匿名 403 全部通过`,
      );
    }

    await assertMultiDomainDownload("迁移前（MinIO）", minioEndpoint);
    report.steps.preMigrationNginx = { passed: true, hosts: DRILL_HOSTS };

    console.log("== 5. 启动 SeaweedFS 4.53（独立卷 + 临时端口 19110）并探测健康检查工具 ==");
    function startSeaweedContainer(hostPort) {
      runDocker([
        "run",
        "-d",
        "--name",
        seaweedName,
        "-p",
        `127.0.0.1:${hostPort}:8333`,
        "-v",
        `${seaweedVolume}:/data`,
        "-v",
        `${workDir}:/etc/hoox-s3:ro`,
        SEAWEEDFS_IMAGE,
        "server",
        "-dir=/data",
        "-master.volumeSizeLimitMB=1024",
        "-volume.max=0",
        "-s3",
        "-s3.port=8333",
        "-s3.config=/etc/hoox-s3/s3.json",
      ]);
    }
    startSeaweedContainer(SEAWEED_TEMP_PORT);
    const seaweedTempEndpoint = `http://127.0.0.1:${SEAWEED_TEMP_PORT}`;
    await waitForHttp(
      `${seaweedTempEndpoint}/`,
      (s) => s > 0,
      "SeaweedFS",
      60,
      () => {
        runDocker(["ps", "-a", "--filter", `name=${seaweedName}`], { allowFailure: true });
        runDocker(["logs", "--tail", "80", seaweedName], { allowFailure: true });
      },
    );

    // 实测 SeaweedFS 镜像运行账号与可用探针命令（为正式 Compose healthcheck 提供实测证据）。
    const probeCheck = runDocker(
      [
        "exec",
        seaweedName,
        "sh",
        "-c",
        'id; for b in curl wget nc weed; do command -v $b >/dev/null 2>&1 && echo "bin:$b"; done; wget -q -O /dev/null --server-response http://127.0.0.1:8333/status 2>&1 | head -n 2 || true',
      ],
      { capture: true },
    );
    console.log(`  SeaweedFS 容器探针实测:\n${probeCheck.stdout.trim()}`);
    report.steps.seaweedProbe = probeCheck.stdout.trim();

    console.log("== 6. 演练 A：迁移中途 SIGKILL 强制中断 + 验证失败 + 断点续传重跑 ==");
    const migrateEnv = {
      ...process.env,
      S3_SRC_ENDPOINT: minioEndpoint,
      S3_SRC_BUCKET: BUCKET,
      S3_SRC_REGION: REGION,
      S3_SRC_ACCESS_KEY_ID: RUNTIME_KEY,
      S3_SRC_SECRET_ACCESS_KEY: RUNTIME_SECRET,
      S3_SRC_FORCE_PATH_STYLE: "true",
      S3_DST_ENDPOINT: seaweedTempEndpoint,
      S3_DST_BUCKET: BUCKET,
      S3_DST_REGION: REGION,
      S3_DST_ACCESS_KEY_ID: RUNTIME_KEY,
      S3_DST_SECRET_ACCESS_KEY: RUNTIME_SECRET,
      S3_DST_FORCE_PATH_STYLE: "true",
    };

    const killedAt = await new Promise((resolveKill, rejectKill) => {
      const child = spawn(
        process.execPath,
        [
          "scripts/s3-migrate.mjs",
          "sync",
          "--create-target-bucket",
          "--concurrency",
          "1",
          "--progress",
        ],
        { env: migrateEnv, stdio: ["ignore", "pipe", "pipe"] },
      );
      let progressCount = 0;
      let killed = false;
      child.stderr.on("data", (chunk) => {
        const lines = chunk.toString("utf8").split("\n").filter(Boolean);
        progressCount += lines.length;
        if (!killed && progressCount >= 8) {
          killed = true;
          child.kill("SIGKILL");
        }
      });
      child.on("error", rejectKill);
      child.on("exit", (code, signal) => {
        if (!killed) {
          rejectKill(new Error(`迁移进程在被中断前意外结束（code=${code}, signal=${signal}）`));
          return;
        }
        resolveKill({ progressCount, signal });
      });
    });

    const rawSeaweedTempClient = new S3Client({
      endpoint: seaweedTempEndpoint,
      region: REGION,
      forcePathStyle: true,
      credentials: { accessKeyId: RUNTIME_KEY, secretAccessKey: RUNTIME_SECRET },
    });
    const partialKeys = await listAllKeys(rawSeaweedTempClient, BUCKET);
    if (partialKeys.length === 0 || partialKeys.length >= initialKeys.length) {
      throw new Error(
        `中途中断后目标桶对象数应为真子集，实际 ${partialKeys.length}/${initialKeys.length}`,
      );
    }
    console.log(
      `  [通过] 已在进度 ~${killedAt.progressCount} 时 SIGKILL，目标桶当前 ${partialKeys.length}/${initialKeys.length} 个对象`,
    );

    const brokenVerify = runCommand(
      process.execPath,
      ["scripts/s3-migrate.mjs", "verify", "--expected-keys-file", expectedKeysPath],
      { env: migrateEnv, capture: true, allowFailure: true },
    );
    if (brokenVerify.status === 0) {
      throw new Error("部分迁移状态下 verify 必须失败，但实际返回 0");
    }
    console.log("  [通过] 部分迁移状态下 verify 如期失败并检出缺失对象");

    const resumedSync = runCommand(
      process.execPath,
      ["scripts/s3-migrate.mjs", "sync", "--concurrency", "4"],
      { env: migrateEnv, capture: true },
    );
    const resumedReport = JSON.parse(resumedSync.stdout);
    if (resumedReport.skipped < partialKeys.length || resumedReport.copied === 0) {
      throw new Error(`断点续传统计异常：${resumedSync.stdout}`);
    }
    console.log(
      `  [通过] 断点续传重跑完成：skipped=${resumedReport.skipped}, copied=${resumedReport.copied}, total=${resumedReport.totalObjects}`,
    );
    report.steps.interruptAndResume = {
      partialObjectsAfterSigkill: partialKeys.length,
      totalObjects: initialKeys.length,
      verifyRejectedPartial: true,
      resumedSkipped: resumedReport.skipped,
      resumedCopied: resumedReport.copied,
    };

    console.log(
      "== 7. 演练 B：全量校验（数量/大小/SHA-256/元数据/DB 清单）+ Hoox 适配层读写校验 ==",
    );
    const verifiedRun = runCommand(
      process.execPath,
      [
        "scripts/s3-migrate.mjs",
        "verify",
        "--concurrency",
        "4",
        "--expected-keys-file",
        expectedKeysPath,
      ],
      { env: migrateEnv, capture: true },
    );
    const verifiedReport = JSON.parse(verifiedRun.stdout);
    if (!verifiedReport.ok || verifiedReport.verifiedCount !== initialKeys.length) {
      throw new Error(`全量校验未通过：${verifiedRun.stdout}`);
    }
    console.log(
      `  [通过] 全量校验通过：${verifiedReport.verifiedCount}/${verifiedReport.sourceCount} 个对象，总计 ${verifiedReport.totalBytesVerified} 字节`,
    );

    // 用 Hoox 真实适配层直接读取迁移后的各类对象（含两套凭据和围栏条件写语义）。
    const seaweedBlobs = createS3BlobStore(
      {
        endpoint: seaweedTempEndpoint,
        publicEndpoint: "https://example.test",
        bucket: BUCKET,
        region: REGION,
        accessKeyId: RUNTIME_KEY,
        secretAccessKey: RUNTIME_SECRET,
        forcePathStyle: true,
        prefix: RUNTIME_BLOB_OBJECT_PREFIX,
        maxBlobSizeBytes: 16 * 1024 * 1024,
      },
      promotions,
    );
    const readLarge = await seaweedBlobs.getBytes(tenantScope, largeArtifact);
    if (sha256Hex(readLarge) !== largeArtifact.sha256) throw new Error("大文件读取摘要不一致");
    const readZero = await seaweedBlobs.getBytes(tenantScope, zeroByteStable);
    if (readZero.byteLength !== 0) throw new Error("零字节对象读取长度异常");
    const readOrphanStaging = await seaweedBlobs.getBytes(tenantScope, orphanStaging);
    if (sha256Hex(readOrphanStaging) !== orphanStaging.sha256) {
      throw new Error("staging 对象读取摘要不一致");
    }

    // 确认迁移后的零字节评测围栏依然拦截迟到的条件写入（If-None-Match: *）。
    let fenceBlocked = false;
    try {
      await seaweedBlobs.putEvaluationStaging({
        scope: tenantScope,
        purpose: "resource",
        uploadId: evalStagingFenceRef.uploadId,
        body: Buffer.from("late-write-must-fail"),
        mediaType: "text/plain",
      });
    } catch (error) {
      if (error?.code === "BLOB_PRECONDITION_FAILED") fenceBlocked = true;
      else throw error;
    }
    if (!fenceBlocked) throw new Error("迁移后的评测围栏未拦截条件写入");

    const seaweedEvalReader = createS3EvaluationProtectedCopyReadStore({
      endpoint: seaweedTempEndpoint,
      bucket: BUCKET,
      region: REGION,
      accessKeyId: RUNTIME_KEY,
      secretAccessKey: RUNTIME_SECRET,
      forcePathStyle: true,
    });
    const readEvalCopy = await seaweedEvalReader.readProtectedCopy({
      physicalObjectKey: evalProtected.physicalObjectKey,
      expectedSha256: historyAttachment.sha256,
      expectedSizeBytes: historyAttachment.size,
    });
    if (sha256Hex(readEvalCopy) !== historyAttachment.sha256) {
      throw new Error("评测受保护副本读取摘要不一致");
    }
    seaweedEvalReader.close();

    const seaweedSkillPublisher = new S3StableSkillPublisher({
      endpoint: seaweedTempEndpoint,
      bucket: BUCKET,
      region: REGION,
      accessKeyId: SKILL_KEY,
      secretAccessKey: SKILL_SECRET,
      forcePathStyle: true,
    });
    await seaweedSkillPublisher.probe();
    for (const file of publishedSkill.files) {
      await seaweedSkillPublisher.read({
        blobRef: file.blobRef,
        expectedDigest: file.contentDigest,
        expectedSizeBytes: file.sizeBytes,
      });
    }
    seaweedSkillPublisher.close();
    rawSeaweedTempClient.destroy();
    console.log(
      "  [通过] Hoox BlobStore / SkillPublisher（独立凭据）/ EvaluationAttachment / 围栏条件写全部通过",
    );
    report.steps.fullVerification = {
      ok: verifiedReport.ok,
      verifiedCount: verifiedReport.verifiedCount,
      totalBytesVerified: verifiedReport.totalBytesVerified,
      fenceConditionalWriteBlocked: fenceBlocked,
      skillCredentialVerified: true,
    };

    console.log(
      "== 8. 演练 C：停 MinIO、切端口 19100 到 SeaweedFS（不改 Nginx），验证多域名签名下载 ==",
    );
    runDocker(["stop", minioName]);
    runDocker(["rm", "-f", seaweedName]);
    startSeaweedContainer(MINIO_PORT);
    await waitForHttp(`http://127.0.0.1:${MINIO_PORT}/`, (s) => s > 0, "切换后的 SeaweedFS");
    await assertMultiDomainDownload(
      "切换后（SeaweedFS，零改动 Nginx）",
      `http://127.0.0.1:${MINIO_PORT}`,
    );
    report.steps.cutoverNginx = { passed: true, nginxConfigModified: false, hosts: DRILL_HOSTS };

    console.log(
      "== 9. 演练 D：模拟回退——停 SeaweedFS、拉起原 MinIO（未触碰卷），验证数据与下载恢复 ==",
    );
    runDocker(["stop", seaweedName]);
    runDocker(["start", minioName]);
    await waitForHttp(
      `http://127.0.0.1:${MINIO_PORT}/minio/health/live`,
      (s) => s === 200,
      "回退后的 MinIO",
    );
    const keysAfterRollback = await listAllKeys(rawMinioClient, BUCKET);
    if (keysAfterRollback.length !== initialKeys.length) {
      throw new Error(
        `回退后 MinIO 对象数变化：预期 ${initialKeys.length}，实际 ${keysAfterRollback.length}`,
      );
    }
    await assertMultiDomainDownload("回退后（原 MinIO 卷）", `http://127.0.0.1:${MINIO_PORT}`);
    rawMinioClient.destroy();
    report.steps.rollback = {
      passed: true,
      minioObjectCount: keysAfterRollback.length,
      minioVolumeUntouched: true,
    };

    console.log("\n=== 迁移演练全部通过 ===");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    runDocker(["rm", "-f", nginxName, seaweedName, minioName], {
      allowFailure: true,
      capture: true,
    });
    runDocker(["volume", "rm", "-f", minioVolume, seaweedVolume], {
      allowFailure: true,
      capture: true,
    });
    runDocker(["network", "rm", networkName], { allowFailure: true, capture: true });
    await rm(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runDrill().catch((error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = 1;
  });
}
