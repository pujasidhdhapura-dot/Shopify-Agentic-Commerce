/**
 * Catalog discovery (PLACEHOLDER — Phase 2).
 *
 * The types below are this app's INTERNAL domain types, not the UCP wire
 * format. They will be mapped from documented UCP catalog responses later.
 *
 * TODO(phase 2): search the dev store catalog via the UCP client and map the
 * response into `CatalogProduct`. Amounts from UCP are in minor units.
 */
import { NotImplementedError } from "../lib/errors.server";

export interface CatalogSearchInput {
  query: string;
  limit?: number;
}

export interface CatalogProduct {
  /** Merchant-specific product ID, copied unchanged from UCP. */
  id: string;
  title: string;
  /** Raw UCP product object, kept for later mapping. */
  raw: unknown;
}

export interface CatalogSearchResult {
  products: CatalogProduct[];
}

export async function searchCatalog(
  _input: CatalogSearchInput,
): Promise<CatalogSearchResult> {
  throw new NotImplementedError("catalog.search", "Phase 2");
}
