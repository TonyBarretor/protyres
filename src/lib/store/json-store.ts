/**
 * File-backed store for local use and the CLI (./data/store.json).
 * Good enough for a single-process pilot; the deployed bot uses Postgres (see pg-store.ts).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { PriceRow } from "../ingest/types";
import { normalizePlate } from "../quote/line-refs";
import type { Quote } from "../quote/types";
import type { QuoteShadowEntry, QuoteShadowRow } from "../quote/shadow";
import { foldKey, photoKey, stockOriginKey, type BlockedInbound, type ConversationState, type ListQuotesOptions, type LoggedMessage, type MessageLogEntry, type PriceDataSummary, type PriceSourceSummary, type PriceStore, type ProductPhoto, type ProviderSummary, type QuoteFile, type ReplaceScope, type StoredContractItem, type StockDeduction, type StockDeductionInput, type Supplier, type UsageEntry, type UsageSummaryRow } from "./types";

interface Data {
  prices: Record<string, PriceRow>;
  quotes: Record<string, Quote>;
  conversations: Record<string, ConversationState>;
  /** "quote" (global) and "quote:<phone>" (per salesman) */
  counters: Record<string, number>;
  processed: string[];
  syncMarks: Record<string, string>;
  /** Drive file id -> provider of the file (to clear its mark when the provider is deleted). */
  syncProviders: Record<string, string>;
  photos: Record<string, ProductPhoto>;
  /** "<quote number>|<kind>" -> document */
  quoteFiles: Record<string, QuoteFile>;
  /** "<customer>|<item id>" -> contract item (overrides config/customers.json) */
  contractPrices: Record<string, StoredContractItem & { customer: string }>;
  /** WhatsApp messages in and out (the newest MAX_MESSAGES). */
  messages: LoggedMessage[];
  /** Metered model / voice calls (the newest MAX_USAGE); `at` = ISO. */
  usage: (Omit<UsageEntry, "at"> & { at: string })[];
  /** Messages the guard dropped (the newest MAX_USAGE); never the body. */
  blocked: (Omit<BlockedInbound, "at"> & { at: string })[];
  /** QUOTE_LLM_MODE=shadow comparisons (the newest MAX_SHADOW); `at` = ISO. */
  quoteShadow: (Omit<QuoteShadowEntry, "at"> & { id: number; at: string })[];
  /** Corrida H: proveedores de la lista de contactos, por key. */
  suppliers: Record<string, Supplier>;
  /** Corrida H: origen (stockOriginKey) -> ISO de su última carga. */
  stockLoads: Record<string, string>;
  /** Corrida H: descuentos de stock por pedidos (loadAt = la carga sobre la que se hicieron; releasedAt = devueltos). */
  stockDeductions: (StockDeduction & { loadAt: string | null; releasedAt?: string })[];
}

const MAX_SHADOW = 2000;

const MAX_USAGE = 20000;

const MAX_MESSAGES = 5000;

const EMPTY: Data = { prices: {}, quotes: {}, conversations: {}, counters: { quote: 0 }, processed: [], syncMarks: {}, syncProviders: {}, photos: {}, quoteFiles: {}, contractPrices: {}, messages: [], usage: [], blocked: [], quoteShadow: [], suppliers: {}, stockLoads: {}, stockDeductions: [] };

const digits = (s: string | undefined) => (s ?? "").replace(/\D/g, "");

export class JsonStore implements PriceStore {
  private data: Data;
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * `file` is the writable store. On a read-only deployment (Vercel) writes fall back to the OS temp dir,
   * and a bundled read-only seed (data/seed.json, produced by `npm run ingest`) provides the initial prices.
   */
  constructor(private file: string | null, seed: string | null = null) {
    this.data = structuredClone(EMPTY);
    if (!file) return;
    const tmp = JsonStore.tmpPathFor(file);
    const candidates = [tmp, file, seed].filter((f): f is string => !!f && fs.existsSync(f));
    for (const f of candidates) {
      try {
        this.data = { ...structuredClone(EMPTY), ...JSON.parse(JsonStore.readMaybeGz(f)) };
        if (f === tmp) this.file = tmp;
        return;
      } catch {
        if (f !== seed) fs.copyFileSync(f, `${f}.corrupt-${Date.now()}`); // corrupt file: keep a backup, try the next
      }
    }
  }

