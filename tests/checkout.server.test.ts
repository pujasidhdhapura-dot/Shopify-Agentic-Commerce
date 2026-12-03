import { describe, expect, it, vi } from "vitest";
import { addToCart, setLineQuantity } from "../app/services/cart.server";
import {
  mapCheckout,
  plainText,
  prepareCheckout,
  type CheckoutDetails,
} from "../app/services/checkout.server";
import { createUcpClient } from "../app/services/ucp-client.server";
import {
  CART_ID,
  CHECKOUT_ID,
  fakeCartStore,
  SHIPPING_GROUP_ID,
} from "./helpers";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

const SHOP = "dev-store.myshopify.com";
const ICE = "gid://shopify/ProductVariant/11";

const DETAILS: CheckoutDetails = {
  email: "test.buyer@example.com",
  firstName: "Test",
  lastName: "Buyer",
  address1: "1 MG Road",
  city: "Bengaluru",
  region: "Karnataka",
  postalCode: "560001",
  country: "IN",
};

async function setup() {
  const store = fakeCartStore(SHOP);
  const ucp = createUcpClient({
    shopDomain: SHOP,
    agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
    fetch: store.fetch as unknown as typeof fetch,
  });
  await addToCart(ucp, null, ICE, 1);
  store.calls.length = 0;
  return { store, ucp };
}

describe("prepareCheckout", () => {
  it("finds the cart's checkout and sends the full details", async () => {
    const { store, ucp } = await setup();
    const { view } = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS },
      SHOP,
    );

    // Two store calls per step (Checkout MCP limits are tight).
    expect(store.calls.map((c) => c.tool)).toEqual([
      "create_checkout",
      "update_checkout",
    ]);
    expect(store.calls[0].args.checkout).toEqual({
      cart_id: CART_ID,
      line_items: [],
    });
    const update = store.calls[1].args;
    expect(update.id).toBe(CHECKOUT_ID);
    expect(update.checkout).toEqual({
      line_items: [
        {
          id: expect.stringMatching(/^gid:\/\/shopify\/CartLine\//),
          item: { id: ICE },
          quantity: 1,
        },
      ],
      buyer: {
        email: "test.buyer@example.com",
        first_name: "Test",
        last_name: "Buyer",
      },
      discounts: { codes: [] },
      fulfillment: {
        methods: [
          {
            type: "shipping",
            line_item_ids: [
              (update.checkout as { line_items: Array<{ id: string }> })
                .line_items[0].id,
            ],
            destinations: [
              {
                first_name: "Test",
                last_name: "Buyer",
                street_address: "1 MG Road",
                address_locality: "Bengaluru",
                address_region: "Karnataka",
                postal_code: "560001",
                address_country: "IN",
              },
            ],
          },
        ],
      },
    });

    expect(view.status).toBe("ready_for_complete");
    expect(view.summary).toBe(
      "Pay to complete your purchase? Shipping to Bengaluru.",
    );
    expect(view.errors).toEqual([]);
    expect(view.totals.map((t) => [t.label, t.amount.formatted])).toEqual([
      ["Subtotal", "₹699.95"],
      ["Shipping", "₹379.00"],
      ["Total", "₹1,078.95"],
    ]);
    expect(view.shippingGroups).toEqual([
      {
        id: SHIPPING_GROUP_ID,
        selectedOptionId: "standard",
        options: [
          expect.objectContaining({
            id: "standard",
            title: "Standard",
            description: "3 to 5 business days",
          }),
          expect.objectContaining({ id: "express", description: null }),
        ],
      },
    ]);
    expect(view.checkoutUrl).toBe(`https://${SHOP}/cart/c/abc123?key=xyz`);
  });

  it("sends an idempotency key on checkout calls only", async () => {
    const { store, ucp } = await setup();
    await prepareCheckout(ucp, CART_ID, { details: DETAILS }, SHOP);
    // The setup's create_cart, then create_checkout and update_checkout.
    const metas = store.fetch.mock.calls
      .slice(-3)
      .map(([, init]) => JSON.parse(String(init?.body)).params.arguments.meta);
    expect(metas[0]).not.toHaveProperty("idempotency-key");
    expect(metas[1]["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(metas[2]["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(metas[1]["idempotency-key"]).not.toBe(metas[2]["idempotency-key"]);
  });

  it("applies a valid discount code and reports an invalid one", async () => {
    const { ucp } = await setup();
    const { view: good } = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS, discountCode: "save10" },
      SHOP,
    );
    expect(good.appliedDiscounts).toEqual([
      { title: "10% off", code: "save10", amount: expect.anything() },
    ]);
    expect(
      good.totals.find((t) => t.type === "discount")?.amount.formatted,
    ).toBe("₹70.00");

    const { view: bad } = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS, discountCode: "NOPE" },
      SHOP,
    );
    expect(bad.appliedDiscounts).toEqual([]);
    expect(bad.warnings).toEqual(["Enter a valid discount code"]);
    expect(bad.status).toBe("ready_for_complete");
  });

  it("selects a shipping option for a group the checkout has", async () => {
    const { store, ucp } = await setup();
    await prepareCheckout(ucp, CART_ID, { details: DETAILS }, SHOP);
    const { view } = await prepareCheckout(
      ucp,
      CART_ID,
      {
        details: DETAILS,
        shipping: [
          { groupId: SHIPPING_GROUP_ID, optionId: "express" },
          { groupId: "gid://shopify/CartDeliveryGroup/other", optionId: "x" },
        ],
      },
      SHOP,
    );
    const methods = (
      store.calls.at(-1)!.args.checkout as {
        fulfillment: { methods: Array<{ groups?: unknown }> };
      }
    ).fulfillment.methods;
    expect(methods[0].groups).toEqual([
      { id: SHIPPING_GROUP_ID, selected_option_id: "express" },
    ]);
    expect(view.shippingGroups[0].selectedOptionId).toBe("express");
    expect(view.total?.formatted).toBe("₹1,498.95");
  });

  it("rejects an empty or expired cart without updating the checkout", async () => {
    const { store, ucp } = await setup();
    const cart = await setLineQuantity(ucp, CART_ID, { variantId: ICE }, 0);
    expect(cart.lines).toEqual([]);
    store.calls.length = 0;
    await expect(
      prepareCheckout(ucp, CART_ID, { details: DETAILS }, SHOP),
    ).rejects.toMatchObject({ code: "cart_empty" });
    expect(store.calls.map((c) => c.tool)).toEqual(["create_checkout"]);

    store.expire();
    await expect(
      prepareCheckout(ucp, CART_ID, { details: DETAILS }, SHOP),
    ).rejects.toMatchObject({ code: "cart_not_found" });
    await expect(
      prepareCheckout(ucp, "not-a-cart", { details: DETAILS }, SHOP),
    ).rejects.toMatchObject({ code: "cart_not_found" });
  });
});

