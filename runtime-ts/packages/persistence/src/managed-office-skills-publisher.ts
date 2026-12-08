import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import {
  type SkillPublicationMetadata,
  type SkillPublicationUploadFile,
  type ValidatedSkillPublicationPackage,
  validateSkillPublicationPackage,
} from "@hoox/skill";
import type { Pool, PoolClient } from "pg";
import {
  S3StableSkillPublisher,
  type StoredSkillPublicationPackage,
} from "./skill-publication-object-store.js";

const UPSTREAM_SOURCE_URL = "https://github.com/anthropics/skills";
const UPSTREAM_SOURCE_REVISION = "c82f95bc9d46711013adb11f692bcd915f559ce0";
const OFFICE_SKILLS_COMPATIBILITY =
  "Hoox hoox-office-base / hoox-office-browser（Python 3.12 + Node 22 + LibreOffice + Noto CJK）";

export const MANAGED_OFFICE_SKILL_KEYS = Object.freeze(["docx", "pptx", "xlsx", "pdf"] as const);
export type ManagedOfficeSkillKey = (typeof MANAGED_OFFICE_SKILL_KEYS)[number];

interface ManagedOfficeSkillSpec {
  readonly skillId: string;
  readonly key: ManagedOfficeSkillKey;
  readonly metadata: SkillPublicationMetadata;
  readonly requiredPaths: readonly string[];
}

const MANAGED_OFFICE_SKILL_SPECS: Readonly<Record<ManagedOfficeSkillKey, ManagedOfficeSkillSpec>> =
  Object.freeze({
    docx: Object.freeze({
      skillId: "skill_hoox_docx",
      key: "docx",
      metadata: Object.freeze({
        canonicalKey: "docx",
        displayName: "Word 文档处理（DOCX）",
        publisher: "Hoox",
        version: "1.0.0",
        description:
          "处理 Word 文档（.docx / .dotx）的创建、读取、编辑、批注、修订与版式自检，适配中英文排版与 hoox-office-base 沙箱。",
        compatibility: OFFICE_SKILLS_COMPATIBILITY,
        sourceUrl: UPSTREAM_SOURCE_URL,
        sourceRevision: UPSTREAM_SOURCE_REVISION,
        licenseSpdx: "Apache-2.0",
      }),
      requiredPaths: Object.freeze([
        "LICENSE.txt",
        "NOTICE",
        "SKILL.md",
        "scripts/office/soffice.py",
        "scripts/office/validate.py",
      ]),
    }),
    pptx: Object.freeze({
      skillId: "skill_hoox_pptx",
      key: "pptx",
      metadata: Object.freeze({
        canonicalKey: "pptx",
        displayName: "演示文稿制作（PPTX）",
        publisher: "Hoox",
        version: "1.0.0",
        description:
          "处理 PowerPoint 演示文稿（.pptx / .potx）的创建、解析、模板编辑、主题配色与视觉自检，适配中文幻灯片与 hoox-office-base 沙箱。",
        compatibility: OFFICE_SKILLS_COMPATIBILITY,
        sourceUrl: UPSTREAM_SOURCE_URL,
        sourceRevision: UPSTREAM_SOURCE_REVISION,
        licenseSpdx: "Apache-2.0",
      }),
      requiredPaths: Object.freeze([
        "LICENSE.txt",
        "NOTICE",
        "SKILL.md",
        "scripts/apply_theme.js",
        "scripts/slide_text.py",
        "scripts/office/soffice.py",
        "scripts/office/validate.py",
      ]),
    }),
    xlsx: Object.freeze({
      skillId: "skill_hoox_xlsx",
      key: "xlsx",
      metadata: Object.freeze({
        canonicalKey: "xlsx",
        displayName: "电子表格处理（XLSX）",
        publisher: "Hoox",
        version: "1.0.0",
        description:
          "处理电子表格（.xlsx / .xlsm / .xltx / .csv / .tsv）的创建、公式建模、数据清洗与 LibreOffice 公式重算校验。",
        compatibility: OFFICE_SKILLS_COMPATIBILITY,
        sourceUrl: UPSTREAM_SOURCE_URL,
        sourceRevision: UPSTREAM_SOURCE_REVISION,
        licenseSpdx: "Apache-2.0",
      }),
      requiredPaths: Object.freeze([
        "LICENSE.txt",
        "NOTICE",
        "SKILL.md",
        "scripts/recalc.py",
        "scripts/office/soffice.py",
      ]),
    }),
    pdf: Object.freeze({
      skillId: "skill_hoox_pdf",
      key: "pdf",
      metadata: Object.freeze({
        canonicalKey: "pdf",
        displayName: "PDF 文档处理",
        publisher: "Hoox",
        version: "1.0.0",
        description:
          "处理 PDF 文件的读取、文本/表格提取、合并、拆分、旋转、水印、表单填写与中英文排版生成（WeasyPrint / ReportLab / pypdf / pdfplumber / qpdf）。",
        compatibility: OFFICE_SKILLS_COMPATIBILITY,
        sourceUrl: UPSTREAM_SOURCE_URL,
        sourceRevision: UPSTREAM_SOURCE_REVISION,
        licenseSpdx: "Apache-2.0",
      }),
      requiredPaths: Object.freeze([
        "FORMS.md",
        "LICENSE.txt",
        "NOTICE",
        "REFERENCE.md",
        "SKILL.md",
        "scripts/check_fillable_fields.py",
        "scripts/convert_pdf_to_images.py",
      ]),
    }),
  });

