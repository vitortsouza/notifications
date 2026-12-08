import { fetchTextWithRetry } from "./http";
import { tgSend } from "./telegram";
import { log, errorFields } from "./log";
import type { Config } from "./config";
import type { Env } from "./types";
import type { RuntimeState } from "./state";

export const PELANDO_FEED_URL = "https://www.pelando.com.br/c/tudo-gratis";
const PELANDO_BASE = "https://www.pelando.com.br";
const MAX_DEALS_PER_MESSAGE = 8;
const MAX_SEEN_DEALS = 1000;
const SEEN_DEAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type DealSource = "pelando" | "buscape";
export type DealKind = "freebie" | "coupon" | "promotion";

export type Deal = {
  source: DealSource;
  id: string;
  title: string;
  url: string;
  price?: number;
  storeName?: string;
  storeSlug?: string;
  temperature?: number;
  kind: DealKind;
  createdAt?: string;
};

type UnknownRecord = Record<string, unknown>;

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

/** Astro serializa props como devalue: [0, valor], [1, array], [2, objeto]. */
function decodeAstroValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length === 2 && value[0] === 0) return decodeAstroValue(value[1]);
    if (value.length === 2 && value[0] === 1 && Array.isArray(value[1])) {
      return value[1].map(decodeAstroValue);
    }
    if (value.length === 2 && value[0] === 2 && value[1] && typeof value[1] === "object") {
      const result: UnknownRecord = {};
      for (const [key, item] of Object.entries(value[1] as UnknownRecord)) {
        result[key] = decodeAstroValue(item);
      }
      return result;
    }
    return value.map(decodeAstroValue);
  }
  if (value && typeof value === "object") {
    const result: UnknownRecord = {};
    for (const [key, item] of Object.entries(value as UnknownRecord)) {
      result[key] = decodeAstroValue(item);
    }
    return result;
  }
  return value;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizePelandoDeal(raw: UnknownRecord): Deal | null {
  const id = optionalString(raw.id);
  const title = optionalString(raw.title);
  if (!id || !title || raw.hideInFeed === true) return null;
  if (raw.status && raw.status !== "active") return null;

  const kindRaw = raw.kind;
  const price = optionalNumber(raw.price);
  let kind: DealKind;
  if (kindRaw === "coupon") kind = "coupon";
  else if (kindRaw === "promotion") kind = price === 0 ? "freebie" : "promotion";
  else return null;

  const store = asRecord(raw.store);
  const slug = optionalString(raw.slug);
  const sourceUrl = optionalString(raw.sourceUrl);
  const redirectUrl = optionalString(raw.redirectUrl);
  // A pagina do proprio Pelando sempre existe quando ha slug e permite ver
  // cupom/condicoes antes de seguir para a loja.
  const url = slug
    ? `${PELANDO_BASE}/d/${encodeURIComponent(slug)}`
    : sourceUrl ?? redirectUrl ?? PELANDO_FEED_URL;

  return {
    source: "pelando",
    id,
    title,
    url,
    price,
    storeName: optionalString(store?.name),
    storeSlug: optionalString(store?.slug)?.toLowerCase(),
    temperature: optionalNumber(raw.temperature),
    kind,
    createdAt: optionalString(raw.createdAt),
  };
}

/**
 * Extrai cards de qualquer pagina Pelando. O feed usa `initialDeals`; a busca
 * usa `initialData.deals.deals` (layout observado em 2026-12-08).
 */
function rawDealsFromProps(props: UnknownRecord): unknown[] | null {
  if (Array.isArray(props.initialDeals)) return props.initialDeals;
  const initialData = asRecord(props.initialData);
  const dealsWrapper = asRecord(initialData?.deals);
  if (dealsWrapper && Array.isArray(dealsWrapper.deals)) return dealsWrapper.deals;
  return null;
}

