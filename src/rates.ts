import { fetchJsonWithRetry } from "./http";

const CRYPTO: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  BNB: "binancecoin",
  SOL: "solana",
  XRP: "ripple",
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

export async function fetchPrice(pair: string): Promise<number | null> {
  const [baseRaw, quoteRaw] = pair.toUpperCase().split("/");
  if (!baseRaw || !quoteRaw) return null;
  const base = baseRaw.trim();
  const quote = quoteRaw.trim();

  if (CRYPTO[base]) {
    const id = CRYPTO[base];
    const vs = quote.toLowerCase();
    const data = await fetchJsonWithRetry<Record<string, Record<string, number>>>(
      `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=${vs}`,
    );
    return data?.[id]?.[vs] ?? null;
  }

  // fiat via Frankfurter
  const data = await fetchJsonWithRetry<{ rates?: Record<string, number> }>(
    `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${quote}`,
  );
  return data?.rates?.[quote] ?? null;
}

// backward compat
export const fetchRate = fetchPrice;