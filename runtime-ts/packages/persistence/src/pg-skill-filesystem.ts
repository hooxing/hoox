import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import {
  assertSkillFilesystemEntry,
  assertSkillFilesystemFile,
  assertSkillFilesystemSegment,
  SKILL_FILESYSTEM_METADATA_FILE,
  type SkillFilesystemCatalog,
  type SkillFilesystemEntry,
  type SkillFilesystemFile,
  type SkillFilesystemSnapshotCatalog,
} from "@hoox/skill";
import type { Pool, PoolClient } from "pg";
import { mapPersistenceError } from "./errors.js";
import { withTenantTransaction } from "./postgres.js";

const canonicalKeyPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const versionPattern = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/u;
const maxPackageFiles = 256;
const maxSegments = 258;
const maxRelativePathBytes = 1_024;

interface SkillKeyRow {
  readonly canonical_key: string;
}

interface SkillMetadataRow {
  readonly canonical_key: string;
  readonly display_name: string;
  readonly publisher: string;
  readonly description: string;
  readonly recommended_version: string;
  readonly compatibility: string;
  readonly security_status: "verified" | "restricted";
}

interface SkillVersionRow {
  readonly version: string;
}

interface SkillFileRow {
  readonly normalized_path: string;
  readonly media_type: string;
  readonly size_bytes: string;
  readonly content_digest: string;
  readonly blob_ref: string;
}

interface SnapshotVersionRow extends SkillMetadataRow, SkillVersionRow {
  readonly files: readonly SkillFileRow[] | null;
}

interface MarketMetadata {
  readonly row: SkillMetadataRow;
  readonly versions: readonly string[];
  readonly body: Uint8Array;
  readonly digest: string;
}

export async function readRunAgentSkillPackages(
  client: PoolClient,
  input: { readonly tenantId: string; readonly threadId: string; readonly runId: string },
): Promise<readonly (readonly [string, string])[]> {
  const result = await client.query<{
    readonly canonical_key: string;
    readonly skill_version: string;
  }>(
    `SELECT DISTINCT item.canonical_key,item.skill_version
     FROM run_skill_snapshot_items item
     JOIN runs run ON run.tenant_id=item.tenant_id AND run.id=item.run_id
    WHERE item.tenant_id=$1 AND run.thread_id=$2 AND item.run_id=$3 AND item.source='agent'
    ORDER BY item.canonical_key,item.skill_version`,
    [input.tenantId, input.threadId, input.runId],
  );
  return result.rows.map(
    ({ canonical_key, skill_version }) => [canonical_key, skill_version] as const,
  );
}

/**
 * 该空间明确停用、且不是本次运行 Agent 自带的 Skill；运行的市场目录不展示它们。
 * 安装表按成员身份做行级隔离，这里在当前事务内以本次运行的发起用户读取。
 */
export async function readRunHiddenSkillKeys(
  client: PoolClient,
  input: { readonly tenantId: string; readonly runId: string },
): Promise<readonly string[]> {
  await client.query(
    `SELECT set_config('app.user_id',user_id,true) FROM run_skill_snapshots
      WHERE tenant_id=$1 AND run_id=$2`,
    [input.tenantId, input.runId],
  );
  const result = await client.query<SkillKeyRow>(
    `SELECT skill.canonical_key
       FROM tenant_skill_installations installation
       JOIN skills skill ON skill.id=installation.skill_id
      WHERE installation.tenant_id=$1 AND installation.status='disabled'
        AND NOT EXISTS (
          SELECT 1 FROM run_skill_snapshot_items item
           WHERE item.tenant_id=$1 AND item.run_id=$2 AND item.source='agent'
             AND item.canonical_key=skill.canonical_key
        )
      ORDER BY skill.canonical_key COLLATE "C"`,
    [input.tenantId, input.runId],
  );
  return result.rows.map((row) => row.canonical_key);
}

