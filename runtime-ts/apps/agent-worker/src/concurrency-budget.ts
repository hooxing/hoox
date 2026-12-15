/**
 * 信号感知的 FIFO 并发预算信号量。
 * 用于将 Run 启动、沙箱准备与工具执行与长任务等待模型的逻辑在途槽位解耦，
 * 使等待模型流式响应期间不再占用昂贵的启动、工具或沙箱准备预算。
 */
export class ConcurrencyBudget {
  readonly limit: number;
  readonly name: string;
  #used = 0;
  readonly #waiters: Array<{
    readonly grant: () => void;
    readonly cleanup: () => void;
  }> = [];

  constructor(limit: number, name: string) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new TypeError(`${name} 并发预算上限必须为正整数`);
    }
    this.limit = limit;
    this.name = name;
  }

  get used(): number {
    return this.#used;
  }

  get queued(): number {
    return this.#waiters.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw abortError(signal, `${this.name} 并发预算等待已中止`);
    }
    if (this.#used < this.limit) {
      this.#used += 1;
      return this.#createRelease();
    }
    return await new Promise<() => void>((resolve, reject) => {
      const onAbort = () => {
        const index = this.#waiters.indexOf(entry);
        if (index !== -1) this.#waiters.splice(index, 1);
        reject(abortError(signal, `${this.name} 并发预算等待已中止`));
      };
      const entry = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve(this.#createRelease());
        },
        cleanup: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiters.push(entry);
    });
  }

  async run<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  #createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.#waiters.shift();
      if (next !== undefined) {
        // 直接把当前额度转交给队首等待者，避免释放与再领取之间出现超额窗口。
        next.grant();
        return;
      }
      this.#used = Math.max(0, this.#used - 1);
    };
  }
}

function abortError(signal: AbortSignal | undefined, fallback: string): Error {
  const reason = signal?.reason;
  return reason instanceof Error ? reason : new Error(fallback);
}
