// Keys are normalised to lowercase without "_" or "-" before comparison.
const SENSITIVE = new Set([
  "password", "passwordhash", "pass",
  "token", "tokenhash", "rawtoken",
  "authorization", "cookie", "setcookie",
  "secret", "jwtsecret", "smtppass", "apikey", "slapikey",
]);

function normaliseKey(key) {
  return key.toLowerCase().replace(/[-_]/g, "");
}

function redact(value, depth = 0) {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (depth >= 6) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE.has(normaliseKey(k)) ? "[REDACTED]" : redact(v, depth + 1);
  }
  return out;
}

function log(level, message, meta) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message,
    ...(meta ? redact(meta) : {}),
  };
  if (level === "error" || level === "fatal") {
    process.stderr.write(JSON.stringify(entry) + "\n");
  } else {
    process.stdout.write(JSON.stringify(entry) + "\n");
  }
}

export const logger = {
  trace: (msg, meta) => log("trace", msg, meta),
  debug: (msg, meta) => log("debug", msg, meta),
  info:  (msg, meta) => log("info",  msg, meta),
  warn:  (msg, meta) => log("warn",  msg, meta),
  error: (msg, meta) => log("error", msg, meta),
  fatal: (msg, meta) => log("fatal", msg, meta),
  child: (bindings) => ({
    trace: (msg, meta) => log("trace", msg, { ...bindings, ...meta }),
    debug: (msg, meta) => log("debug", msg, { ...bindings, ...meta }),
    info:  (msg, meta) => log("info",  msg, { ...bindings, ...meta }),
    warn:  (msg, meta) => log("warn",  msg, { ...bindings, ...meta }),
    error: (msg, meta) => log("error", msg, { ...bindings, ...meta }),
    fatal: (msg, meta) => log("fatal", msg, { ...bindings, ...meta }),
  }),
};
