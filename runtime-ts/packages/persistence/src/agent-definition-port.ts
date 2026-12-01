import type { AgentAvailability, AgentRevisionContent } from "@hoox/domain";
import type {
  AdminPublishAgentRevisionWithGatesResult,
  EvaluationGateRule,
  EvaluationRedesignResponse,
} from "@hoox/protocol";

export type AgentEvaluationGateConfiguration = EvaluationRedesignResponse<"getGates">["data"];
export type AgentEvaluationGatePrecheck = EvaluationRedesignResponse<"precheckGates">["data"];
export type AgentPublishResult = StoredAgentDefinition &
  Pick<AdminPublishAgentRevisionWithGatesResult, "evaluationGateWarnings">;

export interface StoredAgentDefinition {
  readonly id: string;
  readonly status: "draft" | "published" | "disabled" | "revoked";
  readonly generation: number;
  readonly availability: AgentAvailability;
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
  readonly availability: AgentAvailability;
  readonly content: AgentRevisionContent;
  readonly revisionId: string;
  readonly idempotencyKey: string;
  readonly expectedGeneration: number;
  readonly auditAction?: "created" | "imported";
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
  readonly importDefinition?: { readonly id: string; readonly availability: AgentAvailability };
}
export interface AgentDefinitionCommandInput {
  readonly actorUserId: string;
  readonly definitionId: string;
  readonly idempotencyKey: string;
  readonly expectedGeneration: number;
}
export interface PublishAgentRevisionInput extends AgentDefinitionCommandInput {
  readonly revisionId: string;
}
export interface RevokeAgentRevisionInput extends PublishAgentRevisionInput {
  readonly reason: string;
}
export interface AgentDefinitionRepositoryPort {
  createDraft(input: CreateAgentDefinitionDraftInput): Promise<{
    readonly definition: StoredAgentDefinition;
    readonly revision: StoredAgentRevision;
  }>;
  createDraftRevision(input: CreateAgentRevisionDraftInput): Promise<StoredAgentRevision>;
  publish(input: PublishAgentRevisionInput): Promise<AgentPublishResult>;
  deactivate(input: AgentDefinitionCommandInput): Promise<StoredAgentDefinition>;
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

export interface SetAgentAvailabilityInput extends AgentDefinitionCommandInput {
  readonly availability: AgentAvailability;
}

export interface StoredAgentRevisionSummary extends Omit<StoredAgentRevision, "content"> {
  readonly displayName: string;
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
  getEvaluationGates(
    actorUserId: string,
    definitionId: string,
  ): Promise<AgentEvaluationGateConfiguration>;
  replaceEvaluationGates(
    input: AgentDefinitionCommandInput & {
      rules: EvaluationGateRule[];
    },
  ): Promise<AgentEvaluationGateConfiguration>;
  precheckEvaluationGates(
    actorUserId: string,
    definitionId: string,
    revisionId: string,
  ): Promise<AgentEvaluationGatePrecheck>;
  validateImport(
    actorUserId: string,
    configuration: {
      readonly id: string;
      readonly availability: AgentAvailability;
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
  listDefinitions(actorUserId: string): Promise<{
    readonly canManage: boolean;
    readonly builtinToolLimit: readonly string[];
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
    }[];
  }>;
  listRevisions(
    actorUserId: string,
    definitionId: string,
  ): Promise<
    | {
        readonly definition: StoredAgentDefinition;
        readonly items: readonly StoredAgentRevisionSummary[];
      }
    | undefined
  >;
  readAdminRevision(
    actorUserId: string,
    definitionId: string,
    revisionId: string,
  ): Promise<StoredAgentRevision | undefined>;
  setAvailability(input: SetAgentAvailabilityInput): Promise<StoredAgentDefinition>;
}
