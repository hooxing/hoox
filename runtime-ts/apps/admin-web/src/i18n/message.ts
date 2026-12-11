import type { MessageArgument } from "@hoox/ui-theme/locale";
import { zhCN } from "./zh-CN.js";

export type AdminMessageKey = keyof typeof zhCN;

export function legacy(key: AdminMessageKey, ...args: MessageArgument[]): string {
  return zhCN[key].replace(/\{(\d+)\}/gu, (_, index: string) =>
    String(args[Number(index) - 1] ?? ""),
  );
}
