SET LOCAL lock_timeout = '5s';

-- 无 fallback 的干预输入没有提交者快照，目标 Run 的作者也可能是其他成员。
ALTER TABLE thread_input_receipts ADD COLUMN steer_author_user_id text,
  ADD CONSTRAINT thread_input_receipt_steer_author_fk FOREIGN KEY (tenant_id,steer_author_user_id)
    REFERENCES memberships(tenant_id,user_id) ON DELETE RESTRICT;
