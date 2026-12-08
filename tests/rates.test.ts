import { describe, expect, it } from "vitest";
import {
  isSupportedPair,
  isCrypto,
  normalizePair,
  SUPPORTED_CRYPTO,
  SUPPORTED_FIAT,
} from "../src/rates";

describe("isSupportedPair", () => {
  it("aceita fiat/fiat e cripto/fiat suportados", () => {
    expect(isSupportedPair("USD/BRL")).toBe(true);
    expect(isSupportedPair("eur/usd")).toBe(true);
    expect(isSupportedPair("BTC/USD")).toBe(true);
    expect(isSupportedPair("eth/brl")).toBe(true);
  });

  it("rejeita pares invalidos ou nao suportados", () => {
    expect(isSupportedPair("USD/USD")).toBe(false);
    expect(isSupportedPair("USD")).toBe(false);
    expect(isSupportedPair("ARS/USD")).toBe(false);
    expect(isSupportedPair("BTC/XYZ")).toBe(false);
  });

  it("ARS nao esta na lista suportada", () => {
    expect(SUPPORTED_FIAT).not.toContain("ARS");
  });

  it("isCrypto e case-insensitive", () => {
    expect(isCrypto("btc")).toBe(true);
    expect(isCrypto("USD")).toBe(false);
  });
});

describe("criptos suportadas", () => {
  it("expoe 15 moedas incluindo XMR", () => {
    expect(SUPPORTED_CRYPTO).toHaveLength(15);
    expect(SUPPORTED_CRYPTO).toEqual(expect.arrayContaining([
      "BTC", "ETH", "BNB", "SOL", "XRP", "XMR", "ADA", "DOGE",
      "TRX", "LINK", "AVAX", "DOT", "LTC", "BCH", "TON",
    ]));
  });

  it("normaliza cripto sem par para USD", () => {
    expect(normalizePair("xmr")).toBe("XMR/USD");
    expect(isSupportedPair("XMR/USD")).toBe(true);
    expect(isSupportedPair("xmr/brl")).toBe(true);
  });
});
