/**
 * Admin test panel for the agent: talks to POST /api/chat, /api/cart and
 * /api/checkout (App Bridge adds the session token to the requests) and
 * renders replies with product cards, "Add to cart" buttons, the cart and
 * the checkout step.
 *
 * All commerce logic stays on the server. Never put secrets or server-only
 * imports in this file: it ships to the browser.
 */
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { CheckoutStep } from "./CheckoutStep";

interface Price {
  formatted: string;
}

interface ProductCard {
  id: string;
  title: string;
  url: string;
  imageUrl: string | null;
  imageAlt: string | null;
  priceMin: Price | null;
  available: boolean;
  variants?: Array<{
    id: string;
    title: string;
    price: Price | null;
    available: boolean;
  }>;
}

interface CartLine {
  id: string;
  title: string;
  quantity: number;
  total: Price | null;
}

interface CartView {
  id: string;
  lines: CartLine[];
  itemCount: number;
  total: Price | null;
  warnings: string[];
  checkoutUrl: string | null;
}

const MAX_QUANTITY = 10;

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  text: string;
  products?: ProductCard[];
  checkoutUrl?: string;
}

interface ChatApiSuccess {
  status: "ok";
  mode: "llm" | "search_only";
  llmFailed?: boolean;
  message: string;
  sessionId: string;
  products: ProductCard[];
  cart?: CartView | null;
  /** Set when the shopper asked to check out. */
  checkoutUrl?: string;
}

interface ChatApiError {
  status: "error";
  error?: { code?: string; message?: string };
}

export interface ChatPanelProps {
  endpoint?: string;
  cartEndpoint?: string;
  checkoutEndpoint?: string;
}

let messageCounter = 0;
const nextId = () => `msg-${Date.now()}-${messageCounter++}`;

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as
    (T & { status: "ok" }) | ChatApiError | null;
  if (!response.ok || !data || data.status === "error") {
    const apiError = data && "error" in data ? data.error : undefined;
    throw Object.assign(
      new Error(apiError?.message ?? `Request failed (${response.status}).`),
      { code: apiError?.code },
    );
  }
  return data as T;
}

