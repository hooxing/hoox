SET LOCAL lock_timeout = '5s';

-- 若已有无许可证发布，回滚前必须由维护者补齐许可证事实。
ALTER TABLE skill_publication_submissions ALTER COLUMN license_spdx SET NOT NULL;
