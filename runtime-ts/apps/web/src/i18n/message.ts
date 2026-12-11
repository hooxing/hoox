import type { MessageArgument } from "@hoox/ui-theme/locale";
import { zhCN } from "./zh-CN.js";

export type MessageKey = keyof typeof zhCN;

export type Message = {
  readonly key: MessageKey;
  readonly args?: readonly MessageArgument[];
  readonly chinese?: string;
};

export function message(key: MessageKey, ...args: MessageArgument[]): Message {
  return { key, args };
}

export class LocalError extends Error {
  readonly copy: Message;

  constructor(key: MessageKey) {
    super(zhCN[key]);
    this.copy = { key };
  }
}
