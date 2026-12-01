/**
 * Catalog discovery through Storefront Catalog MCP (`search_catalog`,
 * `get_product`) on the store's own UCP endpoint.
 *
 * The exported types are this app's INTERNAL shapes, mapped from the UCP
 * catalog response (dev.ucp.shopping.catalog.search, 2026-08-25). Product and
 * variant IDs are copied unchanged so later phases can add them to a cart.
 */
import {
  fromMinorUnits,
  toMinorUnits,
  type Money,
  type UcpMoney,
} from "../lib/money.server";
import type { UcpClient } from "./ucp-client.server";

export interface CatalogSearchInput {
  query?: string;
  /** Major units, in the store currency. */
  minPrice?: number;
  maxPrice?: number;
  /** Needed to convert price filters to minor units. */
  currency?: string;
  limit?: number;
}

export interface CatalogVariant {
  id: string;
  title: string;
  price: Money | null;
  available: boolean;
}

export interface CatalogProduct {
  /** gid://shopify/Product/... */
  id: string;
  title: string;
  handle: string;
  /** Plain-text description, truncated. */
  description: string;
  /** Storefront product page. */
  url: string;
  imageUrl: string | null;
  imageAlt: string | null;
  priceMin: Money | null;
  priceMax: Money | null;
  available: boolean;
  variants: CatalogVariant[];
  tags: string[];
}

export interface CatalogSearchResult {
  products: CatalogProduct[];
  hasNextPage: boolean;
  /** Merchant messages/warnings returned with the results. */
  messages: string[];
}

export const MAX_SEARCH_LIMIT = 10;
const MAX_DESCRIPTION_LENGTH = 300;
const MAX_VARIANTS = 10;

// --- UCP response shapes (only the fields we read) ---------------------------

interface UcpMedia {
  type?: string;
  url?: string;
  alt_text?: string;
}

interface UcpVariant {
  id: string;
  title?: string;
  price?: UcpMoney;
  availability?: { available?: boolean };
  media?: UcpMedia[];
}

interface UcpProduct {
  id: string;
  title?: string;
  handle?: string;
  description?: { html?: string; plain?: string };
  price_range?: { min?: UcpMoney; max?: UcpMoney };
  variants?: UcpVariant[];
  media?: UcpMedia[];
  tags?: string[];
}

interface UcpMessage {
  content?: string;
  message?: string;
}

interface UcpSearchResponse {
  products?: UcpProduct[];
  pagination?: { has_next_page?: boolean };
  messages?: UcpMessage[];
}

interface UcpGetProductResponse {
  product?: UcpProduct;
}

// --- Mapping ----------------------------------------------------------------

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function money(value: UcpMoney | undefined): Money | null {
  if (!value || typeof value.amount !== "number" || !value.currency) {
    return null;
  }
  return fromMinorUnits(value);
}

export function mapProduct(
  product: UcpProduct,
  shopDomain: string,
): CatalogProduct {
  const variants = (product.variants ?? []).map((variant) => ({
    id: variant.id,
    title: variant.title ?? "",
    price: money(variant.price),
    available: variant.availability?.available ?? false,
  }));
  const image =
    product.media?.find((m) => m.type === "image" && m.url) ??
    product.variants
      ?.flatMap((v) => v.media ?? [])
      .find((m) => m.type === "image" && m.url);
  const description =
    product.description?.plain ?? htmlToText(product.description?.html ?? "");
  const handle = product.handle ?? "";

  return {
    id: product.id,
    title: product.title ?? "Untitled product",
    handle,
    description: truncate(description, MAX_DESCRIPTION_LENGTH),
    url: handle
      ? `https://${shopDomain}/products/${encodeURIComponent(handle)}`
      : `https://${shopDomain}/`,
    imageUrl: image?.url ?? null,
    imageAlt: image?.alt_text ?? null,
    priceMin: money(product.price_range?.min),
    priceMax: money(product.price_range?.max),
    available: variants.some((v) => v.available),
    variants: variants.slice(0, MAX_VARIANTS),
    tags: product.tags ?? [],
  };
}

// --- Operations ---------------------------------------------------------------

export async function searchCatalog(
  client: UcpClient,
  shopDomain: string,
  input: CatalogSearchInput,
): Promise<CatalogSearchResult> {
  const query = input.query?.trim();
  const catalog: Record<string, unknown> = {
    pagination: {
      limit: Math.min(Math.max(input.limit ?? 6, 1), MAX_SEARCH_LIMIT),
    },
  };
  if (query) catalog.query = query;

  // Price filters need the store currency to convert to minor units; without
  // it we skip the filter rather than guess.
  if (
    input.currency &&
    (input.minPrice !== undefined || input.maxPrice !== undefined)
  ) {
    const price: Record<string, number> = {};
    if (input.minPrice !== undefined) {
      price.min = toMinorUnits(input.minPrice, input.currency);
    }
    if (input.maxPrice !== undefined) {
      price.max = toMinorUnits(input.maxPrice, input.currency);
    }
    catalog.filters = { price };
  }

  if (!catalog.query && !catalog.filters) {
    // The tool requires a query or filters.
    catalog.query = "";
  }

  const response = await client.callTool<UcpSearchResponse>("search_catalog", {
    catalog,
  });

  return {
    products: (response?.products ?? []).map((p) => mapProduct(p, shopDomain)),
    hasNextPage: Boolean(response?.pagination?.has_next_page),
    messages: (response?.messages ?? [])
      .map((m) => m.content ?? m.message ?? "")
      .filter(Boolean),
  };
}

export async function getProduct(
  client: UcpClient,
  shopDomain: string,
  productId: string,
): Promise<CatalogProduct | null> {
  const response = await client.callTool<UcpGetProductResponse>("get_product", {
    catalog: { id: productId },
  });
  return response?.product ? mapProduct(response.product, shopDomain) : null;
}
