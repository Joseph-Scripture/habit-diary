import { Router } from "express";
import { createAuthRouter } from "./auth.routes.js";
import { createMeRouter } from "./me.routes.js";
import { createHabitsRouter } from "./habits.routes.js";

export function createV1Router({ authService, profileService, habitService, limiters }) {
  const router = Router();

  router.use("/auth", createAuthRouter(authService, limiters));
  router.use("/me", createMeRouter(profileService));
  router.use("/habits", createHabitsRouter(habitService));

  // Future routes registered here as domains are built:
  //   router.use("/goals", createGoalsRouter(services.goalsService));
  //   router.use("/today", createTodayRouter(services.todayService));

  return router;
}