export function parsePelandoDeals(html: string): Deal[] {
  for (const match of html.matchAll(/<astro-island\b[^>]*>/g)) {
    const tag = match[0];
    if (!tag.includes("initialDeals") && !tag.includes("initialData")) continue;
    const propsMatch = tag.match(/\bprops="([^"]*)"/);
    if (!propsMatch) continue;
    try {
      const decoded = decodeAstroValue(JSON.parse(decodeHtmlEntities(propsMatch[1])));
      const props = asRecord(decoded);
      if (!props) continue;
      const rawDeals = rawDealsFromProps(props);
      if (!rawDeals) continue;
      const deals: Deal[] = [];
      for (const raw of rawDeals) {
        const record = asRecord(raw);
        if (!record) continue;
        const deal = normalizePelandoDeal(record);
        if (deal) deals.push(deal);
      }
      return deals;
    } catch (e) {
      log("error", "pelando_parse_failed", errorFields(e));
      return [];
    }
  }
  return [];
}

export async function fetchPelandoDeals(url = PELANDO_FEED_URL): Promise<Deal[] | null> {
  const html = await fetchTextWithRetry(url);
  if (html === null) return null;
  return parsePelandoDeals(html);
}

export function pelandoSearchUrl(query: string): string {
  return `${PELANDO_BASE}/busca/${encodeURIComponent(query.trim())}`;
}

const BUSCAPE_BASE = "https://www.buscape.com.br";

export function buscapeSearchUrl(query: string): string {
  return `${BUSCAPE_BASE}/search?q=${encodeURIComponent(query.trim())}`;
}

/** Busca do Buscape: resultados vem no __NEXT_DATA__ da pagina Next.js. */
export function parseBuscapeSearch(html: string): Deal[] {
  const match = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return [];
  try {
    const data = JSON.parse(match[1]) as UnknownRecord;
    const props = asRecord(data.props);
    const redux = asRecord(props?.initialReduxState);
    const hitsContainer = asRecord(redux?.hits);
    const hits = hitsContainer?.hits;
    if (!Array.isArray(hits)) return [];
    const deals: Deal[] = [];
    for (const raw of hits) {
      const hit = asRecord(raw);
      if (!hit) continue;
      const title = optionalString(hit.name) ?? optionalString(hit.title);
      const price = optionalNumber(hit.price);
      if (!title || price === undefined || price <= 0) continue;
      const id = optionalString(hit.objectId) ?? optionalString(hit.id) ?? optionalString(hit.url);
      if (!id) continue;
      const rawUrl = optionalString(hit.url);
      const url = rawUrl
        ? rawUrl.startsWith("http") ? rawUrl : `${BUSCAPE_BASE}${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`
        : BUSCAPE_BASE;
      const bestOffer = asRecord(hit.bestOffer);
      deals.push({
        source: "buscape",
        id,
        title,
        url,
        price,
        storeName: optionalString(bestOffer?.merchantName),
        kind: "promotion",
      });
    }
    return deals;
  } catch (e) {
    log("error", "buscape_parse_failed", errorFields(e));
    return [];
  }
}

export async function fetchBuscapeSearch(query: string): Promise<Deal[] | null> {
  const html = await fetchTextWithRetry(buscapeSearchUrl(query));
  if (html === null) return null;
  return parseBuscapeSearch(html);
}

/** Filtra resultados pelo termo para evitar acessorios/resultados irrelevantes. */
export function dealMatchesQuery(deal: Deal, query: string): boolean {
  const tokens = query.toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean);
  if (!tokens.length) return true;
  const title = deal.title.toLowerCase();
  return tokens.every((token) => title.includes(token));
}

function isMutedUntil(ts?: number): boolean {
  return !!ts && Date.now() < ts;
}

function pruneSeenDeals(state: RuntimeState, now: number): void {
  const entries = Object.entries(state.seenDeals)
    .filter(([, ts]) => Number.isFinite(ts) && now - ts < SEEN_DEAL_TTL_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_SEEN_DEALS);
  state.seenDeals = Object.fromEntries(entries);
}

