import { resolve } from "node:path";
import {
  MANAGED_OFFICE_SKILL_KEYS,
  type ManagedOfficeSkillKey,
  publishManagedOfficeSkills,
} from "./managed-office-skills-publisher.js";
import { createPostgresPool, probePostgres } from "./postgres.js";

const skillsRoot = process.argv[2];
const selectedKeys = parseKeys(process.argv[3]);

if (skillsRoot === undefined || skillsRoot.trim().length === 0) {
  console.error("内置文档 Skills 发布失败：缺少固定来源根目录（如 runtime-ts/managed-skills）");
  process.exitCode = 2;
} else if (selectedKeys === undefined) {
  console.error(
    `内置文档 Skills 发布失败：技能列表无效，仅支持 ${MANAGED_OFFICE_SKILL_KEYS.join(",")}`,
  );
  process.exitCode = 2;
} else {
  const configuration = readConfiguration(process.env);
  if (configuration === undefined) {
    console.error("内置文档 Skills 发布失败：缺少数据库或 Skill 发布对象存储配置");
    process.exitCode = 2;
  } else {
    const pool = createPostgresPool({
      connectionString: configuration.databaseUrl,
      applicationName: "hoox-managed-office-skills-publisher",
      schema: configuration.databaseSchema,
    });
    try {
      await probePostgres(pool, configuration.migratorRole);
      const published = await publishManagedOfficeSkills({
        skillsRoot: resolve(skillsRoot),
        pool,
        objectStorage: configuration.objectStorage,
        keys: selectedKeys,
      });
      for (const item of published) {
        console.log(
          `内置文档 Skill 已发布：key=${item.key} version=${item.version} files=${item.fileCount} package=${item.packageDigest}`,
        );
      }
    } catch {
      // 不输出底层异常，避免配置、对象引用或数据库响应进入日志。
      console.error("内置文档 Skills 发布失败：固定包、对象存储或数据库校验未通过");
      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  }
}

function parseKeys(raw: string | undefined): readonly ManagedOfficeSkillKey[] | undefined {
  if (raw === undefined || raw.trim().length === 0) return MANAGED_OFFICE_SKILL_KEYS;
  const requested = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (requested.length === 0) return undefined;
  const allowed = new Set<string>(MANAGED_OFFICE_SKILL_KEYS);
  if (requested.some((item) => !allowed.has(item))) return undefined;
  return Object.freeze([...new Set(requested)] as ManagedOfficeSkillKey[]);
}

function readConfiguration(source: NodeJS.ProcessEnv) {
  const databaseUrl = present(source.MIGRATION_DATABASE_URL);
  const databaseSchema = present(source.DATABASE_SCHEMA);
  const migratorRole = present(source.DATABASE_MIGRATOR_ROLE);
  const endpoint = present(source.SKILL_PUBLISHER_S3_ENDPOINT);
  const bucket = present(source.SKILL_PUBLISHER_S3_BUCKET);
  const region = present(source.SKILL_PUBLISHER_S3_REGION);
  const accessKeyId = present(source.SKILL_PUBLISHER_S3_ACCESS_KEY_ID);
  const secretAccessKey = present(source.SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY);
  const forcePathStyle = source.SKILL_PUBLISHER_S3_FORCE_PATH_STYLE;
  if (
    databaseUrl === undefined ||
    databaseSchema === undefined ||
    migratorRole === undefined ||
    endpoint === undefined ||
    bucket === undefined ||
    region === undefined ||
    accessKeyId === undefined ||
    secretAccessKey === undefined ||
    (forcePathStyle !== "true" && forcePathStyle !== "false")
  ) {
    return undefined;
  }
  return Object.freeze({
    databaseUrl,
    databaseSchema,
    migratorRole,
    objectStorage: Object.freeze({
      endpoint,
      bucket,
      region,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: forcePathStyle === "true",
    }),
  });
}

function present(value: string | undefined): string | undefined {
  return value === undefined || value.trim().length === 0 ? undefined : value;
}
