import { log, errorFields } from "./log";
export const HTTP_TIMEOUT_MS = 8000;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** fetch com timeout (evita travar o cron em provedores lentos). */
export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = HTTP_TIMEOUT_MS,
): Promise<Response> {
  return fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * GET + parse JSON com retry e backoff em 429/5xx e falhas de rede.
 * Retorna null em erro definitivo ou após esgotar as tentativas.
 */
export async function fetchJsonWithRetry<T>(
  url: string,
  attempts = 2,
  timeoutMs = HTTP_TIMEOUT_MS,
): Promise<T | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetchWithTimeout(url, {}, timeoutMs);
      if (res.ok) return (await res.json()) as T;
      if (res.status === 429 || res.status >= 500) {
        await sleep(400 * 2 ** attempt);
        continue;
      }
      log("error", "http_bad_status", { status: res.status, url });
      return null;
    } catch (e) {
      if (attempt === attempts - 1) {
        log("error", "http_exception", { url, ...errorFields(e) });
        return null;
      }
      await sleep(400 * 2 ** attempt);
    }
  }
  return null;
}

const BROWSER_HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "pt-BR,pt;q=0.9,en;q=0.8",
};

/** GET de HTML publico com o mesmo retry conservador das fontes JSON. */
export async function fetchTextWithRetry(
  url: string,
  attempts = 2,
  timeoutMs = HTTP_TIMEOUT_MS,
): Promise<string | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, timeoutMs);
      if (res.ok) return await res.text();
      if (res.status === 429 || res.status >= 500) {
        if (attempt < attempts - 1) await sleep(400 * 2 ** attempt);
        continue;
      }
      log("error", "http_text_bad_status", { status: res.status, url });
      return null;
    } catch (e) {
      if (attempt === attempts - 1) {
        log("error", "http_text_exception", { url, ...errorFields(e) });
        return null;
      }
      await sleep(400 * 2 ** attempt);
    }
  }
  return null;
}
