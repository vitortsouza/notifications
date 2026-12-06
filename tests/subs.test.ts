import { describe, expect, it } from "vitest";
import { daysUntil, localDate, localHour, parseDate } from "../src/subs";

describe("parseDate", () => {
  it("aceita formatos suportados", () => {
    expect(parseDate("31-12-25")).toBe("2025-12-31");
    expect(parseDate("31-12-2025")).toBe("2025-12-31");
    expect(parseDate("31/12/25")).toBe("2025-12-31");
    expect(parseDate("2025-12-31")).toBe("2025-12-31");
  });

  it("rejeita datas de calendario inexistentes", () => {
    expect(parseDate("31-02-25")).toBeNull();
    expect(parseDate("30/02/2025")).toBeNull();
    expect(parseDate("29-02-25")).toBeNull(); // 2025 nao bissexto
    expect(parseDate("29-02-24")).toBe("2024-02-29");
  });

  it("rejeita entradas invalidas", () => {
    expect(parseDate("")).toBeNull();
    expect(parseDate("abc")).toBeNull();
    expect(parseDate("32-01-25")).toBeNull();
    expect(parseDate("01-13-25")).toBeNull();
  });
});

describe("daysUntil", () => {
  it("retorna 0 para hoje", () => {
    expect(daysUntil(localDate("UTC"), "UTC")).toBe(0);
  });

  it("retorna NaN para data invalida", () => {
    expect(daysUntil("2025-02-31", "UTC")).toBeNaN();
    expect(daysUntil("lixo", "UTC")).toBeNaN();
  });
});

describe("localHour", () => {
  it("retorna inteiro entre 0 e 23", () => {
    const hour = localHour("America/Sao_Paulo");
    expect(Number.isInteger(hour)).toBe(true);
    expect(hour).toBeGreaterThanOrEqual(0);
    expect(hour).toBeLessThanOrEqual(23);
  });
});
