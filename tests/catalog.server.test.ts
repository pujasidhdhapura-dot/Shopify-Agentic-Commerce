import { describe, expect, it, vi } from "vitest";
import { createUcpClient } from "../app/services/ucp-client.server";
import {
  getProduct,
  htmlToText,
  mapProduct,
  searchCatalog,
} from "../app/services/catalog.server";
import { askBusiness } from "../app/services/ask.server";
import { fromMinorUnits, toMinorUnits } from "../app/lib/money.server";
import { ucpFetchByTool, ucpProduct } from "./helpers";

vi.mock("../app/lib/logger.server", async (importOriginal) =>
  (await import("./helpers")).silentLogger(importOriginal as never),
);

const SHOP = "dev-store.myshopify.com";

function clientWith(fetchMock: ReturnType<typeof ucpFetchByTool>) {
  return createUcpClient({
    shopDomain: SHOP,
    agentProfileUrl: "https://app.example.test/api/ucp/agent-profile",
    fetch: fetchMock as unknown as typeof fetch,
  });
}

describe("money", () => {
  it("converts minor units using the currency's decimals", () => {
    expect(fromMinorUnits({ amount: 262995, currency: "INR" })).toEqual({
      amount: 2629.95,
      currency: "INR",
      formatted: "₹2,629.95",
    });
    expect(fromMinorUnits({ amount: 1500, currency: "JPY" }).amount).toBe(1500);
    expect(toMinorUnits(5000, "INR")).toBe(500000);
    expect(toMinorUnits(5000, "JPY")).toBe(5000);
  });
});

describe("mapProduct", () => {
  it("maps a UCP product into the app's product card", () => {
    const product = mapProduct(ucpProduct(), SHOP);
    expect(product).toMatchObject({
      id: "gid://shopify/Product/1",
      title: "The Complete Snowboard",
      description: "Great board & more",
      url: "https://dev-store.myshopify.com/products/the-complete-snowboard",
      imageUrl: "https://cdn.shopify.com/a.jpg",
      imageAlt: "Board",
      available: true,
      priceMin: { formatted: "₹699.95" },
    });
    expect(product.variants[0]).toEqual({
      id: "gid://shopify/ProductVariant/11",
      title: "Ice",
      price: { amount: 699.95, currency: "INR", formatted: "₹699.95" },
      available: true,
    });
  });

  it("handles missing optional fields", () => {
    const product = mapProduct({ id: "gid://shopify/Product/2" }, SHOP);
    expect(product).toMatchObject({
      title: "Untitled product",
      imageUrl: null,
      priceMin: null,
      available: false,
      url: "https://dev-store.myshopify.com/",
    });
  });

  it("strips scripts and tags from descriptions", () => {
    expect(htmlToText("<script>x()</script><p>Hi&nbsp;there</p>")).toBe(
      "Hi there",
    );
  });
});

describe("searchCatalog", () => {
  it("sends the query, limit and price filter in minor units", async () => {
    const fetchMock = ucpFetchByTool({
      search_catalog: () => ({
        products: [ucpProduct()],
        pagination: { has_next_page: true },
        messages: [{ type: "warning", content: "Prices may change" }],
      }),
    });

    const result = await searchCatalog(clientWith(fetchMock), SHOP, {
      query: "snowboard",
      maxPrice: 1000,
      currency: "INR",
      limit: 50,
    });

    const args = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params
      .arguments;
    expect(args.catalog).toEqual({
      query: "snowboard",
      pagination: { limit: 10 },
      filters: { price: { max: 100000 } },
    });
    expect(result.products).toHaveLength(1);
    expect(result.hasNextPage).toBe(true);
    expect(result.messages).toEqual(["Prices may change"]);
  });

  it("skips the price filter when the currency is unknown", async () => {
    const fetchMock = ucpFetchByTool({ search_catalog: () => ({}) });
    const result = await searchCatalog(clientWith(fetchMock), SHOP, {
      query: "hat",
      maxPrice: 10,
    });
    const args = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params
      .arguments;
    expect(args.catalog.filters).toBeUndefined();
    expect(result.products).toEqual([]);
  });
});

describe("getProduct", () => {
  it("returns the mapped product, or null when absent", async () => {
    const found = ucpFetchByTool({
      get_product: (args) => {
        expect(args.catalog).toEqual({ id: "gid://shopify/Product/1" });
        return { product: ucpProduct() };
      },
    });
    expect(
      (await getProduct(clientWith(found), SHOP, "gid://shopify/Product/1"))
        ?.title,
    ).toBe("The Complete Snowboard");

    const missing = ucpFetchByTool({ get_product: () => ({}) });
    expect(
      await getProduct(clientWith(missing), SHOP, "gid://shopify/Product/9"),
    ).toBeNull();
  });
});

describe("askBusiness", () => {
  it("sends the question with valid Shopify IDs only and returns answer.plain", async () => {
    const fetchMock = ucpFetchByTool({
      ask_business: (args) => {
        expect(args.ask).toEqual({
          query: "Return policy?",
          ids: ["gid://shopify/Product/1"],
        });
        return { answer: { plain: " 30 days. " } };
      },
    });
    const result = await askBusiness(clientWith(fetchMock), {
      question: "Return policy?",
      ids: ["gid://shopify/Product/1", "not-an-id"],
    });
    expect(result.answer).toBe("30 days.");
  });
});
