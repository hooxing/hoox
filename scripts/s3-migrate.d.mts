export interface ObjectAttributes {
  readonly contentLength: number;
  readonly contentType: string;
  readonly cacheControl?: string;
  readonly contentDisposition?: string;
  readonly contentEncoding?: string;
  readonly contentLanguage?: string;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface MinimalS3Client {
  send(command: unknown): Promise<unknown>;
  destroy?(): void;
}

export interface ExpectedKeyEntry {
  readonly key: string;
  readonly sha256?: string;
  readonly size?: number;
}

export interface InventoryReport {
  readonly bucket: string;
  readonly prefix: string;
  readonly objectCount: number;
  readonly totalBytes: number;
  readonly largestObjectBytes: number;
  readonly zeroByteObjects: number;
  readonly evaluationFences: number;
  readonly missingSha256Metadata: number;
  readonly byCategory: Readonly<Record<string, number>>;
  readonly durationMs: number;
}

export interface SyncReport {
  readonly sourceBucket: string;
  readonly targetBucket: string;
  readonly prefix: string;
  readonly dryRun: boolean;
  readonly totalObjects: number;
  readonly copied: number;
  readonly skipped: number;
  readonly bytesCopied: number;
  readonly totalBytes: number;
  readonly durationMs: number;
}

export interface VerifyReport {
  readonly ok: boolean;
  readonly sourceBucket: string;
  readonly targetBucket: string;
  readonly prefix: string;
  readonly sourceCount: number;
  readonly targetCount: number;
  readonly verifiedCount: number;
  readonly totalBytesVerified: number;
  readonly missingInTarget: readonly string[];
  readonly extraInTarget: readonly string[];
  readonly metadataMismatches: readonly unknown[];
  readonly digestMismatches: readonly unknown[];
  readonly expectedKeyFailures: readonly unknown[];
  readonly presignChecksPassed: number;
  readonly presignFailures: readonly unknown[];
  readonly durationMs: number;
}

export function normalizeMetadata(
  metadata: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string>;

export function extractObjectAttributes(head: {
  readonly ContentLength?: number;
  readonly ContentType?: string;
  readonly CacheControl?: string;
  readonly ContentDisposition?: string;
  readonly ContentEncoding?: string;
  readonly ContentLanguage?: string;
  readonly Metadata?: Readonly<Record<string, string | undefined>>;
}): ObjectAttributes;

export function attributesMatch(left: ObjectAttributes, right: ObjectAttributes): boolean;
export function classifyObjectKey(key: string): string;
export function sanitizeErrorMessage(error: unknown): string;
export function listAllKeys(
  client: MinimalS3Client,
  bucket: string,
  prefix?: string,
): Promise<string[]>;
export function ensureBucket(client: MinimalS3Client, bucket: string): Promise<void>;
export function inventoryBucket(options: {
  readonly client: MinimalS3Client;
  readonly bucket: string;
  readonly prefix?: string;
  readonly concurrency?: number;
}): Promise<InventoryReport>;
export function syncBuckets(options: {
  readonly sourceClient: MinimalS3Client;
  readonly sourceBucket: string;
  readonly targetClient: MinimalS3Client;
  readonly targetBucket: string;
  readonly prefix?: string;
  readonly concurrency?: number;
  readonly createTargetBucket?: boolean;
  readonly dryRun?: boolean;
  readonly maxObjectBytes?: number;
  readonly onProgress?: (event: {
    readonly action: string;
    readonly key: string;
    readonly size: number;
  }) => void;
}): Promise<SyncReport>;
export function parseExpectedKeysManifest(content: string): ExpectedKeyEntry[];
export function verifyBuckets(options: {
  readonly sourceClient: MinimalS3Client;
  readonly sourceBucket: string;
  readonly targetClient: MinimalS3Client;
  readonly targetBucket: string;
  readonly prefix?: string;
  readonly concurrency?: number;
  readonly allowExtra?: boolean;
  readonly maxObjectBytes?: number;
  readonly expectedKeys?: readonly ExpectedKeyEntry[];
  readonly presignCheck?: {
    readonly sampleCount?: number;
    readonly keys?: readonly string[];
    readonly publicEndpoint: string;
    readonly connectUrl?: string;
    readonly hosts?: readonly string[];
    readonly createPresignClient: (origin: string) => MinimalS3Client;
    readonly fetch?: typeof globalThis.fetch;
  };
}): Promise<VerifyReport>;
export function parseCliArgs(argv: readonly string[]): {
  readonly command: string | undefined;
  readonly flags: {
    readonly prefix: string;
    readonly concurrency: number;
    readonly createTargetBucket: boolean;
    readonly dryRun: boolean;
    readonly allowExtra: boolean;
    readonly expectedKeysFile: string | undefined;
    readonly presignSample: number;
    readonly presignPublicEndpoint: string | undefined;
    readonly presignConnectUrl: string | undefined;
    readonly presignHosts: readonly string[];
    readonly progress: boolean;
  };
};
