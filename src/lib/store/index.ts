import path from "node:path";
import { JsonStore } from "./json-store";
import type { PriceStore } from "./types";
import { setDefaultUsageSink } from "../guard/usage";

export type { PriceStore, ConversationState, ProviderSummary } from "./types";

let shared: PriceStore | null = null;

/**
 * The store used by the CLI and the web app.
 * DATABASE_URL set -> Postgres (Supabase); otherwise ./data/store.json (or STORE_PATH).
 * PRICE_STORE=json forces the JSON file even with DATABASE_URL set (like PORTAL_STORE=json for the portal): local
 * rehearsals point DATABASE_URL somewhere harmless instead of emptying it (CLAUDE.md).
 */
export async function getStore(): Promise<PriceStore> {
  if (shared) return shared;
  if (process.env.DATABASE_URL && process.env.PRICE_STORE !== "json") {
    const { PgStore } = await import("./pg-store");
    shared = await PgStore.connect(process.env.DATABASE_URL);
  } else {
    shared = new JsonStore(process.env.STORE_PATH || path.resolve(process.cwd(), "data/store.json"), process.env.STORE_SEED_PATH || path.resolve(process.cwd(), "data/seed.json.gz"));
  }
  // consumo fuera de un mensaje (sincronización de Drive, CLI): se registra aquí como "sistema" (guard/usage.ts)
  setDefaultUsageSink(shared);
  return shared;
}

/** For tests: use an in-memory store. */
export function __setStoreForTests(store: PriceStore | null): void {
  shared = store;
}
