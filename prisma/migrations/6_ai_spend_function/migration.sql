-- Global AI spend guard: the hard daily/monthly cap sums cost_usd across all
-- tenants before a provider call. RLS hides other users' rows from the runtime
-- role, so the aggregate goes through a narrow SECURITY DEFINER function that
-- returns a single number (no row contents, no identifiers).
CREATE FUNCTION ai_spend_since(p_since timestamptz) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS
$$
  SELECT COALESCE(sum(a.cost_usd), 0)::numeric(12, 6)
  FROM ai_requests a
  WHERE a.created_at >= p_since
$$;

REVOKE ALL ON FUNCTION ai_spend_since(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'habit_diary_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION ai_spend_since(timestamptz) TO habit_diary_app';
  END IF;
END;
$$;
