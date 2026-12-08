import { describe, expect, it } from "vitest";
import { sanitizeConfig } from "../src/config";

describe("sanitizeConfig", () => {
  it("forca o chatId atual e ignora o do payload", () => {
    const cfg = sanitizeConfig({ chatId: 999, paused: true }, 42);
    expect(cfg.chatId).toBe(42);
    expect(cfg.paused).toBe(true);
  });

  it("normaliza numeros e horas invalidas para os defaults", () => {
    const cfg = sanitizeConfig(
      { windThreshold: -1, dailySummaryHour: 99, quietStart: 25, cooldownHours: 999 },
      1,
    );
    expect(cfg.windThreshold).toBe(60);
    expect(cfg.dailySummaryHour).toBe(9);
    expect(cfg.quietStart).toBe(22);
    expect(cfg.cooldownHours).toBe(6);
  });

  it("filtra thresholds, subs e bills invalidos", () => {
    const cfg = sanitizeConfig(
      {
        thresholds: {
          "usd/brl": { up: [6, -1, "x"], down: [5] },
          invalido: { up: [], down: [] },
        },
        subs: [
          { name: "Netflix", date: "2026-01-10" },
          { name: "Ruim", date: "2026-02-31" },
        ],
        bills: [
          { name: "Luz", date: "2026-01-05", amount: 100 },
          { name: "SemData" },
        ],
      },
      7,
    );
    expect(cfg.thresholds["USD/BRL"]).toEqual({ up: [6], down: [5] });
    expect(cfg.thresholds["invalido"]).toBeUndefined();
    expect(cfg.subs).toEqual([{ name: "Netflix", date: "2026-01-10" }]);
    expect(cfg.bills).toEqual([{ name: "Luz", date: "2026-01-05", amount: 100 }]);
  });

  it("normaliza campos de ofertas e usa desligado por padrao", () => {
    const defaults = sanitizeConfig({}, 1);
    expect(defaults.freebiesEnabled).toBe(false);
    expect(defaults.couponsEnabled).toBe(false);
    expect(defaults.couponStores).toEqual([]);
    expect(defaults.couponMinTemperature).toBe(0);

    const cfg = sanitizeConfig({
      freebiesEnabled: true,
      couponsEnabled: true,
      couponStores: ["Shopee", "bad slug", 42, "amazon"],
      couponMinTemperature: 99,
      muteFreebiesUntil: 123,
      muteCouponsUntil: "x",
    }, 1);
    expect(cfg.freebiesEnabled).toBe(true);
    expect(cfg.couponsEnabled).toBe(true);
    expect(cfg.couponStores).toEqual(["shopee", "amazon"]);
    expect(cfg.couponMinTemperature).toBe(99);
    expect(cfg.muteFreebiesUntil).toBe(123);
    expect(cfg.muteCouponsUntil).toBeUndefined();
  });

  it("valida watches de produto no restore", () => {
    const cfg = sanitizeConfig({
      watchCheckHours: 6,
      productWatches: [
        { id: "DualSense", name: "DualSense", query: "dualsense", target: 250, sources: ["pelando", "zoom"], enabled: true },
        { id: "bad id", name: "Ruim", query: "x", target: 10 },
        { id: "sem-preco", name: "Ruim", query: "x", target: -1 },
      ],
    }, 1);
    expect(cfg.watchCheckHours).toBe(6);
    expect(cfg.productWatches).toEqual([
      { id: "dualsense", name: "DualSense", query: "dualsense", target: 250, sources: ["pelando"], enabled: true },
    ]);
  });

  it("descarta regiao fora das faixas", () => {
    expect(sanitizeConfig({ region: { lat: 100, lon: 0 } }, 1).region).toBeUndefined();
    expect(sanitizeConfig({ region: { lat: -23, lon: -46 } }, 1).region).toEqual({
      lat: -23,
      lon: -46,
    });
  });
});
