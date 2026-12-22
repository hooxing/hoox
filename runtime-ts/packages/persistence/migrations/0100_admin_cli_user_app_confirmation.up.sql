SET LOCAL lock_timeout = '5s';

ALTER TABLE user_app_settings_audits ADD COLUMN expected_revision_id text;
