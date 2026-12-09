interface Proof {
  runId: number;
  pull: number;
  tested: string;
  tree: string;
  missing: Record<"quickstart" | "macos_process" | "browser", boolean>;
}
export declare function mainPushProof(
  env: Record<string, string>,
  get: (path: string) => Promise<unknown>,
): Promise<Proof | undefined>;