/** 全局公开 Skill 市场投影；按运行过滤停用项由调用方完成。 */
export class PgSkillFilesystemCatalog
  implements SkillFilesystemCatalog, SkillFilesystemSnapshotCatalog
{
  constructor(private readonly pool: Pool) {}

  async listAgentPackages(input: {
    readonly tenantId: Parameters<SkillFilesystemCatalog["listDirectory"]>[0]["tenantId"];
    readonly threadId: string;
    readonly runId: string;
  }): Promise<readonly (readonly [string, string])[]> {
    return await withTenantTransaction(
      this.pool,
      input,
      async (client) => {
        return readRunAgentSkillPackages(client, input);
      },
      { readOnly: true },
    );
  }

  async listHiddenSkillKeys(input: {
    readonly tenantId: Parameters<SkillFilesystemCatalog["listDirectory"]>[0]["tenantId"];
    readonly runId: string;
  }): Promise<readonly string[]> {
    return await withTenantTransaction(
      this.pool,
      input,
      (client) => readRunHiddenSkillKeys(client, input),
      { readOnly: true },
    );
  }

  async listSnapshotFiles(
    input: Parameters<SkillFilesystemSnapshotCatalog["listSnapshotFiles"]>[0],
  ) {
    const pinned = "packages" in input;
    const filter = pinned
      ? "(skill.canonical_key,version.version) IN (SELECT * FROM unnest($1::text[], $2::text[]))"
      : "skill.canonical_key <> ALL($1::text[])";
    const values = pinned
      ? [input.packages.map(([key]) => key), input.packages.map(([, version]) => version)]
      : [input.hiddenKeys];
    try {
      input.signal?.throwIfAborted();
      const rows = await withTenantTransaction(
        this.pool,
        { tenantId: input.tenantId },
        async (client) => {
          // 每个版本额外取一项以识别超限。没有文件的可用版本仍须出现在市场元数据中。
          const result = await client.query<SnapshotVersionRow>(
            `SELECT skill.canonical_key,skill.display_name,skill.publisher,
                  recommended.description,skill.recommended_version,
                  recommended.compatibility,recommended.security_status,version.version,
                  (SELECT json_agg(descriptor) FROM (
                     SELECT file.normalized_path,file.media_type,file.size_bytes::text,
                            file.content_digest,file.blob_ref
                       FROM skill_version_files file
                      WHERE file.skill_id=version.skill_id AND file.skill_version=version.version
                      LIMIT ${maxPackageFiles + 1}
                  ) descriptor) AS files
             FROM skills skill
             JOIN skill_versions recommended
               ON recommended.skill_id=skill.id AND recommended.version=skill.recommended_version
              AND recommended.status='available'
             JOIN skill_versions version ON version.skill_id=skill.id AND version.status='available'
            WHERE skill.status='active' AND ${filter}
            ORDER BY skill.canonical_key COLLATE "C",version.version COLLATE "C"`,
            values,
          );
          return result.rows;
        },
        { readOnly: true },
      );
      return await snapshotFiles(rows, pinned, input.signal);
    } catch (error) {
      input.signal?.throwIfAborted();
      throw mapPersistenceError(error, "列出 Skill 快照文件");
    }
  }

  async listDirectory(
    input: Parameters<SkillFilesystemCatalog["listDirectory"]>[0],
  ): Promise<readonly SkillFilesystemEntry[] | undefined> {
    const segments = validSegments(input.segments);
    if (segments === undefined) return undefined;
    try {
      return await withTenantTransaction(
        this.pool,
        { tenantId: input.tenantId },
        async (client) => {
          if (segments.length === 0) return listMarketSkills(client);
          const canonicalKey = segments[0];
          if (canonicalKey === undefined || !canonicalKeyPattern.test(canonicalKey)) {
            return undefined;
          }
          if (segments.length === 1) return listSkillVersions(client, canonicalKey);
          const version = segments[1];
          if (version === undefined || !versionPattern.test(version)) return undefined;
          const files = await listVersionFiles(client, canonicalKey, version);
          if (files.length === 0) return undefined;
          return packageDirectoryEntries(files, segments.slice(2));
        },
        { readOnly: true },
      );
    } catch (error) {
      throw mapPersistenceError(error, "列出 Skill 虚拟文件系统");
    }
  }

  async resolveFile(
    input: Parameters<SkillFilesystemCatalog["resolveFile"]>[0],
  ): Promise<SkillFilesystemFile | undefined> {
    const segments = validSegments(input.segments);
    if (segments === undefined || segments.length < 2) return undefined;
    const canonicalKey = segments[0];
    if (canonicalKey === undefined || !canonicalKeyPattern.test(canonicalKey)) return undefined;
    try {
      return await withTenantTransaction(
        this.pool,
        { tenantId: input.tenantId },
        async (client) => {
          if (segments.length === 2 && segments[1] === SKILL_FILESYSTEM_METADATA_FILE) {
            const metadata = await readMarketMetadata(client, canonicalKey);
            return metadata === undefined ? undefined : inlineMetadataFile(metadata);
          }
          const version = segments[1];
          if (version === undefined || !versionPattern.test(version) || segments.length < 3) {
            return undefined;
          }
          const relativePath = segments.slice(2).join("/");
          if (Buffer.byteLength(relativePath, "utf8") > maxRelativePathBytes) return undefined;
          const result = await client.query<SkillFileRow>(
            `${versionFilesQuery}
               AND file.normalized_path=$3`,
            [canonicalKey, version, relativePath],
          );
          const row = result.rows[0];
          return row === undefined ? undefined : blobFile(row);
        },
        { readOnly: true },
      );
    } catch (error) {
      throw mapPersistenceError(error, "解析 Skill 虚拟文件系统路径");
    }
  }
}

