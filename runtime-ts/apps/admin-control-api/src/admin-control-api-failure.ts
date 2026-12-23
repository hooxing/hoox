import type { ErrorEnvelope } from "@hoox/protocol";

export type FailureKind =
  | "bad_request"
  | "unsupported_media_type"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "agent_bound_to_user_app"
  | "dependency_unavailable"
  | "transaction_outcome_unknown"
  | "internal";

export class AdminControlApiFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly validationErrors?: ErrorEnvelope["validationErrors"],
  ) {
    super(kind);
  }
}
