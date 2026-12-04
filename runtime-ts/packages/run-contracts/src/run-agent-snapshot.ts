import {
  type AgentRevisionContent,
  decodeStoredAgentRevisionContent,
  digestCanonical,
  type Sha256Digest,
} from "@hoox/domain";

export interface RunAgentSnapshot {
  readonly userApp?: true;
  readonly definitionId: string;
  readonly revisionId: string;
  readonly revisionDigest: Sha256Digest;
  readonly content: AgentRevisionContent;
}

export type RunAgentStopCode = "AGENT_SNAPSHOT_INVALID" | "AGENT_REVISION_REVOKED";

export function digestAgentRevisionContent(content: AgentRevisionContent): Sha256Digest {
  return digestCanonical(content);
}

export function verifyRunAgentContent(
  content: AgentRevisionContent,
  revisionDigest: string,
): AgentRevisionContent {
  if (digestAgentRevisionContent(content) !== revisionDigest) {
    throw new Error("AGENT_SNAPSHOT_INVALID");
  }
  return decodeStoredAgentRevisionContent(content);
}
