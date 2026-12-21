export class AppError extends Error {
  constructor({ statusCode, code, message, details, headers, cause }) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.headers = headers || {};
  }
}
