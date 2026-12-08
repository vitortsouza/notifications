import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchText = vi.fn();
const tgSend = vi.fn(async (..._args: unknown[]) => true);

vi.mock("../src/http", () => ({
  fetchTextWithRetry: (...args: unknown[]) => fetchText(...args),
}));
vi.mock("../src/telegram", () => ({
  tgSend: (...args: unknown[]) => tgSend(...args),
}));

import { defaultConfig } from "../src/config";
import { defaultState } from "../src/state";
import { parsePelandoDeals, runDealAlerts } from "../src/deals";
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
  return `<html><astro-island component-export="CommunityFeedContent" props="${props}"></astro-island></html>`;
}

function rawDeal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "deal-1",
    slug: "oferta-teste-123",
    title: "Oferta teste",
    kind: "promotion",
    price: 0,
    status: "active",
    temperature: 100,
    store: { name: "Loja", slug: "loja" },
    createdAt: "2026-12-08T12:00:00.000Z",
    ...overrides,
  };
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    ...defaultConfig(),
    chatId: 1,
    freebiesEnabled: true,
    couponsEnabled: true,
    ...overrides,
  };
}

const env = { TELEGRAM_BOT_TOKEN: "token" } as Env;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-08T15:00:00Z"));
  fetchText.mockReset();
  tgSend.mockClear();
  tgSend.mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parsePelandoDeals", () => {
  it("decodifica astro-island, classifica cupons/gratis e monta links", () => {
    const html = pelandoHtml([
      rawDeal(),
      rawDeal({ id: "coupon-1", kind: "coupon", price: null, slug: "cupom-shopee", store: { name: "Shopee", slug: "shopee" } }),
      rawDeal({ id: "discussion-1", kind: "discussion", price: null }),
    ]);
    const deals = parsePelandoDeals(html);
    expect(deals).toHaveLength(2);
    expect(deals[0]).toMatchObject({
      source: "pelando",
      id: "deal-1",
      kind: "freebie",
      price: 0,
      url: "https://www.pelando.com.br/d/oferta-teste-123",
    });
    expect(deals[1]).toMatchObject({ id: "coupon-1", kind: "coupon", storeSlug: "shopee" });
  });

  it("retorna vazio quando o layout nao contem initialDeals", () => {
    expect(parsePelandoDeals("<html>sem dados</html>")).toEqual([]);
  });
});

describe("runDealAlerts", () => {
  it("cria baseline sem enviar itens antigos", async () => {
    fetchText.mockResolvedValue(pelandoHtml([rawDeal(), rawDeal({ id: "coupon-1", kind: "coupon" })]));
    const state = defaultState();
    await runDealAlerts(env, config(), state);
    expect(tgSend).not.toHaveBeenCalled();
    expect(state.dealsBaselineDone).toBe(true);
    expect(Object.keys(state.seenDeals)).toHaveLength(2);
  });

  it("agrupa somente gratis e cupons novos em mensagens separadas", async () => {
    fetchText.mockResolvedValue(pelandoHtml([
      rawDeal({ id: "old", kind: "coupon", title: "Cupom antigo" }),
      rawDeal({ id: "new-free", title: "Gratis novo" }),
      rawDeal({ id: "new-coupon", kind: "coupon", price: null, title: "Cupom novo" }),
    ]));
    const state = {
      ...defaultState(),
      dealsBaselineDone: true,
      seenDeals: { "pelando:old": Date.now() - 1000 },
    };
    await runDealAlerts(env, config(), state);
    expect(tgSend).toHaveBeenCalledTimes(2);
    const texts = tgSend.mock.calls.map((call) => call[2] as string);
    expect(texts[0]).toContain("Gratis encontrados:");
    expect(texts[0]).toContain("Gratis novo");
    expect(texts[1]).toContain("Cupons novos:");
    expect(state.seenDeals["pelando:new-free"]).toBeTypeOf("number");
    expect(state.seenDeals["pelando:new-coupon"]).toBeTypeOf("number");
  });

  it("nao marca como visto quando o envio falha", async () => {
    fetchText.mockResolvedValue(pelandoHtml([rawDeal({ id: "new-free" })]));
    tgSend.mockResolvedValue(false);
    const state = { ...defaultState(), dealsBaselineDone: true };
    await runDealAlerts(env, config({ couponsEnabled: false }), state);
    expect(state.seenDeals["pelando:new-free"]).toBeUndefined();
  });

  it("aplica filtros de loja e temperatura aos cupons", async () => {
    fetchText.mockResolvedValue(pelandoHtml([
      rawDeal({ id: "low", title: "Cupom baixa temp", kind: "coupon", temperature: 49, store: { name: "Shopee", slug: "shopee" } }),
      rawDeal({ id: "other", title: "Cupom outra loja", kind: "coupon", temperature: 99, store: { name: "Amazon", slug: "amazon" } }),
      rawDeal({ id: "match", title: "Cupom compativel", kind: "coupon", temperature: 99, store: { name: "Shopee", slug: "shopee" } }),
    ]));
    const state = { ...defaultState(), dealsBaselineDone: true };
    await runDealAlerts(
      env,
      config({ freebiesEnabled: false, couponStores: ["shopee"], couponMinTemperature: 50 }),
      state,
    );
    expect(tgSend).toHaveBeenCalledTimes(1);
    const text = tgSend.mock.calls[0][2] as string;
    expect(text).toContain("Cupom compativel");
    expect(text).not.toContain("Cupom baixa temp");
    expect(text).not.toContain("Cupom outra loja");
  });

  it("mute de cupons nao impede alerta de gratis", async () => {
    fetchText.mockResolvedValue(pelandoHtml([
      rawDeal({ id: "new-free" }),
      rawDeal({ id: "new-coupon", kind: "coupon" }),
    ]));
    const state = { ...defaultState(), dealsBaselineDone: true };
    await runDealAlerts(env, config({ muteCouponsUntil: Date.now() + 60_000 }), state);
    expect(tgSend).toHaveBeenCalledTimes(1);
    expect(tgSend.mock.calls[0][2]).toContain("Gratis encontrados:");
    expect(state.seenDeals["pelando:new-coupon"]).toBeTypeOf("number");
  });
});
