export interface CiPathGateResult {
  readonly quickstart: boolean;
  readonly macosProcess: boolean;
  readonly browser: boolean;
  readonly benchmarkSmoke: boolean;
}

export interface CiPathGateEvaluation extends CiPathGateResult {
  readonly reason: string;
}

export declare const BROWSER_WORKSPACE_DIRS: readonly string[];
export declare const QUICKSTART_WORKSPACE_DIRS: readonly string[];
export declare function classifyChangedPaths(rawPaths: readonly string[]): CiPathGateResult;
export declare function evaluatePathGates(options?: {
  readonly eventName?: string;
  readonly changedPaths?: readonly string[];
  readonly cwd?: string;
}): CiPathGateEvaluation;