interface ManagedOfficeObjectStorageConfiguration {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
}

interface ManagedOfficeSkillPackage extends ValidatedSkillPublicationPackage {
  readonly skillId: string;
  readonly key: ManagedOfficeSkillKey;
  readonly version: string;
}

interface PublishedManagedOfficeSkillResult {
  readonly key: ManagedOfficeSkillKey;
  readonly skillId: string;
  readonly version: string;
  readonly fileCount: number;
  readonly packageDigest: string;
}

/** 只接受仓库托管的四个固定文档 Skill 目录，并经 @hoox/skill 发布校验器逐文件校验。 */
export async function loadManagedOfficeSkillPackage(
  skillsRoot: string,
  key: ManagedOfficeSkillKey,
): Promise<ManagedOfficeSkillPackage> {
  const spec = MANAGED_OFFICE_SKILL_SPECS[key];
  const requestedDir = resolve(skillsRoot, key);
  const info = await lstat(requestedDir);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new TypeError(`内置文档 Skill 目录必须是普通目录：${key}`);
  }
  const root = await realpath(requestedDir);
  const paths = (await collectFiles(root, root)).sort((left, right) =>
    Buffer.from(left).compare(Buffer.from(right)),
  );
  const pathSet = new Set(paths);
  for (const required of spec.requiredPaths) {
    if (!pathSet.has(required)) {
      throw new TypeError(`内置文档 Skill ${key} 缺少必需文件：${required}`);
    }
  }
  const files: SkillPublicationUploadFile[] = await Promise.all(
    paths.map(async (path) => ({
      path,
      mediaType: mediaTypeFor(path),
      contentBase64: (await readFile(resolve(root, ...path.split("/")))).toString("base64"),
    })),
  );
  const validated = validateSkillPublicationPackage({ metadata: spec.metadata, files });
  return Object.freeze({
    ...validated,
    skillId: spec.skillId,
    key: spec.key,
    version: spec.metadata.version,
  });
}

/** 将仓库托管的文档 Skills（docx/pptx/xlsx/pdf）幂等发布到 Skill Center 对象库与目录表。 */
export async function publishManagedOfficeSkills(input: {
  readonly skillsRoot: string;
  readonly pool: Pool;
  readonly objectStorage: ManagedOfficeObjectStorageConfiguration;
  readonly keys?: readonly ManagedOfficeSkillKey[];
}): Promise<readonly PublishedManagedOfficeSkillResult[]> {
  const targetKeys = input.keys ?? MANAGED_OFFICE_SKILL_KEYS;
  const packages = await Promise.all(
    targetKeys.map((key) => loadManagedOfficeSkillPackage(input.skillsRoot, key)),
  );
  const objects = new S3StableSkillPublisher(input.objectStorage);
  try {
    const results: PublishedManagedOfficeSkillResult[] = [];
    for (const skill of packages) {
      const stored = await objects.publishPackage(skill);
      await publishCatalogRows(input.pool, skill, stored);
      results.push(
        Object.freeze({
          key: skill.key,
          skillId: skill.skillId,
          version: skill.version,
          fileCount: skill.files.length,
          packageDigest: skill.packageDigest,
        }),
      );
    }
    return Object.freeze(results);
  } finally {
    objects.close();
  }
}

async function collectFiles(root: string, directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    if (entry.name === ".DS_Store" || entry.name === "__pycache__") continue;
    const absolute = resolve(directory, entry.name);
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) throw new TypeError("内置文档 Skill 不允许包含符号链接");
    if (info.isDirectory()) {
      paths.push(...(await collectFiles(root, absolute)));
      continue;
    }
    if (!info.isFile()) throw new TypeError("内置文档 Skill 只允许包含普通文件");
    paths.push(relative(root, absolute).split(sep).join("/").normalize("NFC"));
  }
  return paths;
}

