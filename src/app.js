import express from "express";
import cookieParser from "cookie-parser";
import { randomUUID } from "node:crypto";
import { logger } from "./config/logger.js";
import { AppError } from "./lib/app-error.js";
import { errorHandler } from "./middlewares/error-handler.js";
import { createRateLimiters } from "./middlewares/rate-limit.js";
import { createSameOriginGuard } from "./middlewares/require-same-origin.js";
import { mountApiDocs } from "./docs/swagger.js";
import { createV1Router } from "./routes/v1/index.js";
import { HealthController } from "./controllers/health.controller.js";
import { HealthRepository } from "./repositories/health.repository.js";
import { createTenantDb, wrapTenantService } from "./db/tenant-context.js";
import { HealthService } from "./services/health.service.js";
import { AuthRepository } from "./repositories/auth.repository.js";
import { AuthService } from "./services/auth.service.js";
import { AiRequestRepository } from "./repositories/ai-request.repository.js";
import { RetentionService } from "./services/retention.service.js";
import { ProfileService } from "./services/profile.service.js";
import { HabitRepository } from "./repositories/habit.repository.js";
import { HabitService } from "./services/habit.service.js";
import { JournalRepository } from "./repositories/journal.repository.js";
import { JournalService } from "./services/journal.service.js";
import { TodayService } from "./services/today.service.js";
import { GoalRepository } from "./repositories/goal.repository.js";
import { GoalService } from "./services/goal.service.js";
import { MilestoneService } from "./services/milestone.service.js";
import { TaskService } from "./services/task.service.js";
import { AiService } from "./services/ai.service.js";
import { createAiProvider } from "./lib/ai/provider.js";
import { NotificationRepository } from "./repositories/notification.repository.js";
import { NotificationService } from "./services/notification.service.js";
import { createWebPushSender } from "./lib/push.js";
import * as defaultMailer from "./lib/mailer.js";
import { ExportRepository } from "./repositories/export.repository.js";
import { ExportService } from "./services/export.service.js";
import { AnalyticsRepository } from "./repositories/analytics.repository.js";
import { AnalyticsService } from "./services/analytics.service.js";
import { AdminRepository } from "./repositories/admin.repository.js";
import { AdminService } from "./services/admin.service.js";
import { RequestMetricsRepository } from "./repositories/request-metrics.repository.js";
import { RequestMetricsService } from "./services/request-metrics.service.js";
import { createRequestMetricsMiddleware } from "./middlewares/request-metrics.js";

function appendVary(res, ...values) {
  const existing = res.getHeader("Vary");
  const parts = existing ? String(existing).split(",").map((v) => v.trim()).filter(Boolean) : [];
  for (const value of values) {
    if (!parts.some((p) => p.toLowerCase() === value.toLowerCase())) parts.push(value);
  }
  res.setHeader("Vary", parts.join(", "));
}

function hasRequestBody(req) {
  return Boolean(req.headers["transfer-encoding"]) || Number(req.headers["content-length"] || 0) > 0;
}

