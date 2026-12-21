-- Remove email verification. Accounts become active immediately after sign-up.

DROP TABLE email_verifications;

ALTER TABLE users DROP COLUMN email_verified_at;