export function formatDealMessage(header: string, deals: Deal[]): string {
  const lines = [header];
  for (const deal of deals.slice(0, MAX_DEALS_PER_MESSAGE)) {
    lines.push(`• ${deal.title}${deal.storeName ? ` — ${deal.storeName}` : ""}`);
    lines.push(deal.url);
  }
  if (deals.length > MAX_DEALS_PER_MESSAGE) {
    lines.push(`... e mais ${deals.length - MAX_DEALS_PER_MESSAGE} item(ns): ${PELANDO_FEED_URL}`);
  }
  return lines.join("\n");
}

async function sendDeals(env: Env, chatId: number, header: string, deals: Deal[]): Promise<boolean> {
  try {
    return await tgSend(env.TELEGRAM_BOT_TOKEN, chatId, formatDealMessage(header, deals));
  } catch (e) {
    log("error", "deal_send_exception", errorFields(e));
    return false;
  }
}

/**
 * Verifica gratis/cupons no Pelando. A primeira varredura so cria a baseline;
 * depois disso somente IDs novos geram alerta. Mute/desativacao descarta o
 * backlog; falha de envio mantem os itens como nao vistos para nova tentativa.
 */
export async function runDealAlerts(env: Env, cfg: Config, state: RuntimeState): Promise<void> {
  if (!cfg.freebiesEnabled && !cfg.couponsEnabled) return;

  const deals = await fetchPelandoDeals();
  if (!deals?.length) {
    state.lastDealError = deals === null ? "fetch_failed" : "empty_result";
    log("error", "deals_unavailable", { reason: state.lastDealError });
    return;
  }

  const now = Date.now();
  state.lastDealCheck = now;
  state.lastDealError = "";

  if (!state.dealsBaselineDone) {
    for (const deal of deals) state.seenDeals[`${deal.source}:${deal.id}`] = now;
    state.dealsBaselineDone = true;
    pruneSeenDeals(state, now);
    log("info", "deals_baseline_created", { count: deals.length });
    return;
  }

  const fresh = deals.filter((deal) => !state.seenDeals[`${deal.source}:${deal.id}`]);
  if (!fresh.length) {
    pruneSeenDeals(state, now);
    return;
  }

  const freebies = fresh.filter((deal) => deal.kind === "freebie");
  const coupons = fresh.filter((deal) => {
    if (deal.kind !== "coupon") return false;
    if (cfg.couponStores.length && (!deal.storeSlug || !cfg.couponStores.includes(deal.storeSlug))) {
      return false;
    }
    return (deal.temperature ?? 0) >= cfg.couponMinTemperature;
  });
  const freebiesActive = cfg.freebiesEnabled && !isMutedUntil(cfg.muteFreebiesUntil);
  const couponsActive = cfg.couponsEnabled && !isMutedUntil(cfg.muteCouponsUntil);
  const freebieSet = new Set(freebies);
  const couponSet = new Set(coupons);

  let freebiesSent = true;
  let couponsSent = true;
  if (freebiesActive && freebies.length) {
    freebiesSent = await sendDeals(env, cfg.chatId!, "🎁 Gratis encontrados:", freebies);
    if (!freebiesSent) log("error", "freebies_send_failed", { count: freebies.length });
  }
  if (couponsActive && coupons.length) {
    couponsSent = await sendDeals(env, cfg.chatId!, "🎟 Cupons novos:", coupons);
    if (!couponsSent) log("error", "coupons_send_failed", { count: coupons.length });
  }

  for (const deal of fresh) {
    if (freebiesActive && !freebiesSent && freebieSet.has(deal)) continue;
    if (couponsActive && !couponsSent && couponSet.has(deal)) continue;
    state.seenDeals[`${deal.source}:${deal.id}`] = now;
  }
  pruneSeenDeals(state, now);
}
