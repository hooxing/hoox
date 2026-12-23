import type { HooxAdminClient } from "@hoox/sdk/admin";
import { readCliDirectory } from "@hoox/tool-router/cli-files";
import { record } from "./client.js";
import { CliError } from "./errors.js";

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
    throw new CliError(
      "file",
      "READ_FAILED",
      "无法读取 Skill 目录：须为目录，只含普通文件，最多 256 个文件、合计 32 MiB",
    );
  });
  if (!files.some((file) => file.path === "SKILL.md")) invalid("Skill 目录根部缺少 SKILL.md");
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

function parseCases(text: string): Record<string, unknown>[] {
  let values: unknown[];
  try {
    values = text.trimStart().startsWith("[")
      ? (JSON.parse(text) as unknown[])
      : text
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line) as unknown);
  } catch {
    return invalid("用例文件须为 JSON 数组，或每行一个 JSON 对象");
  }
  if (!values.length) invalid("用例文件是空的");
  return values.map((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      invalid(`第 ${index + 1} 条用例须为 JSON 对象`);
    return { attachments: [], ...(value as Record<string, unknown>) };
  });
}

function batches(cases: readonly Record<string, unknown>[]) {
  const result: Record<string, unknown>[][] = [];
  let size = 0;
  for (const [index, value] of cases.entries()) {
    const bytes = Buffer.byteLength(JSON.stringify({ op: "add", value }), "utf8") + 1;
    if (bytes > caseBatchLimits.bytes)
      invalid(`第 ${index + 1} 条用例超过单次请求大小上限，请缩短内容`);
    const current = result.at(-1);
    if (
      !current ||
      current.length === caseBatchLimits.count ||
      size + bytes > caseBatchLimits.bytes
    ) {
      result.push([value]);
      size = bytes;
    } else {
      current.push(value);
      size += bytes;
    }
  }
  return result;
}

export async function addCases(client: HooxAdminClient, suiteId: string, text: string) {
  const groups = batches(parseCases(text));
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
        operations: group.map((value) => ({ op: "add", value })),
      });
      contentVersion = data.contentVersion as number;
      caseIds.push(...(data.changedCaseIds as unknown[]));
      added += group.length;
    } catch (error) {
      // 已提交的批次不会回滚；告诉调用方从哪一条接着传。
      if (error instanceof Error && added)
        error.message = `${error.message}。前 ${added} 条已添加（用例集版本 ${contentVersion}），请从第 ${added + 1} 条起另存文件后重试`;
      throw error;
    }
  }
  return { suiteId, added, requests: groups.length, contentVersion, caseIds };
}
