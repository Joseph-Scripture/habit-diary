import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage();
const RAW_DB = Symbol("rawDatabase");

/**
 * Return the user id of the active tenant transaction, if any.
 */
export function currentTenantUserId() {
  return storage.getStore()?.userId ?? null;
}

/**
 * Wrap a Prisma client (or a test double) so every repository query uses the
 * active transaction client from AsyncLocalStorage when one exists. Outside a
 * tenant transaction, calls pass through to the base client.
 */
export function createTenantDb(baseDb) {
  if (!baseDb || typeof baseDb !== "object") return baseDb;
  if (baseDb[RAW_DB]) return baseDb;

  return new Proxy(baseDb, {
    get(target, prop) {
      if (prop === RAW_DB) return target;

      if (prop === "$transaction") {
        if (typeof target.$transaction !== "function") return undefined;
        return async (arg, options) => {
          const store = storage.getStore();
          if (store) {
            if (typeof arg === "function") return arg(store.tx);
            throw new Error("Array transactions are not supported inside a tenant context.");
          }
          return target.$transaction(arg, options);
        };
      }

      const store = storage.getStore();
      const client = store ? store.tx : target;
      const value = Reflect.get(client, prop, client);
      if (typeof value === "function") return value.bind(client);
      return value;
    },
  });
}

/**
 * Run `fn` inside a transaction whose `app.current_user_id` setting is scoped
 * to that transaction (SET LOCAL semantics via set_config(..., true)). This is
 * required for RLS and is safe with pooled connections.
 *
 * Nested calls for the same user reuse the active transaction; switching users
 * inside an active transaction is rejected.
 */
export async function runWithUserContext(db, userId, fn) {
  if (typeof userId !== "string" || userId.length === 0) {
    throw new Error("A user id is required for tenant-scoped database work.");
  }
  if (!db || typeof db.$transaction !== "function") {
    // Allows injected in-memory repositories in database-free tests.
    return fn();
  }

  const current = storage.getStore();
  if (current) {
    if (current.userId !== userId) {
      throw new Error("Cannot switch tenant user inside an active transaction.");
    }
    return fn();
  }

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.current_user_id', ${userId}, true)`;
    return storage.run({ tx, userId }, fn);
  });
}

/**
 * Wrap a service whose public methods take `userId` as their first argument so
 * each call runs inside a tenant-scoped transaction. Private `_` methods stay
 * bound to the original service and run inside the caller's transaction.
 */
export function wrapTenantService(service, db) {
  if (!service || typeof service !== "object") return service;

  return new Proxy(service, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function" || typeof prop !== "string" || prop.startsWith("_")) {
        return value;
      }

      return (...args) => {
        const [userId] = args;
        if (typeof userId !== "string" || userId.length === 0) {
          return value.apply(target, args);
        }
        return runWithUserContext(db, userId, () => value.apply(target, args));
      };
    },
  });
}
