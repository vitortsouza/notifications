import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tgSend = vi.fn(async (..._args: unknown[]) => true);
const getPrice = vi.fn();
const fetchWeather = vi.fn();
const runDealAlerts = vi.fn(async (..._args: unknown[]) => undefined);
const runWatches = vi.fn(async (..._args: unknown[]) => undefined);

vi.mock("../src/telegram", () => ({
  tgSend: (...args: unknown[]) => tgSend(...args),
}));
vi.mock("../src/rates", () => ({
  getPrice: (...args: unknown[]) => getPrice(...args),
}));
vi.mock("../src/weather", () => ({
  fetchWeather: (...args: unknown[]) => fetchWeather(...args),
}));
vi.mock("../src/deals", () => ({
  runDealAlerts: (...args: unknown[]) => runDealAlerts(...args),
}));
vi.mock("../src/watch", () => ({
  runWatches: (...args: unknown[]) => runWatches(...args),
}));

import { runDaily, runHourly, runWeekly } from "../src/jobs";

type KvFake = {
  store: Map<string, string>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
};

function kvFake(): KvFake {
  const store = new Map<string, string>();
  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

function seed(kv: KvFake, cfg: Record<string, unknown>, state?: Record<string, unknown>) {
  kv.store.set("config", JSON.stringify({ chatId: 1, quietMigrated: true, ...cfg }));
  if (state) kv.store.set("state", JSON.stringify(state));
}

function envOf(kv: KvFake) {
  return { CONFIG: kv, TELEGRAM_BOT_TOKEN: "t" } as any;
}

function savedState(kv: KvFake) {
  return JSON.parse(kv.store.get("state") ?? "{}");
}

function sentTexts(): string[] {
  return tgSend.mock.calls.map((c) => c[2] as string);
}

const PRICE = { value: 5.7, ts: 0, stale: false };
const WET = { rain: true, amount: 5.7, storm: true, heavyRain: false, wind: 10, weatherCode: 95 };

beforeEach(() => {
  tgSend.mockClear();
  getPrice.mockReset();
  getPrice.mockResolvedValue(PRICE);
  fetchWeather.mockReset();
  fetchWeather.mockResolvedValue(WET);
  runDealAlerts.mockClear();
  runWatches.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runDaily", () => {
  it("nao envia nada com resumo desligado e sem vencimentos", async () => {
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z")); // seg 09:00 local
    const kv = kvFake();
    seed(kv, {
      dailySummaryEnabled: false,
      thresholds: { "USD/BRL": { up: [6], down: [] } },
      subs: [{ name: "Longe", date: "2027-06-01" }],
    });
    await runDaily(envOf(kv));
    expect(tgSend).not.toHaveBeenCalled();
  });

  it("com resumo desligado envia apenas Lembretes quando ha vencimento", async () => {
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const kv = kvFake();
    seed(kv, {
      dailySummaryEnabled: false,
      thresholds: { "USD/BRL": { up: [6], down: [] } },
      bills: [{ name: "Luz", date: "2026-12-09", amount: 100 }],
    });
    await runDaily(envOf(kv));
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Lembretes:");
    expect(texts[0]).toContain("Luz");
    expect(texts[0]).not.toContain("Cotacoes");
  });

  it("resumo ligado sem vencimentos nao mostra bloco de assinaturas", async () => {
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const kv = kvFake();
    seed(kv, {
      dailySummaryEnabled: true,
      thresholds: { "USD/BRL": { up: [6], down: [] } },
    });
    await runDaily(envOf(kv));
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Resumo diario:");
    expect(texts[0]).toContain("Cotacoes do dia:");
    expect(texts[0]).not.toContain("Assinaturas/contas:");
  });

  it("resumo ligado com vencimento mostra os dois blocos", async () => {
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const kv = kvFake();
    seed(kv, {
      dailySummaryEnabled: true,
      thresholds: { "USD/BRL": { up: [6], down: [] } },
      bills: [{ name: "Luz", date: "2026-12-09" }],
    });
    await runDaily(envOf(kv));
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Assinaturas/contas:");
    expect(texts[0]).toContain("Cotacoes do dia:");
  });
});

describe("runHourly - silencio e clima", () => {
  it("nao envia clima de madrugada nem grava dedup", async () => {
    vi.setSystemTime(new Date("2026-12-07T03:30:00Z")); // 00:30 local
    const kv = kvFake();
    seed(kv, {
      quietEnabled: true,
      quietStart: 22,
      quietEnd: 7,
      region: { lat: -23, lon: -46 },
    });
    await runHourly(envOf(kv));
    expect(tgSend).not.toHaveBeenCalled();
    expect(fetchWeather).not.toHaveBeenCalled();
    expect(savedState(kv).lastNotified ?? {}).toEqual({});
  });

  it("agrupa chuva e tempestade em uma unica mensagem as 10h", async () => {
    vi.setSystemTime(new Date("2026-12-07T13:00:00Z")); // 10:00 local
    const kv = kvFake();
    seed(kv, {
      quietEnabled: true,
      quietStart: 22,
      quietEnd: 7,
      region: { lat: -23, lon: -46 },
    });
    await runHourly(envOf(kv));
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Chuva prevista");
    expect(texts[0]).toContain("Tempestade prevista");
    const state = savedState(kv);
    expect(state.lastNotified["weather:rain"]).toBe("2026-12-07");
    expect(state.lastNotified["weather:storm"]).toBe("2026-12-07");
  });
});

describe("runHourly - integracao de ofertas", () => {
  it("nao consulta ofertas durante o silencio", async () => {
    vi.setSystemTime(new Date("2026-12-07T03:30:00Z")); // 00:30 local
    const kv = kvFake();
    seed(kv, { quietEnabled: true, quietStart: 22, quietEnd: 7, freebiesEnabled: true });
    await runHourly(envOf(kv));
    expect(runDealAlerts).not.toHaveBeenCalled();
    expect(runWatches).not.toHaveBeenCalled();
  });

  it("consulta ofertas fora do silencio", async () => {
    vi.setSystemTime(new Date("2026-12-07T13:00:00Z")); // 10:00 local
    const kv = kvFake();
    seed(kv, { quietEnabled: true, quietStart: 22, quietEnd: 7, couponsEnabled: true });
    await runHourly(envOf(kv));
    expect(runDealAlerts).toHaveBeenCalledTimes(1);
    expect(runWatches).toHaveBeenCalledTimes(1);
  });
});

describe("runHourly - alertas retidos no silencio", () => {
  it("acumula alerta de cotacao durante o silencio sem enviar", async () => {
    vi.setSystemTime(new Date("2026-12-07T03:30:00Z")); // 00:30 local
    getPrice.mockResolvedValue({ value: 5.2, ts: 0, stale: false });
    const kv = kvFake();
    seed(
      kv,
      { quietEnabled: true, quietStart: 22, quietEnd: 7, thresholds: { "USD/BRL": { up: [5], down: [] } } },
      { lastValue: { "USD/BRL": 4.9 } },
    );
    await runHourly(envOf(kv));
    expect(tgSend).not.toHaveBeenCalled();
    expect(savedState(kv).pendingAlerts["USD/BRL"]).toHaveLength(1);
  });

  it("entrega alertas acumulados ao sair do silencio", async () => {
    vi.setSystemTime(new Date("2026-12-07T13:00:00Z")); // 10:00 local
    const kv = kvFake();
    seed(
      kv,
      { quietEnabled: true, quietStart: 22, quietEnd: 7 },
      { pendingAlerts: { "USD/BRL": ["📈 USD/BRL subiu"] } },
    );
    await runHourly(envOf(kv));
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Alertas acumulados");
    expect(texts[0]).toContain("USD/BRL subiu");
    expect(savedState(kv).pendingAlerts).toEqual({});
  });
});

describe("runWeekly", () => {
  const cfg = {
    weeklySummaryEnabled: true,
    weeklySummaryHour: 18,
    quietEnabled: true,
    quietStart: 22,
    quietEnd: 7,
    thresholds: { "USD/BRL": { up: [6], down: [] } },
  };

  it("envia no domingo as 18h", async () => {
    vi.setSystemTime(new Date("2026-12-06T21:00:00Z")); // dom 18:00 local
    const kv = kvFake();
    seed(kv, cfg);
    await runWeekly(envOf(kv));
    const texts = sentTexts();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Resumo semanal:");
  });

  it("nao envia no sabado", async () => {
    vi.setSystemTime(new Date("2026-12-05T21:00:00Z")); // sab 18:00 local
    const kv = kvFake();
    seed(kv, cfg);
    await runWeekly(envOf(kv));
    expect(tgSend).not.toHaveBeenCalled();
  });
});
