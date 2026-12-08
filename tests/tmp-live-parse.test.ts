import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBuscapeSearch, parsePelandoDeals } from "../src/deals";

describe("live parse", () => {
  it("pelando gratis", () => {
    const deals = parsePelandoDeals(readFileSync("/tmp/opencode/pelando-gratis.html", "utf8"));
    console.log("pelando feed", deals.length, deals.slice(0, 3).map((d) => [d.kind, d.price, d.title]));
    expect(deals.length).toBeGreaterThan(0);
  });
  it("buscape dualsense", () => {
    const deals = parseBuscapeSearch(readFileSync("/tmp/opencode/buscape-dualsense.html", "utf8"));
    console.log("buscape", deals.length, deals.slice(0, 5).map((d) => [d.price, d.storeName, d.title]));
    expect(deals.length).toBeGreaterThan(0);
  });
});
