export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72;

export const PASSWORD_CHECKS = [
  { pattern: /[a-z]/, message: "Password must contain a lowercase letter." },
  { pattern: /[A-Z]/, message: "Password must contain an uppercase letter." },
  { pattern: /[0-9]/, message: "Password must contain a number." },
  { pattern: /[^A-Za-z0-9\s]/, message: "Password must contain a special character." },
];

/**
 * Return every rule the password violates (empty array = strong enough).
 * Rules: 8-72 chars, lowercase, uppercase, digit and a non-alphanumeric symbol.
 */
export function passwordErrors(password) {
  if (typeof password !== "string") return ["Password must be a string."];

  const errors = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    errors.push(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    errors.push(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
  for (const { pattern, message } of PASSWORD_CHECKS) {
    if (!pattern.test(password)) errors.push(message);
  }
  return errors;
}

export function isStrongPassword(password) {
  return passwordErrors(password).length === 0;
}
