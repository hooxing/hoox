import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";

/**
 * CommonMark 的定界规则会让紧贴中文引号、方括号的 ** 原样露出。
 * 只挂载解析扩展：页面不做 Markdown 回写，无需上游插件附带的序列化部分。
 */
export function remarkCjkEmphasis(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(cjkFriendlyExtension());
}
