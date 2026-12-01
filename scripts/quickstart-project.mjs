import { createHash } from "node:crypto";
import { resolve } from "node:path";

export function quickstartProjectName(repositoryRoot) {
  const absoluteRoot = resolve(repositoryRoot);
  const pathHash = createHash("sha256").update(absoluteRoot).digest("hex").slice(0, 16);
  return `hoox-quickstart-${pathHash}`;
}
