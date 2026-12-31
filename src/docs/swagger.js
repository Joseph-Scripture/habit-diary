import path from "node:path";
import { fileURLToPath } from "node:url";
import swaggerJsdoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const definition = {
  openapi: "3.0.3",
  info: {
    title: "Habit Diary API",
    version: "0.1.0",
    description: [
      "HTTP API for Habit Diary — yearly goals, habits, check-ins and a daily journal.",
      "",
      "### Authentication",
      "Cookie-based sessions. **Register a new account** creates an active account immediately (no email verification), then call **Sign in and start a session** with *Try it out* — the browser stores the `HttpOnly` session cookie automatically and sends it on subsequent requests. In production the cookie is named `__Host-session_token` and requires HTTPS.",
      "",
      "State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) with an `Origin`/`Referer` outside the configured CORS allow-list are rejected with `403 csrf_failed`. Every endpoint is rate limited (`429 rate_limited` with `Retry-After`); AI routes add stricter per-user, per-IP and global limits (`429 ai_rate_limited` with `Retry-After`).",
      "",
      "### Error format",
      "All errors use `{ \"error\": { \"code\", \"message\", \"details\"? } }`.",
    ].join("\n"),
  },
  servers: [{ url: "/", description: "Current server" }],
  tags: [
    { name: "Health", description: "Service and database connectivity" },
    {
      name: "Auth",
      description: "Registration, sessions, password recovery and account deletion",
    },
    {
      name: "Profile",
      description: "Signed-in user's profile, timezone and locale preferences",
    },
    {
      name: "Habits",
      description: "Habits, schedule versions, check-ins and per-habit monthly plans",
    },
    {
      name: "Today",
      description: "Aggregate read model for the current diary day",
    },
    {
      name: "Journal",
      description: "One daily journal entry per diary day, editable and browsable by month",
    },
    {
      name: "Goals",
      description: "Yearly goals, counts, archive lifecycle and detail views",
    },
    {
      name: "Milestones",
      description: "Goal milestones, completion toggles and atomic reordering",
    },
    {
      name: "Tasks",
      description: "Goal tasks, due states, completion toggles and filters",
    },
    {
      name: "AI",
      description: "Optional AI planning assistant — structured proposals only, nothing is saved",
    },
    {
      name: "Insights",
      description: "Derived habit analytics, completion heatmap, streaks and goal progress",
    },
    {
      name: "Notifications",
      description: "Web Push reminder preferences and browser subscriptions",
    },
    {
      name: "Admin",
      description: "Administrator-only operational dashboard metrics",
    },
  ],
  components: {
    securitySchemes: {
      sessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "session_token",
        description: "Session cookie set by `POST /v1/auth/login` (named `__Host-session_token` in production).",
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: {
              code: { type: "string", example: "invalid_credentials" },
              message: { type: "string", example: "Invalid email or password." },
              details: { type: "object", additionalProperties: true },
            },
          },
        },
      },
      ValidationError: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: {
              code: { type: "string", example: "validation_error" },
              message: { type: "string", example: "The request contains invalid data." },
              details: {
                type: "object",
                properties: {
                  fieldErrors: {
                    type: "object",
                    additionalProperties: { type: "array", items: { type: "string" } },
                    example: { email: ["Must be a valid email address."] },
                  },
                },
              },
            },
          },
        },
      },
      MessageResponse: {
        type: "object",
        required: ["message"],
        properties: { message: { type: "string" } },
      },
      RegisterRequest: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: { type: "string", format: "email", maxLength: 254, example: "alice@example.com" },
          password: {
            type: "string",
            format: "password",
            minLength: 8,
            maxLength: 72,
            pattern: "^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9\\s]).{8,72}$",
            description: "At least 8 characters with a lowercase letter, an uppercase letter, a number and a special character.",
            example: "Correct-Horse-Battery9",
          },
          name: { type: "string", maxLength: 100, description: "Optional display name.", example: "Alice" },
        },
      },
      RegisterResponse: {
        type: "object",
        required: ["message", "user"],
        properties: {
          message: { type: "string", example: "Account created successfully. You can now sign in." },
          user: { $ref: "#/components/schemas/User" },
        },
      },
      EmailRequest: {
        type: "object",
        required: ["email"],
        properties: {
          email: { type: "string", format: "email", maxLength: 254, example: "alice@example.com" },
        },
      },
      LoginRequest: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: { type: "string", format: "email", maxLength: 254, example: "alice@example.com" },
          password: { type: "string", format: "password", maxLength: 72, example: "Correct-Horse-Battery9" },
        },
      },
      ResetPasswordRequest: {
        type: "object",
        required: ["token", "password"],
        properties: {
          token: { type: "string", minLength: 1, maxLength: 256, description: "Raw token from the reset email link." },
          password: {
            type: "string",
            format: "password",
            minLength: 8,
            maxLength: 72,
            pattern: "^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9\\s]).{8,72}$",
            description: "At least 8 characters with a lowercase letter, an uppercase letter, a number and a special character.",
            example: "Brand-New-Password7",
          },
        },
      },
      DeleteAccountRequest: {
        type: "object",
        required: ["password"],
        properties: {
          password: { type: "string", format: "password", description: "Current password, confirming irreversible account deletion." },
        },
      },
      User: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          email: { type: "string", format: "email" },
          name: { type: "string", nullable: true },
          timezone: { type: "string", example: "Africa/Douala" },
          locale: { type: "string", enum: ["en", "fr"] },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      MeResponse: {
        type: "object",
        properties: { user: { $ref: "#/components/schemas/User" } },
      },
      UpdateProfileRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          name: {
            type: "string",
            nullable: true,
            maxLength: 100,
            description: "Display name; trimmed, blank or null clears it. Omit to leave unchanged.",
            example: "Alice",
          },
          timezone: {
            type: "string",
            minLength: 1,
            maxLength: 100,
            description: "IANA timezone accepted by PostgreSQL pg_timezone_names. Affects future diary-day calculations only.",
            example: "Europe/Paris",
          },
          locale: {
            type: "string",
            enum: ["en", "fr"],
            description: "UI language; case-insensitive.",
            example: "fr",
          },
        },
      },
      HabitSchedule: {
        type: "object",
        properties: {
          effectiveFrom: { type: "string", format: "date", example: "2026-12-21" },
          timesPerWeek: { type: "integer", minimum: 1, maximum: 7, example: 3 },
          unit: { type: "string", nullable: true, maxLength: 40, example: "km" },
          targetAmount: { type: "number", nullable: true, example: 5 },
          skipsPerMonth: { type: "integer", minimum: 0, maximum: 31, example: 2 },
          paused: { type: "boolean", example: false },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      HabitMonth: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          month: { type: "string", format: "date", example: "2026-12-01" },
          description: { type: "string", maxLength: 2000, example: "Build the routine" },
          completedAt: { type: "string", format: "date-time", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      Habit: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          title: { type: "string", example: "Morning run" },
          goalId: { type: "integer", example: 1 },
          milestoneId: { type: "integer", nullable: true },
          archivedAt: { type: "string", format: "date-time", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          goal: {
            type: "object",
            nullable: true,
            properties: {
              id: { type: "integer" },
              title: { type: "string" },
              description: { type: "string", nullable: true },
              year: { type: "integer", example: 2026 },
              archivedAt: { type: "string", format: "date-time", nullable: true },
            },
          },
          milestone: {
            type: "object",
            nullable: true,
            properties: {
              id: { type: "integer" },
              title: { type: "string" },
              description: { type: "string", nullable: true },
              dueDate: { type: "string", format: "date", nullable: true },
              position: { type: "integer" },
              completedAt: { type: "string", format: "date-time", nullable: true },
            },
          },
          currentSchedule: {
            allOf: [{ $ref: "#/components/schemas/HabitSchedule" }],
            nullable: true,
          },
          schedules: {
            type: "array",
            description: "Full schedule history, newest first (detail responses only).",
            items: { $ref: "#/components/schemas/HabitSchedule" },
          },
          months: {
            type: "array",
            description: "Monthly plan entries in month order.",
            items: { $ref: "#/components/schemas/HabitMonth" },
          },
        },
      },
      SkipBudget: {
        type: "object",
        properties: {
          month: { type: "string", example: "2026-12" },
          limit: { type: "integer", nullable: true, example: 2 },
          used: { type: "integer", example: 0 },
          remaining: { type: "integer", nullable: true, example: 2 },
        },
      },
      CheckIn: {
        type: "object",
        properties: {
          habitId: { type: "integer", example: 1 },
          day: { type: "string", format: "date", example: "2026-12-21" },
          status: { type: "string", enum: ["done", "skipped"], example: "done" },
          amount: { type: "number", nullable: true, example: 5 },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      CheckInResponse: {
        type: "object",
        properties: { checkIn: { $ref: "#/components/schemas/CheckIn" } },
      },
      CheckInListResponse: {
        type: "object",
        properties: {
          from: { type: "string", format: "date", example: "2026-12-01" },
          to: { type: "string", format: "date", example: "2026-12-31" },
          checkIns: { type: "array", items: { $ref: "#/components/schemas/CheckIn" } },
          skipBudget: { $ref: "#/components/schemas/SkipBudget" },
        },
      },
      UpsertCheckInRequest: {
        type: "object",
        required: ["status"],
        properties: {
          day: {
            type: "string",
            format: "date",
            description: "Target diary day (defaults to today on /v1/habits/{id}/check-ins; ignored on the day-path form).",
            example: "2026-12-21",
          },
          status: { type: "string", enum: ["done", "skipped"], example: "done" },
          amount: {
            type: "number",
            nullable: true,
            description: "Positive amount with at most 2 decimals for a measurable habit's done check-in; omit/null otherwise.",
            example: 5,
          },
        },
      },
      CreateScheduleRequest: {
        type: "object",
        properties: {
          effectiveFrom: {
            type: "string",
            format: "date",
            description: "Defaults to the current diary day; must not be in the past.",
            example: "2026-12-28",
          },
          timesPerWeek: { type: "integer", minimum: 1, maximum: 7, description: "Defaults to the newest existing version." },
          unit: { type: "string", nullable: true, maxLength: 40, description: "Immutable across versions; valid only together with targetAmount." },
          targetAmount: { type: "number", nullable: true, description: "Positive, max 2 decimals; valid only together with unit." },
          skipsPerMonth: { type: "integer", minimum: 0, maximum: 31 },
          paused: { type: "boolean", description: "true pauses expectations from effectiveFrom onward; check-ins remain optional." },
        },
      },
      UpdateScheduleRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          timesPerWeek: { type: "integer", minimum: 1, maximum: 7 },
          unit: { type: "string", nullable: true, maxLength: 40 },
          targetAmount: { type: "number", nullable: true },
          skipsPerMonth: { type: "integer", minimum: 0, maximum: 31 },
          paused: { type: "boolean" },
        },
      },
      ScheduleResponse: {
        type: "object",
        properties: { schedule: { $ref: "#/components/schemas/HabitSchedule" } },
      },
      ScheduleListResponse: {
        type: "object",
        properties: {
          schedules: { type: "array", items: { $ref: "#/components/schemas/HabitSchedule" } },
        },
      },
      EffectiveScheduleResponse: {
        type: "object",
        properties: {
          day: { type: "string", format: "date", example: "2026-12-21" },
          schedule: {
            allOf: [{ $ref: "#/components/schemas/HabitSchedule" }],
            nullable: true,
          },
        },
      },
      HabitProgressCounts: {
        type: "object",
        properties: {
          expected: { type: "integer", example: 10 },
          done: { type: "integer", example: 4 },
          skipped: { type: "integer", example: 1 },
          missed: { type: "integer", example: 4 },
          pending: { type: "integer", example: 1 },
          covered: { type: "integer", example: 5 },
        },
      },
      HabitStreak: {
        type: "object",
        properties: {
          current: { type: "integer", example: 4 },
          mode: { type: "string", enum: ["daily", "weekly"], example: "daily" },
          timesPerWeek: { type: "integer", minimum: 1, maximum: 7, example: 7 },
          unit: { type: "string", enum: ["days", "weeks"], example: "days" },
        },
      },
      HabitProgressResponse: {
        type: "object",
        properties: {
          asOf: { type: "string", format: "date", example: "2026-12-21" },
          streak: { $ref: "#/components/schemas/HabitStreak" },
          month: {
            allOf: [
              { $ref: "#/components/schemas/HabitProgressCounts" },
              {
                type: "object",
                properties: { month: { type: "string", example: "2026-12" } },
              },
            ],
          },
          total: {
            allOf: [
              { $ref: "#/components/schemas/HabitProgressCounts" },
              {
                type: "object",
                properties: {
                  since: { type: "string", format: "date", example: "2026-12-01" },
                },
              },
            ],
          },
        },
      },
      HabitCalendarDay: {
        type: "object",
        properties: {
          day: { type: "string", format: "date", example: "2026-12-21" },
          state: {
            type: "string",
            enum: [
              "done",
              "skipped",
              "missed",
              "pending",
              "paused",
              "future",
              "before_start",
              "archived",
            ],
            example: "done",
          },
          expected: { type: "boolean", example: true },
          paused: { type: "boolean", example: false },
          checkIn: {
            allOf: [{ $ref: "#/components/schemas/CheckIn" }],
            nullable: true,
          },
        },
      },
      HabitCalendarResponse: {
        type: "object",
        properties: {
          asOf: { type: "string", format: "date", example: "2026-12-21" },
          month: { type: "string", example: "2026-12" },
          days: {
            type: "array",
            items: { $ref: "#/components/schemas/HabitCalendarDay" },
          },
        },
      },
      TodayHabit: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          title: { type: "string", example: "Morning run" },
          goalId: { type: "integer", example: 1 },
          milestoneId: { type: "integer", nullable: true },
          archivedAt: { type: "string", format: "date-time", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          goal: { type: "object", nullable: true },
          milestone: { type: "object", nullable: true },
          currentSchedule: { $ref: "#/components/schemas/HabitSchedule" },
          todayCheckIn: {
            allOf: [{ $ref: "#/components/schemas/CheckIn" }],
            nullable: true,
          },
          expected: { type: "boolean", example: true },
          skipBudget: { $ref: "#/components/schemas/SkipBudget" },
        },
      },
      TodayTask: {
        allOf: [
          { $ref: "#/components/schemas/Task" },
          {
            type: "object",
            properties: {
              goalTitle: { type: "string", nullable: true, example: "Read more books" },
              milestoneTitle: { type: "string", nullable: true, example: "Finish first book" },
            },
          },
        ],
      },
      TodayMilestone: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          goalId: { type: "integer", example: 1 },
          goalTitle: { type: "string", nullable: true, example: "Read more books" },
          title: { type: "string", example: "Finish first book" },
          description: { type: "string", nullable: true },
          dueDate: { type: "string", format: "date", nullable: true, example: "2026-12-24" },
        },
      },
      TodayHighlights: {
        type: "object",
        properties: {
          habits: {
            type: "object",
            properties: {
              expected: { type: "integer", example: 2 },
              done: { type: "integer", example: 1 },
              skipped: { type: "integer", example: 0 },
            },
          },
          milestones: {
            type: "object",
            properties: {
              total: { type: "integer", example: 4 },
              completed: { type: "integer", example: 1 },
              overdue: { type: "array", items: { $ref: "#/components/schemas/TodayMilestone" } },
              dueToday: { type: "array", items: { $ref: "#/components/schemas/TodayMilestone" } },
              upcoming: { type: "array", items: { $ref: "#/components/schemas/TodayMilestone" } },
            },
          },
        },
      },
      JournalEntry: {
        type: "object",
        properties: {
          day: { type: "string", format: "date", example: "2026-12-21" },
          body: { type: "string", maxLength: 20000, example: "Woke up early and finished my run." },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      JournalEntryResponse: {
        type: "object",
        properties: {
          entry: {
            allOf: [{ $ref: "#/components/schemas/JournalEntry" }],
            nullable: true,
          },
        },
      },
      JournalMonthResponse: {
        type: "object",
        properties: {
          month: { type: "string", example: "2026-12" },
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                day: { type: "string", format: "date", example: "2026-12-21" },
                updatedAt: { type: "string", format: "date-time" },
              },
            },
          },
        },
      },
      SaveJournalEntryRequest: {
        type: "object",
        required: ["body"],
        properties: {
          body: {
            type: "string",
            maxLength: 20000,
            description: "Non-blank text creates/updates the entry; an empty or whitespace-only body deletes it.",
            example: "A short note about the day.",
          },
          day: {
            type: "string",
            format: "date",
            description: "Only on PUT /v1/journal: optional day, defaults to the current diary day.",
            example: "2026-12-21",
          },
        },
      },
      AiMilestoneSuggestion: {
        type: "object",
        required: ["title", "description"],
        properties: {
          title: { type: "string", maxLength: 200, example: "Run a half marathon" },
          description: {
            type: "string",
            maxLength: 2000,
            nullable: true,
            example: "Build up to 21 km by the end of the year.",
          },
        },
      },
      AiTaskSuggestion: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", maxLength: 200, example: "Book a running gait analysis" },
        },
      },
      AiHabitSuggestion: {
        type: "object",
        required: ["title", "unit", "targetAmount", "timesPerWeek"],
        properties: {
          title: { type: "string", maxLength: 200, example: "Morning run" },
          unit: { type: "string", maxLength: 40, nullable: true, example: "km" },
          targetAmount: {
            type: "number",
            nullable: true,
            description: "Positive amount with at most 2 decimals; null together with unit for a yes/no habit.",
            example: 5,
          },
          timesPerWeek: { type: "integer", minimum: 1, maximum: 7, example: 3 },
        },
      },
      AiSuggestionRequest: {
        type: "object",
        required: ["kind", "goalId"],
        properties: {
          kind: {
            type: "string",
            enum: ["plan_goal", "break_down_milestone", "suggest_habits"],
            example: "plan_goal",
          },
          goalId: {
            type: "integer",
            minimum: 1,
            description: "The signed-in user's non-default goal.",
            example: 1,
          },
          milestoneId: {
            type: "integer",
            minimum: 1,
            description: "Required for `break_down_milestone`; must belong to goalId.",
            example: 4,
          },
        },
      },
      AiSuggestionsResponse: {
        type: "object",
        required: ["kind", "suggestions"],
        properties: {
          kind: { type: "string", enum: ["plan_goal", "break_down_milestone", "suggest_habits"] },
          suggestions: {
            type: "object",
            description: "Proposal groups for the requested kind; nothing has been persisted.",
            properties: {
              milestones: { type: "array", items: { $ref: "#/components/schemas/AiMilestoneSuggestion" } },
              tasks: { type: "array", items: { $ref: "#/components/schemas/AiTaskSuggestion" } },
              habits: { type: "array", items: { $ref: "#/components/schemas/AiHabitSuggestion" } },
            },
          },
        },
      },
      TodayResponse: {
        type: "object",
        properties: {
          diaryDay: { type: "string", format: "date", example: "2026-12-21" },
          timezone: { type: "string", example: "Africa/Douala" },
          habits: { type: "array", items: { $ref: "#/components/schemas/TodayHabit" } },
          tasks: {
            type: "array",
            description: "Open tasks due today or overdue, earliest due date first.",
            items: { $ref: "#/components/schemas/TodayTask" },
          },
          journalEntry: {
            allOf: [{ $ref: "#/components/schemas/JournalEntry" }],
            nullable: true,
          },
          highlights: { $ref: "#/components/schemas/TodayHighlights" },
        },
      },
      GoalCounts: {
        type: "object",
        properties: {
          milestones: { type: "integer", example: 2 },
          habits: { type: "integer", example: 1 },
          tasks: { type: "integer", example: 3 },
          checkIns: { type: "integer", example: 12 },
          schedules: { type: "integer", example: 2 },
        },
      },
      Goal: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          year: { type: "integer", minimum: 2026, maximum: 2100, example: 2026 },
          title: { type: "string", minLength: 1, maxLength: 200, example: "Read more books" },
          description: { type: "string", nullable: true, maxLength: 2000 },
          isDefault: { type: "boolean", example: false },
          archivedAt: { type: "string", format: "date-time", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          counts: { $ref: "#/components/schemas/GoalCounts" },
        },
      },
      GoalDetail: {
        allOf: [
          { $ref: "#/components/schemas/Goal" },
          {
            type: "object",
            properties: {
              milestones: {
                type: "array",
                description: "Milestones in position order.",
                items: { $ref: "#/components/schemas/Milestone" },
              },
              habits: {
                type: "array",
                description: "Habits of the goal with current schedule summary and monthly plan.",
                items: { $ref: "#/components/schemas/Habit" },
              },
              tasks: {
                type: "array",
                description: "Tasks in default task order.",
                items: { $ref: "#/components/schemas/Task" },
              },
              progress: {
                type: "object",
                properties: {
                  milestones: {
                    type: "object",
                    properties: {
                      total: { type: "integer", example: 2 },
                      completed: { type: "integer", example: 1 },
                    },
                  },
                  habits: {
                    type: "object",
                    properties: {
                      total: { type: "integer", example: 1 },
                      active: { type: "integer", example: 1 },
                    },
                  },
                  tasks: {
                    type: "object",
                    properties: {
                      total: { type: "integer", example: 3 },
                      completed: { type: "integer", example: 1 },
                    },
                  },
                },
              },
            },
          },
        ],
      },
      CreateGoalRequest: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200, example: "Read more books" },
          description: {
            type: "string",
            nullable: true,
            maxLength: 2000,
            description: "Optional description; blank or null stores null.",
          },
          year: {
            type: "integer",
            minimum: 2026,
            maximum: 2100,
            description: "Defaults to the year of the user's current diary day.",
            example: 2026,
          },
        },
      },
      UpdateGoalRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", nullable: true, maxLength: 2000 },
          year: { type: "integer", minimum: 2026, maximum: 2100 },
          archived: { type: "boolean", description: "true archives the goal, false unarchives it." },
        },
      },
      GoalResponse: {
        type: "object",
        properties: { goal: { $ref: "#/components/schemas/GoalDetail" } },
      },
      GoalListResponse: {
        type: "object",
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/Goal" } },
          nextCursor: { type: "string", nullable: true, example: null },
        },
      },
      Milestone: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          goalId: { type: "integer", example: 1 },
          title: { type: "string", minLength: 1, maxLength: 200, example: "Finish first book" },
          description: { type: "string", nullable: true, maxLength: 2000 },
          dueDate: { type: "string", format: "date", nullable: true, example: "2026-03-31" },
          position: { type: "integer", minimum: 0, example: 0 },
          completedAt: { type: "string", format: "date-time", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      CreateMilestoneRequest: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200, example: "Finish first book" },
          description: { type: "string", nullable: true, maxLength: 2000 },
          dueDate: { type: "string", format: "date", nullable: true, example: "2026-03-31" },
          position: {
            type: "integer",
            minimum: 0,
            description: "Omit to append after the current maximum position.",
          },
        },
      },
      UpdateMilestoneRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", nullable: true, maxLength: 2000 },
          dueDate: { type: "string", format: "date", nullable: true },
          position: { type: "integer", minimum: 0 },
          completed: { type: "boolean", description: "true sets completedAt if empty, false clears it." },
        },
      },
      ReorderMilestonesRequest: {
        type: "object",
        required: ["milestoneIds"],
        properties: {
          milestoneIds: {
            type: "array",
            description: "Complete ordered list of milestone ids for the goal.",
            items: { type: "integer", minimum: 1 },
            example: [3, 1, 2],
          },
        },
      },
      MilestoneResponse: {
        type: "object",
        properties: { milestone: { $ref: "#/components/schemas/Milestone" } },
      },
      MilestoneListResponse: {
        type: "object",
        properties: {
          milestones: { type: "array", items: { $ref: "#/components/schemas/Milestone" } },
        },
      },
      Task: {
        type: "object",
        properties: {
          id: { type: "integer", example: 1 },
          goalId: { type: "integer", example: 1 },
          milestoneId: { type: "integer", nullable: true, example: 1 },
          title: { type: "string", minLength: 1, maxLength: 200, example: "Buy the first book" },
          dueDate: { type: "string", format: "date", nullable: true, example: "2026-01-15" },
          completedAt: { type: "string", format: "date-time", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      CreateTaskRequest: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200, example: "Buy the first book" },
          dueDate: { type: "string", format: "date", nullable: true, example: "2026-01-15" },
          milestoneId: {
            type: "integer",
            minimum: 1,
            nullable: true,
            description: "A milestone belonging to the same goal.",
          },
        },
      },
      UpdateTaskRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          dueDate: { type: "string", format: "date", nullable: true },
          milestoneId: {
            type: "integer",
            minimum: 1,
            nullable: true,
            description: "A milestone of the same goal; null unlinks the milestone.",
          },
          completed: { type: "boolean", description: "true sets completedAt if empty, false clears it." },
        },
      },
      TaskResponse: {
        type: "object",
        properties: { task: { $ref: "#/components/schemas/Task" } },
      },
      TaskListResponse: {
        type: "object",
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/Task" } },
          nextCursor: { type: "string", nullable: true, example: null },
        },
      },
      CreateHabitRequest: {
        type: "object",
        required: ["title", "months"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200, example: "Morning run" },
          goalId: {
            type: "integer",
            minimum: 1,
            description: "Optional existing goal owned by the user. Omit to use the hidden default goal for the current diary year.",
          },
          milestoneId: {
            type: "integer",
            minimum: 1,
            description: "Optional milestone in goalId; requires goalId.",
          },
          schedule: {
            type: "object",
            properties: {
              effectiveFrom: {
                type: "string",
                format: "date",
                description: "Defaults to the user's current diary day; must not be in the future.",
                example: "2026-12-21",
              },
              timesPerWeek: { type: "integer", minimum: 1, maximum: 7, default: 7 },
              unit: {
                type: "string",
                nullable: true,
                maxLength: 40,
                description: "Measure unit; provide together with targetAmount, or omit both for a yes/no habit.",
                example: "km",
              },
              targetAmount: {
                type: "number",
                nullable: true,
                exclusiveMinimum: true,
                description: "Positive target up to 2 decimals; provide together with unit.",
                example: 5,
              },
              skipsPerMonth: { type: "integer", minimum: 0, maximum: 31, default: 2 },
              paused: { type: "boolean", default: false },
            },
          },
          months: {
            type: "array",
            minItems: 1,
            maxItems: 12,
            description: "The number of entries is the user-chosen plan length; months start at the current diary month.",
            items: {
              type: "object",
              required: ["description"],
              properties: {
                description: { type: "string", minLength: 1, maxLength: 2000, example: "Build the routine" },
              },
            },
          },
        },
      },
      UpdateHabitRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          archived: { type: "boolean", description: "true archives the habit, false unarchives it." },
        },
      },
      UpdateHabitMonthRequest: {
        type: "object",
        minProperties: 1,
        properties: {
          description: { type: "string", minLength: 1, maxLength: 2000 },
          completed: { type: "boolean", description: "true sets completedAt if empty, false clears it." },
        },
      },
      HabitResponse: {
        type: "object",
        properties: { habit: { $ref: "#/components/schemas/Habit" } },
      },
      HabitListResponse: {
        type: "object",
        properties: {
          habits: { type: "array", items: { $ref: "#/components/schemas/Habit" } },
        },
      },
      HabitMonthResponse: {
        type: "object",
        properties: { month: { $ref: "#/components/schemas/HabitMonth" } },
      },
      HealthResponse: {
        type: "object",
        properties: {
          status: { type: "string", example: "ok" },
          database: { type: "string", example: "up" },
        },
      },
    },
    parameters: {
      HabitId: {
        in: "path",
        name: "id",
        required: true,
        schema: { type: "integer", minimum: 1 },
        description: "Habit id.",
      },
      CheckInHabitId: {
        in: "path",
        name: "habitId",
        required: true,
        schema: { type: "integer", minimum: 1 },
        description: "Habit id.",
      },
      CheckInDay: {
        in: "path",
        name: "day",
        required: true,
        schema: { type: "string", format: "date" },
        description: "Diary day (YYYY-MM-DD).",
      },
      JournalDay: {
        in: "path",
        name: "day",
        required: true,
        schema: { type: "string", format: "date", example: "2026-12-21" },
        description: "Diary day (YYYY-MM-DD); must not be after the current diary day.",
      },
      GoalId: {
        in: "path",
        name: "id",
        required: true,
        schema: { type: "integer", minimum: 1 },
        description: "Goal id.",
      },
      GoalPathId: {
        in: "path",
        name: "goalId",
        required: true,
        schema: { type: "integer", minimum: 1 },
        description: "Goal id.",
      },
      MilestoneId: {
        in: "path",
        name: "id",
        required: true,
        schema: { type: "integer", minimum: 1 },
        description: "Milestone id.",
      },
      TaskId: {
        in: "path",
        name: "id",
        required: true,
        schema: { type: "integer", minimum: 1 },
        description: "Task id.",
      },
      Limit: {
        in: "query",
        name: "limit",
        required: false,
        schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        description: "Page size (1–100).",
      },
      Cursor: {
        in: "query",
        name: "cursor",
        required: false,
        schema: { type: "string" },
        description: "Opaque nextCursor returned by the previous page.",
      },
    },
    responses: {
      NotFound: {
        description: "The requested resource does not exist or belongs to another account.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "not_found", message: "Habit not found." } },
          },
        },
      },
      ValidationError: {
        description: "Request validation failed (422) or a value violates a validation rule.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ValidationError" },
            example: {
              error: {
                code: "validation_error",
                message: "The request contains invalid data.",
                details: { fieldErrors: { email: ["Must be a valid email address."] } },
              },
            },
          },
        },
      },
      CsrfRejected: {
        description: "Cross-origin state-changing request blocked.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "csrf_failed", message: "Request origin is not allowed." } },
          },
        },
      },
      RateLimited: {
        description: "Too many requests. Wait for the number of seconds in `Retry-After` before retrying.",
        headers: {
          "Retry-After": { description: "Seconds to wait before retrying.", schema: { type: "integer", example: 60 } },
        },
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "rate_limited", message: "Too many sign-in attempts. Please try again later." } },
          },
        },
      },
      Unauthenticated: {
        description: "Missing, expired or invalid session cookie.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "unauthenticated", message: "Authentication required." } },
          },
        },
      },
      EmailTaken: {
        description: "An account with this email already exists.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "email_taken", message: "An account with this email already exists." } },
          },
        },
      },
      UnsupportedMediaType: {
        description: "Request body sent with a `Content-Type` other than `application/json`.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "unsupported_media_type", message: "Content-Type must be application/json." } },
          },
        },
      },
      ServiceUnavailable: {
        description: "Database temporarily unavailable.",
        headers: {
          "Retry-After": { description: "Seconds to wait before retrying.", schema: { type: "integer", example: 5 } },
        },
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: { code: "service_unavailable", message: "Database temporarily unavailable." } },
          },
        },
      },
    },
  },
};

const apis = [
  path.join(__dirname, "../app.js"),
  path.join(__dirname, "../routes/v1/*.js"),
];

export function createOpenApiSpec() {
  return swaggerJsdoc({ definition, apis, failOnErrors: true });
}

export function mountApiDocs(app) {
  const spec = createOpenApiSpec();

  app.get("/docs.json", (_req, res) => res.json(spec));

  app.use(
    "/docs",
    swaggerUi.serve,
    swaggerUi.setup(spec, {
      customSiteTitle: "Habit Diary API Docs",
      swaggerOptions: {
        docExpansion: "list",
        defaultModelsExpandDepth: 1,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
      },
    }),
  );
}
