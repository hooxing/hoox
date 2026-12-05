export interface UnusedExportFile {
  readonly path: string;
  readonly source: string;
  readonly definitions: boolean;
}

export interface UnusedExportAllowlistEntry {
  readonly path: string;
  readonly name: string;
  readonly reason: string;
}

export declare const unusedExportAllowlist: readonly UnusedExportAllowlistEntry[];
export declare function findUnusedExports(
  files: readonly UnusedExportFile[],
  allowlist?: readonly UnusedExportAllowlistEntry[],
): string[];
export declare function readUnusedExportInputs(root?: string): UnusedExportFile[];
export declare function validateUnusedExportContract(root?: string): string[];
