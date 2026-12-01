/**
 * Admin test panel for the agent: talks to POST /api/chat (App Bridge adds
 * the session token to the request) and renders replies with product cards.
 *
 * All commerce logic stays on the server. Never put secrets or server-only
 * imports in this file: it ships to the browser.
 */
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";

interface ProductCard {
  id: string;
  title: string;
  url: string;
  imageUrl: string | null;
  imageAlt: string | null;
  priceMin: { formatted: string } | null;
  available: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  text: string;
  products?: ProductCard[];
}

interface ChatApiSuccess {
  status: "ok";
  mode: "llm" | "search_only";
  llmFailed?: boolean;
  message: string;
  sessionId: string;
  products: ProductCard[];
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
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [mode, setMode] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || isLoading) return;

    const history = messages.slice(-10).map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.text,
    }));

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
        body: JSON.stringify({ message: text, sessionId, history }),
      });
      const body = (await response.json().catch(() => null)) as
        ChatApiSuccess | ChatApiError | null;

      if (!response.ok || !body || body.status === "error") {
        const apiMessage =
          body && "error" in body ? body.error?.message : undefined;
        throw new Error(apiMessage ?? `Request failed (${response.status}).`);
      }

      const reply = body as ChatApiSuccess;
      setSessionId(reply.sessionId);
      setMode(reply.llmFailed ? "llm_failed" : reply.mode);
      setMessages((current) => [
        ...current,
        {
          id: nextId(),
          role: "agent",
          text: reply.message,
          products: reply.products,
        },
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
                {message.products && message.products.length > 0 && (
                  <div style={styles.cards}>
                    {message.products.map((product) => (
                      <a
                        key={product.id}
                        href={product.url}
                        target="_blank"
                        rel="noreferrer"
                        style={styles.card}
                      >
                        {product.imageUrl && (
                          <img
                            src={product.imageUrl}
                            alt={product.imageAlt ?? ""}
                            style={styles.cardImage}
                          />
                        )}
                        <span style={styles.cardTitle}>{product.title}</span>
                        <span>
                          {product.priceMin?.formatted ?? ""}
                          {!product.available && " · Sold out"}
                        </span>
                      </a>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {isLoading && <p style={styles.status}>Agent is thinking…</p>}
        {mode && (
          <p style={styles.status}>
            Mode:{" "}
            {mode === "llm"
              ? "AI model"
              : mode === "llm_failed"
                ? "search only: the AI model call failed for this message (see agent.llm.failed_falling_back in the server log)"
                : "search only (set LLM_* in .env to enable the AI model)"}
          </p>
        )}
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
  cards: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
    gap: 8,
    marginTop: 8,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: 8,
    border: "1px solid #e1e3e5",
    borderRadius: 8,
    color: "inherit",
    textDecoration: "none",
    background: "#ffffff",
  },
  cardImage: {
    width: "100%",
    aspectRatio: "1 / 1",
    objectFit: "cover",
    borderRadius: 6,
  },
  cardTitle: { fontWeight: 600 },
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
