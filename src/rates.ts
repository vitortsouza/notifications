const CRYPTO: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  BNB: "binancecoin",
  SOL: "solana",
  XRP: "ripple",
};

export const SUPPORTED_CRYPTO = Object.keys(CRYPTO);

export const SUPPORTED_FIAT = [
  "USD", "BRL", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "CNY", "ARS",
  "MXN", "HKD", "SGD", "KRW", "INR", "TRY", "ZAR", "NOK", "SEK", "DKK",
  "PLN", "CZK", "HUF", "RON", "NZD", "THB", "PHP", "IDR", "MYR", "ILS",
];

export function isCrypto(symbol: string): boolean {
  return !!CRYPTO[symbol.toUpperCase()];
}

export async function fetchPrice(pair: string): Promise<number | null> {
  const [baseRaw, quoteRaw] = pair.toUpperCase().split("/");
  if (!baseRaw || !quoteRaw) return null;
  const base = baseRaw.trim();
  const quote = quoteRaw.trim();

  if (CRYPTO[base]) {
    try {
      const id = CRYPTO[base];
      const vs = quote.toLowerCase();
      const res = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=${vs}`,
      );
      if (!res.ok) return null;
      const data = (await res.json()) as Record<string, Record<string, number>>;
      return data?.[id]?.[vs] ?? null;
    } catch {
      return null;
    }
  }

  // fiat via Frankfurter
  try {
    const res = await fetch(
      `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${quote}`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { rates?: Record<string, number> };
    return data.rates?.[quote] ?? null;
  } catch {
    return null;
  }
}

// backward compat
export const fetchRate = fetchPrice;