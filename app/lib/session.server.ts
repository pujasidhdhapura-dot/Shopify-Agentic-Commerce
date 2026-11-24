/**
 * Minimal anonymous agent session for local testing.
 *
 * Gives each browser a stable, random session ID stored in a cookie so that
 * future phases can associate a conversation / cart with it.
 *
 * This is NOT buyer authentication. The ID carries no authority: do not
 * attach buyer identity, addresses, payment data, or anything privileged to
 * it until real buyer authentication is implemented.
 *
 * TODO(phase: buyer identity): replace or extend with Shopify's documented
 * buyer identity / customer account flow when needed.
 */
import { randomUUID } from "node:crypto";

export const AGENT_SESSION_COOKIE = "agent_session_id";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AgentSession {
  sessionId: string;
  /** True when the ID was created on this request. */
  isNew: boolean;
}

export interface AgentSessionResult {
  session: AgentSession;
  /** Headers to merge into the response (sets the cookie when new). */
  headers: Headers;
}

export function isValidSessionId(value: string | undefined): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("Cookie");
  if (!header) return undefined;

  for (const part of header.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Builds the Set-Cookie value. The app runs inside the Shopify admin iframe,
 * so the cookie is `SameSite=None; Secure; Partitioned` (CHIPS) to work as a
 * third-party cookie. `shopify app dev` serves the app over an HTTPS tunnel.
 */
export function serializeSessionCookie(sessionId: string): string {
  return [
    `${AGENT_SESSION_COOKIE}=${encodeURIComponent(sessionId)}`,
    "Path=/",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
  ].join("; ");
}

/** Reads the anonymous session ID from the request, creating one if needed. */
export function getOrCreateAgentSession(request: Request): AgentSessionResult {
  const existing = readCookie(request, AGENT_SESSION_COOKIE);
  const headers = new Headers();

  if (isValidSessionId(existing)) {
    return { session: { sessionId: existing, isNew: false }, headers };
  }

  const sessionId = randomUUID();
  headers.append("Set-Cookie", serializeSessionCookie(sessionId));
  return { session: { sessionId, isNew: true }, headers };
}