function BuyControls({
  product,
  disabled,
  onAdd,
}: {
  product: ProductCard;
  disabled: boolean;
  onAdd: (variantId: string) => void;
}) {
  const variants = (product.variants ?? []).filter((v) => v.available);
  const [variantId, setVariantId] = useState(variants[0]?.id ?? "");
  if (!product.available || variants.length === 0) return null;
  return (
    <div style={styles.buy}>
      {variants.length > 1 && (
        <select
          aria-label={`Option: ${product.title}`}
          value={variantId}
          onChange={(event) => setVariantId(event.target.value)}
          style={styles.select}
        >
          {variants.map((v) => (
            <option key={v.id} value={v.id}>
              {v.title}
              {v.price ? ` · ${v.price.formatted}` : ""}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAdd(variantId)}
        style={styles.smallButton}
      >
        Add to cart
      </button>
    </div>
  );
}

export function ChatPanel({
  endpoint = "/api/chat",
  cartEndpoint = "/api/cart",
  checkoutEndpoint = "/api/checkout",
}: ChatPanelProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [mode, setMode] = useState<string | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);

  async function cartAction(body: Record<string, unknown>) {
    if (cartBusy) return;
    setError(null);
    setCartBusy(true);
    try {
      const data = await postJson<{ cart: CartView }>(cartEndpoint, {
        ...body,
        ...(cart && body.action === "add" ? { cartId: cart.id } : {}),
      });
      setCart(data.cart);
    } catch (caught) {
      if ((caught as { code?: string }).code === "cart_not_found") {
        setCart(null);
      }
      setError(caught instanceof Error ? caught.message : "Request failed.");
    } finally {
      setCartBusy(false);
    }
  }

  const updateLine = (line: CartLine, quantity: number) =>
    cart &&
    cartAction({
      action: "update",
      cartId: cart.id,
      lineId: line.id,
      quantity: Math.max(0, Math.min(quantity, MAX_QUANTITY)),
    });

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
      const reply = await postJson<ChatApiSuccess>(endpoint, {
        message: text,
        sessionId,
        history,
        ...(cart ? { cartId: cart.id } : {}),
      });
      setSessionId(reply.sessionId);
      // `cart` is only present when the agent read or changed the cart.
      if (reply.cart !== undefined) setCart(reply.cart);
      setMode(reply.llmFailed ? "llm_failed" : reply.mode);
      setMessages((current) => [
        ...current,
        {
          id: nextId(),
          role: "agent",
          text: reply.message,
          products: reply.products,
          checkoutUrl: reply.checkoutUrl,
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
      {cart && (cart.lines.length > 0 || cart.warnings.length > 0) && (
        <section aria-label="Cart" style={styles.cart}>
          <strong>
            Cart · {cart.itemCount} item{cart.itemCount === 1 ? "" : "s"}
            {cart.total ? ` · ${cart.total.formatted}` : ""}
          </strong>
          <ul style={styles.ul}>
            {cart.lines.map((line) => (
              <li key={line.id} style={styles.cartLine}>
                <span style={{ flex: 1 }}>{line.title}</span>
                <button
                  type="button"
                  aria-label={`Decrease quantity: ${line.title}`}
                  disabled={cartBusy}
                  onClick={() => updateLine(line, line.quantity - 1)}
                  style={styles.qtyButton}
                >
                  −
                </button>
                <span>{line.quantity}</span>
                <button
                  type="button"
                  aria-label={`Increase quantity: ${line.title}`}
                  disabled={cartBusy || line.quantity >= MAX_QUANTITY}
                  onClick={() => updateLine(line, line.quantity + 1)}
                  style={styles.qtyButton}
                >
                  +
                </button>
                <button
                  type="button"
                  aria-label={`Remove: ${line.title}`}
                  disabled={cartBusy}
                  onClick={() => updateLine(line, 0)}
                  style={styles.qtyButton}
                >
                  ×
                </button>
                <span style={styles.linePrice}>
                  {line.total?.formatted ?? ""}
                </span>
              </li>
            ))}
          </ul>
          {cart.warnings.map((warning) => (
            <p key={warning} style={styles.warning}>
              {warning}
            </p>
          ))}
          {cart.checkoutUrl && !checkingOut && (
            <div style={styles.checkoutRow}>
              <button
                type="button"
                disabled={cartBusy}
                onClick={() => setCheckingOut(true)}
                style={styles.button}
              >
                Checkout
              </button>
              <a href={cart.checkoutUrl} target="_blank" rel="noreferrer">
                Skip: enter details on the store checkout
              </a>
            </div>
          )}
        </section>
      )}

      {checkingOut && cart && cart.lines.length > 0 && (
        <CheckoutStep
          key={cart.id}
          cartId={cart.id}
          endpoint={checkoutEndpoint}
          post={postJson}
          onClose={() => setCheckingOut(false)}
          onCartGone={(message) => {
            setCheckingOut(false);
            setCart(null);
            setError(message);
          }}
        />
      )}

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
                {message.checkoutUrl && (
                  // The admin panel stays in the admin: on the storefront the
                  // widget redirects; here staff open checkout in a new tab.
                  <div>
                    <a
                      href={message.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        ...styles.checkout,
                        display: "inline-block",
                        marginTop: 8,
                      }}
                    >
                      Go to checkout (storefront redirects automatically)
                    </a>
                  </div>
                )}
                {message.products && message.products.length > 0 && (
                  <div style={styles.cards}>
                    {message.products.map((product) => (
                      <div key={product.id} style={styles.card}>
                        <a
                          href={product.url}
                          target="_blank"
                          rel="noreferrer"
                          style={styles.cardLink}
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
                        <BuyControls
                          product={product}
                          disabled={cartBusy}
                          onAdd={(variantId) =>
                            cartAction({
                              action: "add",
                              variantId,
                              quantity: 1,
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {isLoading && <p style={styles.status}>Agent is thinking…</p>}
        {cartBusy && <p style={styles.status}>Updating cart…</p>}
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
    gap: 6,
    padding: 8,
    border: "1px solid #e1e3e5",
    borderRadius: 8,
    background: "#ffffff",
  },
  cardLink: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    color: "inherit",
    textDecoration: "none",
  },
  buy: { display: "flex", flexDirection: "column", gap: 4 },
  select: {
    padding: "4px 6px",
    borderRadius: 6,
    border: "1px solid #8c9196",
    font: "inherit",
  },
  smallButton: {
    padding: "6px 10px",
    borderRadius: 6,
    border: "none",
    background: "#303030",
    color: "#ffffff",
    font: "inherit",
    cursor: "pointer",
  },
  cart: {
    display: "grid",
    gap: 8,
    padding: 12,
    border: "1px solid #d0d5dd",
    borderRadius: 8,
    background: "#ffffff",
  },
  cartLine: { display: "flex", alignItems: "center", gap: 6 },
  checkoutRow: { display: "flex", alignItems: "center", gap: 12 },
  qtyButton: {
    width: 28,
    height: 28,
    borderRadius: 6,
    border: "1px solid #8c9196",
    background: "#ffffff",
    font: "inherit",
    cursor: "pointer",
  },
  linePrice: { minWidth: 90, textAlign: "right", color: "#6d7175" },
  warning: {
    margin: 0,
    padding: "6px 10px",
    borderRadius: 6,
    background: "#fff4e5",
    color: "#6a3a00",
  },
  checkout: {
    justifySelf: "start",
    padding: "8px 16px",
    borderRadius: 8,
    background: "#303030",
    color: "#ffffff",
    textDecoration: "none",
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
