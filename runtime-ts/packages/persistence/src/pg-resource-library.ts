import { types as utilTypes } from "node:util";
import {
  isoTimestamp,
  type Resource,
  type ResourceId,
  type ResourceVersion,
  type ResourceVersionId,
  rehydrateResource,
  rehydrateResourceVersion,
  resourceId,
  resourceVersionId,
  sha256Digest,
  tenantId,
  userId,
} from "@hoox/domain";
import {
  normalizeSearchQuery,
  type ResourceCatalog,
  type ResourceCatalogItem,
  type ResourceCatalogPage,
  type TrustedResourceContext,
} from "@hoox/resource";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError } from "./errors.js";
import { withTenantTransaction } from "./postgres.js";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u;

interface ResourceRow extends QueryResultRow {
  readonly tenant_id: string;
  readonly resource_id: string;
  readonly resource_name: string;
  readonly resource_origin: "upload" | "file_source" | "promoted_workspace" | "artifact";
  readonly resource_visibility: "pending_explicit_commit" | "searchable";
  readonly latest_version_number: number;
  readonly latest_version_id: string | null;
  readonly resource_created_at: Date;
  readonly resource_updated_at: Date;
  readonly version_id: string;
  readonly version_number: number;
  readonly parent_version_id: string | null;
  readonly physical_object_key: string;
  readonly digest: string;
  readonly media_type: string;
  readonly size: string;
  readonly version_created_at: Date;
}

const resourceColumns = `
  r.tenant_id, r.id AS resource_id, r.name AS resource_name,
  r.origin AS resource_origin, r.visibility AS resource_visibility,
  r.latest_version_number, r.latest_version_id,
  r.created_at AS resource_created_at, r.updated_at AS resource_updated_at,
  v.id AS version_id, v.version_number, v.parent_version_id,
  v.physical_object_key, v.digest, v.media_type, v.size,
  v.created_at AS version_created_at`;

/**
 * Resource 目录只暴露应用核心需要的窄端口。Pool 保留在私有字段中，调用方不能取得
 * 任意 SQL 能力；每次查询仍在事务级可信 Tenant/User 上下文中由 RLS 二次隔离。
 */
export class PgResourceCatalog implements ResourceCatalog {
  constructor(private readonly pool: Pool) {}

  async search(input: {
    readonly context: TrustedResourceContext;
    readonly normalizedQuery: string;
    readonly limit: number;
    readonly after?: {
      readonly updatedAt: ReturnType<typeof isoTimestamp>;
      readonly resourceId: ResourceId;
    };
  }): Promise<ResourceCatalogPage> {
    const command = snapshotSearchCommand(input);
    const query = normalizeSearchQuery(command.normalizedQuery);
    if (query !== command.normalizedQuery) throw new TypeError("Resource 查询必须已经规范化");
    if (!Number.isSafeInteger(command.limit) || command.limit < 1 || command.limit > 1_000) {
      throw new TypeError("Resource 查询页大小无效");
    }
    const after = command.after;
    const escapedQuery = escapeLikePrefix(query);
    try {
      return await withTenantTransaction(
        this.pool,
        command.context,
        async (client) => {
          const result = await client.query<ResourceRow>(
            `SELECT ${resourceColumns}
               FROM resources r
               JOIN resource_versions v
                 ON v.tenant_id = r.tenant_id
                AND v.resource_id = r.id
                AND v.id = r.latest_version_id
              WHERE r.tenant_id = $1
                AND r.visibility = 'searchable'
                AND (
                  r.origin<>'artifact' OR EXISTS (
                    SELECT 1 FROM artifact_publications publication
                    JOIN runs source_run ON source_run.tenant_id=publication.tenant_id
                      AND source_run.id=publication.run_id
                    WHERE publication.tenant_id=r.tenant_id AND publication.resource_id=r.id
                      AND source_run.origin IN ('normal','evaluation','api')
                  )
                )
                AND EXISTS (
                  SELECT 1 FROM memberships membership
                   WHERE membership.tenant_id = r.tenant_id
                     AND membership.user_id = $6
                     AND membership.status = 'active'
                )
                AND ($2::text = '' OR r.normalized_name LIKE ($2 || '%') ESCAPE E'\\\\')
                AND (
                  $3::timestamptz IS NULL
                  OR r.updated_at < $3::timestamptz
                  OR (r.updated_at = $3::timestamptz AND r.id < $4::text)
                )
              ORDER BY r.updated_at DESC, r.id DESC
              LIMIT $5`,
            [
              command.context.tenantId,
              escapedQuery,
              after?.updatedAt ?? null,
              after?.resourceId ?? null,
              command.limit,
              command.context.userId,
            ],
          );
          const items = Object.freeze(result.rows.map(mapCatalogItem));
          const last = items.at(-1);
          return Object.freeze({
            items,
            ...(last === undefined
              ? {}
              : {
                  nextPosition: Object.freeze({
                    updatedAt: last.updatedAt,
                    resourceId: last.resourceId,
                  }),
                }),
          });
        },
        { readOnly: true },
      );
    } catch (error) {
      if (error instanceof TypeError) throw error;
      throw mapPersistenceError(error, "查询 Resource 目录");
    }
  }

