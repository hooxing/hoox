export interface IntegrationSuiteFile {
  readonly file: string;
  // 缺省表示整文件执行；存在时只运行这些精确标题，并要求每个标题都通过。
  readonly tests?: readonly string[];
  readonly minPassed?: number;
  // 整文件条目中允许跳过的可选用例标题（例如由环境变量显式开启的计划解释）。
  readonly allowSkipped?: readonly string[];
}

export interface IntegrationSuite {
  readonly id: string;
  readonly job: string;
  readonly files: readonly IntegrationSuiteFile[];
}

export interface IntegrationDeferred {
  readonly file: string;
  readonly placement: "nightly" | "pr-extended";
  readonly reason: string;
}

export interface IntegrationManifest {
  readonly suites: readonly IntegrationSuite[];
  readonly deferred?: readonly IntegrationDeferred[];
}

export interface VitestJsonReport {
  readonly testResults?: readonly {
    readonly name?: string;
    readonly status?: string;
    readonly assertionResults?: readonly { readonly title: string; readonly status: string }[];
  }[];
}

export declare function titlePattern(titles: readonly string[]): string;
export declare function validateManifest(manifest: IntegrationManifest): string[];
export declare function checkCoverage(
  manifest: IntegrationManifest,
  presentFiles: readonly string[],
): string[];
export declare function evaluateSuiteReport(
  suite: IntegrationSuite,
  report: VitestJsonReport,
): string[];
export declare function vitestArguments(suite: IntegrationSuite, reportFile: string): string[];
export declare function checkTitleSelections(
  manifest: IntegrationManifest,
  collectedByFile: ReadonlyMap<string, readonly string[]>,
): string[];
export declare function leafTitles(listing: readonly { readonly name: string }[]): string[];
