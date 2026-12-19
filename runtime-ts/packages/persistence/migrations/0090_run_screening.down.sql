-- run_screening：在此编写对应的回退；无法安全回退时应明确失败。
-- 已合并或执行的迁移不可修改；新变化必须追加迁移。
DROP VIEW admin_run_screening_inputs, admin_run_screening_terminal_runs, admin_run_screening_negative_feedback, admin_run_screening_auto, admin_run_screening_pending;
DROP POLICY run_screening_dispatch_account ON user_accounts;
DROP TABLE run_screening_batch_runs, run_screening_results, run_screening_batches, run_screening_settings;
