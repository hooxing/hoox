SET LOCAL lock_timeout = '5s';

ALTER TABLE user_app_feature_settings ADD COLUMN scheduled_tasks_resumed_at timestamptz;

CREATE VIEW user_app_scheduled_tasks_gate WITH (security_barrier=true) AS
SELECT scheduled_tasks AS enabled,scheduled_tasks_resumed_at AS resumed_at
  FROM user_app_feature_settings FOR SHARE;

DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON user_app_scheduled_tasks_gate TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT UPDATE(scheduled_tasks_resumed_at) ON user_app_feature_settings TO %I',current_setting('app.admin_control_role'));
END $$;

ALTER TABLE scheduled_task_occurrences ADD COLUMN dispatch_claim_id uuid;

-- 旧消费者先提交输入，再关联发生项。仅回填能证明由同一任务修订、主体和输入受理的 Run。
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'scheduled_tasks','scheduled_task_revisions','thread_input_receipts','runs','run_skill_snapshots'
  ] LOOP
    EXECUTE format('CREATE POLICY scheduled_source_backfill ON %I FOR SELECT TO %I USING (true)',
      table_name,current_user);
  END LOOP;
  EXECUTE format('CREATE POLICY scheduled_source_backfill ON scheduled_task_occurrences TO %I USING (true) WITH CHECK (true)',current_user);
END $$;
LOCK TABLE scheduled_tasks,scheduled_task_revisions,thread_input_receipts,runs,run_skill_snapshots IN SHARE MODE;
WITH candidates AS (
  SELECT occurrence.tenant_id,occurrence.id,receipt.receipt_id,run.id AS run_id
    FROM scheduled_task_occurrences occurrence
    JOIN scheduled_tasks task ON task.tenant_id=occurrence.tenant_id AND task.id=occurrence.task_id
    JOIN scheduled_task_revisions revision ON revision.tenant_id=occurrence.tenant_id
      AND revision.task_id=occurrence.task_id AND revision.revision=occurrence.task_revision
    JOIN thread_input_receipts receipt ON receipt.tenant_id=task.tenant_id
      AND receipt.thread_id=task.target_thread_id AND receipt.client_request_id='automation.' || occurrence.id
    JOIN runs run ON run.tenant_id=receipt.tenant_id AND run.thread_id=receipt.thread_id AND run.id=receipt.queued_run_id
    JOIN run_skill_snapshots skills ON skills.tenant_id=run.tenant_id AND skills.run_id=run.id
      AND skills.user_id=task.owner_user_id
   WHERE occurrence.run_id IS NULL
     AND receipt.requested_mode='follow_up' AND receipt.input_attachments='{}'::jsonb
     AND receipt.input_text=concat_ws(chr(10),'[定时任务触发]','任务名称：' || revision.name,
       '请执行以下指令，并在结果中说明本次实际完成内容：',revision.instruction)
     AND receipt.request_digest=encode(sha256(convert_to(
       '[' || to_json(task.id)::text || ',' || to_json(occurrence.id)::text || ',' || to_json(receipt.input_text)::text || ']',
       'UTF8')),'hex')
)
UPDATE scheduled_task_occurrences occurrence SET state='enqueued',run_id=candidate.run_id,
  receipt_id=candidate.receipt_id,failure_code=NULL,updated_at=clock_timestamp()
FROM candidates candidate WHERE occurrence.tenant_id=candidate.tenant_id AND occurrence.id=candidate.id;

DROP POLICY scheduled_source_backfill ON scheduled_task_occurrences;
DROP POLICY scheduled_source_backfill ON scheduled_tasks;
DROP POLICY scheduled_source_backfill ON scheduled_task_revisions;
DROP POLICY scheduled_source_backfill ON thread_input_receipts;
DROP POLICY scheduled_source_backfill ON runs;
DROP POLICY scheduled_source_backfill ON run_skill_snapshots;

CREATE INDEX scheduled_task_occurrences_run_idx ON scheduled_task_occurrences(tenant_id,run_id)
  WHERE run_id IS NOT NULL;

-- 只允许重绑定尚无执行尝试、且已让出 Thread head 的定时 Run，不开放输入表的列写权。
CREATE VIEW parked_scheduled_run_input WITH (security_barrier=true) AS
SELECT input.tenant_id,input.thread_id,input.run_id,input.base_revision_id,input.context_through_sequence
  FROM run_execution_inputs input
 WHERE input.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND EXISTS (SELECT 1 FROM scheduled_task_occurrences occurrence
       WHERE occurrence.tenant_id=input.tenant_id AND occurrence.run_id=input.run_id AND occurrence.state='enqueued')
   AND EXISTS (SELECT 1 FROM thread_follow_up_queue queue
       WHERE queue.tenant_id=input.tenant_id AND queue.thread_id=input.thread_id AND queue.run_id=input.run_id
         AND queue.state='queued' AND queue.claim_epoch=0)
   AND NOT EXISTS (SELECT 1 FROM execution_attempts attempt
       WHERE attempt.tenant_id=input.tenant_id AND attempt.run_id=input.run_id)
WITH LOCAL CHECK OPTION;
DO $$
BEGIN
  EXECUTE format('GRANT UPDATE(dispatch_claim_id) ON scheduled_task_occurrences TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT SELECT, UPDATE(base_revision_id,context_through_sequence) ON parked_scheduled_run_input TO %I',current_setting('app.runtime_role'));
END $$;
