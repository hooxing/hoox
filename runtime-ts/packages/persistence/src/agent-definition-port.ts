import type { SandboxBrowserReadiness } from "@hoox/admin-control";
import type { AgentRevisionContent } from "@hoox/domain";
import type { AgentPublicationDecision } from "@hoox/protocol";

export interface StoredAgentDefinition {
  readonly id: string;
  readonly status: "draft" | "published" | "disabled" | "revoked";
  readonly generation: number;
  readonly currentRevisionId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export interface StoredAgentRevision {
  readonly id: string;
  readonly definitionId: string;
  readonly revision: number;
  readonly status: "draft" | "published" | "revoked";
  readonly content: AgentRevisionContent;
  readonly versionNotes?: string;
  readonly digest: string;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly createdByDisplayName?: string;
}
export interface CreateAgentDefinitionDraftInput {
  readonly versionNotes?: string;
  readonly actorUserId: string;
  readonly id: string;
  readonly content: AgentRevisionContent;
  readonly revisionId: string;
  readonly idempotencyKey: string;
  readonly expectedGeneration: number;
  readonly auditAction?: "created" | "imported";
  readonly cliWorkspaceId?: string;
}
export interface CreateAgentRevisionDraftInput {
  readonly versionNotes?: string;
  readonly actorUserId: string;
  readonly definitionId: string;
  readonly revisionId: string;
  readonly content: AgentRevisionContent;
  readonly idempotencyKey: string;
  readonly expectedGeneration: number;
  readonly auditAction?: "created" | "imported";
  readonly importDefinition?: { readonly id: string };
  readonly cliWorkspaceId?: string;
}
export interface AgentDefinitionCommandInput {
  readonly actorUserId: string;
  readonly definitionId: string;
  readonly idempotencyKey: string;
  readonly expectedGeneration: number;
}
export interface DeactivateAgentDefinitionInput extends AgentDefinitionCommandInput {
  readonly cliWorkspaceId?: string;
}
export interface PublishAgentRevisionInput extends AgentDefinitionCommandInput {
  readonly revisionId: string;
  readonly cliWorkspaceId?: string;
  readonly reason?: string;
}
export interface CliAgentPublishRequest {
  readonly id: string;
  readonly definitionId: string;
  readonly currentVersion: number;
  readonly targetVersion: number;
  readonly displayName: string;
  readonly expiresAt: string;
  readonly reason?: string;
}
export type CliPublishAgentResult =
  | StoredAgentDefinition
  | { readonly status: "pending_confirmation"; readonly requestId: string };
export interface RevokeAgentRevisionInput extends PublishAgentRevisionInput {
  readonly reason: string;
}
export interface AgentDefinitionRepositoryPort {
  createDraft(input: CreateAgentDefinitionDraftInput): Promise<{
    readonly definition: StoredAgentDefinition;
    readonly revision: StoredAgentRevision;
  }>;
  createDraftRevision(
    input: CreateAgentRevisionDraftInput,
  ): Promise<StoredAgentRevision & { readonly definitionGeneration?: number }>;
  publish(input: PublishAgentRevisionInput): Promise<StoredAgentDefinition>;
  deactivate(input: DeactivateAgentDefinitionInput): Promise<StoredAgentDefinition>;
  revoke(input: RevokeAgentRevisionInput): Promise<StoredAgentDefinition>;
  readVisibleCurrent(
    tenantId: string,
    definitionId: string,
  ): Promise<
    | { readonly definition: StoredAgentDefinition; readonly revision?: StoredAgentRevision }
    | undefined
  >;
  listAvailable(tenantId: string): Promise<
    readonly {
      readonly definition: StoredAgentDefinition;
      readonly revision: StoredAgentRevision;
    }[]
  >;
  readCurrentPublished(
    tenantId: string,
    definitionId: string,
  ): Promise<StoredAgentRevision | undefined>;
  readRevisionById(tenantId: string, revisionId: string): Promise<StoredAgentRevision | undefined>;
}

export interface StoredAgentRevisionSummary extends Omit<StoredAgentRevision, "content"> {
  readonly displayName: string;
  readonly isCurrent?: boolean;
  readonly publicationDecision?: AgentPublicationDecision;
  readonly changedSections?: readonly (
    | "instructions"
    | "model"
    | "tools"
    | "skills"
    | "sandbox"
    | "memory"
    | "display"
  )[];
}

export interface AgentDefinitionAdminRepositoryPort
  extends Pick<
    AgentDefinitionRepositoryPort,
    "createDraft" | "createDraftRevision" | "publish" | "deactivate" | "revoke"
  > {
  restore(input: PublishAgentRevisionInput): Promise<StoredAgentDefinition>;
  decline?(
    input: PublishAgentRevisionInput & { readonly reason: string },
  ): Promise<AgentPublicationDecision>;
  publishCli?(
    input: PublishAgentRevisionInput & {
      readonly cliWorkspaceId: string;
      readonly tokenId: string;
    },
  ): Promise<CliPublishAgentResult>;
  inspectCliPublication?(
    actor: string,
    definitionId: string,
    requestId: string,
  ): Promise<CliAgentPublishRequest>;
  confirmCliPublication?(
    actor: string,
    definitionId: string,
    requestId: string,
  ): Promise<StoredAgentDefinition>;
  readCliOwnership?(
    actor: string,
    definitionId: string,
  ): Promise<{ readonly access: "unassigned" | "mine" | "another" }>;
  saveCliOwnership?(
    input: AgentDefinitionCommandInput & {
      readonly assigned: boolean;
    },
  ): Promise<StoredAgentDefinition>;
  validateImport(
    actorUserId: string,
    configuration: {
      readonly id: string;
      readonly content: AgentRevisionContent;
      readonly definitionId?: string;
      readonly expectedGeneration?: number;
    },
  ): Promise<void>;
  readRevisionForExport(
    actorUserId: string,
    definitionId: string,
    revisionId: string,
  ): Promise<
    | {
        readonly definition: StoredAgentDefinition;
        readonly revision: StoredAgentRevision;
      }
    | undefined
  >;
  listDefinitions(
    actorUserId: string,
    cliWorkspaceId?: string,
  ): Promise<{
    readonly canManage: boolean;
    readonly builtinToolLimit: readonly string[];
    readonly sandboxBrowserStatus?: SandboxBrowserReadiness;
    readonly skillOptions: readonly {
      readonly skillId: string;
      readonly displayName: string;
      readonly description: string;
      readonly versions: readonly string[];
    }[];
    readonly pinnedModelOptions: readonly Extract<
      AgentRevisionContent["model"],
      { mode: "pinned" }
    >[];
    readonly externalToolOptions: readonly {
      readonly toolVersionId: string;
      readonly source: "mcp" | "http";
      readonly modelToolName: string;
      readonly description: string;
      readonly batchName: string;
    }[];
    readonly items: readonly {
      readonly definition: StoredAgentDefinition;
      readonly revision?: StoredAgentRevisionSummary;
      readonly description: string;
      readonly pendingDraftRevisionId: string | null;
      readonly pendingDraftRevision: number | null;
    }[];
  }>;
  listRevisions(
    actorUserId: string,
    definitionId: string,
  ): Promise<
    | {
        readonly definition: StoredAgentDefinition;
        readonly items: readonly (StoredAgentRevisionSummary & {
          readonly hasEvaluations: boolean;
        })[];
      }
    | undefined
  >;
  readAdminRevision(
    actorUserId: string,
    definitionId: string,
    revisionId: string,
  ): Promise<StoredAgentRevision | undefined>;
}
