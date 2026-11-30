import { readAdminAccessToken } from "./admin-session.js";
import { isAuthDenied } from "./evaluation-redesign-session.js";

type AccessStatus = "confirmed" | "pending" | "disconnected" | "revoked";
type WriteKind = "baseline" | "draft";

const draftBaselineLock = "请先保存或放弃草稿";

type AccessSnapshot = {
  readonly status: AccessStatus;
  readonly canManage: boolean | undefined;
  readonly scope: string;
  readonly denied: boolean;
  readonly checkingDraft: boolean;
  readonly writing: boolean;
  readonly draftDirty: boolean;
};

export function agentWriteLock(state: AccessSnapshot, kind: WriteKind): string | undefined {
  if (kind === "baseline" && state.draftDirty) return draftBaselineLock;
  if (state.status !== "confirmed") return "当前访问权限未确认，暂时禁止提交。";
  if (state.writing) return "正在提交，请等待操作完成。";
  return undefined;
}

// 请求结算与提交都读取同一份同步状态；React 订阅只负责呈现，不参与授权。
export class AgentAccess {
  private live = true;
  private verification: AccessStatus = "pending";
  private canManage: boolean | undefined;
  private denied = false;
  private roleGeneration = 0;
  private verificationId = 0;
  private draftReview = 0;
  private reviewedDraft = 0;
  private readonly unavailableHistories = new Set<symbol>();
  private writing = false;
  private draftDirty = false;
  private downloadGeneration = 0;
  private readonly downloads = new Set<AbortController>();
  private readonly listeners = new Set<() => void>();
  private snapshot = this.buildSnapshot();

  constructor(private readonly token: string | undefined) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = () => this.snapshot;

  private buildSnapshot(): AccessSnapshot {
    const checkingDraft = this.reviewedDraft !== this.draftReview;
    const status =
      this.denied || this.canManage === false
        ? "revoked"
        : this.verification === "disconnected" || this.unavailableHistories.size > 0
          ? "disconnected"
          : checkingDraft
            ? "pending"
            : this.verification;
    return {
      status,
      canManage: this.canManage,
      scope: `${this.canManage ? "manage" : "view"}:${this.roleGeneration}`,
      denied: this.denied,
      checkingDraft,
      writing: this.writing,
      draftDirty: this.draftDirty,
    };
  }

  private update() {
    const previous = this.snapshot;
    this.snapshot = this.buildSnapshot();
    if (previous.status === "confirmed" && this.snapshot.status !== "confirmed") {
      this.cancelDownloads();
    }
    for (const listener of this.listeners) listener();
  }

  start() {
    this.live = true;
  }

  stop() {
    this.live = false;
    this.verificationId += 1;
    this.cancelDownloads();
  }

  readonly checkToken = () => {
    if (this.live && this.token !== readAdminAccessToken()) this.stop();
  };

  private isSessionCurrent() {
    this.checkToken();
    return this.live && !this.denied;
  }

  isCurrent(scope: string) {
    return this.isSessionCurrent() && scope === this.snapshot.scope;
  }

  isConfirmed(scope: string) {
    return this.isCurrent(scope) && this.snapshot.status === "confirmed";
  }

  private revoke() {
    this.denied = true;
    this.update();
  }

  async verify<T extends { readonly canManage: boolean }>(
    signal: AbortSignal,
    request: () => Promise<T>,
  ): Promise<T> {
    if (!this.isSessionCurrent()) throw new Error("会话已变更。");
    const id = ++this.verificationId;
    this.verification = "pending";
    this.update();
    const current = () => !signal.aborted && this.isSessionCurrent() && this.verificationId === id;
    try {
      while (current()) {
        const draftReview = this.draftReview;
        const result = await request();
        if (!current()) break;
        if (this.canManage !== undefined && this.canManage !== result.canManage) {
          this.roleGeneration += 1;
          this.draftDirty = false;
          this.unavailableHistories.clear();
        }
        this.canManage = result.canManage;
        this.reviewedDraft = draftReview;
        // 明确降权立即生效；旧复核的成功结果不能确认在该请求开始之后才发生的草稿 404。
        if (!result.canManage || draftReview === this.draftReview) {
          this.reviewedDraft = this.draftReview;
          this.verification = result.canManage ? "confirmed" : "revoked";
          this.update();
          return result;
        }
      }
      throw new Error("会话或权限已变更，已丢弃过期响应。");
    } catch (error) {
      if (current()) {
        if (isAuthDenied(error)) this.revoke();
        else {
          this.verification = "disconnected";
          this.update();
        }
      }
      throw error;
    }
  }

  requireDraftReview(scope: string) {
    if (!this.isCurrent(scope) || !this.canManage) return false;
    this.draftReview += 1;
    this.update();
    return true;
  }

  setHistoryUnavailable(owner: symbol, unavailable: boolean) {
    const previous = this.unavailableHistories.has(owner);
    if (previous === unavailable) return;
    if (unavailable) this.unavailableHistories.add(owner);
    else this.unavailableHistories.delete(owner);
    this.update();
  }

  setDraftDirty(dirty: boolean) {
    if (this.draftDirty === dirty) return;
    this.draftDirty = dirty;
    this.update();
  }

  writeLock(scope: string, kind: WriteKind): string | undefined {
    return this.isCurrent(scope) ? agentWriteLock(this.snapshot, kind) : "会话或权限已变更。";
  }

  async write<T>(
    scope: string,
    kind: WriteKind,
    request: () => Promise<T>,
    afterWrite?: (result: T) => Promise<void>,
  ): Promise<T> {
    const lock = this.writeLock(scope, kind);
    if (lock) throw new Error(lock);
    this.writing = true;
    this.update();
    try {
      const result = await this.read(scope, request);
      if (this.isCurrent(scope)) await afterWrite?.(result);
      return result;
    } finally {
      this.writing = false;
      this.update();
    }
  }

  async read<T>(scope: string, request: () => Promise<T>, onError?: (error: unknown) => void) {
    if (!this.isCurrent(scope)) throw new Error("会话或权限已变更。");
    try {
      const result = await request();
      if (!this.isCurrent(scope)) throw new Error("会话或权限已变更，已丢弃过期响应。");
      return result;
    } catch (error) {
      if (this.isCurrent(scope)) {
        if (isAuthDenied(error)) this.revoke();
        else onError?.(error);
      }
      throw error;
    }
  }

  cancelDownloads() {
    this.downloadGeneration += 1;
    for (const controller of this.downloads) controller.abort();
    this.downloads.clear();
  }

  async download<T>(
    scope: string,
    request: (signal: AbortSignal) => Promise<T>,
    deliver: (value: T) => void,
  ) {
    if (!this.isConfirmed(scope)) return;
    const generation = this.downloadGeneration;
    const controller = new AbortController();
    this.downloads.add(controller);
    const canDeliver = () =>
      this.isConfirmed(scope) &&
      generation === this.downloadGeneration &&
      !controller.signal.aborted;
    try {
      const value = await this.read(scope, () => request(controller.signal));
      if (canDeliver()) deliver(value);
    } catch (error) {
      if (canDeliver()) throw error;
    } finally {
      this.downloads.delete(controller);
    }
  }
}
