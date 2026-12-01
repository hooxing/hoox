SET LOCAL lock_timeout = '5s';

ALTER TABLE skill_publication_submissions ALTER COLUMN license_spdx DROP NOT NULL;