  private static readMaybeGz(f: string): string {
    const buf = fs.readFileSync(f);
    return f.endsWith(".gz") ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  }

  static tmpPathFor(file: string): string {
    return path.join(os.tmpdir(), `protyres-${path.basename(file)}`);
  }

  /** In-memory store (tests). */
  static memory(): JsonStore {
    return new JsonStore(null);
  }

  private persist(): void {
    if (!this.file) return;
    try {
      this.writeTo(this.file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EROFS" && code !== "EACCES" && code !== "EPERM") throw err;
      this.file = JsonStore.tmpPathFor(this.file); // read-only filesystem: keep state in the temp dir
      this.writeTo(this.file);
    }
  }

  private writeTo(file: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, file);
  }

  private run<T>(fn: () => T): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  upsertRows(rows: PriceRow[], opts?: { replace?: ReplaceScope; markLoad?: boolean }): Promise<{ inserted: number; removed: number }> {
    return this.run(() => {
      let removed = 0;
      if (opts?.replace) {
        const r = opts.replace;
        for (const [id, row] of Object.entries(this.data.prices)) {
          if (row.provider === r.provider && (!r.sourceRef || row.sourceRef.split("#")[0] === r.sourceRef) && (!r.source || row.source === r.source) && (!r.kind || row.kind === r.kind)) {
            delete this.data.prices[id];
            removed++;
          }
        }
      }
      for (const row of rows) this.data.prices[row.id] = row;
      // corrida H: hora de la carga de cada origen (una lista nueva reinicia el contador de stock de ese origen)
      // la marca de cada carga es única aunque dos cargas caigan en el mismo milisegundo (en Postgres cada carga cambia
      // loaded_at): hora + número de carga del origen
      const at = new Date().toISOString();
      for (const o of opts?.markLoad === false ? [] : new Set(rows.map((r) => stockOriginKey(r.provider, r.kind)))) {
        const n = Number(this.data.stockLoads[o]?.split("#")[1] ?? 0) + 1;
        this.data.stockLoads[o] = `${at}#${n}`;
      }
      this.persist();
      return { inserted: rows.length, removed };
    });
  }

  allRows(): Promise<PriceRow[]> {
    return this.run(() => Object.values(this.data.prices));
  }

  /** Solo el stock propio (kind "stock"), como PgStore.stockRows. */
  stockRows(): Promise<PriceRow[]> {
    return this.run(() => Object.values(this.data.prices).filter((r) => r.kind === "stock"));
  }

  findBySize(canonicals: string[]): Promise<PriceRow[]> {
    const set = new Set(canonicals);
    return this.run(() => Object.values(this.data.prices).filter((r) => set.has(r.size)));
  }

  rowsWithPhoto(brand: string, model: string): Promise<PriceRow[]> {
    const key = photoKey(brand, model);
    if (key.startsWith("|") || key.endsWith("|")) return Promise.resolve([]);
    return this.run(() => Object.values(this.data.prices).filter((r) => r.photoUrl && photoKey(r.brand, r.model) === key).slice(0, 5));
  }

  getPhoto(brand: string, model: string): Promise<ProductPhoto | null> {
    return this.getPhotoByKey(photoKey(brand, model));
  }

  getPhotoByKey(key: string): Promise<ProductPhoto | null> {
    return this.run(() => this.data.photos[key] ?? null);
  }

  setPhoto(photo: ProductPhoto): Promise<void> {
    return this.run(() => {
      this.data.photos[photo.key] = photo;
      this.persist();
    });
  }

  photoKeys(): Promise<Set<string>> {
    return this.run(() => new Set(Object.keys(this.data.photos)));
  }