  async resolveVersion(input: {
    readonly context: TrustedResourceContext;
    readonly resourceId: ResourceId;
    readonly versionId: ResourceVersionId;
  }): Promise<
    | { readonly status: "found"; readonly resource: Resource; readonly version: ResourceVersion }
    | { readonly status: "not_found" }
  > {
    const command = snapshotResolveCommand(input);
    try {
      return await withTenantTransaction(
        this.pool,
        command.context,
        async (client) => {
          const row = await findResourceVersion(
            client,
            command.context.tenantId,
            command.resourceId,
            command.versionId,
            true,
            command.context.userId,
          );
          if (row === undefined) return { status: "not_found" as const };
          const mapped = mapResourceAndVersion(row);
          return Object.freeze({ status: "found" as const, ...mapped });
        },
        { readOnly: true },
      );
    } catch (error) {
      throw mapPersistenceError(error, "解析 Resource 版本");
    }
  }
}

async function findResourceVersion(
  client: PoolClient,
  tenant: string,
  id: string,
  versionIdValue: string,
  searchableOnly: boolean,
  authorizedUserId?: string,
): Promise<ResourceRow | undefined> {
  const result = await client.query<ResourceRow>(
    `SELECT ${resourceColumns}
       FROM resources r
       JOIN resource_versions v
         ON v.tenant_id = r.tenant_id AND v.resource_id = r.id
      WHERE r.tenant_id = $1 AND r.id = $2 AND v.id = $3
        AND ($4::boolean = false OR r.visibility = 'searchable')
        AND (
          r.origin<>'artifact' OR EXISTS (
            SELECT 1 FROM artifact_publications publication
            JOIN runs source_run ON source_run.tenant_id=publication.tenant_id
              AND source_run.id=publication.run_id
            WHERE publication.tenant_id=r.tenant_id AND publication.resource_id=r.id
              AND source_run.origin IN ('normal','evaluation','api')
          )
        )
        AND (
          $5::text IS NULL
          OR EXISTS (
            SELECT 1 FROM memberships membership
             WHERE membership.tenant_id = r.tenant_id
               AND membership.user_id = $5
               AND membership.status = 'active'
          )
        )`,
    [tenant, id, versionIdValue, searchableOnly, authorizedUserId ?? null],
  );
  return snapshotResourceRow(result.rows[0]);
}

function mapCatalogItem(row: ResourceRow): ResourceCatalogItem {
  const safe = snapshotResourceRow(row);
  if (safe === undefined) throw new DatabaseProtocolError();
  const versionNumber = safeInteger(safe.version_number, "Resource 版本号");
  const size = safeInteger(safe.size, "Resource 大小");
  return Object.freeze({
    tenantId: tenantId(safe.tenant_id),
    visibility: safe.resource_visibility,
    resourceId: resourceId(safe.resource_id),
    versionId: resourceVersionId(safe.version_id),
    versionNumber,
    name: safe.resource_name,
    origin: safe.resource_origin,
    mediaType: safe.media_type,
    sizeBytes: size,
    updatedAt: isoTimestamp(safe.resource_updated_at.toISOString()),
  });
}

