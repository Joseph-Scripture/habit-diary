-- Retention purge scans ai_requests by created_at globally; the existing
-- user-leading indexes cannot serve that range scan efficiently.
CREATE INDEX ai_requests_created_at_idx ON ai_requests (created_at);