type PackageEntry =
  | { readonly name: string; readonly children: Map<string, PackageEntry> }
  | { readonly name: string; readonly segments: readonly string[]; readonly row: SkillFileRow };

function indexPackage(files: readonly SkillFileRow[]) {
  if (files.length > maxPackageFiles) throw new Error("Skill 包文件数量无效");
  const root = new Map<string, PackageEntry>();
  for (const row of files) {
    const segments = row.normalized_path.split("/");
    // 目录深度包含包名与版本，不含最后的文件名。超深文件仍沿用 resolveFile 的跳过语义。
    const directoryDepth = 2 + (segments.length - 1);
    if (directoryDepth > maxSegments) throw new Error("Skill 快照目录深度超过上限");
    let entries = root;
    for (const [index, name] of segments.entries()) {
      assertSkillFilesystemSegment(name);
      const existing = entries.get(name);
      if (index === segments.length - 1) {
        if (existing) throw new Error("Skill 包文件与目录路径冲突");
        fileEntry(name, row);
        entries.set(name, { name, segments, row });
      } else {
        if (existing && !("children" in existing)) throw new Error("Skill 包文件与目录路径冲突");
        const child = existing ?? { name, children: new Map<string, PackageEntry>() };
        if (!existing) entries.set(name, child);
        entries = child.children;
      }
    }
  }
  return root;
}

async function snapshotFiles(
  rows: readonly SnapshotVersionRow[],
  pinned: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  let firstVersion = true;
  const output: { segments: readonly string[]; file: SkillFilesystemFile }[] = [];
  for (const [key, versions] of Map.groupBy(rows, (row) => row.canonical_key)) {
    const first = versions[0];
    if (!first || !canonicalKeyPattern.test(key)) continue;
    if (!pinned) {
      const metadata = marketMetadata(
        first,
        versions.map((row) => row.version),
      );
      output.push({
        segments: [key, SKILL_FILESYSTEM_METADATA_FILE],
        file: inlineMetadataFile(metadata),
      });
    }
    for (const { version, files } of versions) {
      // 事务和连接已经释放。版本之间让同一 Worker 的心跳与取消回调先执行。
      if (!firstVersion) await setImmediate();
      firstVersion = false;
      signal?.throwIfAborted();
      if (!files || !versionPattern.test(version)) continue;
      // 额度取决于逐级目录顺序，直接按完整路径排序会改变入选文件。
      const visit = (entries: Map<string, PackageEntry>) => {
        for (const entry of [...entries.values()].sort(compareEntries)) {
          if ("children" in entry) visit(entry.children);
          else if (
            entry.segments.length + 2 <= maxSegments &&
            Buffer.byteLength(entry.segments.join("/"), "utf8") <= maxRelativePathBytes
          ) {
            output.push({ segments: [key, version, ...entry.segments], file: blobFile(entry.row) });
          }
        }
      };
      visit(indexPackage(files));
    }
  }
  return output;
}

