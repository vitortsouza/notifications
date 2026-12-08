import { fetchBuscapeSearch, fetchPelandoDeals, pelandoSearchUrl, dealMatchesQuery } from "./deals";
import type { Deal } from "./deals";
import { tgSendKeyboard } from "./telegram";
import type { InlineKeyboard } from "./telegram";
import { log, errorFields } from "./log";
import type { Config, ProductSource, ProductWatch } from "./config";
import type { Env } from "./types";
import type { RuntimeState } from "./state";

const MAX_WATCHES_PER_CYCLE = 5;
const ALERT_REPEAT_MS = 7 * 24 * 60 * 60 * 1000;

function isMutedUntil(ts?: number): boolean {
  return !!ts && Date.now() < ts;
}

function formatBrl(value: number): string {
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 8;
  return "R$ " + new Intl.NumberFormat("pt-BR", { maximumFractionDigits: digits }).format(value);
}

function fmtUtc(ts: number): string {
  return new Date(ts).toISOString().slice(0, 16).replace("T", " ") + "Z";
}

export type WatchSourceStatus = {
  source: ProductSource;
  fetched: number;
  matched: number;
  error?: "fetch_failed" | "exception";
};

export type WatchSearch = {
  deals: Deal[];
  sources: WatchSourceStatus[];
};

/** Busca o termo nas fontes e mantém diagnostico por fonte para /watch test. */
export async function fetchWatchDealsDetailed(
  query: string,
  sources: ProductSource[] = ["pelando", "buscape"],
): Promise<WatchSearch> {
  const perSource = await Promise.all(
    sources.map(async (source): Promise<{ deals: Deal[]; status: WatchSourceStatus }> => {
      try {
        const raw = source === "pelando"
          ? await fetchPelandoDeals(pelandoSearchUrl(query))
          : await fetchBuscapeSearch(query);
        if (raw === null) {
          return { deals: [], status: { source, fetched: 0, matched: 0, error: "fetch_failed" } };
        }
        const deals = raw.filter(
          (deal) => typeof deal.price === "number" && deal.price > 0 && dealMatchesQuery(deal, query),
        );
        return { deals, status: { source, fetched: raw.length, matched: deals.length } };
      } catch (e) {
        log("error", "watch_source_failed", { source, query, ...errorFields(e) });
        return { deals: [], status: { source, fetched: 0, matched: 0, error: "exception" } };
      }
    }),
  );
  return {
    deals: perSource.flatMap((result) => result.deals),
    sources: perSource.map((result) => result.status),
  };
}

/** Busca o termo nas fontes do watch e retorna somente resultados com preco. */
export async function fetchWatchDeals(
  query: string,
  sources: ProductSource[] = ["pelando", "buscape"],
): Promise<Deal[]> {
  return (await fetchWatchDealsDetailed(query, sources)).deals;
}

export function watchAlertKeyboard(watchId: string): InlineKeyboard {
  return [
    [
      { text: "🗑️ Remover alerta", callback_data: `confirm:watchremove:${watchId}` },
      { text: "✅ Manter alerta", callback_data: `cb:keepwatch:${watchId}` },
    ],
  ];
}

function formatWatchAlert(watch: ProductWatch, best: Deal, now: number): string {
  const sourceLabel = best.source === "pelando" ? "Pelando" : "Buscape";
  return [
    `🔔 Oferta no alvo: ${watch.name}`,
    `Produto: ${best.title}`,
    `Preço: ${formatBrl(best.price!)}${best.storeName ? ` (${best.storeName} via ${sourceLabel})` : ` (via ${sourceLabel})`}`,
    `Alvo: ${formatBrl(watch.target)}`,
    `Visto: ${fmtUtc(now)}`,
    best.url,
    "Preço divulgado pela fonte; frete/cupom podem alterar o total.",
  ].join("\n");
}

async function checkWatch(env: Env, cfg: Config, state: RuntimeState, watch: ProductWatch): Promise<void> {
  const now = Date.now();
  const ws = state.watchState[watch.id] ?? {};
  ws.lastCheck = now;

  const sources = watch.sources.length ? watch.sources : (["pelando", "buscape"] as ProductSource[]);
  const deals = await fetchWatchDeals(watch.query, sources);
  const best = deals.reduce<Deal | null>(
    (acc, deal) => (deal.price !== undefined && (!acc || deal.price < (acc.price ?? Infinity)) ? deal : acc),
    null,
  );

  if (!best || best.price === undefined) {
    ws.lastError = "no_results";
    state.watchState[watch.id] = ws;
    log("warn", "watch_no_results", { id: watch.id, query: watch.query });
    return;
  }

  ws.bestPrice = best.price;
  ws.bestSource = best.source;
  ws.bestTitle = best.title;
  ws.bestUrl = best.url;
  ws.lastError = "";

  if (best.price > watch.target) {
    state.watchState[watch.id] = ws;
    return;
  }

  // Depois de atingir o alvo, nao repete nos proximos 7 dias.
  if (ws.lastAlertAt && now - ws.lastAlertAt < ALERT_REPEAT_MS) {
    state.watchState[watch.id] = ws;
    log("info", "watch_alert_suppressed_7d", { id: watch.id, price: best.price });
    return;
  }

  const ok = await tgSendKeyboard(
    env.TELEGRAM_BOT_TOKEN,
    cfg.chatId!,
    formatWatchAlert(watch, best, now),
    watchAlertKeyboard(watch.id),
  );
  if (ok) {
    ws.lastAlertAt = now;
    ws.lastAlertPrice = best.price;
  } else {
    ws.lastError = "send_failed";
    log("error", "watch_alert_send_failed", { id: watch.id });
  }
  state.watchState[watch.id] = ws;
}

/**
 * Checa no maximo 5 watches por ciclo, no maximo a cada `watchCheckHours`.
 * Estado fica em KV separado da config; a remocao de um watch limpa o estado.
 */
export async function runWatches(env: Env, cfg: Config, state: RuntimeState): Promise<void> {
  if (!cfg.productWatches.length || isMutedUntil(cfg.muteProductsUntil)) return;

  for (const key of Object.keys(state.watchState)) {
    if (!cfg.productWatches.some((watch) => watch.id === key)) delete state.watchState[key];
  }

  const now = Date.now();
  const intervalMs = Math.max(1, cfg.watchCheckHours) * 60 * 60 * 1000;
  const due = cfg.productWatches
    .filter((watch) => watch.enabled)
    .filter((watch) => now - (state.watchState[watch.id]?.lastCheck ?? 0) >= intervalMs)
    .sort((a, b) => (state.watchState[a.id]?.lastCheck ?? 0) - (state.watchState[b.id]?.lastCheck ?? 0))
    .slice(0, MAX_WATCHES_PER_CYCLE);

  for (const watch of due) {
    try {
      await checkWatch(env, cfg, state, watch);
    } catch (e) {
      state.watchState[watch.id] = { ...(state.watchState[watch.id] ?? {}), lastCheck: now, lastError: "exception" };
      log("error", "watch_check_failed", { id: watch.id, ...errorFields(e) });
    }
  }
}
