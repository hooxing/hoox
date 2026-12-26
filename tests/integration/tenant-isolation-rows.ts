import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import {
  type DatabaseTenantContext,
  type Pool,
  type PoolClient,
  withTenantTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";

type Column = {
  name: string;
  required: boolean;
  hasDefault: boolean;
  generated: boolean;
  type: string;
};
type Reference = { table: string; local: string[]; remote: string[] };
type Row = Record<string, unknown>;
type Table = {
  name: string;
  columns: Column[];
  keys: string[];
  references: Reference[];
  checks: string[];
};

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const digest = "a".repeat(64);

export async function readTenantTables(admin: Pool, schema: string) {
  const { rows } = await admin.query<Table>(
    `SELECT c.relname AS name,
       (SELECT json_agg(json_build_object('name',a.attname,'required',a.attnotnull,'hasDefault',a.atthasdef,
           'generated',a.attgenerated<>'','type',format_type(a.atttypid,a.atttypmod)) ORDER BY a.attnum)
        FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
       ARRAY(SELECT a.attname::text FROM pg_constraint k CROSS JOIN LATERAL unnest(k.conkey) WITH ORDINALITY key(num,ord)
           JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=key.num
           WHERE k.conrelid=c.oid AND k.contype='p' ORDER BY key.ord) AS keys,
       (SELECT COALESCE(json_agg(json_build_object('table',r.relname,
           'local',ARRAY(SELECT a.attname FROM unnest(k.conkey) WITH ORDINALITY key(num,ord)
                        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=key.num ORDER BY key.ord),
           'remote',ARRAY(SELECT a.attname FROM unnest(k.confkey) WITH ORDINALITY key(num,ord)
                         JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum=key.num ORDER BY key.ord))
           ORDER BY cardinality(k.conkey) DESC,k.conname),'[]'::json)
        FROM pg_constraint k JOIN pg_class r ON r.oid=k.confrelid WHERE k.conrelid=c.oid AND k.contype='f') AS "references",
       ARRAY(SELECT pg_get_expr(k.conbin,c.oid) FROM pg_constraint k
             WHERE k.conrelid=c.oid AND k.contype='c' ORDER BY k.conname) AS checks
     FROM pg_class c WHERE c.relnamespace=$1::regnamespace AND c.relkind IN ('r','p') ORDER BY c.relname`,
    [schema],
  );
  return new Map(rows.map((table) => [table.name, table]));
}

function sample(column: Column, checks: readonly string[]): unknown {
  if (column.type.endsWith("[]")) return [];
  if (column.type === "uuid") return randomUUID();
  if (column.type.startsWith("timestamp")) return new Date().toISOString();
  if (column.type === "boolean") return false;
  if (column.type === "jsonb" || column.type === "json") return {};
  if (
    ["integer", "smallint", "bigint", "numeric", "double precision", "real"].includes(column.type)
  )
    return 1;
  if (column.type === "text") {
    if (/digest|sha256|hash/.test(column.name)) return digest;
    const allowed = checks.find((check) => check.startsWith(`(${column.name} = ANY (ARRAY[`));
    const first = allowed?.match(/'([^']+)'::text/u)?.[1];
    return first ?? `fixture_${column.name}`;
  }
  throw new Error(`没有 ${column.type} 的夹具值`);
}

function matchingColumns(values: Row) {
  const entries = Object.entries(values);
  return {
    values: entries.map(([, value]) => value),
    predicate:
      entries.map(([column], index) => `${quote(column)}=$${index + 1}`).join(" AND ") || "true",
  };
}

async function find(admin: Pool, table: string, identity: Row) {
  const { values, predicate } = matchingColumns(identity);
  const result = await admin.query<{ row: Row }>(
    `SELECT to_jsonb(item) AS row FROM ${quote(table)} item WHERE ${predicate} LIMIT 1`,
    values,
  );
  return result.rows[0]?.row;
}

function insert(table: Table, values: Row) {
  const names = table.columns.filter(
    ({ name, generated }) => !generated && Object.hasOwn(values, name),
  );
  return {
    sql: `INSERT INTO ${quote(table.name)} (${names.map(({ name }) => quote(name)).join(",")})
          SELECT ${names.map(({ name }) => quote(name)).join(",")} FROM jsonb_populate_record(NULL::${quote(table.name)}, $1::jsonb)`,
    args: [JSON.stringify(values)],
  };
}

