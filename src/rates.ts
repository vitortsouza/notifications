import { fetchJsonWithRetry } from "./http";
import { log, errorFields } from "./log";

const CRYPTO: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  BNB: "binancecoin",
  SOL: "solana",
  XRP: "ripple",
  XMR: "monero",
  ADA: "cardano",
  DOGE: "dogecoin",
  TRX: "tron",
  LINK: "chainlink",
  AVAX: "avalanche-2",
  DOT: "polkadot",
  LTC: "litecoin",
  BCH: "bitcoin-cash",
  TON: "the-open-network",
};

export const SUPPORTED_CRYPTO = Object.keys(CRYPTO);

export const SUPPORTED_FIAT = [
  "USD", "BRL", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "CNY",
  "MXN", "HKD", "SGD", "KRW", "INR", "TRY", "ZAR", "NOK", "SEK", "DKK",
  "PLN", "CZK", "HUF", "RON", "NZD", "THB", "PHP", "IDR", "MYR", "ILS",
];

export function isCrypto(symbol: string): boolean {
  return !!CRYPTO[symbol.toUpperCase()];
}

/** Par suportado: fiat/fiat ou cripto/fiat (base e quote conhecidos, distintos). */
export function isSupportedPair(pair: string): boolean {
  const [base, quote] = pair.toUpperCase().split("/");
  if (!base || !quote || base === quote) return false;
  if (CRYPTO[base]) return SUPPORTED_FIAT.includes(quote);
  return SUPPORTED_FIAT.includes(base) && SUPPORTED_FIAT.includes(quote);
}

/** Normaliza entrada do usuário: "btc" -> "BTC/USD", "usd" -> "USD/BRL". */
export function normalizePair(input: string): string {
  const pair = input.trim();
  if (pair.includes("/")) return pair.toUpperCase();
  const symbol = pair.toUpperCase();
  if (symbol === "USD") return "USD/BRL";
  return isCrypto(symbol) ? `${symbol}/USD` : `${symbol}/BRL`;
}

export async function fetchPrice(pair: string): Promise<number | null> {
  const [baseRaw, quoteRaw] = pair.toUpperCase().split("/");
  if (!baseRaw || !quoteRaw) return null;
  const base = baseRaw.trim();
  const quote = quoteRaw.trim();

  if (CRYPTO[base]) {
    const id = CRYPTO[base];
    const vs = quote.toLowerCase();
    const primary = await fetchJsonWithRetry<Record<string, Record<string, number>>>(
      `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=${vs}`,
    );
    const fromCoingecko = primary?.[id]?.[vs];
    if (typeof fromCoingecko === "number") return fromCoingecko;

    // Fallback apenas para pares em USD (Binance negocia em USDT).
    if (quote === "USD") {
      const fallback = await fetchJsonWithRetry<{ price?: string }>(
        `https://api.binance.com/api/v3/ticker/price?symbol=${base}USDT`,
      );
      const value = Number(fallback?.price);
      if (Number.isFinite(value) && value > 0) {
        log("warn", "fallback_binance", { pair });
        return value;
      }
    }
    return null;
  }

  // fiat: Coinbase (intraday) -> Frankfurter (fixing diario) -> open.er-api.com
  const coinbase = await fetchJsonWithRetry<{ data?: { rates?: Record<string, string> } }>(
    `https://api.coinbase.com/v2/exchange-rates?currency=${base}`,
  );
  const fromCoinbase = Number(coinbase?.data?.rates?.[quote]);
  if (Number.isFinite(fromCoinbase) && fromCoinbase > 0) return fromCoinbase;

  const primary = await fetchJsonWithRetry<{ rates?: Record<string, number> }>(
    `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${quote}`,
  );
  const fromFrankfurter = primary?.rates?.[quote];
  if (typeof fromFrankfurter === "number") return fromFrankfurter;

  const fallback = await fetchJsonWithRetry<{ rates?: Record<string, number> }>(
    `https://open.er-api.com/v6/latest/${base}`,
  );
  const fromFallback = fallback?.rates?.[quote];
  if (typeof fromFallback === "number") {
    log("warn", "fallback_open_er_api", { pair });
    return fromFallback;
  }
  return null;
}

export type PriceResult = { value: number; ts: number; stale: boolean };

const PRICE_CACHE_TTL = 24 * 60 * 60;

function cacheKey(pair: string): string {
  return `price:${pair.toUpperCase()}`;
}

/**
 * Preço com cache em KV: usa o valor ao vivo e, se a fonte falhar, devolve o
 * último valor conhecido (até 24h) marcado como `stale`.
 */
export async function getPrice(kv: KVNamespace, pair: string): Promise<PriceResult | null> {
  const key = cacheKey(pair);
  const live = await fetchPrice(pair);
  if (live !== null) {
    const now = Date.now();
    try {
      await kv.put(key, JSON.stringify({ value: live, ts: now }), {
        expirationTtl: PRICE_CACHE_TTL,
      });
    } catch (e) {
      log("error", "price_cache_write_failed", { pair, ...errorFields(e) });
    }
    return { value: live, ts: now, stale: false };
  }

  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    const cached = JSON.parse(raw) as { value?: number; ts?: number };
    if (typeof cached.value !== "number" || typeof cached.ts !== "number") return null;
    return { value: cached.value, ts: cached.ts, stale: true };
  } catch {
    return null;
  }
}