async function listMarketSkills(client: PoolClient): Promise<readonly SkillFilesystemEntry[]> {
  const result = await client.query<SkillKeyRow>(
    `SELECT skill.canonical_key
       FROM skills skill
       JOIN skill_versions recommended
         ON recommended.skill_id=skill.id AND recommended.version=skill.recommended_version
      WHERE skill.status='active' AND recommended.status='available'
      ORDER BY skill.canonical_key COLLATE "C"`,
  );
  return freezeEntries(
    result.rows.map((row) => ({ kind: "directory" as const, name: row.canonical_key })),
  );
}

async function listSkillVersions(
  client: PoolClient,
  canonicalKey: string,
): Promise<readonly SkillFilesystemEntry[] | undefined> {
  const metadata = await readMarketMetadata(client, canonicalKey);
  if (metadata === undefined) return undefined;
  return freezeEntries([
    metadataEntry(metadata),
    ...metadata.versions.map((version) => ({ kind: "directory" as const, name: version })),
  ]);
}

async function readMarketMetadata(
  client: PoolClient,
  canonicalKey: string,
): Promise<MarketMetadata | undefined> {
  const metadataResult = await client.query<SkillMetadataRow>(
    `SELECT skill.canonical_key,skill.display_name,skill.publisher,
            recommended.description,skill.recommended_version,
            recommended.compatibility,recommended.security_status
       FROM skills skill
       JOIN skill_versions recommended
         ON recommended.skill_id=skill.id AND recommended.version=skill.recommended_version
      WHERE skill.canonical_key=$1 AND skill.status='active' AND recommended.status='available'`,
    [canonicalKey],
  );
  const row = metadataResult.rows[0];
  if (row === undefined) return undefined;
  const versionsResult = await client.query<SkillVersionRow>(
    `SELECT version.version
       FROM skill_versions version
       JOIN skills skill ON skill.id=version.skill_id
      WHERE skill.canonical_key=$1 AND skill.status='active' AND version.status='available'
      ORDER BY version.version COLLATE "C"`,
    [canonicalKey],
  );
  const versions = Object.freeze(versionsResult.rows.map((version) => version.version));
  return marketMetadata(row, versions);
}

function marketMetadata(row: SkillMetadataRow, versions: readonly string[]): MarketMetadata {
  const body = new TextEncoder().encode(
    `${JSON.stringify({
      schemaVersion: 1,
      canonicalKey: row.canonical_key,
      displayName: row.display_name,
      publisher: row.publisher,
      description: row.description,
      recommendedVersion: row.recommended_version,
      availableVersions: versions,
      compatibility: row.compatibility,
      securityStatus: row.security_status,
    })}\n`,
  );
  // 文件摘要覆盖资源系统实际返回的 metadata.json 字节。
  return Object.freeze({ row, versions, body, digest: sha256(body) });
}

async function listVersionFiles(
  client: PoolClient,
  canonicalKey: string,
  version: string,
): Promise<readonly SkillFileRow[]> {
  const result = await client.query<SkillFileRow>(
    `${versionFilesQuery}
       ORDER BY file.normalized_path COLLATE "C"
       LIMIT ${maxPackageFiles + 1}`,
    [canonicalKey, version],
  );
  if (result.rows.length > maxPackageFiles) throw new Error("Skill 包文件数量无效");
  return result.rows;
}

