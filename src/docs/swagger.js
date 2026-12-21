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
      "State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) with an `Origin`/`Referer` outside the configured CORS allow-list are rejected with `403 csrf_failed`. Authentication endpoints are rate limited (`429 rate_limited` with `Retry-After`).",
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
      description: "Habits, their first schedule and per-habit monthly plans",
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
