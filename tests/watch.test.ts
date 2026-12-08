import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchText = vi.fn();
const tgSendKeyboard = vi.fn(async (..._args: unknown[]) => true);

vi.mock("../src/http", () => ({
  fetchTextWithRetry: (...args: unknown[]) => fetchText(...args),
}));
vi.mock("../src/telegram", () => ({
  tgSend: vi.fn(async () => true),
  tgSendKeyboard: (...args: unknown[]) => tgSendKeyboard(...args),
}));

import { defaultConfig } from "../src/config";
import type { ProductWatch } from "../src/config";
import { defaultState } from "../src/state";
import { parseBuscapeSearch, parsePelandoDeals } from "../src/deals";
import { fetchWatchDealsDetailed, runWatches, watchAlertKeyboard } from "../src/watch";
import type { Env } from "../src/types";

function astroEncode(value: unknown): unknown {
  if (Array.isArray(value)) return [1, value.map(astroEncode)];
  if (value && typeof value === "object") {
    return [0, Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, astroEncode(item)]),
    )];
  }
  return [0, value];
}

function pelandoHtml(deals: Record<string, unknown>[]): string {
  const props = JSON.stringify({ initialDeals: astroEncode(deals) })
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  return `<astro-island props="${props}"></astro-island>`;
}

function pelandoSearchHtml(deals: Record<string, unknown>[]): string {
  // Layout real da busca: initialData.deals.deals, diferente do feed.
  const props = JSON.stringify({
    initialQuery: [0, "dualsense"],
    initialData: [0, { deals: [0, { deals: astroEncode(deals) }] }],
  }).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<astro-island props="${props}"></astro-island>`;
}

function pelandoDeal(price: number): Record<string, unknown> {
  return {
    id: "pelando-1",
    slug: "controle-dualsense",
    title: "Controle DualSense PS5",
    kind: "promotion",
    price,
    status: "active",
    store: { name: "Mercado Livre", slug: "mercadolivre" },
  };
}

function buscapeHtml(price: number): string {
  const data = {
    props: {
      initialReduxState: {
        hits: {
          hits: [{
            objectId: "product-1",
            name: "Controle DualSense PS5",
            price,
            url: "/controle-joystick/controle-dualsense",
            bestOffer: { merchantName: "Amazon" },
          }],
        },
      },
    },
  };
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
}

function watch(overrides: Partial<ProductWatch> = {}): ProductWatch {
  return {
    id: "dualsense",
    name: "dualsense",
    query: "dualsense",
    target: 250,
    sources: ["pelando", "buscape"],
    enabled: true,
    ...overrides,
  };
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    ...defaultConfig(),
    chatId: 1,
    productWatches: [watch()],
    watchCheckHours: 3,
    ...overrides,
  };
}

const env = { TELEGRAM_BOT_TOKEN: "token" } as Env;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-08T15:00:00Z"));
  fetchText.mockReset();
  fetchText.mockImplementation(async (url: string) =>
    url.includes("buscape") ? buscapeHtml(240) : pelandoHtml([pelandoDeal(200)]),
  );
  tgSendKeyboard.mockClear();
  tgSendKeyboard.mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parsePelandoDeals", () => {
  it("extrai a busca do Pelando pelo caminho initialData.deals.deals", () => {
    const deals = parsePelandoDeals(pelandoSearchHtml([pelandoDeal(336)]));
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ source: "pelando", price: 336, title: "Controle DualSense PS5" });
  });
});

describe("fetchWatchDealsDetailed", () => {
  it("informa fetched/matched e falha por fonte", async () => {
    fetchText.mockImplementation(async (url: string) => {
      if (url.includes("buscape")) return null;
      return pelandoSearchHtml([pelandoDeal(300), pelandoDeal(200)]);
    });
    const result = await fetchWatchDealsDetailed("dualsense", ["pelando", "buscape"]);
    expect(result.deals).toHaveLength(2);
    expect(result.sources).toEqual([
      { source: "pelando", fetched: 2, matched: 2 },
      { source: "buscape", fetched: 0, matched: 0, error: "fetch_failed" },
    ]);
  });
});

describe("parseBuscapeSearch", () => {
  it("extrai nome, preco, loja e URL do __NEXT_DATA__", () => {
    const deals = parseBuscapeSearch(buscapeHtml(387.9));
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({
      source: "buscape",
      id: "product-1",
      title: "Controle DualSense PS5",
      price: 387.9,
      storeName: "Amazon",
      url: "https://www.buscape.com.br/controle-joystick/controle-dualsense",
    });
  });

  it("retorna vazio quando o layout nao tem hits", () => {
    expect(parseBuscapeSearch("<html></html>")).toEqual([]);
  });
});

describe("runWatches", () => {
  it("envia menor preco no alvo com toggle de remocao", async () => {
    const state = defaultState();
    await runWatches(env, config(), state);
    expect(tgSendKeyboard).toHaveBeenCalledTimes(1);
    const text = tgSendKeyboard.mock.calls[0][2] as string;
    expect(text).toContain("Oferta no alvo: dualsense");
    expect(text).toContain("Preço: R$ 200");
    expect(text).toContain("Pelando");
    expect(text).toContain("frete/cupom");
    expect(tgSendKeyboard.mock.calls[0][3]).toEqual(watchAlertKeyboard("dualsense"));
    expect(state.watchState.dualsense.lastAlertAt).toBe(Date.now());
    expect(state.watchState.dualsense.bestSource).toBe("pelando");
  });

  it("nao repete por 7 dias e volta a alertar depois", async () => {
    const state = defaultState();
    await runWatches(env, config(), state);
    expect(tgSendKeyboard).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-09T15:00:00Z")); // +1 dia
    await runWatches(env, config(), state);
    expect(tgSendKeyboard).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-16T15:00:00Z")); // +8 dias
    await runWatches(env, config(), state);
    expect(tgSendKeyboard).toHaveBeenCalledTimes(2);
  });

  it("nao envia acima do alvo", async () => {
    fetchText.mockImplementation(async () => pelandoHtml([pelandoDeal(300)]));
    const state = defaultState();
    await runWatches(env, config({ productWatches: [watch({ sources: ["pelando"] })] }), state);
    expect(tgSendKeyboard).not.toHaveBeenCalled();
    expect(state.watchState.dualsense.bestPrice).toBe(300);
    expect(state.watchState.dualsense.lastAlertAt).toBeUndefined();
  });

  it("falha de envio nao grava lastAlertAt e tenta novamente", async () => {
    tgSendKeyboard.mockResolvedValue(false);
    const state = defaultState();
    await runWatches(env, config(), state);
    expect(state.watchState.dualsense.lastAlertAt).toBeUndefined();
    expect(state.watchState.dualsense.lastError).toBe("send_failed");

    vi.setSystemTime(new Date("2026-12-08T19:00:00Z")); // +4h, novo ciclo
    await runWatches(env, config(), state);
    expect(tgSendKeyboard).toHaveBeenCalledTimes(2);
  });

  it("respeita o intervalo de checagem e o limite de 5 por ciclo", async () => {
    const watches = Array.from({ length: 7 }, (_, i) => watch({ id: `watch-${i}`, name: `watch-${i}` }));
    const state = defaultState();
    await runWatches(env, config({ productWatches: watches }), state);
    expect(Object.keys(state.watchState)).toHaveLength(5);
    expect(fetchText).toHaveBeenCalledTimes(10); // 5 watches x 2 fontes
  });

  it("mute de produtos nao consulta nem envia", async () => {
    const state = defaultState();
    await runWatches(env, config({ muteProductsUntil: Date.now() + 60_000 }), state);
    expect(fetchText).not.toHaveBeenCalled();
    expect(tgSendKeyboard).not.toHaveBeenCalled();
  });
});
