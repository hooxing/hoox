SET LOCAL lock_timeout = '5s';

ALTER TABLE thread_input_receipts DROP COLUMN steer_author_user_id;