  findLastQuoteForCustomer(opts: { email?: string; company?: string; unit?: string }): Promise<Quote | null> {
    return this.run(() => {
      const email = opts.email?.toLowerCase();
      const company = opts.company ? foldKey(opts.company) : ""; // "Movil Bus S.A.C." = "MOVIL BUS SAC"
      const unit = opts.unit ? foldKey(opts.unit) : "";
      if (!email && !company) return null;
      const hits = Object.values(this.data.quotes)
        .filter((q) => (email && q.customer.email?.toLowerCase() === email) || (company && foldKey(q.customer.company) === company))
        .filter((q) => !unit || foldKey(q.unit) === unit)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return hits[0] ?? null;
    });
  }

  getRows(ids: string[]): Promise<PriceRow[]> {
    return this.run(() => ids.map((id) => this.data.prices[id]).filter((r): r is PriceRow => !!r));
  }

  providers(): Promise<ProviderSummary[]> {
    return this.run(() => {
      const map = new Map<string, ProviderSummary & { sourceSet: Set<string> }>();
      for (const r of Object.values(this.data.prices)) {
        const key = `${r.provider}|${r.kind}`;
        const cur = map.get(key) ?? { provider: r.provider, kind: r.kind, rows: 0, sources: [], lastPriceDate: "", sourceSet: new Set<string>() };
        cur.rows++;
        cur.sourceSet.add(r.source);
        if (r.priceDate > cur.lastPriceDate) cur.lastPriceDate = r.priceDate;
        map.set(key, cur);
      }
      return [...map.values()].map(({ sourceSet, ...p }) => ({ ...p, sources: [...sourceSet] }));
    });
  }

  deleteProvider(name: string): Promise<{ rows: number; syncMarks: number }> {
    const key = foldKey(name);
    return this.run(() => {
      let rows = 0;
      let syncMarks = 0;
      for (const [id, row] of Object.entries(this.data.prices)) {
        if (foldKey(row.provider) !== key) continue;
        delete this.data.prices[id];
        rows++;
      }
      for (const [fileId, provider] of Object.entries(this.data.syncProviders)) {
        if (foldKey(provider) !== key) continue;
        delete this.data.syncProviders[fileId];
        if (fileId in this.data.syncMarks) syncMarks++;
        delete this.data.syncMarks[fileId];
      }
      if (rows || syncMarks) this.persist();
      return { rows, syncMarks };
    });
  }

  nextQuoteCounter(start = 1, key?: string): Promise<number> {
    return this.run(() => {
      const c = this.data.counters;
      const bump = (name: string) => (c[name] = Math.max(c[name] ?? 0, start - 1) + 1);
      let value: number;
      if (key && key !== "quote" && c[key] !== undefined) value = bump(key);
      else {
        // first quote of this salesman: continue from the global counter (and advance it)
        value = bump("quote");
        if (key) c[key] = value;
      }
      this.persist();
      return value;
    });
  }

  setQuoteCounter(value: number, key = "quote"): Promise<void> {
    return this.run(() => {
      this.data.counters[key] = value;
      this.persist();
    });
  }

  saveQuote(quote: Quote): Promise<void> {
    return this.run(() => {
      this.data.quotes[quote.number] = quote;
      this.persist();
    });
  }

  getQuote(number: string): Promise<Quote | null> {
    return this.run(() => this.data.quotes[number] ?? null);
  }

  deleteQuote(number: string): Promise<void> {
    return this.run(() => {
      delete this.data.quotes[number];
      for (const k of Object.keys(this.data.quoteFiles)) if (this.data.quoteFiles[k].quoteNumber === number) delete this.data.quoteFiles[k];
      this.persist();
    });
  }

