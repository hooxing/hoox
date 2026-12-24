import { adminCliInputErrors } from "@hoox/protocol";
import type { HooxAdminClient } from "@hoox/sdk/admin";
import { readCliDirectory } from "@hoox/tool-router/cli-files";
import { record } from "./client.js";
import { CliError, type FieldError } from "./errors.js";
import { messages } from "./i18n/index.js";

// 协议规定单次最多 100 项操作，后台请求体上限为 128 KiB。
export const caseBatchLimits = { count: 100, bytes: 120_000 } as const;
const skillLimits = { maximumBytes: 32 * 1024 * 1024, maximumFiles: 256 } as const;
const mediaTypes: Readonly<Record<string, string>> = {
  md: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  csv: "text/csv",
  py: "text/x-python",
  js: "text/javascript",
  sh: "text/x-shellscript",
  html: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  pdf: "application/pdf",
};

function invalid(message: string): never {
  throw new CliError("usage", "INVALID_INPUT_FILE", message);
}

export async function skillDirectoryFiles(directory: string) {
  const { files, skipped } = await readCliDirectory(directory, skillLimits).catch(() => {
    throw new CliError("file", "READ_FAILED", messages().skillDirectoryUnreadable);
  });
  if (!files.some((file) => file.path === "SKILL.md")) invalid(messages().skillMarkdownMissing);
  return {
    skipped,
    files: files.map(({ path, content }) => ({
      path,
      mediaType:
        mediaTypes[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ??
        "application/octet-stream",
      contentBase64: content.toString("base64"),
    })),
  };
}

type CaseInput = { path: string; value: Record<string, unknown> };

function parseCases(text: string): CaseInput[] {
  let values: { path: string; value: unknown }[];
  try {
    values = text.trimStart().startsWith("[")
      ? (JSON.parse(text) as unknown[]).map((value, index) => ({ path: `/${index}`, value }))
      : text.split("\n").flatMap((line, index) => {
          if (!line.trim()) return [];
          try {
            return [{ path: `/lines/${index + 1}`, value: JSON.parse(line) as unknown }];
          } catch {
            return invalid(messages().caseLineNotJson(index + 1));
          }
        });
  } catch (error) {
    if (error instanceof CliError) throw error;
    return invalid(messages().caseFileFormat);
  }
  if (!values.length) invalid(messages().caseFileEmpty);
  return values.map(({ path, value }, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      invalid(messages().caseNotObject(index + 1));
    return { path, value: { attachments: [], ...(value as Record<string, unknown>) } };
  });
}

function batches(cases: readonly CaseInput[]) {
  const result: CaseInput[][] = [];
  let size = 0;
  for (const [index, item] of cases.entries()) {
    const bytes = Buffer.byteLength(JSON.stringify({ op: "add", value: item.value }), "utf8") + 1;
    if (bytes > caseBatchLimits.bytes) invalid(messages().caseTooLarge(index + 1));
    const current = result.at(-1);
    if (
      !current ||
      current.length === caseBatchLimits.count ||
      size + bytes > caseBatchLimits.bytes
    ) {
      result.push([item]);
      size = bytes;
    } else {
      current.push(item);
      size += bytes;
    }
  }
  return result;
}

function sourceFields(fields: readonly FieldError[], group: readonly CaseInput[]) {
  return fields.flatMap((field) => {
    if (field.path !== "/operations" && !field.path.startsWith("/operations/")) return [field];
    // add-cases 始终发送 add 和对象 value，忽略服务端为其他操作分支产生的字段错误。
    const match = /^\/operations\/(\d+)\/value(\/.+)$/u.exec(field.path);
    const source = match && group[Number(match[1])];
    return source ? [{ ...field, path: source.path + match[2] }] : [];
  });
}

export async function addCases(client: HooxAdminClient, suiteId: string, text: string) {
  const groups = batches(parseCases(text));
  for (const group of groups) {
    const fields = adminCliInputErrors(
      "updateEvaluationCases",
      { operations: group.map(({ value }) => ({ op: "add", value })) },
      messages().fieldWording,
    );
    if (fields.length)
      throw new CliError(
        "validation",
        "INVALID_CONFIGURATION",
        messages().caseFileInvalid,
        sourceFields(fields, group),
      );
  }
  const call = async (operation: string, body?: object) =>
    record(
      record(
        await client.request(
          operation as "updateEvaluationCases",
          {
            path: { suiteId },
            ...(body ? { body } : {}),
            signal: AbortSignal.timeout(60_000),
          } as never,
        ),
      ).data,
    );
  let contentVersion = (await call("getEvaluationSuite")).contentVersion as number;
  const caseIds: unknown[] = [];
  let added = 0;
  for (const group of groups) {
    try {
      const data = await call("updateEvaluationCases", {
        expectedContentVersion: contentVersion,
        operations: group.map(({ value }) => ({ op: "add", value })),
      });
      contentVersion = data.contentVersion as number;
      caseIds.push(...(data.changedCaseIds as unknown[]));
      added += group.length;
    } catch (error) {
      // 已提交的批次不会回滚；告诉调用方从哪一条接着传。
      if (error instanceof Error && added)
        error.message = `${error.message}${messages().casesPartiallyAdded(added, contentVersion)}`;
      if (
        error instanceof Error &&
        error.name === "HooxError" &&
        "fields" in error &&
        Array.isArray(error.fields)
      )
        error.fields = sourceFields(error.fields as FieldError[], group);
      throw error;
    }
  }
  return { suiteId, added, requests: groups.length, contentVersion, caseIds };
}
