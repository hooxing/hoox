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
export interface UnusedExportOptions {
  /** 工作区包入口：裸包名（含子路径）到源码入口文件的映射。 */
  readonly packageEntries?: ReadonlyMap<string, string>;
}

export declare function findUnusedExports(
  files: readonly UnusedExportFile[],
  allowlist?: readonly UnusedExportAllowlistEntry[],
  options?: UnusedExportOptions,
): string[];
export declare function readWorkspacePackageEntries(root?: string): Map<string, string>;
export declare function readUnusedExportInputs(root?: string): UnusedExportFile[];
export declare function validateUnusedExportContract(root?: string): string[];
