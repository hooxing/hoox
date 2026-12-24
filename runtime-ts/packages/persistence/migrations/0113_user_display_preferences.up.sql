CREATE TABLE user_display_preferences (
  user_id text PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  display_detail text NOT NULL CHECK (display_detail IN ('detailed', 'milestones', 'result'))
);

ALTER TABLE user_display_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_display_preferences FORCE ROW LEVEL SECURITY;

DO $$
DECLARE runtime_role text := current_setting('app.runtime_role');
BEGIN
  EXECUTE format($policy$
    CREATE POLICY user_display_preferences_self ON user_display_preferences TO %I
      USING (user_id=NULLIF(current_setting('app.user_id',true),''))
      WITH CHECK (user_id=NULLIF(current_setting('app.user_id',true),''))
  $policy$,runtime_role);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE(display_detail) ON user_display_preferences TO %I',runtime_role);
END $$;
