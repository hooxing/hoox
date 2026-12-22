SET LOCAL lock_timeout = '5s';

ALTER TABLE user_app_settings_audits DROP COLUMN expected_revision_id;
