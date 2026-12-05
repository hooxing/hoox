import type { Run, Thread } from "@hoox/domain";
import type { RunDto, ThreadDto } from "@hoox/protocol";

export const toThreadDto = (entity: Thread): ThreadDto => ({
  id: entity.id,
  tenantId: entity.tenantId,
  createdByUserId: entity.createdByUserId,
  agentDefinitionId: entity.agentDefinitionId,
  title: entity.title,
  status: entity.status,
  createdAt: entity.createdAt,
  updatedAt: entity.updatedAt,
});

export const toRunDto = (entity: Run, executionStatus?: RunDto["executionStatus"]): RunDto => ({
  id: entity.id,
  tenantId: entity.tenantId,
  threadId: entity.threadId,
  status: entity.status,
  ...(executionStatus === undefined ? {} : { executionStatus }),
  createdAt: entity.createdAt,
  updatedAt: entity.updatedAt,
});
