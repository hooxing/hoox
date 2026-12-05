BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL row_security = off;
SET LOCAL statement_timeout = '30s';

-- 只允许跳过初始化后仍没有任何运行时表的首次空库。缺表、权限不足或 Schema 错配不是空库。
SELECT EXISTS (SELECT FROM pg_namespace WHERE nspname = :'schema')
   AND NOT EXISTS (
     SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = :'schema' AND c.relkind IN ('r', 'p')
   ) AS fresh_schema \gset
\if :fresh_schema
  \if :include_actors
    SELECT json_build_object('database', current_database(), 'schema', :'schema', 'runs', '[]'::json);
  \else
    SELECT 0;
  \endif
\else
  WITH unfinished AS (
    SELECT r.tenant_id, r.thread_id, r.id AS run_id
    FROM :"schema".runs r
    WHERE r.status IN ('queued', 'running', 'waiting')
      AND NOT EXISTS (
        SELECT 1 FROM :"schema".thread_follow_up_queue q
        WHERE q.tenant_id = r.tenant_id AND q.run_id = r.id
      )
  )
  \if :include_actors
    SELECT json_build_object(
      'database', current_database(), 'schema', :'schema',
      'runs', COALESCE(json_agg(json_build_object(
        'tenantId', r.tenant_id, 'threadId', r.thread_id, 'runId', r.run_id, 'userId', actor.user_id
      ) ORDER BY r.tenant_id, r.run_id), '[]'::json)
    )
    FROM unfinished r
    LEFT JOIN LATERAL (
      SELECT m.user_id FROM :"schema".memberships m
      WHERE m.tenant_id = r.tenant_id AND m.status = 'active'
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.user_id
      LIMIT 1
    ) actor ON true;
  \else
    SELECT count(*) FROM unfinished;
  \endif
\endif
COMMIT;
