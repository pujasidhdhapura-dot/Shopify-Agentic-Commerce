/**
 * Checkout step for the admin test panel: the same flow as the storefront
 * widget's agent-checkout.js. Collects the email and shipping address,
 * POSTs them to /api/checkout and shows the store's review (shipping
 * options, discount code, totals and the mandatory purchase summary). The
 * final button opens the store's own checkout in a new tab, where payment
 * happens.
 *
 * The details stay in this component's state only. Ships to the browser:
 * no secrets or server-only imports.
 */
import { useState } from "react";
import type { FormEvent } from "react";

interface Price {
  formatted: string;
}

export interface CheckoutView {
  status: string;
  totals: Array<{ type: string; label: string; amount: Price }>;
  discountCodes: string[];
  appliedDiscounts: Array<{
    title: string;
    code: string | null;
    amount: Price | null;
  }>;
  shippingGroups: Array<{
    id: string;
    selectedOptionId: string | null;
    options: Array<{
      id: string;
      title: string;
      description: string | null;
      price: Price | null;
    }>;
  }>;
  errors: string[];
  warnings: string[];
  summary: string | null;
  checkoutUrl: string | null;
}

type Details = Record<string, string>;

const FIELDS: Array<{
  name: string;
  label: string;
  type: string;
  autoComplete: string;
  required?: boolean;
}> = [
  {
    name: "email",
    label: "Email",
    type: "email",
    autoComplete: "email",
    required: true,
  },
  {
    name: "phone",
    label: "Phone (with country code, e.g. +91)",
    type: "tel",
    autoComplete: "tel",
  },
  {
    name: "firstName",
    label: "First name",
    type: "text",
    autoComplete: "given-name",
  },
  {
    name: "lastName",
    label: "Last name",
    type: "text",
    autoComplete: "family-name",
    required: true,
  },
  {
    name: "address1",
    label: "Address",
    type: "text",
    autoComplete: "address-line1",
    required: true,
  },
  {
    name: "address2",
    label: "Apartment, suite, etc.",
    type: "text",
    autoComplete: "address-line2",
  },
  {
    name: "city",
    label: "City",
    type: "text",
    autoComplete: "address-level2",
    required: true,
  },
  {
    name: "region",
    label: "State",
    type: "text",
    autoComplete: "address-level1",
  },
  {
    name: "postalCode",
    label: "PIN code",
    type: "text",
    autoComplete: "postal-code",
  },
  {
    name: "country",
    label: "Country code (e.g. IN)",
    type: "text",
    autoComplete: "country",
    required: true,
  },
];

export interface CheckoutStepProps {
  cartId: string;
  endpoint: string;
  post: <T>(url: string, body: unknown) => Promise<T>;
  onClose: () => void;
  /** The cart expired: the parent clears it. */
  onCartGone: (message: string) => void;
}

