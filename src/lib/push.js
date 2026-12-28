import * as webpush from "web-push";

/**
 * Thin wrapper around web-push so the notification service can be tested with
 * an injected sender. Returns an object with sendNotification(subscription,
 * payload) where subscription has { endpoint, keys: { p256dh, auth } }.
 */
export function createWebPushSender(env) {
  if (!env.PUSH_ENABLED) {
    return {
      async sendNotification() {
        throw new Error("Push notifications are disabled.");
      },
    };
  }

  webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

  return {
    async sendNotification(subscription, payload) {
      return webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        JSON.stringify(payload),
        { TTL: 3600, urgency: "normal" },
      );
    },
  };
}