const versionFilesQuery = `SELECT file.normalized_path,file.media_type,file.size_bytes::text,
                                  file.content_digest,file.blob_ref
                             FROM skills skill
                             JOIN skill_versions recommended
                               ON recommended.skill_id=skill.id
                              AND recommended.version=skill.recommended_version
                              AND recommended.status='available'
                             JOIN skill_versions version
                               ON version.skill_id=skill.id AND version.version=$2
                              AND version.status='available'
                             JOIN skill_version_files file
                               ON file.skill_id=version.skill_id AND file.skill_version=version.version
                            WHERE skill.canonical_key=$1 AND skill.status='active'`;

function packageDirectoryEntries(
  rows: readonly SkillFileRow[],
  directorySegments: readonly string[],
): readonly SkillFilesystemEntry[] | undefined {
  const entries = new Map<string, SkillFilesystemEntry>();
  let directoryExists = directorySegments.length === 0;
  for (const row of rows) {
    const fileSegments = row.normalized_path.split("/");
    if (!startsWithSegments(fileSegments, directorySegments)) continue;
    const remaining = fileSegments.slice(directorySegments.length);
    if (remaining.length === 0) continue;
    directoryExists = true;
    const name = remaining[0];
    if (name === undefined) continue;
    const candidate: SkillFilesystemEntry =
      remaining.length === 1
        ? fileEntry(name, row)
        : Object.freeze({ kind: "directory" as const, name });
    const existing = entries.get(name);
    if (existing !== undefined && existing.kind !== candidate.kind) {
      throw new Error("Skill 包文件与目录路径冲突");
    }
    entries.set(name, candidate);
  }
  if (!directoryExists) return undefined;
  return freezeEntries([...entries.values()].sort(compareEntries));
}

function metadataEntry(metadata: MarketMetadata): SkillFilesystemEntry {
  return Object.freeze({
    kind: "file" as const,
    name: SKILL_FILESYSTEM_METADATA_FILE,
    mediaType: "application/json",
    sizeBytes: metadata.body.byteLength,
    contentDigest: metadata.digest,
  });
}

function inlineMetadataFile(metadata: MarketMetadata): SkillFilesystemFile {
  const file: SkillFilesystemFile = {
    mediaType: "application/json",
    sizeBytes: metadata.body.byteLength,
    contentDigest: metadata.digest,
    source: { kind: "inline", body: metadata.body },
  };
  assertSkillFilesystemFile(file);
  return Object.freeze(file);
}

function fileEntry(name: string, row: SkillFileRow): SkillFilesystemEntry {
  const entry: SkillFilesystemEntry = {
    kind: "file",
    name,
    mediaType: row.media_type,
    sizeBytes: parseSize(row.size_bytes),
    contentDigest: row.content_digest,
  };
  assertSkillFilesystemEntry(entry);
  return Object.freeze(entry);
}

function blobFile(row: SkillFileRow): SkillFilesystemFile {
  const file: SkillFilesystemFile = {
    mediaType: row.media_type,
    sizeBytes: parseSize(row.size_bytes),
    contentDigest: row.content_digest,
    source: { kind: "blob", blobRef: row.blob_ref },
  };
  assertSkillFilesystemFile(file);
  return Object.freeze(file);
}

function validSegments(input: readonly string[]): readonly string[] | undefined {
  if (!Array.isArray(input) || input.length > maxSegments) return undefined;
  try {
    for (const segment of input) assertSkillFilesystemSegment(segment);
  } catch {
    return undefined;
  }
  return [...input];
}

function parseSize(value: string): number {
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("Skill 文件大小无效");
  return size;
}

function startsWithSegments(value: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((segment, index) => value[index] === segment);
}

function compareEntries(left: { readonly name: string }, right: { readonly name: string }): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

function freezeEntries(entries: readonly SkillFilesystemEntry[]): readonly SkillFilesystemEntry[] {
  for (const entry of entries) assertSkillFilesystemEntry(entry);
  return Object.freeze(entries.map((entry) => Object.freeze(entry)));
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
