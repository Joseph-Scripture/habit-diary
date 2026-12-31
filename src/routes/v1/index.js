import { Router } from "express";
import { createAuthRouter } from "./auth.routes.js";
import { createMeRouter } from "./me.routes.js";
import { createHabitsRouter } from "./habits.routes.js";
import { createCheckInsRouter } from "./checkIns.routes.js";
import { createTodayRouter } from "./today.routes.js";
import { createGoalsRouter } from "./goals.routes.js";
import { createMilestonesRouter } from "./milestones.routes.js";
import { createTasksRouter } from "./tasks.routes.js";
import { createJournalRouter } from "./journal.routes.js";
import { createAiRouter } from "./ai.routes.js";
import { createNotificationsRouter } from "./notifications.routes.js";
import { createSessionsRouter } from "./sessions.routes.js";
import { createExportRouter } from "./export.routes.js";
import { createInsightsRouter } from "./insights.routes.js";
import { createAdminRouter } from "./admin.routes.js";

export function createV1Router({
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
}) {
  const router = Router();

  router.use("/auth", createAuthRouter(authService, limiters));
  router.use("/admin", createAdminRouter(adminService));
  router.use("/me/sessions", createSessionsRouter(authService));
  router.use("/me/export", createExportRouter(exportService, limiters));
  router.use("/me", createMeRouter(profileService));
  router.use("/habits", createHabitsRouter(habitService));
  router.use("/check-ins", createCheckInsRouter(habitService));
  router.use("/today", createTodayRouter(todayService));
  router.use("/journal", createJournalRouter(journalService));
  router.use("/goals", createGoalsRouter(goalService, milestoneService, taskService));
  router.use("/milestones", createMilestonesRouter(milestoneService));
  router.use("/tasks", createTasksRouter(taskService));
  router.use("/ai", createAiRouter(aiService, limiters));
  router.use("/notifications", createNotificationsRouter(notificationService, limiters));
  router.use("/insights", createInsightsRouter(analyticsService));

  return router;
}
