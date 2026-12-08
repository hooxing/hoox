import { useMemo, useReducer } from "react";

const prefix = "hoox.conversation-draft.v1:";

function accountPrefix(userId: string): string {
  return `${prefix}${encodeURIComponent(userId)}:`;
}

export function clearAccountDrafts(userId: string): void {
  try {
    const storage = window.sessionStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key?.startsWith(accountPrefix(userId))) storage.removeItem(key);
    }
  } catch {
    // 浏览器禁止存储时仍允许退出；内存草稿随工作台卸载释放。
  }
}

export class ConversationDrafts {
  private readonly values = new Map<string, string>();
  private readonly idempotencyKeys = new Map<string, string>();
  private readonly failedKeys = new Set<string>();
  private readonly failedIdempotencyKeys = new Set<string>();

  get persistenceFailed(): boolean {
    return this.failedKeys.size > 0 || this.failedIdempotencyKeys.size > 0;
  }

  constructor(
    private readonly userId: string,
    private readonly createIdempotencyKey: () => string = () => crypto.randomUUID(),
  ) {}

  private key(tenantId: string | undefined, threadId: string | undefined): string {
    return `${accountPrefix(this.userId)}${JSON.stringify([tenantId ?? null, threadId ?? null])}`;
  }

  private idempotencyStorageKey(draftKey: string): string {
    return `${draftKey}:idempotency`;
  }

  idempotencyKey(tenantId: string | undefined, threadId: string | undefined): string {
    const draftKey = this.key(tenantId, threadId);
    const cached = this.idempotencyKeys.get(draftKey);
    if (cached !== undefined) return cached;
    let value: string | null = null;
    try {
      value = window.sessionStorage.getItem(this.idempotencyStorageKey(draftKey));
    } catch {
      this.failedIdempotencyKeys.add(draftKey);
    }
    const key = value ?? this.createIdempotencyKey();
    this.idempotencyKeys.set(draftKey, key);
    if (value === null) this.persistIdempotencyKey(draftKey, key);
    return key;
  }

  private persistIdempotencyKey(draftKey: string, value: string | undefined): void {
    try {
      if (value === undefined)
        window.sessionStorage.removeItem(this.idempotencyStorageKey(draftKey));
      else window.sessionStorage.setItem(this.idempotencyStorageKey(draftKey), value);
      this.failedIdempotencyKeys.delete(draftKey);
    } catch {
      this.failedIdempotencyKeys.add(draftKey);
    }
  }

  read(tenantId: string | undefined, threadId: string | undefined): string {
    const key = this.key(tenantId, threadId);
    const cached = this.values.get(key);
    if (cached !== undefined) return cached;
    try {
      const value = window.sessionStorage.getItem(key) ?? "";
      this.values.set(key, value);
      return value;
    } catch {
      this.failedKeys.add(key);
      return "";
    }
  }

  write(tenantId: string | undefined, threadId: string | undefined, value: string): void {
    const key = this.key(tenantId, threadId);
    const previous = this.read(tenantId, threadId);
    this.values.set(key, value);
    try {
      if (value === "") window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, value);
      this.failedKeys.delete(key);
    } catch {
      this.failedKeys.add(key);
    }
    if (value === "") {
      this.idempotencyKeys.delete(key);
      this.persistIdempotencyKey(key, undefined);
    } else if (value !== previous || !this.idempotencyKeys.has(key)) {
      this.idempotencyKeys.set(key, this.createIdempotencyKey());
      this.persistIdempotencyKey(key, this.idempotencyKeys.get(key));
    }
  }

  move(tenantId: string | undefined, from: string | undefined, to: string): void {
    const targetKey = this.key(tenantId, to);
    const value = this.read(tenantId, from);
    const idempotencyKey = this.idempotencyKey(tenantId, from);
    this.values.set(targetKey, value);
    this.idempotencyKeys.set(targetKey, idempotencyKey);
    try {
      if (value === "") window.sessionStorage.removeItem(targetKey);
      else window.sessionStorage.setItem(targetKey, value);
      window.sessionStorage.setItem(this.idempotencyStorageKey(targetKey), idempotencyKey);
      this.failedKeys.delete(targetKey);
    } catch {
      this.failedKeys.add(targetKey);
    }
    // 目标存储失败时保留来源，避免刷新后两个位置都没有草稿。
    if (!this.failedKeys.has(targetKey)) this.write(tenantId, from, "");
  }
}

/** 仅保存当前标签会话中的文字，按账号、空间和 Thread 隔离；文件需要重新选择。 */
export function useConversationDraft(
  userId: string,
  tenantId: string | undefined,
  threadId: string | undefined,
) {
  const drafts = useMemo(() => new ConversationDrafts(userId), [userId]);
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  const input = drafts.read(tenantId, threadId);
  return {
    input,
    draftPersistenceFailed: drafts.persistenceFailed,
    setInput(value: string) {
      drafts.write(tenantId, threadId, value);
      refresh();
    },
    moveInputTo(targetThreadId: string) {
      drafts.move(tenantId, threadId, targetThreadId);
      refresh();
    },
    restoreInputFrom(sourceThreadId: string, targetThreadId: string | undefined) {
      const value = drafts.read(tenantId, sourceThreadId);
      if (value !== "" && drafts.read(tenantId, targetThreadId) === "") {
        drafts.write(tenantId, targetThreadId, value);
      }
      drafts.write(tenantId, sourceThreadId, "");
      refresh();
    },
    clearSentInput(targetThreadId: string, expectedValue?: string) {
      if (expectedValue === undefined || drafts.read(tenantId, targetThreadId) === expectedValue) {
        drafts.write(tenantId, targetThreadId, "");
        refresh();
      }
    },
    idempotencyKey(targetThreadId: string | undefined = threadId) {
      return drafts.idempotencyKey(tenantId, targetThreadId);
    },
  };
}