async function publishCatalogRows(
  pool: Pool,
  skill: ManagedOfficeSkillPackage,
  stored: StoredSkillPublicationPackage,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    const existing = await client.query<{
      readonly id: string;
      readonly canonical_key: string;
      readonly publisher: string;
    }>("SELECT id,canonical_key,publisher FROM skills WHERE id=$1 OR canonical_key=$2 FOR UPDATE", [
      skill.skillId,
      skill.metadata.canonicalKey,
    ]);
    const current = existing.rows[0];
    if (
      existing.rows.length > 1 ||
      (current !== undefined &&
        (current.id !== skill.skillId ||
          current.canonical_key !== skill.metadata.canonicalKey ||
          current.publisher !== skill.metadata.publisher))
    ) {
      throw new Error(`内置文档 Skill 目录键已被其他发布者占用：${skill.key}`);
    }
    if (current === undefined) {
      await client.query(
        `INSERT INTO skills(id,canonical_key,publisher,display_name,recommended_version,status)
         VALUES ($1,$2,$3,$4,$5,'active')`,
        [
          skill.skillId,
          skill.metadata.canonicalKey,
          skill.metadata.publisher,
          skill.metadata.displayName,
          skill.version,
        ],
      );
    }
    await client.query(
      `INSERT INTO skill_versions(
         skill_id,version,description,compatibility,package_digest,entrypoint_path,
         entrypoint_digest,package_blob_ref,security_status,status
       ) VALUES ($1,$2,$3,$4,$5,'SKILL.md',$6,$7,'verified','available')
       ON CONFLICT (skill_id,version) DO NOTHING`,
      [
        skill.skillId,
        skill.version,
        skill.metadata.description,
        skill.metadata.compatibility,
        skill.packageDigest,
        skill.entrypointDigest,
        stored.packageBlobRef,
      ],
    );
    await assertVersionMatches(client, skill, stored.packageBlobRef);
    for (const file of stored.files) {
      await client.query(
        `INSERT INTO skill_version_files(
           skill_id,skill_version,normalized_path,media_type,size_bytes,content_digest,blob_ref
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (skill_id,skill_version,normalized_path) DO NOTHING`,
        [
          skill.skillId,
          skill.version,
          file.path,
          file.mediaType,
          file.sizeBytes,
          file.contentDigest,
          file.blobRef,
        ],
      );
    }
    await assertFilesMatch(client, skill, stored);
    await client.query(
      `UPDATE skills
          SET publisher=$2,display_name=$3,recommended_version=$4,status='active',updated_at=clock_timestamp()
        WHERE id=$1`,
      [skill.skillId, skill.metadata.publisher, skill.metadata.displayName, skill.version],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function assertVersionMatches(
  client: PoolClient,
  skill: ManagedOfficeSkillPackage,
  packageBlobRef: string,
): Promise<void> {
  const result = await client.query<{
    readonly description: string;
    readonly compatibility: string;
    readonly package_digest: string;
    readonly entrypoint_path: string;
    readonly entrypoint_digest: string;
    readonly package_blob_ref: string;
    readonly security_status: string;
    readonly status: string;
  }>(
    `SELECT description,compatibility,package_digest,entrypoint_path,entrypoint_digest,
            package_blob_ref,security_status,status
       FROM skill_versions WHERE skill_id=$1 AND version=$2`,
    [skill.skillId, skill.version],
  );
  const row = result.rows[0];
  if (
    result.rows.length !== 1 ||
    row?.description !== skill.metadata.description ||
    row.compatibility !== skill.metadata.compatibility ||
    row.package_digest !== skill.packageDigest ||
    row.entrypoint_path !== "SKILL.md" ||
    row.entrypoint_digest !== skill.entrypointDigest ||
    row.package_blob_ref !== packageBlobRef ||
    row.security_status !== "verified" ||
    row.status !== "available"
  ) {
    throw new Error(`内置文档 Skill 固定版本与既有目录不一致：${skill.key}`);
  }
}

async function assertFilesMatch(
  client: PoolClient,
  skill: ManagedOfficeSkillPackage,
  stored: StoredSkillPublicationPackage,
): Promise<void> {
  const result = await client.query<{
    readonly normalized_path: string;
    readonly media_type: string;
    readonly size_bytes: string;
    readonly content_digest: string;
    readonly blob_ref: string;
  }>(
    `SELECT normalized_path,media_type,size_bytes::text,content_digest,blob_ref
       FROM skill_version_files WHERE skill_id=$1 AND skill_version=$2
       ORDER BY normalized_path COLLATE "C"`,
    [skill.skillId, skill.version],
  );
  if (result.rows.length !== stored.files.length) {
    throw new Error(`内置文档 Skill 文件清单与既有目录不一致：${skill.key}`);
  }
  for (const [index, expected] of stored.files.entries()) {
    const actual = result.rows[index];
    if (
      actual === undefined ||
      actual.normalized_path !== expected.path ||
      actual.media_type !== expected.mediaType ||
      Number(actual.size_bytes) !== expected.sizeBytes ||
      actual.content_digest !== expected.contentDigest ||
      actual.blob_ref !== expected.blobRef
    ) {
      throw new Error(`内置文档 Skill 文件清单与既有目录不一致：${skill.key}`);
    }
  }
}

function mediaTypeFor(path: string): string {
  const name = basename(path);
  if (name === "NOTICE") return "text/plain; charset=utf-8";
  if (path.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (path.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (path.endsWith(".py")) return "text/x-python; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".xml") || path.endsWith(".xsd")) return "application/xml; charset=utf-8";
  throw new TypeError(`内置文档 Skill 包含未登记媒体类型：${path}`);
}
