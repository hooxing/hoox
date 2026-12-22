const MIN_FILE_BYTES = 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 24;
const RETENTION_MS = 10_000;

interface RangeBody {
  readonly bytes: number;
  readonly body: Promise<Uint8Array>;
  expiresAt: number;
  expiry?: ReturnType<typeof setTimeout>;
}

/** 这里只复用验证后的正文。每个 DAV 请求仍须自行确认范围与文件授权。 */
export class ResourceFilesystemRangeBodies {
  private readonly entries = new Map<string, RangeBody>();
  private usedBytes = 0;

  async read(key: string, bytes: number, load: () => Promise<Uint8Array>): Promise<Uint8Array> {
    if (bytes < MIN_FILE_BYTES || bytes > MAX_CACHE_BYTES) return load();

    for (;;) {
      const now = Date.now();
      for (const [entryKey, entry] of this.entries) {
        if (entry.expiresAt <= now) this.remove(entryKey, entry);
      }
      const existing = this.entries.get(key);
      if (existing !== undefined) return existing.body;

      const pending: Promise<Uint8Array>[] = [];
      for (const [entryKey, entry] of this.entries) {
        if (this.canAdmit(bytes)) break;
        if (entry.expiresAt === Infinity) pending.push(entry.body);
        else this.remove(entryKey, entry);
      }
      if (this.canAdmit(bytes)) break;
      // 正在下载的对象也占额度，等其中一次完成后再重新决定是否复用或淘汰。
      await Promise.race(pending.map((body) => body.catch(() => undefined)));
    }

    const entry: RangeBody = {
      bytes,
      body: Promise.resolve().then(load),
      expiresAt: Infinity,
    };
    this.entries.set(key, entry);
    this.usedBytes += bytes;
    try {
      const body = await entry.body;
      entry.expiresAt = Date.now() + RETENTION_MS;
      entry.expiry = setTimeout(() => this.remove(key, entry), RETENTION_MS);
      entry.expiry.unref();
      return body;
    } catch (error) {
      this.remove(key, entry);
      throw error;
    }
  }

  private canAdmit(bytes: number): boolean {
    return this.usedBytes + bytes <= MAX_CACHE_BYTES && this.entries.size < MAX_ENTRIES;
  }

  private remove(key: string, entry: RangeBody): void {
    if (this.entries.get(key) !== entry) return;
    clearTimeout(entry.expiry);
    this.entries.delete(key);
    this.usedBytes -= entry.bytes;
  }
}
