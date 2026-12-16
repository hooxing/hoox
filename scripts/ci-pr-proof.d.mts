interface RevisionProof {
  runId: number;
  pull: number;
  tested: string;
  tree: string;
}
interface Proof extends RevisionProof {
  missing: Record<"quickstart" | "macos_process" | "browser", boolean>;
}
export declare function mainPushProof(
  env: Record<string, string>,
  get: (path: string) => Promise<unknown>,
): Promise<Proof | undefined>;
export declare function mainPushOidcProof(
  env: Record<string, string>,
  get: (path: string) => Promise<unknown>,
): Promise<RevisionProof | undefined>;
