/**
 * Minimal chat UI that talks to POST /api/chat.
 *
 * Phase 1: renders whatever the placeholder API returns. No product search,
 * cart, checkout, or order logic lives here — that stays on the server.
 * Never put secrets or server-only imports in this file: it ships to the
 * browser.
 */
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  text: string;
}

interface ChatApiSuccess {
  status: string;
  message: string;
}

interface ChatApiError {
  status: "error";
  error?: { code?: string; message?: string };
}

export interface ChatPanelProps {
  endpoint?: string;
}

let messageCounter = 0;
const nextId = () => `msg-${Date.now()}-${messageCounter++}`;

export function ChatPanel({ endpoint = "/api/chat" }: ChatPanelProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || isLoading) return;

    setError(null);
    setIsLoading(true);
    setMessages((current) => [
      ...current,
      { id: nextId(), role: "user", text },
    ]);
    setDraft("");

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const body = (await response.json().catch(() => null)) as
        ChatApiSuccess | ChatApiError | null;

      if (!response.ok || !body || body.status === "error") {
        const apiMessage =
          body && "error" in body ? body.error?.message : undefined;
        throw new Error(apiMessage ?? `Request failed (${response.status}).`);
      }

      const reply = body as ChatApiSuccess;
      setMessages((current) => [
        ...current,
        { id: nextId(), role: "agent", text: reply.message },
      ]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Request failed.");
    } finally {
      setIsLoading(false);
      inputRef.current?.focus();
    }
  }

  return (
    <div style={styles.container}>
      <div style={styles.list} aria-live="polite" aria-busy={isLoading}>
        {messages.length === 0 ? (
          <p style={styles.empty}>No messages yet. Say hello to the agent.</p>
        ) : (
          <ul style={styles.ul}>
            {messages.map((message) => (
              <li
                key={message.id}
                style={{
                  ...styles.bubble,
                  ...(message.role === "user" ? styles.user : styles.agent),
                }}
              >
                <strong>{message.role === "user" ? "You" : "Agent"}:</strong>{" "}
                {message.text}
              </li>
            ))}
          </ul>
        )}
        {isLoading && <p style={styles.status}>Agent is thinking…</p>}
      </div>

      {error && (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}

      <form onSubmit={handleSubmit} style={styles.form}>
        <label htmlFor={inputId} style={styles.label}>
          Message
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask the shopping agent…"
          disabled={isLoading}
          maxLength={4000}
          autoComplete="off"
          style={styles.input}
        />
        <button
          type="submit"
          disabled={isLoading || draft.trim().length === 0}
          style={styles.button}
        >
          {isLoading ? "Sending…" : "Send"}
        </button>
      </form>
    </div>
  );
}

const styles = {
  container: { display: "flex", flexDirection: "column", gap: 12 },
  list: {
    minHeight: 160,
    maxHeight: 360,
    overflowY: "auto",
    padding: 12,
    border: "1px solid #d0d5dd",
    borderRadius: 8,
    background: "#fafafa",
  },
  ul: { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 },
  bubble: { padding: "8px 12px", borderRadius: 8, maxWidth: "85%" },
  user: { background: "#e3f1df", justifySelf: "end" },
  agent: { background: "#ffffff", border: "1px solid #e1e3e5" },
  empty: { color: "#6d7175", margin: 0 },
  status: { color: "#6d7175", margin: "8px 0 0" },
  error: {
    color: "#8e1f0b",
    background: "#fee9e8",
    padding: "8px 12px",
    borderRadius: 8,
    margin: 0,
  },
  form: { display: "flex", gap: 8, alignItems: "center" },
  label: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
  },
  input: {
    flex: 1,
    padding: "8px 12px",
    borderRadius: 8,
    border: "1px solid #8c9196",
    font: "inherit",
  },
  button: {
    padding: "8px 16px",
    borderRadius: 8,
    border: "none",
    background: "#303030",
    color: "#ffffff",
    font: "inherit",
    cursor: "pointer",
  },
} satisfies Record<string, React.CSSProperties>;

export default ChatPanel;
