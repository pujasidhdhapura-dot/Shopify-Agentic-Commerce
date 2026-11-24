/**
 * Request schema for POST /api/chat. Lives in a `.server.ts` module so Zod
 * stays out of the client bundle (route modules should only export
 * loader/action/default).
 */
import { z } from "zod";

export const MAX_MESSAGE_LENGTH = 4000;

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
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
