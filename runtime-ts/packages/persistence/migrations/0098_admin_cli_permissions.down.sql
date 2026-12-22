SET LOCAL lock_timeout = '5s';

ALTER TABLE admin_access_tokens DROP COLUMN delegated_scopes;
ALTER TABLE admin_cli_login_requests DROP COLUMN delegated_scopes;
