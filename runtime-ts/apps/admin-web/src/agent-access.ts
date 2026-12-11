import { legacy, type AdminTranslate, zh } from "./i18n/copy.js";
import { readAdminAccessToken } from "./admin-session.js";
import { isAuthDenied } from "./evaluation-redesign-session.js";

export const AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS = 15_000;
export const AGENT_REQUIRED_READ_TIMEOUT_MS = 10_000;

export class AgentReadRecovery {
  private failures = 0;

  interval(periodic = false): number | false {
    if (!periodic && this.failures === 0) return false;
    return AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS * 2 ** this.failures;
  }

  async run<T>(signal: AbortSignal, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (signal.aborted) throw signal.reason;
    const controller = new AbortController();
    let cleanup: (() => void) | undefined;
    try {
      // 即使底层忽略取消或仍在读响应体，也必须结算本次读取，不能接受迟到结果。
      const result = await new Promise<T>((resolve, reject) => {
        const abort = (reason: unknown) => {
          reject(reason);
          controller.abort(reason);
        };
        const cancel = () => abort(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
        const timeout = setTimeout(
          () => abort(new Error(legacy("backstageRequestTimedPleaseTry"))),
          AGENT_REQUIRED_READ_TIMEOUT_MS,
        );
        cleanup = () => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", cancel);
        };
        void request(controller.signal).then(resolve, reject);
      });
      if (controller.signal.aborted) throw controller.signal.reason;
      this.failures = 0;
      return result;
    } catch (error) {
      if (!signal.aborted) this.failures = Math.min(this.failures + 1, 2);
      throw error;
    } finally {
      cleanup?.();
    }
  }
}

type AccessStatus = "confirmed" | "pending" | "disconnected" | "revoked";
type HistoryReadState = "pending" | "disconnected";
type WriteKind = "baseline" | "draft" | "evaluation";

const draftBaselineLock = (t: AdminTranslate = zh) => t("pleaseSaveOrAbandonThe");

type AccessSnapshot = {
  readonly status: AccessStatus;
  readonly canManage: boolean | undefined;
  readonly scope: string;
  readonly denied: boolean;
  readonly checkingDraft: boolean;
  readonly writing: boolean;
  readonly draftDirty: boolean;
};

export function agentWriteLock(
  state: AccessSnapshot,
  kind: WriteKind,
  t: AdminTranslate = zh,
): string | undefined {
  if (kind === "baseline" && state.draftDirty) return draftBaselineLock(t);
  if (state.status !== "confirmed") return t("theCurrentAccessIsNot");
  if (state.writing) return t("submittedPleaseWaitForOperation");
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
  private readonly permissionRecovery = new AgentReadRecovery();
  private draftReview = 0;
  private reviewedDraft = 0;
  private readonly historyReads = new Map<symbol, HistoryReadState>();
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
        : this.verification === "disconnected" ||
            [...this.historyReads.values()].includes("disconnected")
          ? "disconnected"
          : checkingDraft || this.historyReads.size > 0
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

  readonly permissionInterval = () => this.permissionRecovery.interval(true);

  async verify<T extends { readonly canManage: boolean }>(
    signal: AbortSignal,
    request: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (!this.isSessionCurrent()) throw new Error(legacy("sessionChanged"));
    const id = ++this.verificationId;
    this.verification = "pending";
    this.update();
    const current = () => !signal.aborted && this.isSessionCurrent() && this.verificationId === id;
    try {
      return await this.permissionRecovery.run(signal, async (readSignal) => {
        while (current() && !readSignal.aborted) {
          const draftReview = this.draftReview;
          const result = await request(readSignal);
          if (readSignal.aborted) throw readSignal.reason;
          if (!current()) break;
          // 明确降权立即生效；旧名单确认不了该请求开始后才发生的草稿 404。
          if (result.canManage && draftReview !== this.draftReview) continue;
          if (this.canManage !== undefined && this.canManage !== result.canManage) {
            this.roleGeneration += 1;
            this.draftDirty = false;
            this.historyReads.clear();
          }
          this.canManage = result.canManage;
          this.reviewedDraft = this.draftReview;
          this.verification = result.canManage ? "confirmed" : "revoked";
          this.update();
          return result;
        }
        throw new Error(legacy("sessionsOrPrivilegesHaveBeen"));
      });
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

  setHistoryReadState(owner: symbol, state?: HistoryReadState) {
    if (this.historyReads.get(owner) === state) return;
    if (state === undefined) this.historyReads.delete(owner);
    else this.historyReads.set(owner, state);
    this.update();
  }

  setDraftDirty(dirty: boolean) {
    if (this.draftDirty === dirty) return;
    this.draftDirty = dirty;
    this.update();
  }

  writeLock(scope: string, kind: WriteKind): string | undefined {
    return this.isCurrent(scope)
      ? agentWriteLock(this.snapshot, kind)
      : legacy("sessionsOrPrivilegesHaveBeen2");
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
      const result = await this.read(scope, request, undefined, {
        revokeOnAuthDenied: kind !== "evaluation",
      });
      if (this.isCurrent(scope)) await afterWrite?.(result);
      return result;
    } finally {
      this.writing = false;
      this.update();
    }
  }

  async read<T>(
    scope: string,
    request: () => Promise<T>,
    onError?: (error: unknown) => void,
    { revokeOnAuthDenied = true } = {},
  ) {
    if (!this.isCurrent(scope)) throw new Error(legacy("sessionsOrPrivilegesHaveBeen2"));
    try {
      const result = await request();
      if (!this.isCurrent(scope)) throw new Error(legacy("sessionsOrPrivilegesHaveBeen"));
      return result;
    } catch (error) {
      if (this.isCurrent(scope)) {
        if (isAuthDenied(error) && revokeOnAuthDenied) this.revoke();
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
