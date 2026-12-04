import { resourceId, resourceVersionId } from "@hoox/domain";
import { expect, it } from "vitest";
import { directAttachmentProbePaths } from "./run-worker-resource-probe.js";

const attachment = {
  resourceId: resourceId("resource-a"),
  versionId: resourceVersionId("version-1"),
};
const current = "\n\n# 用户在本轮提供的文件\n";
const legacy = "\n\n# 用户在本轮上传的文件\n";
const pathFact = (path: string) => `- ${JSON.stringify({ 文件地址: path })}`;

it.each([
  [current, legacy],
  [legacy, current],
])("按正文位置而不是标题版本选择最后的附件事实段", (first, last) => {
  const ignored = pathFact("/resources/resource-a/version-1/旧路径.txt");
  const actual = "/resources/resource-a/version-1/本轮.txt";
  expect(
    directAttachmentProbePaths(`分析${first}${ignored}${last}${pathFact(actual)}`, [attachment]),
  ).toEqual([actual]);
});

it("不接受旧段中的正确路径，也不接受最新段中的错误版本或非列表行", () => {
  const valid = pathFact("/resources/resource-a/version-1/文件.txt");
  const wrongVersion = pathFact("/resources/resource-a/version-2/文件.txt");
  const input = `分析${legacy}${valid}${current}${wrongVersion}\n${valid.slice(2)}`;
  expect(() => directAttachmentProbePaths(input, [attachment])).toThrow(
    "当前输入附件路径事实不完整",
  );
  expect(directAttachmentProbePaths(input, [])).toEqual([]);
  expect(directAttachmentProbePaths("没有持久路径", [attachment])).toEqual([]);
});