export function createApp({
  db,
  env,
  corsOrigins,
  mailer,
  authRepository,
  habitRepository,
  goalRepository,
  journalRepository,
  aiRequestRepository,
  aiProvider,
  aiService: injectedAiService,
  notificationRepository,
  notificationService: injectedNotificationService,
  pushSender,
  exportRepository,
  exportService: injectedExportService,
  analyticsRepository,
  analyticsService: injectedAnalyticsService,
  adminRepository,
  adminService: injectedAdminService,
  requestMetricsRepository,
  requestMetricsService: injectedRequestMetricsService,
}) {
  const app = express();

  app.disable("x-powered-by");
  app.set("env", env.NODE_ENV);
  app.set("trust proxy", env.TRUST_PROXY || false);

  // ── Composition root ──────────────────────────────────────────────────────
  const healthRepo = new HealthRepository(db);
  const healthService = new HealthService(healthRepo);
  const healthController = new HealthController(healthService);

  // All repository defaults use this proxy; user-scoped services run inside a
  // transaction that sets app.current_user_id for PostgreSQL RLS.
  const tenantDb = createTenantDb(db);

  const authRepo = authRepository || new AuthRepository(tenantDb);
  const authService = new AuthService(authRepo, env, mailer);
  const aiRequestRepo = aiRequestRepository || new AiRequestRepository(tenantDb);
  const requestMetricsRepo = requestMetricsRepository || new RequestMetricsRepository(db);
  const retentionService = new RetentionService(authRepo, aiRequestRepo, {
    retentionDays: env.AI_REQUEST_RETENTION_DAYS ?? 180,
    batchSize: env.AI_REQUEST_PURGE_BATCH_SIZE ?? 1000,
    metricsRepository: requestMetricsRepo,
    metricsRetentionDays: env.REQUEST_METRICS_RETENTION_DAYS ?? 30,
  });
  const profileService = wrapTenantService(new ProfileService(authRepo), tenantDb);
  const habitRepo = habitRepository || new HabitRepository(tenantDb);
  const habitService = wrapTenantService(new HabitService(habitRepo, authRepo), tenantDb);
  const goalRepo = goalRepository || new GoalRepository(tenantDb);
  const goalService = wrapTenantService(new GoalService(goalRepo, authRepo), tenantDb);
  const milestoneService = wrapTenantService(new MilestoneService(goalRepo, authRepo), tenantDb);
  const taskService = wrapTenantService(new TaskService(goalRepo, authRepo), tenantDb);
  const journalRepo = journalRepository || new JournalRepository(tenantDb);
  const journalService = wrapTenantService(new JournalService(journalRepo, authRepo), tenantDb);
  const todayService = wrapTenantService(
    new TodayService(habitRepo, goalRepo, journalRepo, authRepo),
    tenantDb,
  );

  // AI planning assistant: optional (kill switch via AI_ENABLED), proposals
  // only. A custom service or provider can be injected by tests; the provider
  // itself only talks to the configured OpenAI-compatible endpoint.
  const provider = aiProvider || createAiProvider({
    baseUrl: env.AI_BASE_URL ?? "https://api.groq.com/openai/v1",
    apiKey: env.AI_API_KEY ?? null,
    model: env.AI_MODEL ?? "openai/gpt-oss-20b",
    timeoutMs: env.AI_TIMEOUT_MS ?? 30_000,
    maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS ?? 1024,
  });
  // AiService manages its own short tenant transactions so the (potentially
  // 30 s) provider call never runs inside a database transaction.
  const aiService = injectedAiService || new AiService(
    aiRequestRepo,
    provider,
    authRepo,
    goalRepo,
    {
      enabled: env.AI_ENABLED ?? false,
      model: env.AI_MODEL ?? "openai/gpt-oss-20b",
      perMinuteLimit: env.AI_USER_LIMIT_PER_MINUTE ?? 5,
      perDayLimit: env.AI_USER_LIMIT_PER_DAY ?? 20,
      dailyBudgetUsd: env.AI_DAILY_BUDGET_USD ?? 1,
      monthlyBudgetUsd: env.AI_MONTHLY_BUDGET_USD ?? 10,
      priceInputPerMillion: env.AI_PRICE_INPUT_PER_MILLION ?? 0,
      priceOutputPerMillion: env.AI_PRICE_OUTPUT_PER_MILLION ?? 0,
      maxInputChars: env.AI_MAX_INPUT_CHARS ?? 4000,
      maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS ?? 1024,
    },
    { db },
  );

  // ── Push notifications, export and analytics ─────────────────────────────
  const notificationRepo = notificationRepository || new NotificationRepository(tenantDb);
  const notificationService = injectedNotificationService || new NotificationService(
    notificationRepo,
    authRepo,
    todayService,
    pushSender || createWebPushSender(env),
    env,
    { mailer: mailer || defaultMailer },
  );
  const exportRepo = exportRepository || new ExportRepository(tenantDb);
  const exportService = injectedExportService || wrapTenantService(
    new ExportService(exportRepo, authRepo),
    tenantDb,
  );
  const analyticsRepo = analyticsRepository || new AnalyticsRepository(tenantDb);
  const analyticsService = injectedAnalyticsService || wrapTenantService(
    new AnalyticsService(analyticsRepo, authRepo),
    tenantDb,
  );

  const adminRepo = adminRepository || new AdminRepository(db);
  const adminService = injectedAdminService || new AdminService(adminRepo);
  const requestMetricsService = injectedRequestMetricsService || new RequestMetricsService(
    requestMetricsRepo,
    { flushIntervalMs: (env.REQUEST_METRICS_FLUSH_SECONDS ?? 5) * 1000 },
  );

  app.locals.authService = authService; // used by authenticate middleware
  app.locals.retentionService = retentionService; // used by the server cleanup timer
  app.locals.aiService = aiService;
  app.locals.notificationService = notificationService; // used by the push dispatcher timer
  app.locals.adminService = adminService;
  app.locals.metricsService = requestMetricsService; // started by server.js

  const limiters = createRateLimiters(env);
  app.locals.limiters = limiters; // used by authenticate middleware
  const allowedOrigins = new Set(corsOrigins || env.CORS_ORIGINS || []);

  // ── Global middleware ─────────────────────────────────────────────────────

  // Request ID
  app.use((req, res, next) => {
    const incoming = req.headers["x-request-id"];
    const id = typeof incoming === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(incoming)
      ? incoming : randomUUID();
    req.id = id;
    res.setHeader("x-request-id", id);
    next();
  });

  // Security headers
  app.use((req, res, next) => {
    // Swagger UI needs its own inline bootstrapping script/styles.
    const isDocs = req.path === "/docs" || req.path.startsWith("/docs/");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      isDocs
        ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
        : "default-src 'none'; frame-ancestors 'none'",
    );
    if (env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // CORS with credentials. Vary: Origin is always sent because the response
  // depends on the Origin header even when the origin is not allowed.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    appendVary(res, "Origin");

    if (origin && allowedOrigins.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Expose-Headers",
        "x-request-id, Content-Disposition, Retry-After, RateLimit, RateLimit-Policy",
      );
    }

    if (req.method === "OPTIONS") {
      appendVary(res, "Access-Control-Request-Method", "Access-Control-Request-Headers");
      if (origin && allowedOrigins.has(origin)) {
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] || "Content-Type");
        res.setHeader("Access-Control-Max-Age", "600");
      }
      return res.sendStatus(204);
    }
    next();
  });

  // Traffic metrics attach before rate limiting so rejected API requests are
  // still counted. Admin endpoints, health checks, docs and OPTIONS are skipped
  // inside the middleware.
  app.use(createRequestMetricsMiddleware(requestMetricsService));

  // Rate limiting runs before body parsing/CSRF so abusive traffic is rejected
  // cheaply. The global limiter covers every route, including docs, health
  // checks and unknown paths; AI routes get extra edge guards before auth and
  // per-account guards inside the router after validation.
  app.use(limiters.global);
  app.use("/v1", limiters.api);
  app.use(
    "/v1/ai",
    limiters.aiGlobalMinute,
    limiters.aiGlobalDay,
    limiters.aiIpMinute,
    limiters.aiIpDay,
  );
  if (env.DOCS_ENABLED !== false) {
    app.use((req, res, next) => {
      if (req.path === "/docs.json" || req.path === "/docs" || req.path.startsWith("/docs/")) {
        return limiters.docs(req, res, next);
      }
      return next();
    });
  }

  // CSRF: reject cross-origin state-changing requests (Origin/Referer/Sec-Fetch-Site).
  app.use(createSameOriginGuard({ allowedOrigins: [...allowedOrigins] }));

  // Only JSON bodies are accepted.
  app.use((req, res, next) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method) || !hasRequestBody(req)) {
      return next();
    }
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      return next(new AppError({
        statusCode: 415,
        code: "unsupported_media_type",
        message: "Content-Type must be application/json.",
      }));
    }
    next();
  });

  // Body + cookies. AI request bodies only carry a kind and two numeric ids,
  // so they get a much smaller cap than the general 1 MB JSON limit.
  const jsonParser = express.json({ limit: "1mb" });
  const aiJsonParser = express.json({ limit: "16kb" });
  app.use((req, res, next) => {
    const isAi = req.path === "/v1/ai" || req.path.startsWith("/v1/ai/");
    return (isAi ? aiJsonParser : jsonParser)(req, res, next);
  });
  app.use(cookieParser());

  // Access logging
  app.use((req, res, next) => {
    const start = Date.now();
    res.once("finish", () => {
      logger.info("request completed", {
        requestId: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - start,
      });
    });
    next();
  });

  // ── Routes ────────────────────────────────────────────────────────────────

  // Interactive API documentation (Swagger UI): GET /docs and GET /docs.json
  if (env.DOCS_ENABLED !== false) mountApiDocs(app);

  /**
   * @openapi
   * /healthz:
   *   get:
   *     tags: [Health]
   *     summary: Check API and database health
   *     description: Reports whether the API can query PostgreSQL. Returns `503` with `Retry-After` when the database is unreachable.
   *     operationId: checkHealth
   *     responses:
   *       200:
   *         description: API and database are healthy.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HealthResponse'
   *             example:
   *               status: ok
   *               database: up
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *       503:
   *         $ref: '#/components/responses/ServiceUnavailable'
   */
  app.get("/healthz", limiters.health, healthController.check);
  app.use(
    "/v1",
    createV1Router({
      authService,
      profileService,
      habitService,
      goalService,
      milestoneService,
      taskService,
      journalService,
      todayService,
      aiService,
      notificationService,
      exportService,
      analyticsService,
      adminService,
      limiters,
    }),
  );

  // 404
  app.use((req, res) => {
    res.status(404).json({ error: { code: "not_found", message: "The requested route does not exist." } });
  });

  // Central error handler (must be last)
  app.use(errorHandler);

  return app;
}
