import type {
  AgentThreadId,
  IsoTimestamp,
  Resource,
  ResourceId,
  ResourceOrigin,
  ResourceVersion,
  ResourceVersionId,
  RunId,
  TenantId,
  ThreadId,
  UserId,
} from "@hoox/domain";

/**
 * 只能接收认证层在重验 Membership 后提供的上下文；运行时格式校验是纵深防御，
 * 本结构本身不是不可伪造 capability，也不能证明调用者已经完成认证。
 */
export interface TrustedResourceContext {
  readonly tenantId: TenantId;
  readonly userId: UserId;
}

/** 只由已签发 promote capability 的 verifier 恢复，公开请求不能直接提交本结构。 */
export interface AuthorizedAgentResourceContext extends TrustedResourceContext {
  readonly actor: {
    readonly kind: "agent";
    readonly agentThreadId: AgentThreadId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  };
}

/** JSON 序列化后会丢失 registry 身份；服务只把它作为 unknown 交给 verifier。 */
export interface PromotionCapabilityVerifier {
  verify(capability: unknown): AuthorizedAgentResourceContext | undefined;
}

export interface ResourceSearchPosition {
  readonly updatedAt: IsoTimestamp;
  readonly resourceId: ResourceId;
}

/** 发现结果刻意不包含对象键、内容、签名地址或来源 Thread。 */
export interface ResourceSearchItem {
  readonly resourceId: ResourceId;
  readonly versionId: ResourceVersionId;
  readonly versionNumber: number;
  readonly name: string;
  readonly origin: ResourceOrigin;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly updatedAt: IsoTimestamp;
}

/** Repository 内部行；tenantId 和 visibility 在公开投影前必须再次校验。 */
export interface ResourceCatalogItem extends ResourceSearchItem {
  readonly tenantId: TenantId;
  readonly visibility: "searchable" | "pending_explicit_commit";
}

export interface ResourceCatalogPage {
  readonly items: readonly ResourceCatalogItem[];
  readonly nextPosition?: ResourceSearchPosition;
}

/**
 * 持久化实现必须先按认证上下文授权，并按 updatedAt DESC、resourceId DESC 排序。
 * searchable=false 的过程文件根本不能进入本端口的结果集合。
 */
export interface ResourceCatalog {
  search(input: {
    readonly context: TrustedResourceContext;
    readonly normalizedQuery: string;
    readonly limit: number;
    readonly after?: ResourceSearchPosition;
  }): Promise<ResourceCatalogPage>;
  resolveVersion(input: {
    readonly context: TrustedResourceContext;
    readonly resourceId: ResourceId;
    readonly versionId: ResourceVersionId;
  }): Promise<
    | { readonly status: "found"; readonly resource: Resource; readonly version: ResourceVersion }
    | { readonly status: "not_found" }
  >;
}
