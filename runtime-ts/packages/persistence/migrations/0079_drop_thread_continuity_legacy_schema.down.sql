-- 历史策略与 anchor 数据不可恢复；仅为 development/test 回滚重建空结构。
CREATE TABLE tenant_thread_continuity_policies (
  tenant_id text NOT NULL,
  policy_version bigint NOT NULL CHECK (policy_version BETWEEN 1 AND 9007199254740991),
  v2_read_enabled boolean NOT NULL DEFAULT false,
  new_thread_rollout_basis_points integer NOT NULL DEFAULT 0 CHECK (
    new_thread_rollout_basis_points BETWEEN 0 AND 10000
  ),
  legacy_anchor_read_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT
);

CREATE TABLE thread_context_legacy_anchors (
  tenant_id text NOT NULL,
  thread_id text NOT NULL,
  anchor_id text NOT NULL CHECK (octet_length(anchor_id) BETWEEN 8 AND 200),
  operation_id text NOT NULL CHECK (octet_length(operation_id) BETWEEN 8 AND 512),
  max_runs integer NOT NULL CHECK (max_runs BETWEEN 1 AND 10000),
  total_terminal_runs integer NOT NULL CHECK (total_terminal_runs >= 0),
  selected_runs integer NOT NULL CHECK (selected_runs BETWEEN 0 AND max_runs),
  backfilled_entries integer NOT NULL CHECK (backfilled_entries >= 0),
  gap_items integer NOT NULL CHECK (gap_items >= 0),
  first_context_sequence bigint NOT NULL CHECK (
    first_context_sequence BETWEEN 1 AND 9007199254740991
  ),
  anchor_context_sequence bigint NOT NULL CHECK (
    anchor_context_sequence BETWEEN first_context_sequence AND 9007199254740991
  ),
  source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  gap_reasons jsonb NOT NULL CHECK (
    jsonb_typeof(gap_reasons)='array' AND octet_length(gap_reasons::text) <= 16384
  ),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version=1),
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,thread_id),
  UNIQUE (tenant_id,anchor_id),
  UNIQUE (tenant_id,operation_id),
  FOREIGN KEY (tenant_id,thread_id) REFERENCES threads(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,thread_id,first_context_sequence)
    REFERENCES thread_context_entries(tenant_id,thread_id,sequence) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,thread_id,anchor_context_sequence)
    REFERENCES thread_context_entries(tenant_id,thread_id,sequence) ON DELETE RESTRICT
);

CREATE TABLE thread_continuity_profiles (
  tenant_id text NOT NULL,
  thread_id text NOT NULL,
  rollout_source text NOT NULL CHECK (rollout_source IN ('new_thread','legacy_anchor','manual')),
  cohort_bucket integer NOT NULL CHECK (cohort_bucket BETWEEN 0 AND 9999),
  rollout_selected boolean NOT NULL,
  policy_version bigint NOT NULL CHECK (policy_version BETWEEN 0 AND 9007199254740991),
  anchor_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,thread_id),
  FOREIGN KEY (tenant_id,thread_id) REFERENCES threads(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,anchor_id)
    REFERENCES thread_context_legacy_anchors(tenant_id,anchor_id) ON DELETE RESTRICT,
  CONSTRAINT thread_continuity_profile_anchor_shape_check CHECK (
    (rollout_source='legacy_anchor' AND anchor_id IS NOT NULL AND rollout_selected)
    OR (rollout_source<>'legacy_anchor' AND anchor_id IS NULL)
  )
);

-- down 只重建空的 anchor 结构；历史回填行可能引用已删除的 anchor。
-- NOT VALID 避免校验这些既有孤儿行，但仍约束之后新增或更新的行。
ALTER TABLE thread_context_legacy_backfill_items
  ADD CONSTRAINT thread_context_legacy_backfill_items_tenant_id_anchor_id_fkey
  FOREIGN KEY (tenant_id,anchor_id)
  REFERENCES thread_context_legacy_anchors(tenant_id,anchor_id) ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE tenant_thread_continuity_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_thread_continuity_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_thread_continuity_policies_tenant_policy
  ON tenant_thread_continuity_policies
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE thread_context_legacy_anchors ENABLE ROW LEVEL SECURITY;
ALTER TABLE thread_context_legacy_anchors FORCE ROW LEVEL SECURITY;
CREATE POLICY thread_context_legacy_anchors_tenant_policy ON thread_context_legacy_anchors
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE thread_continuity_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE thread_continuity_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY thread_continuity_profiles_tenant_policy ON thread_continuity_profiles
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
