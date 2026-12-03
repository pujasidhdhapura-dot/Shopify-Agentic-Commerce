/**
 * Structured JSON logger with secret and PII redaction.
 *
 * Rules:
 * - Every log line is a single JSON object (easy to ship to any log backend).
 * - Values under sensitive keys (tokens, secrets, passwords, cookies, buyer
 *   contact data, ...) are replaced with "[REDACTED]" at any nesting depth.
 * - Bearer tokens embedded inside free-text strings are masked as well.
 *
 * Never pass raw request bodies, buyer messages, or Shopify webhook payloads
 * to the logger. Log identifiers and sizes instead.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogContext = Record<string, unknown>;

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  child(bindings: LogContext): Logger;
}

export type LogSink = (level: LogLevel, line: string) => void;

export interface LoggerOptions {
  level?: LogLevel;
  sink?: LogSink;
  bindings?: LogContext;
}

export const REDACTED = "[REDACTED]";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Key fragments that mark a value as sensitive. Keys are normalised to
 * lower-case with `_`, `-` and `.` removed before matching, so `access_token`,
 * `accessToken` and `X-Access-Token` are all caught by `token`.
 */
const SENSITIVE_KEY_FRAGMENTS = [
  // Credentials
  "token", // token, accessToken, refreshToken, idToken, ...
  "secret", // clientSecret, apiSecret, webhookSecret, ...
  "password",
  "passwd",
  "apikey",
  "authorization",
  "cookie", // cookie, setCookie
  "credential",
  "privatekey",
  "hmac",
  "signature",
  // Buyer personal data
  "email",
  "phone",
  "firstname",
  "lastname",
  "fullname",
  "address",
  "postalcode",
  "zip",
  "buyerip", // Shopify-Buyer-IP, buyerIp
  "clientip",
  "forwardedfor", // X-Forwarded-For
  // Payment data (should never reach the app at all, but never log it either)
  "card",
  "cvv",
  "cvc",
  "iban",
];

const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;

const MAX_DEPTH = 8;

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[_\-.\s]/g, "");
}

export function isSensitiveKey(key: string): boolean {
  const normalised = normaliseKey(key);
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) =>
    normalised.includes(fragment),
  );
}

function redactString(value: string): string {
  return value.replace(BEARER_PATTERN, (_match, scheme: string) => {
    return `${scheme} ${REDACTED}`;
  });
}

/**
 * Returns a deep copy of `value` with sensitive data redacted.
 * Handles nested objects, arrays, Errors, Headers-like objects and cycles.
 */
export function redact(value: unknown): unknown {
  return redactInner(value, 0, new WeakSet());
}

function redactInner(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") return redactString(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return value;

  if (depth >= MAX_DEPTH) return "[Truncated]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (value instanceof Date) return value.toISOString();

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }

  if (typeof Headers !== "undefined" && value instanceof Headers) {
    const out: Record<string, unknown> = {};
    value.forEach((headerValue, headerKey) => {
      out[headerKey] = isSensitiveKey(headerKey)
        ? REDACTED
        : redactString(headerValue);
    });
    return out;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactInner(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = isSensitiveKey(key)
      ? REDACTED
      : redactInner(child, depth + 1, seen);
  }
  return out;
}

const defaultSink: LogSink = (level, line) => {
  if (level === "error" || level === "warn") {
    console.error(line);
  } else {
    console.log(line);
  }
};

function resolveDefaultLevel(): LogLevel {
  const fromEnv = process.env.LOG_LEVEL?.toLowerCase();
  if (fromEnv && fromEnv in LEVEL_ORDER) return fromEnv as LogLevel;
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? resolveDefaultLevel();
  const sink = options.sink ?? defaultSink;
  const bindings = options.bindings ?? {};

  function write(entryLevel: LogLevel, message: string, context?: LogContext) {
    if (LEVEL_ORDER[entryLevel] < LEVEL_ORDER[level]) return;

    const entry = redact({
      ...bindings,
      ...context,
    }) as Record<string, unknown>;

    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level: entryLevel,
      message: redactString(message),
      ...entry,
    });

    sink(entryLevel, line);
  }

  return {
    debug: (message, context) => write("debug", message, context),
    info: (message, context) => write("info", message, context),
    warn: (message, context) => write("warn", message, context),
    error: (message, context) => write("error", message, context),
    child: (childBindings) =>
      createLogger({
        level,
        sink,
        bindings: { ...bindings, ...childBindings },
      }),
  };
}

export const logger = createLogger();
