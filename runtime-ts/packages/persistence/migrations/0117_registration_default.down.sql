SET LOCAL lock_timeout = '5s';

DROP VIEW identity_registration_default;
ALTER TABLE installation_state DROP COLUMN registration_default_enabled;
