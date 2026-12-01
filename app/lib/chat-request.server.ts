/**
 * Request schema for the chat endpoints (admin `/api/chat` and storefront
 * `/apps/agent/chat`). Lives in a `.server.ts` module so Zod stays out of the
 * client bundle.
 *
 * App proxies strip cookies, so the browser keeps the anonymous session ID
 * and recent history itself and sends them with each message. Neither
 * carries any authority: they only shape this shopper's own conversation.
 */
import { z } from "zod";

export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_HISTORY_ITEMS = 20;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const chatRequestSchema = z.object({
  message: z
    .string({
      required_error: "message is required",
      invalid_type_error: "message must be a string",
    })
    .trim()
    .min(1, "message must not be empty")
    .max(
      MAX_MESSAGE_LENGTH,
      `message must be at most ${MAX_MESSAGE_LENGTH} characters`,
    ),
  sessionId: z
    .string()
    .regex(UUID_PATTERN, "sessionId must be a UUID")
    .optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(MAX_MESSAGE_LENGTH),
      }),
    )
    .max(
      MAX_HISTORY_ITEMS,
      `history must have at most ${MAX_HISTORY_ITEMS} items`,
    )
    .optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
