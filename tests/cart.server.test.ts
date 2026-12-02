import { describe, expect, it, vi } from "vitest";
import {
  addToCart,
  CartError,
  createCart,
  getCart,
  isCartId,
  mapCart,
  MAX_LINE_QUANTITY,
  setLineQuantity,
} from "../app/services/cart.server";
import { checkoutUrlFor, toCartView } from "../app/services/checkout.server";
import { createUcpClient } from "../app/services/ucp-client.server";
import { CART_ID, fakeCartStore, SOLD_OUT_VARIANT } from "./helpers";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

const SHOP = "dev-store.myshopify.com";
const ICE = "gid://shopify/ProductVariant/11";
const HYDROGEN = "gid://shopify/ProductVariant/21";

function setup() {
  const store = fakeCartStore(SHOP);
  const ucp = createUcpClient({
    shopDomain: SHOP,
    agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
    fetch: store.fetch as unknown as typeof fetch,
  });
  return { store, ucp };
}

describe("cart IDs", () => {
  it("accepts Shopify cart GIDs with a key", () => {
    expect(isCartId(CART_ID)).toBe(true);
    expect(isCartId("gid://shopify/Cart/hWNJmRcq?key=31df0c61")).toBe(true);
  });

  it.each([
    "",
    "gid://shopify/Product/1",
    "gid://shopify/Cart/abc?key=x&evil=1",
    "https://evil.example/cart",
    `gid://shopify/Cart/${"a".repeat(600)}`,
  ])("rejects %j", (value) => {
    expect(isCartId(value)).toBe(false);
  });
});

describe("mapCart", () => {
  it("maps lines, totals (minor units) and warnings", () => {
    const cart = mapCart({
      id: CART_ID,
      currency: "INR",
      line_items: [
        {
          id: "gid://shopify/CartLine/1",
          item: {
            id: ICE,
            title: "Ice",
            price: 69995,
            image_url: "https://cdn.shopify.com/x.jpg",
          },
          quantity: 2,
          totals: [{ type: "total", amount: 139990 }],
        },
      ],
      totals: [
        { type: "subtotal", amount: 139990 },
        { type: "total", amount: 139990 },
      ],
      messages: [
        {
          type: "warning",
          code: "merchandise_out_of_stock",
          content: "Sold out.",
        },
        { type: "info", content: "Not shown" },
      ],
      continue_url: `https://${SHOP}/cart/c/abc`,
    });
    expect(cart.itemCount).toBe(2);
    expect(cart.lines[0]).toMatchObject({
      variantId: ICE,
      quantity: 2,
      unitPrice: { amount: 699.95, formatted: "₹699.95" },
      total: { amount: 1399.9 },
    });
    expect(cart.total?.formatted).toBe("₹1,399.90");
    expect(cart.warnings).toEqual(["Sold out."]);
  });

  it("throws cart_not_found when the result has no cart", () => {
    expect(() =>
      mapCart({ messages: [{ type: "error", code: "cart_not_found" }] }),
    ).toThrow(expect.objectContaining({ code: "cart_not_found" }));
  });
});