function mapResourceAndVersion(row: ResourceRow): {
  readonly resource: Resource;
  readonly version: ResourceVersion;
} {
  const safe = snapshotResourceRow(row);
  if (safe === undefined) throw new DatabaseProtocolError();
  const expectedTenantId = tenantId(safe.tenant_id);
  const resource = rehydrateResource(
    {
      id: safe.resource_id,
      tenantId: safe.tenant_id,
      name: safe.resource_name,
      origin: safe.resource_origin,
      latestVersionNumber: safeInteger(safe.latest_version_number, "Resource latest 版本号"),
      latestVersionId: safe.latest_version_id ?? undefined,
      createdAt: safe.resource_created_at.toISOString(),
      updatedAt: safe.resource_updated_at.toISOString(),
    },
    expectedTenantId,
  );
  const version = rehydrateResourceVersion(
    {
      id: safe.version_id,
      resourceId: safe.resource_id,
      tenantId: safe.tenant_id,
      versionNumber: safeInteger(safe.version_number, "Resource 版本号"),
      parentVersionId: safe.parent_version_id ?? undefined,
      objectKey: safe.physical_object_key,
      digest: sha256Digest(safe.digest),
      mediaType: safe.media_type,
      sizeBytes: safeInteger(safe.size, "Resource 大小"),
      createdAt: safe.version_created_at.toISOString(),
    },
    resource,
  );
  return Object.freeze({ resource, version });
}

function databaseString(value: unknown): string {
  if (typeof value !== "string") throw new DatabaseProtocolError();
  return value;
}

function databaseNullableString(value: unknown): string | null {
  if (value === null) return null;
  return databaseString(value);
}

function databaseNumber(value: unknown): number {
  if (typeof value !== "number") throw new DatabaseProtocolError();
  return value;
}

function databaseDate(value: unknown): Date {
  if (!(value instanceof Date)) throw new DatabaseProtocolError();
  try {
    // 不调用未知对象可覆写的 valueOf；Date 内部槽不合法时统一转成稳定协议错误。
    const milliseconds = Date.prototype.getTime.call(value);
    if (Number.isNaN(milliseconds)) throw new DatabaseProtocolError();
    return new Date(milliseconds);
  } catch (error) {
    if (error instanceof DatabaseProtocolError) throw error;
    throw new DatabaseProtocolError();
  }
}

function snapshotResourceRow(value: unknown): ResourceRow | undefined {
  if (value === undefined) return undefined;
  const row = databaseRecord(value, [
    "tenant_id",
    "resource_id",
    "resource_name",
    "resource_origin",
    "resource_visibility",
    "latest_version_number",
    "latest_version_id",
    "resource_created_at",
    "resource_updated_at",
    "version_id",
    "version_number",
    "parent_version_id",
    "physical_object_key",
    "digest",
    "media_type",
    "size",
    "version_created_at",
  ]);
  return Object.freeze({
    tenant_id: databaseString(row.tenant_id),
    resource_id: databaseString(row.resource_id),
    resource_name: databaseString(row.resource_name),
    resource_origin: databaseString(row.resource_origin) as ResourceRow["resource_origin"],
    resource_visibility: databaseString(
      row.resource_visibility,
    ) as ResourceRow["resource_visibility"],
    latest_version_number: databaseNumber(row.latest_version_number),
    latest_version_id: databaseNullableString(row.latest_version_id),
    resource_created_at: databaseDate(row.resource_created_at),
    resource_updated_at: databaseDate(row.resource_updated_at),
    version_id: databaseString(row.version_id),
    version_number: databaseNumber(row.version_number),
    parent_version_id: databaseNullableString(row.parent_version_id),
    physical_object_key: databaseString(row.physical_object_key),
    digest: databaseString(row.digest),
    media_type: databaseString(row.media_type),
    size: databaseString(row.size),
    version_created_at: databaseDate(row.version_created_at),
  });
}