describe("create once, then update", () => {
  it("returns the checkout ID and uses one checkout call on later steps", async () => {
    const { store, ucp } = await setup();
    const first = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS },
      SHOP,
    );
    expect(first.checkoutId).toBe(CHECKOUT_ID);
    store.calls.length = 0;
    const next = await prepareCheckout(
      ucp,
      CART_ID,
      {
        details: DETAILS,
        shipping: [{ groupId: SHIPPING_GROUP_ID, optionId: "express" }],
      },
      SHOP,
      first.checkoutId,
    );
    expect(store.calls.map((c) => c.tool)).toEqual([
      "get_cart",
      "update_checkout",
    ]);
    expect(next.view.shippingGroups[0].selectedOptionId).toBe("express");
  });

  it("follows cart changes on later steps", async () => {
    const { ucp } = await setup();
    const first = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS },
      SHOP,
    );
    await addToCart(ucp, CART_ID, "gid://shopify/ProductVariant/21", 1);
    const next = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS },
      SHOP,
      first.checkoutId,
    );
    expect(next.view.lines).toHaveLength(2);
    expect(next.view.status).toBe("ready_for_complete");
  });

  it("starts again from the cart when the checkout no longer exists", async () => {
    const { store, ucp } = await setup();
    const next = await prepareCheckout(
      ucp,
      CART_ID,
      { details: DETAILS },
      SHOP,
      "gid://shopify/Checkout/gone?key=old",
    );
    expect(store.calls.map((c) => c.tool)).toEqual([
      "get_cart",
      "update_checkout",
      "create_checkout",
      "update_checkout",
    ]);
    expect(next.checkoutId).toBe(CHECKOUT_ID);
    expect(next.view.status).toBe("ready_for_complete");
  });

  it("ignores a malformed checkout ID and creates the checkout", async () => {
    const { store, ucp } = await setup();
    await prepareCheckout(ucp, CART_ID, { details: DETAILS }, SHOP, "nope");
    expect(store.calls[0].tool).toBe("create_checkout");
  });
});

describe("store rejections", () => {
  it("keeps the store's message codes and field paths, not values", async () => {
    const { rpcToolError } = await import("./helpers");
    const ucp = createUcpClient({
      shopDomain: SHOP,
      agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
      fetch: (async () =>
        rpcToolError([
          {
            type: "error",
            code: "invalid_phone",
            path: "$.buyer.phone_number",
            content: "Phone is invalid",
          },
        ])) as unknown as typeof fetch,
    });
    await expect(
      prepareCheckout(ucp, CART_ID, { details: DETAILS }, SHOP),
    ).rejects.toMatchObject({
      code: "store_error",
      message: "Phone is invalid",
      storeCodes: ["invalid_phone@$.buyer.phone_number"],
    });
  });
});

describe("mapCheckout", () => {
  it("lists what blocks an incomplete checkout and never exposes IDs", () => {
    const view = mapCheckout(
      {
        id: CHECKOUT_ID,
        status: "incomplete",
        currency: "INR",
        messages: [
          {
            type: "error",
            code: "delivery_address_required",
            content: "Enter a shipping address",
          },
        ],
        continue_url: "https://evil.example/checkout",
      },
      SHOP,
    );
    expect(view.errors).toEqual(["Enter a shipping address"]);
    expect(view.checkoutUrl).toBeNull();
    expect(JSON.stringify(view)).not.toContain("chk123");
  });

  it("treats an unknown status as incomplete", () => {
    expect(mapCheckout({ id: "x", status: "weird" }, SHOP).status).toBe(
      "incomplete",
    );
  });

  it("strips markdown bold from the summary", () => {
    expect(plainText("**Pay ₹979.00?** 1 x Board")).toBe(
      "Pay ₹979.00? 1 x Board",
    );
  });
});