describe("cart operations", () => {
  it("creates a cart and sends variant line items", async () => {
    const { store, ucp } = setup();
    const cart = await createCart(ucp, [{ variantId: ICE, quantity: 1 }]);
    expect(cart.id).toBe(CART_ID);
    expect(store.calls[0]).toMatchObject({
      tool: "create_cart",
      args: { cart: { line_items: [{ item: { id: ICE }, quantity: 1 }] } },
    });
  });

  it("addToCart creates a cart when there is none", async () => {
    const { store, ucp } = setup();
    const cart = await addToCart(ucp, null, ICE, 2);
    expect(cart.lines).toHaveLength(1);
    expect(store.calls.map((c) => c.tool)).toEqual(["create_cart"]);
  });

  it("addToCart increases the quantity of a variant already in the cart, keeping line IDs", async () => {
    const { store, ucp } = setup();
    const first = await addToCart(ucp, null, ICE, 1);
    const cart = await addToCart(ucp, first.id, ICE, 2);
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0].quantity).toBe(3);
    const update = store.calls.at(-1)!;
    expect(update.tool).toBe("update_cart");
    expect(update.args.cart).toEqual({
      line_items: [{ id: first.lines[0].id, item: { id: ICE }, quantity: 3 }],
    });
  });

  it("addToCart sends the full line list (update is full replacement)", async () => {
    const { store, ucp } = setup();
    const first = await addToCart(ucp, null, ICE, 1);
    const cart = await addToCart(ucp, first.id, HYDROGEN, 1);
    expect(cart.lines.map((l) => l.variantId)).toEqual([ICE, HYDROGEN]);
    expect(
      (store.calls.at(-1)!.args.cart as { line_items: unknown[] }).line_items,
    ).toHaveLength(2);
  });

  it("caps a merged quantity at the maximum", async () => {
    const { ucp } = setup();
    const first = await addToCart(ucp, null, ICE, 8);
    const cart = await addToCart(ucp, first.id, ICE, 5);
    expect(cart.lines[0].quantity).toBe(MAX_LINE_QUANTITY);
  });

  it("starts a new cart when the saved one expired", async () => {
    const { store, ucp } = setup();
    await addToCart(ucp, null, ICE, 1);
    store.expire();
    const cart = await addToCart(ucp, CART_ID, HYDROGEN, 1);
    expect(cart.lines.map((l) => l.variantId)).toEqual([HYDROGEN]);
    expect(store.calls.map((c) => c.tool)).toEqual([
      "create_cart",
      "get_cart",
      "create_cart",
    ]);
  });

  it("passes the store's sold-out warning through", async () => {
    const { ucp } = setup();
    const first = await addToCart(ucp, null, ICE, 1);
    const cart = await addToCart(ucp, first.id, SOLD_OUT_VARIANT, 1);
    expect(cart.lines.map((l) => l.variantId)).toEqual([ICE]);
    expect(cart.warnings[0]).toMatch(/sold out/);
  });

  it("setLineQuantity changes or removes a line by line ID or variant ID", async () => {
    const { ucp } = setup();
    let cart = await addToCart(ucp, null, ICE, 1);
    cart = await addToCart(ucp, cart.id, HYDROGEN, 1);
    cart = await setLineQuantity(ucp, cart.id, { lineId: cart.lines[0].id }, 4);
    expect(cart.lines[0].quantity).toBe(4);
    cart = await setLineQuantity(ucp, cart.id, { variantId: ICE }, 0);
    expect(cart.lines.map((l) => l.variantId)).toEqual([HYDROGEN]);
    cart = await setLineQuantity(ucp, cart.id, { variantId: HYDROGEN }, 0);
    expect(cart.lines).toEqual([]);
    expect(cart.itemCount).toBe(0);
  });

  it("setLineQuantity rejects items not in the cart", async () => {
    const { ucp } = setup();
    const cart = await addToCart(ucp, null, ICE, 1);
    await expect(
      setLineQuantity(ucp, cart.id, { variantId: HYDROGEN }, 1),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("maps the store's cart_not_found error to CartError", async () => {
    const { ucp } = setup();
    await expect(getCart(ucp, CART_ID)).rejects.toBeInstanceOf(CartError);
    await expect(getCart(ucp, CART_ID)).rejects.toMatchObject({
      code: "cart_not_found",
    });
  });

  it("validates input before calling the store", async () => {
    const { store, ucp } = setup();
    await expect(
      addToCart(ucp, null, "gid://shopify/Product/1"),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      createCart(ucp, [{ variantId: ICE, quantity: 11 }]),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      createCart(ucp, [{ variantId: ICE, quantity: 0 }]),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(getCart(ucp, "not-a-cart")).rejects.toMatchObject({
      code: "cart_not_found",
    });
    expect(store.calls).toEqual([]);
  });
});

describe("checkout handoff", () => {
  it("returns the store's continue URL for a non-empty cart", async () => {
    const { ucp } = setup();
    const cart = await addToCart(ucp, null, ICE, 1);
    expect(checkoutUrlFor(cart, SHOP)).toBe(
      `https://${SHOP}/cart/c/abc123?key=xyz`,
    );
    const view = toCartView(cart, SHOP);
    expect(view.checkoutUrl).toBe(`https://${SHOP}/cart/c/abc123?key=xyz`);
    expect(view).not.toHaveProperty("continueUrl");
  });

  it.each([
    ["another host", "https://evil.example/cart/c/abc"],
    ["http", `http://${SHOP}/cart/c/abc`],
    ["a lookalike host", `https://${SHOP}.evil.example/cart`],
    ["garbage", "javascript:alert(1)"],
  ])("refuses %s", async (_label, url) => {
    const { ucp } = setup();
    const cart = await addToCart(ucp, null, ICE, 1);
    expect(checkoutUrlFor({ ...cart, continueUrl: url }, SHOP)).toBeNull();
  });

  it("has no checkout link for an empty cart", async () => {
    const { ucp } = setup();
    let cart = await addToCart(ucp, null, ICE, 1);
    cart = await setLineQuantity(ucp, cart.id, { variantId: ICE }, 0);
    expect(checkoutUrlFor(cart, SHOP)).toBeNull();
  });
});
