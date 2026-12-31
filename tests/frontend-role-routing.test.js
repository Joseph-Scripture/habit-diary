import test from "node:test";
import assert from "node:assert/strict";
import {
  canAccessPath,
  isAdmin,
  resolvePostLoginPath,
  roleHomePath,
} from "../frontend/src/lib/role-routing.js";

const regular = { role: "user" };
const admin = { role: "admin" };

test("role home paths separate admin and regular workspaces", () => {
  assert.equal(isAdmin(admin), true);
  assert.equal(isAdmin(regular), false);
  assert.equal(isAdmin(null), false);
  assert.equal(roleHomePath(admin), "/admin");
  assert.equal(roleHomePath(regular), "/");
});

test("post-login redirect honours deep links only inside the user's workspace", () => {
  assert.equal(resolvePostLoginPath(admin, "/admin"), "/admin");
  assert.equal(resolvePostLoginPath(admin, "/"), "/admin");
  assert.equal(resolvePostLoginPath(admin, "/habits"), "/admin");
  assert.equal(resolvePostLoginPath(admin, "/login"), "/admin");
  assert.equal(resolvePostLoginPath(admin, "//evil.example"), "/admin");

  assert.equal(resolvePostLoginPath(regular, "/habits/3"), "/habits/3");
  assert.equal(resolvePostLoginPath(regular, "/admin"), "/");
  assert.equal(resolvePostLoginPath(regular, "/admin/overview"), "/");
  assert.equal(resolvePostLoginPath(regular, "/login"), "/");
  assert.equal(resolvePostLoginPath(regular, "https://evil.example"), "/");
  assert.equal(resolvePostLoginPath(regular, undefined), "/");
});

test("route access is strictly separated by role", () => {
  assert.equal(canAccessPath(admin, "/admin"), true);
  assert.equal(canAccessPath(admin, "/admin/anything"), true);
  assert.equal(canAccessPath(admin, "/"), false);
  assert.equal(canAccessPath(admin, "/habits"), false);
  assert.equal(canAccessPath(regular, "/"), true);
  assert.equal(canAccessPath(regular, "/habits"), true);
  assert.equal(canAccessPath(regular, "/admin"), false);
  assert.equal(canAccessPath(regular, "/admin/overview"), false);
  assert.equal(canAccessPath(null, "/"), false);
});
