-- Per-habit monthly plans with descriptions, plus milestone descriptions
-- and a hidden default goal used when a habit is created without a goal.

-- ---------------------------------------------------------------------------
-- Milestone descriptions
-- ---------------------------------------------------------------------------

ALTER TABLE milestones ADD COLUMN description text;

-- ---------------------------------------------------------------------------
-- Default goal marker (habit creation without an explicit goal)
-- ---------------------------------------------------------------------------

ALTER TABLE goals ADD COLUMN is_default boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Habit monthly plan entries
-- ---------------------------------------------------------------------------

CREATE TABLE habit_months (
  id           serial PRIMARY KEY,
  habit_id     int NOT NULL REFERENCES habits ON DELETE CASCADE,
  month        date NOT NULL,
  description  text NOT NULL,
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habit_months_habit_id_month_key UNIQUE (habit_id, month),
  CONSTRAINT habit_months_description_not_blank CHECK (length(btrim(description)) > 0),
  CONSTRAINT habit_months_description_length CHECK (char_length(description) <= 2000),
  CONSTRAINT habit_months_month_first_day CHECK (date_part('day', month) = 1)
);

CREATE INDEX habit_months_habit_id_idx ON habit_months (habit_id);

CREATE TRIGGER habit_months_touch_updated_at
BEFORE UPDATE ON habit_months
FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
