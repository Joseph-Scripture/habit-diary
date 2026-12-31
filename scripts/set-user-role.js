// Grant or revoke administrator access for an existing account. Uses the
// privileged DATABASE_URL (migration owner) because RLS prevents the runtime
// role from changing roles across accounts. Usage:
//
//   npm run admin:grant -- admin@example.com
//   npm run admin:revoke -- admin@example.com
import "dotenv/config";
import pg from "pg";

const args = process.argv.slice(2);
let role = null;
let email = null;

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--role") {
    role = args[i + 1] || null;
    i += 1;
  } else if (args[i] === "--email") {
    email = args[i + 1] || null;
    i += 1;
  } else if (!email && !args[i].startsWith("--")) {
    email = args[i];
  }
}

if (!["admin", "user"].includes(role) || !email) {
  console.error("Usage: npm run admin:grant -- <email>  |  npm run admin:revoke -- <email>");
  process.exit(1);
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL (privileged migration/owner connection) is required.");
  process.exit(1);
}

function describeError(err) {
  const parts = [];
  if (err?.code) parts.push(`[${err.code}]`);
  if (err?.message?.trim()) parts.push(err.message.trim());
  if (Array.isArray(err?.errors)) {
    for (const nested of err.errors) {
      if (nested?.message?.trim()) parts.push(nested.message.trim());
    }
  }
  return parts.join(" ") || String(err);
}

const TRANSIENT_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "57P01",
  "57P03",
]);
const MAX_ATTEMPTS = 3;
const normalizedEmail = email.trim().toLowerCase();

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 15000,
  });
  try {
    await client.connect();
    const result = await client.query(
      "UPDATE users SET role = $1 WHERE email = $2 RETURNING email, role",
      [role, normalizedEmail],
    );
    if (result.rowCount === 0) {
      console.error(`No account found for ${normalizedEmail}. Register the account first.`);
      process.exitCode = 1;
    } else {
      console.log(`${result.rows[0].email} now has role ${result.rows[0].role}.`);
    }
    break;
  } catch (err) {
    const transient = TRANSIENT_CODES.has(err?.code);
    if (transient && attempt < MAX_ATTEMPTS) {
      console.error(`Connection attempt ${attempt} failed (${describeError(err)}). Retrying…`);
      await wait(1000);
      continue;
    }
    console.error(`Failed to update role: ${describeError(err)}`);
    process.exitCode = 1;
    break;
  } finally {
    await client.end().catch(() => {});
  }
}