function safeInteger(value: string | number, label: string): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`${label}事实无效`);
  return number;
}

class InputSnapshotError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "InputSnapshotError";
  }
}

class DatabaseProtocolError extends Error {
  constructor() {
    super("PostgreSQL Resource 结果格式无效");
    this.name = "DatabaseProtocolError";
  }
}

function dataRecord(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  failure: () => Error,
): Readonly<Record<string, unknown>> {
  try {
    if (utilTypes.isProxy(value) || typeof value !== "object" || value === null) throw failure();
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw failure();
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    if (keys.some((key) => typeof key !== "string")) throw failure();
    const allowed = new Set([...requiredKeys, ...optionalKeys]);
    if (
      requiredKeys.some((key) => !Object.hasOwn(descriptors, key)) ||
      keys.some((key) => typeof key !== "string" || !allowed.has(key))
    ) {
      throw failure();
    }
    const snapshot = Object.create(null) as Record<string, unknown>;
    for (const key of keys as string[]) {
      const descriptor = descriptors[key];
      if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
        throw failure();
      }
      snapshot[key] = descriptor.value;
    }
    return Object.freeze(snapshot);
  } catch (error) {
    if (error instanceof InputSnapshotError || error instanceof DatabaseProtocolError) throw error;
    throw failure();
  }
}

function inputRecord(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  return dataRecord(
    value,
    requiredKeys,
    optionalKeys,
    () => new InputSnapshotError("Resource 输入必须是无访问器的精确普通对象"),
  );
}

function databaseRecord(
  value: unknown,
  requiredKeys: readonly string[],
): Readonly<Record<string, unknown>> {
  return dataRecord(value, requiredKeys, [], () => new DatabaseProtocolError());
}

function inputString(value: unknown): string {
  if (typeof value !== "string") throw new InputSnapshotError("Resource 输入字符串格式无效");
  return value;
}

function inputNumber(value: unknown): number {
  if (typeof value !== "number") throw new InputSnapshotError("Resource 输入数字格式无效");
  return value;
}

function snapshotTrustedContext(value: unknown): TrustedResourceContext {
  const record = inputRecord(value, ["tenantId", "userId"]);
  const tenant = inputString(record.tenantId);
  const user = inputString(record.userId);
  if (!ID_PATTERN.test(tenant) || !ID_PATTERN.test(user)) {
    throw new InputSnapshotError("Resource 认证上下文格式无效");
  }
  return Object.freeze({ tenantId: tenantId(tenant), userId: userId(user) });
}

function snapshotSearchPosition(value: unknown): {
  readonly updatedAt: ReturnType<typeof isoTimestamp>;
  readonly resourceId: ResourceId;
} {
  const record = inputRecord(value, ["updatedAt", "resourceId"]);
  return Object.freeze({
    updatedAt: isoTimestamp(inputString(record.updatedAt)),
    resourceId: resourceId(inputString(record.resourceId)),
  });
}

function snapshotSearchCommand(value: unknown): {
  readonly context: TrustedResourceContext;
  readonly normalizedQuery: string;
  readonly limit: number;
  readonly after?: {
    readonly updatedAt: ReturnType<typeof isoTimestamp>;
    readonly resourceId: ResourceId;
  };
} {
  const record = inputRecord(value, ["context", "normalizedQuery", "limit"], ["after"]);
  const after = record.after;
  return Object.freeze({
    context: snapshotTrustedContext(record.context),
    normalizedQuery: inputString(record.normalizedQuery),
    limit: inputNumber(record.limit),
    ...(after === undefined ? {} : { after: snapshotSearchPosition(after) }),
  });
}

function snapshotResolveCommand(value: unknown): {
  readonly context: TrustedResourceContext;
  readonly resourceId: ResourceId;
  readonly versionId: ResourceVersionId;
} {
  const record = inputRecord(value, ["context", "resourceId", "versionId"]);
  return Object.freeze({
    context: snapshotTrustedContext(record.context),
    resourceId: resourceId(inputString(record.resourceId)),
    versionId: resourceVersionId(inputString(record.versionId)),
  });
}

function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/gu, (character) => `\\${character}`);
}
