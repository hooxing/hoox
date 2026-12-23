import { useState, type Dispatch, type SetStateAction } from "react";
import { isWriteDiscarded } from "../api.js";
import { adminErrorMessage, displayError } from "../admin-error-message.js";
import { type AdminMessageKey, type AdminTranslate, useAdminCopy } from "./copy.js";
import type { MessageArgument } from "@hoox/ui-theme/locale";

type Notice =
  | { readonly key: AdminMessageKey; readonly args: readonly (MessageArgument | Notice)[] }
  | {
      readonly reason: unknown;
      readonly fallback?: Notice | string | undefined;
      readonly keepLocalMessage: boolean;
    };

export function adminNotice(key: AdminMessageKey, ...args: (MessageArgument | Notice)[]): Notice {
  return { key, args };
}

export function errorNotice(reason: unknown, fallback?: Notice | string): Notice {
  return { reason, fallback, keepLocalMessage: true };
}

export function apiErrorNotice(reason: unknown): Notice {
  return { reason, keepLocalMessage: false };
}

export function renderNotice(
  value: Notice | string | undefined,
  t: AdminTranslate,
): string | undefined {
  if (typeof value === "string" || value === undefined) return value;
  if ("key" in value)
    return t(
      value.key,
      ...value.args.map((arg) =>
        typeof arg === "object" && arg !== null ? renderNotice(arg, t) : arg,
      ),
    );
  if (isWriteDiscarded(value.reason)) return undefined;
  const format = value.keepLocalMessage ? displayError : adminErrorMessage;
  return format(value.reason, t, renderNotice(value.fallback, t));
}

type NoticeState = Notice | string | undefined;

export function useAdminNotice(): readonly [
  string | undefined,
  Dispatch<SetStateAction<NoticeState>>,
];
export function useAdminNotice(
  initial: string,
): readonly [string, Dispatch<SetStateAction<NoticeState>>];
export function useAdminNotice(initial?: string) {
  const { t } = useAdminCopy();
  const [value, setValue] = useState<NoticeState>(initial);
  return [renderNotice(value, t) ?? initial, setValue] as const;
}