export function CheckoutStep({
  cartId,
  endpoint,
  post,
  onClose,
  onCartGone,
}: CheckoutStepProps) {
  const [details, setDetails] = useState<Details>({ country: "IN" });
  const [checkout, setCheckout] = useState<CheckoutView | null>(null);
  // Created once, then only updated (fewer Checkout MCP calls).
  const [checkoutId, setCheckoutId] = useState<string | null>(null);
  const [editing, setEditing] = useState(true);
  const [discountCode, setDiscountCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(
    options: {
      code?: string;
      shipping?: Array<{ groupId: string; optionId: string }>;
    } = {},
  ) {
    const code = options.code ?? discountCode;
    const shipping =
      options.shipping ??
      (checkout?.shippingGroups ?? [])
        .filter((g) => g.selectedOptionId)
        .map((g) => ({ groupId: g.id, optionId: g.selectedOptionId! }));
    const cleaned = Object.fromEntries(
      Object.entries(details)
        .map(([key, value]) => [key, value.trim()])
        .filter(([, value]) => value),
    );
    setBusy(true);
    setError(null);
    try {
      const data = await post<{
        checkout: CheckoutView;
        checkoutId: string | null;
      }>(endpoint, {
        cartId,
        ...(checkoutId ? { checkoutId } : {}),
        details: cleaned,
        ...(code ? { discountCode: code } : {}),
        ...(shipping.length ? { shipping } : {}),
      });
      setCheckoutId(data.checkoutId);
      setCheckout(data.checkout);
      setEditing(false);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : "Request failed.";
      if ((caught as { code?: string }).code === "cart_not_found") {
        onCartGone(message);
        return;
      }
      setError(message);
      setEditing(true);
    } finally {
      setBusy(false);
    }
  }

  function handleDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy) submit();
  }

  return (
    <section aria-label="Checkout" style={styles.box}>
      <div style={styles.head}>
        <strong>Checkout</strong>
        <button type="button" onClick={onClose} style={styles.link}>
          Back to cart
        </button>
      </div>

      {error && (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}

      {editing || !checkout ? (
        <form onSubmit={handleDetails} style={styles.form}>
          <p style={styles.note}>
            Details go only to the store&apos;s checkout. Payment happens on the
            store&apos;s checkout page.
          </p>
          {FIELDS.map((field) => (
            <label key={field.name} style={styles.field}>
              <span>
                {field.label}
                {field.required ? " *" : ""}
              </span>
              <input
                name={field.name}
                type={field.type}
                autoComplete={field.autoComplete}
                required={field.required}
                maxLength={field.name === "country" ? 2 : 120}
                pattern={
                  field.name === "phone" ? "\\+[\\d\\s\\-]{7,22}" : undefined
                }
                placeholder={
                  field.name === "phone" ? "+91 98765 43210" : undefined
                }
                value={details[field.name] ?? ""}
                onChange={(event) =>
                  setDetails((current) => ({
                    ...current,
                    [field.name]: event.target.value,
                  }))
                }
                style={styles.input}
              />
            </label>
          ))}
          <label style={styles.field}>
            <span>Discount code</span>
            <input
              name="discountCode"
              maxLength={100}
              autoComplete="off"
              value={discountCode}
              onChange={(event) => setDiscountCode(event.target.value)}
              style={styles.input}
            />
          </label>
          <button type="submit" disabled={busy} style={styles.button}>
            {busy ? "Preparing checkout…" : "Continue"}
          </button>
        </form>
      ) : (
        <div style={styles.form}>
          {checkout.status === "requires_escalation" ? (
            // Not a failure: finish on the store's checkout page.
            <div role="status" style={styles.noteBox}>
              <p style={{ margin: 0 }}>
                A few final steps need to be completed on the store&apos;s
                secure checkout page.
              </p>
              {checkout.errors.map((text) => (
                <p key={text} style={styles.note}>
                  {text}
                </p>
              ))}
            </div>
          ) : (
            checkout.errors.length > 0 && (
              <ul role="alert" style={styles.error}>
                {checkout.errors.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            )
          )}

          {checkout.shippingGroups
            .filter((group) => group.options.length > 0)
            .map((group) => (
              <fieldset key={group.id} style={styles.fieldset}>
                <legend>Shipping</legend>
                {group.options.map((option) => (
                  <label key={option.id} style={styles.option}>
                    <input
                      type="radio"
                      name={`ship-${group.id}`}
                      checked={option.id === group.selectedOptionId}
                      disabled={busy}
                      onChange={() =>
                        submit({
                          shipping: checkout.shippingGroups.map((g) => ({
                            groupId: g.id,
                            optionId:
                              g.id === group.id
                                ? option.id
                                : (g.selectedOptionId ?? option.id),
                          })),
                        })
                      }
                    />
                    {option.title}
                    {option.price ? ` · ${option.price.formatted}` : ""}
                    {option.description ? ` · ${option.description}` : ""}
                  </label>
                ))}
              </fieldset>
            ))}

          <form
            style={styles.row}
            onSubmit={(event) => {
              event.preventDefault();
              const code = discountCode.trim();
              // Skip the store call when the code hasn't changed.
              const current = checkout.discountCodes[0] ?? "";
              if (!busy && code !== current) submit({ code });
            }}
          >
            <input
              aria-label="Discount code"
              placeholder="Discount code"
              maxLength={100}
              value={discountCode}
              onChange={(event) => setDiscountCode(event.target.value)}
              style={{ ...styles.input, flex: 1 }}
            />
            <button type="submit" disabled={busy} style={styles.button}>
              Apply
            </button>
          </form>
          {/* Codes as removable badges (like Shopify checkout); automatic
              discounts as text. The amount is in the totals. */}
          {checkout.appliedDiscounts.length > 0 && (
            <div style={styles.badges}>
              {checkout.appliedDiscounts.map((d) =>
                d.code ? (
                  <span key={`code-${d.code}`} style={styles.badge}>
                    🏷︎ {d.code}
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Remove ${d.code}`}
                      onClick={() => {
                        // Update replaces the checkout: no code removes it.
                        setDiscountCode("");
                        submit({ code: "" });
                      }}
                      style={styles.badgeRemove}
                    >
                      ×
                    </button>
                  </span>
                ) : (
                  <p key={`auto-${d.title}`} style={styles.applied}>
                    {d.title}
                    {d.amount ? ` · −${d.amount.formatted}` : ""}
                  </p>
                ),
              )}
            </div>
          )}
          {checkout.warnings.map((text) => (
            <p key={text} style={styles.warning}>
              {text}
            </p>
          ))}

          <dl style={styles.totals}>
            {checkout.totals.map((t) => (
              <div key={t.type} style={styles.totalRow}>
                <dt style={t.type === "total" ? styles.bold : undefined}>
                  {t.label}
                </dt>
                <dd
                  style={{
                    margin: 0,
                    ...(t.type === "total" ? styles.bold : {}),
                  }}
                >
                  {t.type.includes("discount") ? "−" : ""}
                  {t.amount.formatted}
                </dd>
              </div>
            ))}
          </dl>

          {/* The store's purchase summary must be shown to the buyer. */}
          {checkout.summary && <p style={styles.summary}>{checkout.summary}</p>}

          {checkout.checkoutUrl && (
            <a
              href={checkout.checkoutUrl}
              target="_blank"
              rel="noreferrer"
              style={styles.pay}
            >
              {checkout.status === "ready_for_complete"
                ? "Pay on secure checkout (opens the store)"
                : "Continue on secure checkout (opens the store)"}
            </a>
          )}
          <button
            type="button"
            onClick={() => setEditing(true)}
            style={styles.link}
          >
            Edit details
          </button>
        </div>
      )}
    </section>
  );
}

const styles = {
  box: {
    display: "grid",
    gap: 10,
    padding: 12,
    border: "1px solid #d0d5dd",
    borderRadius: 8,
    background: "#ffffff",
  },
  head: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  form: { display: "grid", gap: 8, maxWidth: 420 },
  note: { margin: 0, color: "#6d7175" },
  noteBox: {
    display: "grid",
    gap: 4,
    padding: "8px 12px",
    borderRadius: 8,
    background: "#f1f2f4",
  },
  field: { display: "grid", gap: 2, color: "#6d7175" },
  input: {
    padding: "6px 10px",
    borderRadius: 6,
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
  link: {
    padding: 0,
    border: "none",
    background: "none",
    font: "inherit",
    textDecoration: "underline",
    cursor: "pointer",
    justifySelf: "start",
  },
  error: {
    margin: 0,
    padding: "8px 12px 8px 24px",
    borderRadius: 8,
    background: "#fee9e8",
    color: "#8e1f0b",
  },
  warning: {
    margin: 0,
    padding: "6px 10px",
    borderRadius: 6,
    background: "#fff4e5",
    color: "#6a3a00",
  },
  fieldset: { margin: 0, border: "1px solid #e1e3e5", borderRadius: 8 },
  option: { display: "flex", gap: 8, alignItems: "center" },
  row: { display: "flex", gap: 8 },
  applied: { margin: 0, color: "#1d6b2f" },
  badges: { display: "flex", flexWrap: "wrap", gap: 6 },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "3px 4px 3px 10px",
    borderRadius: 6,
    background: "#ededed",
    fontWeight: 600,
  },
  badgeRemove: {
    padding: "0 6px",
    border: "none",
    background: "none",
    font: "inherit",
    fontSize: 16,
    lineHeight: 1,
    color: "#6b6b6b",
    cursor: "pointer",
  },
  totals: { display: "grid", gap: 4, margin: 0 },
  totalRow: { display: "flex", justifyContent: "space-between" },
  bold: { fontWeight: 700 },
  summary: {
    margin: 0,
    padding: "8px 10px",
    borderRadius: 8,
    background: "#f4f4f4",
  },
  pay: {
    justifySelf: "start",
    padding: "8px 16px",
    borderRadius: 8,
    background: "#303030",
    color: "#ffffff",
    textDecoration: "none",
  },
} satisfies Record<string, React.CSSProperties>;
