import { randomBytes, createHash } from "node:crypto";

export function generateToken(byteLength = 32) {
  return randomBytes(byteLength).toString("hex");
}

export function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}
