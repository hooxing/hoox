import { expect, it } from "vitest";
import {
  ATTACHMENT_FACT_MARKER,
  parseAttachmentFactSection,
  parseAttachmentFileAddress,
} from "./attachment-facts.js";

const current = ATTACHMENT_FACT_MARKER;
const legacy = "\n\n# 用户在本轮上传的文件\n";
const fact = (path: string) => `- ${JSON.stringify({ 文件名: "文件.txt", 文件地址: path })}`;
const validPath = "/resources/resource-a/version-1/文件.txt";

it("只接受形如 /resources/资源/版本/文件名 的文件地址", () => {
  expect(parseAttachmentFileAddress(validPath)).toEqual({
    path: validPath,
    resourceId: "resource-a",
    versionId: "version-1",
  });
  for (const path of [
    "/workspace/x.png",
    "/resources/a/b",
    "/resources/a/b/c/d",
    "/resources/a/b/",
  ])
    expect(parseAttachmentFileAddress(path)).toBeUndefined();
});

it("严格策略只在指定位置接受整段合法事实，重复事实原样保留给调用方去重", () => {
  const prompt = `正文${current}${fact(validPath)}\n${fact(validPath)}\n段后正文`;
  const at = prompt.indexOf(current);
  const section = parseAttachmentFactSection(prompt, { kind: "strict", at });
  expect(section?.start).toBe(at);
  expect(section?.factsStart).toBe(at + current.length);
  expect(section?.facts.map((item) => item.path)).toEqual([validPath, validPath]);
  expect(prompt.slice(section?.end)).toBe("段后正文");
  expect(parseAttachmentFactSection(prompt, { kind: "strict", at: at + 1 })).toBeUndefined();
});

it("严格策略的旧标题可在指定位置接受；坏 JSON 与非法路径整体拒绝，空列表标记不是事实行", () => {
  expect(
    parseAttachmentFactSection(`${legacy}${fact(validPath)}`, { kind: "strict", at: 0 })?.facts,
  ).toHaveLength(1);
  for (const bad of ["- {坏", fact("/workspace/x.png")]) {
    expect(
      parseAttachmentFactSection(`${current}${fact(validPath)}\n${bad}`, { kind: "strict", at: 0 }),
    ).toBeUndefined();
  }
  // `- ` 后没有内容不匹配事实行，因此段在前一条合法事实后结束，不会整体拒绝。
  expect(
    parseAttachmentFactSection(`${current}${fact(validPath)}\n- `, { kind: "strict", at: 0 })
      ?.facts,
  ).toHaveLength(1);
  expect(parseAttachmentFactSection(current, { kind: "strict", at: 0 })).toBeUndefined();
});

it("宽松策略取文本中最后一个段（新旧标题混用时按位置），忽略坏行并读到文本末尾", () => {
  const prompt = `${current}${fact("/resources/old/v/旧.txt")}${legacy}${fact(validPath)}\n- {坏\n- ${JSON.stringify({ 文件地址: "/bad" })}\n${JSON.stringify({ 文件地址: "/resources/resource-a/version-2/无列表.txt" })}\n尾部`;
  const section = parseAttachmentFactSection(prompt, { kind: "lenient" });
  expect(section?.start).toBe(prompt.indexOf(legacy));
  expect(section?.end).toBe(prompt.length);
  expect(section?.facts.map((item) => item.path)).toEqual([
    validPath,
    "/resources/resource-a/version-2/无列表.txt",
  ]);
});

it("宽松策略保留重复事实的出现顺序，去重由调用方按资源身份决定", () => {
  const prompt = `${current}${fact(validPath)}\n${fact(validPath)}`;
  expect(parseAttachmentFactSection(prompt, { kind: "lenient" })?.facts).toHaveLength(2);
});

it("宽松策略没有任何标题时返回 undefined", () => {
  expect(parseAttachmentFactSection("没有附件", { kind: "lenient" })).toBeUndefined();
  expect(parseAttachmentFactSection("没有附件", { kind: "strict", at: 0 })).toBeUndefined();
});

it("宽松的列表项模式只接受精确 `- ` 前缀的事实行，缩进行与非列表行不进入结果", () => {
  const indented = `  - ${JSON.stringify({ 文件地址: validPath })}`;
  const bare = JSON.stringify({ 文件地址: "/resources/resource-a/version-2/无列表.txt" });
  const prompt = `${current}${fact(validPath)}\r\n${indented}\n${bare}\n- ${JSON.stringify({ 文件地址: "/bad" })}`;
  const items = parseAttachmentFactSection(prompt, { kind: "lenient", listItemsOnly: true });
  expect(items?.facts.map((item) => item.path)).toEqual([validPath]);
  // 默认宽松模式保持原有语义：缩进行与非列表行仍被接受。
  const lenient = parseAttachmentFactSection(prompt, { kind: "lenient" });
  expect(lenient?.facts.map((item) => item.path)).toEqual([
    validPath,
    validPath,
    "/resources/resource-a/version-2/无列表.txt",
  ]);
});
