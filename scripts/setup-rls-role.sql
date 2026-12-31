-- Grant an existing restricted runtime role access after migrations (or when
-- the role was created after migrations were applied). Re-run after migrations
-- that add application tables or when provisioning a role under another name.
-- Run as the database owner/privileged migration role:
--
--   psql "$DATABASE_URL" -v app_role=habit_diary_app \
--     -f scripts/setup-rls-role.sql
--
-- The role itself must exist, must not own any tables, and must be NOBYPASSRLS
-- (and NOSUPERUSER), e.g.:
--   CREATE ROLE habit_diary_app LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS;
-- Only the application tables, their sequences and narrow helper/auth
-- functions are granted; Prisma's _prisma_migrations table is excluded.

\if :{?app_role}
\else
  \set app_role habit_diary_app
\endif

REVOKE ALL ON FUNCTION app_current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_goal_owner(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_habit_owner(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_user_by_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_touch_session(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_find_password_reset(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_delete_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_purge_expired(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION retention_purge_ai_requests(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION ai_spend_since(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION push_upsert_subscription(uuid, uuid, text, text, text, text, varchar) FROM PUBLIC;
REVOKE ALL ON FUNCTION push_due_reminders(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION push_purge_deliveries(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION email_due_reminders(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION email_purge_reminder_deliveries(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION request_metrics_record(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_overview(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION request_metrics_purge(timestamptz) FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  users, sessions, password_resets, goals, milestones, habits,
  habit_schedules, habit_months, check_ins, tasks, journal_entries,
  ai_requests, notification_preferences, push_subscriptions, push_deliveries,
  email_reminder_deliveries
  TO :"app_role";
-- Traffic aggregates are only accessible through SECURITY DEFINER functions.
REVOKE ALL ON TABLE request_metrics FROM :"app_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_role";
GRANT EXECUTE ON FUNCTION app_current_user_id() TO :"app_role";
GRANT EXECUTE ON FUNCTION app_is_goal_owner(integer) TO :"app_role";
GRANT EXECUTE ON FUNCTION app_is_habit_owner(integer) TO :"app_role";
GRANT EXECUTE ON FUNCTION auth_find_user_by_email(text) TO :"app_role";
GRANT EXECUTE ON FUNCTION auth_find_session(text) TO :"app_role";
GRANT EXECUTE ON FUNCTION auth_touch_session(text, timestamptz) TO :"app_role";
GRANT EXECUTE ON FUNCTION auth_find_password_reset(text) TO :"app_role";
GRANT EXECUTE ON FUNCTION auth_delete_session(text) TO :"app_role";
GRANT EXECUTE ON FUNCTION auth_purge_expired(timestamptz) TO :"app_role";
GRANT EXECUTE ON FUNCTION retention_purge_ai_requests(timestamptz, integer) TO :"app_role";
GRANT EXECUTE ON FUNCTION ai_spend_since(timestamptz) TO :"app_role";
GRANT EXECUTE ON FUNCTION push_upsert_subscription(uuid, uuid, text, text, text, text, varchar) TO :"app_role";
GRANT EXECUTE ON FUNCTION push_due_reminders(timestamptz, integer) TO :"app_role";
GRANT EXECUTE ON FUNCTION push_purge_deliveries(timestamptz) TO :"app_role";
GRANT EXECUTE ON FUNCTION email_due_reminders(timestamptz, integer) TO :"app_role";
GRANT EXECUTE ON FUNCTION email_purge_reminder_deliveries(timestamptz) TO :"app_role";
GRANT EXECUTE ON FUNCTION request_metrics_record(jsonb) TO :"app_role";
GRANT EXECUTE ON FUNCTION admin_overview(text, timestamptz) TO :"app_role";
GRANT EXECUTE ON FUNCTION request_metrics_purge(timestamptz) TO :"app_role";

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_role";