  listQuotes(opts: number | ListQuotesOptions = {}): Promise<Quote[]> {
    const o: ListQuotesOptions = typeof opts === "number" ? { limit: opts } : opts;
    const company = o.company ? foldKey(o.company) : "";
    const by = o.requestedBy ? digits(o.requestedBy) : "";
    const plate = o.plate ? (normalizePlate(o.plate) ?? o.plate.trim().toUpperCase()) : "";
    return this.run(() =>
      Object.values(this.data.quotes)
        .filter((q) => (!company || foldKey(q.customer.company).includes(company)) && (!by || digits(q.requestedBy) === by) && (!plate || q.items.some((it) => it.plate === plate)))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, o.limit ?? 50),
    );
  }

  saveQuoteFile(file: QuoteFile): Promise<void> {
    return this.run(() => {
      this.data.quoteFiles[`${file.quoteNumber}|${file.kind}`] = { ...file, createdAt: file.createdAt ?? new Date().toISOString() };
      this.persist();
    });
  }

  getQuoteFiles(quoteNumber: string): Promise<QuoteFile[]> {
    return this.run(() =>
      Object.values(this.data.quoteFiles)
        .filter((f) => f.quoteNumber === quoteNumber)
        .sort((a, b) => (a.kind < b.kind ? -1 : 1)),
    );
  }

  getContractItems(customer: string): Promise<StoredContractItem[]> {
    return this.run(() =>
      Object.values(this.data.contractPrices)
        .filter((r) => r.customer === customer)
        .map(({ customer: _c, ...item }) => structuredClone(item))
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  }

  setContractItem(customer: string, item: StoredContractItem): Promise<void> {
    return this.run(() => {
      const id = item.id.trim().toLowerCase();
      this.data.contractPrices[`${customer}|${id}`] = { ...structuredClone(item), id, customer, updatedAt: item.updatedAt ?? new Date().toISOString() };
      this.persist();
    });
  }

  deleteContractItem(customer: string, itemId: string): Promise<boolean> {
    return this.run(() => {
      const key = `${customer}|${itemId.trim().toLowerCase()}`;
      if (!(key in this.data.contractPrices)) return false;
      delete this.data.contractPrices[key];
      this.persist();
      return true;
    });
  }

  logMessage(entry: MessageLogEntry): Promise<void> {
    return this.run(() => {
      const list = this.data.messages;
      const id = (list.length ? list[list.length - 1].id : 0) + 1;
      list.push({ ...entry, id, createdAt: new Date().toISOString() });
      if (list.length > MAX_MESSAGES) list.splice(0, list.length - MAX_MESSAGES);
      this.persist();
    });
  }

  listMessages(phone: string, limit = 30): Promise<LoggedMessage[]> {
    const p = digits(phone);
    return this.run(() => {
      const mine = this.data.messages.filter((m) => digits(m.phone) === p);
      return mine.slice(Math.max(0, mine.length - limit)).map((m) => ({ ...m }));
    });
  }

  getConversation(phone: string): Promise<ConversationState | null> {
    return this.run(() => this.data.conversations[phone] ?? null);
  }

  setConversation(phone: string, state: ConversationState | null): Promise<void> {
    return this.run(() => {
      if (state) this.data.conversations[phone] = state;
      else delete this.data.conversations[phone];
      this.persist();
    });
  }

  markProcessed(messageId: string): Promise<boolean> {
    return this.run(() => {
      if (this.data.processed.includes(messageId)) return false;
      this.data.processed.push(messageId);
      if (this.data.processed.length > 2000) this.data.processed.splice(0, this.data.processed.length - 2000);
      this.persist();
      return true;
    });
  }

  recordUsage(entry: UsageEntry): Promise<void> {
    return this.run(() => {
      const { at, ...rest } = entry;
      this.data.usage.push({ ...rest, phone: digits(entry.phone) || entry.phone, at: (at ?? new Date()).toISOString() });
      if (this.data.usage.length > MAX_USAGE) this.data.usage.splice(0, this.data.usage.length - MAX_USAGE);
      this.persist();
    });
  }

  usageSummary(since: Date): Promise<UsageSummaryRow[]> {
    const from = since.getTime();
    return this.run(() => {
      const out = new Map<string, UsageSummaryRow>();
      for (const u of this.data.usage) {
        if (Date.parse(u.at) < from) continue;
        const key = `${u.phone}|${u.purpose}`;
        let row = out.get(key);
        if (!row) out.set(key, (row = { phone: u.phone, purpose: u.purpose, llmCalls: 0, inputTokens: 0, outputTokens: 0, audioCalls: 0, audioSeconds: 0, costUsd: 0 }));
        if (u.audioSeconds !== undefined) {
          row.audioCalls++;
          row.audioSeconds += u.audioSeconds;
        } else row.llmCalls++;
        row.inputTokens += u.inputTokens ?? 0;
        row.outputTokens += u.outputTokens ?? 0;
        row.costUsd += u.costUsd;
      }
      return [...out.values()];
    });
  }

  logBlocked(entry: BlockedInbound): Promise<void> {
    return this.run(() => {
      this.data.blocked.push({ phone: digits(entry.phone), kind: entry.kind, reason: entry.reason, at: (entry.at ?? new Date()).toISOString() });
      if (this.data.blocked.length > MAX_USAGE) this.data.blocked.splice(0, this.data.blocked.length - MAX_USAGE);
      this.persist();
    });
  }

  logQuoteShadow(entry: QuoteShadowEntry): Promise<void> {
    return this.run(() => {
      const { at, ...rest } = entry;
      const id = (this.data.quoteShadow.at(-1)?.id ?? 0) + 1;
      this.data.quoteShadow.push({ ...structuredClone(rest), phone: digits(entry.phone) || entry.phone, id, at: (at ?? new Date()).toISOString() });
      if (this.data.quoteShadow.length > MAX_SHADOW) this.data.quoteShadow.splice(0, this.data.quoteShadow.length - MAX_SHADOW);
      this.persist();
    });
  }

  listQuoteShadow(opts: { since?: Date; limit?: number } = {}): Promise<QuoteShadowRow[]> {
    const from = opts.since?.getTime() ?? 0;
    return this.run(() =>
      this.data.quoteShadow
        .filter((e) => Date.parse(e.at) >= from)
        .reverse()
        .slice(0, opts.limit ?? 1000)
        .map((e) => ({ ...structuredClone(e), at: new Date(e.at) })),
    );
  }

  blockedSummary(since: Date): Promise<{ reason: string; phones: number; messages: number }[]> {
    const from = since.getTime();
    return this.run(() => {
      const by = new Map<string, { phones: Set<string>; messages: number }>();
      for (const b of this.data.blocked) {
        if (Date.parse(b.at) < from) continue;
        let r = by.get(b.reason);
        if (!r) by.set(b.reason, (r = { phones: new Set(), messages: 0 }));
        r.phones.add(b.phone);
        r.messages++;
      }
      return [...by.entries()].map(([reason, r]) => ({ reason, phones: r.phones.size, messages: r.messages }));
    });
  }

  getSyncMarks(): Promise<Record<string, string>> {
    return this.run(() => ({ ...this.data.syncMarks }));
  }

  setSyncMark(fileId: string, modifiedTime: string, provider?: string): Promise<void> {
    return this.run(() => {
      this.data.syncMarks[fileId] = modifiedTime;
      if (provider) this.data.syncProviders[fileId] = provider;
      this.persist();
    });
  }

  listSuppliers(): Promise<Supplier[]> {
    return this.run(() => Object.values(this.data.suppliers).map((x) => ({ ...x, brands: [...x.brands] })).sort((a, b) => a.name.localeCompare(b.name)));
  }

  upsertSuppliers(list: Supplier[]): Promise<{ inserted: number; updated: number }> {
    return this.run(() => {
      let inserted = 0;
      let updated = 0;
      const at = new Date().toISOString();
      for (const x of list) {
        const prev = this.data.suppliers[x.key];
        if (prev) updated++;
        else inserted++;
        this.data.suppliers[x.key] = { ...x, brands: [...x.brands], lastPayment: prev?.lastPayment ?? x.lastPayment, lastDelivery: prev?.lastDelivery ?? x.lastDelivery, updatedAt: at };
      }
      this.persist();
      return { inserted, updated };
    });
  }

  setSupplierTerms(key: string, terms: { payment?: string; delivery?: string }): Promise<void> {
    return this.run(() => {
      const x = this.data.suppliers[key];
      if (!x) return;
      if (terms.payment !== undefined) x.lastPayment = terms.payment;
      if (terms.delivery !== undefined) x.lastDelivery = terms.delivery;
      x.updatedAt = new Date().toISOString();
      this.persist();
    });
  }

  setStockDeductions(orderKey: string, label: string, entries: StockDeductionInput[], at: Date = new Date()): Promise<void> {
    return this.run(() => {
      const iso = at.toISOString();
      for (const d of this.data.stockDeductions) if (d.orderKey === orderKey && !d.releasedAt) d.releasedAt = iso;
      let id = this.data.stockDeductions.reduce((m, d) => Math.max(m, d.id), 0);
      for (const e of entries) {
        if (!(e.quantity > 0)) continue;
        this.data.stockDeductions.push({ ...e, id: ++id, orderKey, label, createdAt: iso, loadAt: this.data.stockLoads[e.origin] ?? null });
      }
      this.persist();
    });
  }

  releaseStockDeductions(orderKey: string, at: Date = new Date()): Promise<number> {
    return this.run(() => {
      let n = 0;
      for (const d of this.data.stockDeductions) {
        if (d.orderKey !== orderKey || d.releasedAt) continue;
        d.releasedAt = at.toISOString();
        n++;
      }
      if (n) this.persist();
      return n;
    });
  }

  listStockDeductions(): Promise<StockDeduction[]> {
    return this.run(() =>
      this.data.stockDeductions
        .filter((d) => !d.releasedAt && d.loadAt === (this.data.stockLoads[d.origin] ?? null))
        .map(({ loadAt: _l, releasedAt: _r, ...d }) => d),
    );
  }

  /** Corrida O: inventario de datos (los mismos agregados que PgStore.dataSummary). */
  dataSummary(): Promise<PriceDataSummary> {
    return this.run(() => {
      const bySource = new Map<string, PriceSourceSummary>();
      for (const r of Object.values(this.data.prices)) {
        const ref = r.sourceRef.split("#")[0];
        const key = `${r.provider}\u0000${r.kind}\u0000${ref}`;
        const cur = bySource.get(key) ?? { provider: r.provider, kind: r.kind, sourceRef: ref, rows: 0, units: null, lastPriceDate: "" };
        cur.rows++;
        if (r.stock !== null && r.stock !== undefined) cur.units = (cur.units ?? 0) + r.stock;
        if (r.priceDate > cur.lastPriceDate) cur.lastPriceDate = r.priceDate;
        bySource.set(key, cur);
      }
      const suppliers = Object.values(this.data.suppliers);
      const maxIso = (xs: (string | undefined)[]) => xs.reduce<string | null>((m, x) => (x && (!m || x > m) ? x : m), null);
      const contract = new Map<string, { customer: string; count: number; lastUpdated: string | null }>();
      for (const c of Object.values(this.data.contractPrices)) {
        const cur = contract.get(c.customer) ?? { customer: c.customer, count: 0, lastUpdated: null };
        cur.count++;
        cur.lastUpdated = maxIso([cur.lastUpdated ?? undefined, c.updatedAt]);
        contract.set(c.customer, cur);
      }
      return {
        sources: [...bySource.values()],
        stockLoads: Object.entries(this.data.stockLoads).map(([origin, v]) => ({ origin, loadedAt: v.split("#")[0] })),
        suppliers: { count: suppliers.length, withTerms: suppliers.filter((x) => x.lastPayment || x.lastDelivery).length, lastUpdated: maxIso(suppliers.map((x) => x.updatedAt)) },
        contractItems: [...contract.values()],
      };
    });
  }

  async close(): Promise<void> {
    await this.queue;
  }
}
