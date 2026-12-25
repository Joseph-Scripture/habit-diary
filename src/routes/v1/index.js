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

export function createV1Router({
  authService,
  profileService,
  habitService,
  goalService,
  milestoneService,
  taskService,
  journalService,
  todayService,
  limiters,
}) {
  const router = Router();

  router.use("/auth", createAuthRouter(authService, limiters));
  router.use("/me", createMeRouter(profileService));
  router.use("/habits", createHabitsRouter(habitService));
  router.use("/check-ins", createCheckInsRouter(habitService));
  router.use("/today", createTodayRouter(todayService));
  router.use("/journal", createJournalRouter(journalService));
  router.use("/goals", createGoalsRouter(goalService, milestoneService, taskService));
  router.use("/milestones", createMilestonesRouter(milestoneService));
  router.use("/tasks", createTasksRouter(taskService));

  // Future routes registered here as domains are built:
  //   router.use("/ai", createAiRouter(services.aiService));

  return router;
}
