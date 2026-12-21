import { Router } from "express";
import { createAuthRouter } from "./auth.routes.js";

export function createV1Router({ authService, limiters }) {
  const router = Router();

  router.use("/auth", createAuthRouter(authService, limiters));

  // Future routes registered here as domains are built:
  //   router.use("/goals",   createGoalsRouter(services.goalsService));
  //   router.use("/habits",  createHabitsRouter(services.habitsService));

  return router;
}
