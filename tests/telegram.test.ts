import { describe, expect, it } from "vitest";
import { chunkText } from "../src/telegram";

describe("chunkText", () => {
  it("nao divide mensagens curtas", () => {
    expect(chunkText("oi")).toEqual(["oi"]);
  });

  it("divide respeitando quebras de linha", () => {
    const text = Array.from({ length: 100 }, (_, i) => `linha ${i}`).join("\n");
    const chunks = chunkText(text, 100);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(100);
    expect(chunks.join("\n")).toBe(text);
  });

  it("divide texto sem quebras de linha", () => {
    const chunks = chunkText("x".repeat(250), 100);
    expect(chunks.length).toBe(3);
    expect(chunks.join("")).toBe("x".repeat(250));
  });
});
