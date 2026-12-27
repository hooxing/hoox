import type { AdminHttpOverview } from "@hoox/protocol";
import { tr } from "../text.js";
const displayName = tr("查询车辆可用时间", "Check vehicle availability");
const description = tr(
  "按取车门店编号查询可预约的车辆和时间段。",
  "Look up available vehicles and pickup times by branch code.",
);
const draftId = "vehicle-availability",
  serverName = "availability",
  endpoint = "https://fleet.example.invalid",
  toolVersionId = "vehicle-availability-v1",
  pathTemplate = "/fleet/branches/{branch}/availability";
export const sampleToolOption = {
  toolVersionId,
  modelToolName: `http__${serverName}`,
  source: "http" as const,
  description,
  batchName: `${displayName} v1`,
};
export const sampleHttpTools: AdminHttpOverview = {
  drafts: [
    {
      draftId,
      displayName,
      serverName,
      endpoint,
      candidateVersionId: toolVersionId,
      generation: 1,
      credentialConfigured: true,
      timeoutMs: 10000,
      maxResponseBytes: 65536,
      sideEffect: "read_only",
      httpSpec: {
        format: 1,
        method: "GET",
        description,
        pathTemplate,
        parameters: [
          {
            name: "branch",
            location: "path",
            source: "model",
            type: "string",
            required: true,
            description: tr("取车门店编号", "Pickup branch code"),
          },
        ],
        auth: { kind: "bearer" },
        resultPaths: [],
      },
    },
  ],
  batches: [
    {
      batchId: "availability-1",
      source: "http",
      draftId,
      displayName: sampleToolOption.batchName,
      endpoint,
      serverName,
      method: "GET",
      pathTemplate,
      sequence: 1,
      draftGeneration: 1,
      createdAt: "2026-12-08T03:00:00Z",
      createdBy: "operations",
      revoked: false,
      tools: [
        {
          toolVersionId,
          modelToolName: sampleToolOption.modelToolName,
          description,
          remoteToolName: null,
          inputSchemaDigest: "0".repeat(64),
          sideEffect: "read_only",
          timeoutMs: 10000,
          maxResponseBytes: 65536,
          idempotent: true,
          credentialConfigured: true,
          revoked: false,
        },
      ],
    },
  ],
};