export function tenantRowSeeder(
  admin: Pool,
  tables: Awaited<ReturnType<typeof readTenantTables>>,
  tenantId: string,
  defaults: Record<string, Row>,
) {
  async function seed(
    name: string,
    requested: Row = {},
    stack: readonly string[] = [],
  ): Promise<Row> {
    const table = tables.get(name);
    if (!table || stack.includes(name))
      throw new Error(`缺少关联夹具 ${[...stack, name].join(" → ")}`);
    const hasTenant = table.columns.some((column) => column.name === "tenant_id");
    const identity = { ...(hasTenant ? { tenant_id: tenantId } : {}), ...requested };
    const existing = await find(admin, name, identity);
    if (existing) return existing;
    const row: Row = { ...defaults[name], ...identity };
    const known = new Set(
      table.columns
        .filter(({ required, generated }) => required || generated)
        .map(({ name }) => name),
    );
    for (const ref of table.references) {
      if (!ref.local.every((column) => known.has(column) || row[column] !== undefined)) continue;
      const match = Object.fromEntries(
        ref.local.flatMap((column, index) => {
          const remote = ref.remote[index];
          return row[column] === undefined || remote === undefined ? [] : [[remote, row[column]]];
        }),
      );
      if (ref.local.every((column) => row[column] !== undefined)) continue;
      const related = await seed(ref.table, match, [...stack, name]);
      for (const [index, column] of ref.local.entries()) {
        const remote = ref.remote[index];
        if (remote === undefined) throw new Error(`${name} 缺少外键字段`);
        row[column] = related[remote];
      }
    }
    for (const column of table.columns) {
      if (
        column.required &&
        !column.generated &&
        !column.hasDefault &&
        row[column.name] === undefined
      ) {
        row[column.name] = sample(column, table.checks);
      }
    }
    const { sql, args } = insert(table, row);
    try {
      await admin.query(sql, args);
    } catch (cause) {
      throw new Error(`无法创建 ${name} 的夹具`, { cause });
    }
    const created = await find(admin, name, identity);
    if (!created) throw new Error(`${name} 写入夹具后无行`);
    return created;
  }
  return seed;
}

async function denied(
  client: PoolClient,
  sql: string,
  values: unknown[],
  label: string,
  policy = false,
) {
  await client.query("SAVEPOINT denied_operation");
  try {
    await expect(client.query(sql, values), label).rejects.toMatchObject({
      code: "42501",
      ...(policy ? { message: expect.stringContaining("row-level security policy") } : {}),
    });
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT denied_operation");
    await client.query("RELEASE SAVEPOINT denied_operation");
  }
}

export async function verifyTenantRow(input: {
  admin: Pool;
  runtime: Pool;
  table: Table;
  own: DatabaseTenantContext;
  other: DatabaseTenantContext;
  row: Row;
}) {
  const { admin, runtime, table, own, other, row } = input;
  const relation = quote(table.name);
  const identity = Object.fromEntries(table.keys.map((column) => [column, row[column]]));
  expect(Object.keys(identity).length, table.name).toBeGreaterThan(0);
  const {
    rows: [rights],
  } = await runtime.query<{
    select: string[];
    update: string[];
    insert: boolean;
    delete: boolean;
  }>(
    `SELECT ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0
          AND NOT attisdropped AND has_column_privilege(attrelid,attnum,'SELECT')) AS "select",
      ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0
          AND NOT attisdropped AND attgenerated='' AND has_column_privilege(attrelid,attnum,'UPDATE')) AS "update",
      has_any_column_privilege($1::regclass,'INSERT') AS "insert",
      has_table_privilege($1::regclass,'DELETE') AS "delete"`,
    [table.name],
  );
  if (!rights) throw new Error(`无法读取 ${table.name} 的权限`);
  const readableKey = Object.fromEntries(
    Object.entries(identity).filter(([column]) => rights.select.includes(column)),
  );
  const { predicate, values } = matchingColumns(readableKey);
  const before = await find(admin, table.name, identity);
  expect(before).toEqual(row);
  const projected = rights.select[0];
  if (projected) {
    await withTenantTransaction(runtime, own, async (client) => {
      const found = await client.query(
        `SELECT ${quote(projected)} FROM ${relation} WHERE ${predicate}`,
        values,
      );
      expect(found.rowCount, `${table.name} 本租户 SELECT`).toBeGreaterThan(0);
    });
  }
  await withTenantTransaction(runtime, other, async (client) => {
    const label = (operation: string) => `${table.name} 错误租户 ${operation}`;
    if (projected) {
      const selected = await client.query(
        `SELECT ${quote(projected)} FROM ${relation} WHERE ${predicate}`,
        values,
      );
      expect(selected.rowCount, label("SELECT")).toBe(0);
    } else {
      await denied(client, `SELECT 1 FROM ${relation} LIMIT 0`, [], label("SELECT"));
    }
    const updateColumn =
      rights.update[0] ?? table.columns.find(({ generated }) => !generated)?.name;
    if (!updateColumn) throw new Error(`${table.name} 缺少写入字段`);
    const update = `UPDATE ${relation} SET ${quote(updateColumn)} = NULL WHERE ${predicate}`;
    const remove = `DELETE FROM ${relation} WHERE ${predicate}`;
    for (const [enabled, sql, operation] of [
      [Boolean(rights.update.length), update, "UPDATE"],
      [rights.delete, remove, "DELETE"],
    ] as const) {
      if (enabled) expect((await client.query(sql, values)).rowCount, label(operation)).toBe(0);
      else await denied(client, sql, values, label(operation));
    }
    const forged = insert(table, row);
    await denied(client, forged.sql, forged.args, label("INSERT"), rights.insert);
  });
  expect(await find(admin, table.name, identity), table.name).toEqual(before);
}
