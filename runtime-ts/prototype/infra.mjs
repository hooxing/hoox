import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client, s3 } from "./deps.mjs";

export async function port() {
  const server = createServer();
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const selected = server.address().port;
  await new Promise((ok) => server.close(ok));
  return selected;
}

export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
export async function until(fn, timeout = 20000) {
  const start = Date.now();
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (Date.now() - start > timeout) throw error;
      await sleep(75);
    }
  }
}

export function objectClient(cfg) {
  return new s3.S3Client({
    region: "us-east-1",
    endpoint: cfg.s3url,
    forcePathStyle: true,
    credentials: { accessKeyId: cfg.objectUser, secretAccessKey: cfg.objectPassword },
  });
}
export async function startInfrastructure(dir, children, capability) {
  const pgBin = process.env.PROTO_PGBIN || join(homedir(), ".local/pgsql17/bin");
  const minio =
    process.env.PROTO_MINIO ||
    join(homedir(), ".local/minio-src/minio-RELEASE.2025-04-22T22-12-26Z");
  const pgPort = await port();
  const s3Port = await port();
  const pgdata = join(dir, "postgres");
  const baseEnv = { PATH: process.env.PATH, HOME: dir, LC_ALL: "C" };
  const password = () => randomBytes(28).toString("hex");
  const cfg = {
    dir,
    pgPort,
    s3url: `http://127.0.0.1:${s3Port}`,
    objectUser: password(),
    objectPassword: password(),
    apiPassword: password(),
    workerPassword: password(),
    ownerPassword: password(),
    bucket: "prototype-files",
  };
  await access(minio);
  await writeFile(join(dir, "pg-pass"), `${cfg.ownerPassword}\n`, { mode: 0o600 });
  execFileSync(
    join(pgBin, "initdb"),
    [
      "-D",
      pgdata,
      "-U",
      "proto_owner",
      "--encoding=UTF8",
      "--auth=scram-sha-256",
      "--pwfile",
      join(dir, "pg-pass"),
    ],
    { env: baseEnv, stdio: "ignore" },
  );
  await unlink(join(dir, "pg-pass"));
  function launch(file, args, env) {
    const child = spawn(file, args, { env, stdio: "ignore" });
    children.add(child);
    return child;
  }
  launch(
    join(pgBin, "postgres"),
    ["-D", pgdata, "-p", String(pgPort), "-h", "127.0.0.1", "-k", dir],
    baseEnv,
  );
  const owner = await until(async () => {
    const c = new Client({
      host: "127.0.0.1",
      port: pgPort,
      database: "postgres",
      user: "proto_owner",
      password: cfg.ownerPassword,
    });
    await c.connect();
    return c;
  });
  try {
    await owner.query(`create role proto_api login password '${cfg.apiPassword}'`);
    await owner.query(`create role proto_worker login password '${cfg.workerPassword}'`);
    await owner.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
    await owner.query("insert into releases values ($1,$2)", ["prototype-v1", capability]);
  } finally {
    await owner.end();
  }
  await mkdir(join(dir, "objects"));
  launch(
    minio,
    [
      "server",
      "--address",
      `127.0.0.1:${s3Port}`,
      "--console-address",
      `127.0.0.1:${await port()}`,
      join(dir, "objects"),
    ],
    {
      ...baseEnv,
      MINIO_ROOT_USER: cfg.objectUser,
      MINIO_ROOT_PASSWORD: cfg.objectPassword,
      MINIO_BROWSER: "off",
    },
  );
  await until(async () => {
    if (!(await fetch(`${cfg.s3url}/minio/health/ready`)).ok) throw Error("MinIO not ready");
  });
  const objects = objectClient(cfg);
  try {
    await objects.send(new s3.CreateBucketCommand({ Bucket: cfg.bucket }));
  } finally {
    objects.destroy();
  }
  delete cfg.ownerPassword;
  return cfg;
}
