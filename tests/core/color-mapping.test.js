import { describe, expect, it } from "vitest";
import "../../src/core/color-mapping.js";

describe("semantic color mapping", () => {
  const mapping = globalThis.zTrMColorMapping;

  it("maps the supported Zotero pen colors to non-black RM IDs", () => {
    expect(mapping.toRm("#000000", "line")).toMatchObject({ name: "black", id: 0 });
    expect(mapping.toRm("#aaaaaa", "line")).toMatchObject({ name: "gray", id: 1 });
    expect(mapping.toRm("#2ea8e5", "line")).toMatchObject({ name: "blue", id: 6 });
    expect(mapping.toRm("#a28ae5", "line")).toMatchObject({ name: "purple", id: 12 });
    expect(mapping.toRm("#e56eee", "line")).toMatchObject({ name: "magenta", id: 12 });
    expect(mapping.toRm("#f19837", "line")).toMatchObject({ name: "orange", id: 15 });
  });

  it("keeps purple and magenta distinct when decoding scene RGB", () => {
    expect(mapping.fromRgb({ r: 162, g: 138, b: 229 }, "line")).toBe("#a28ae5");
    expect(mapping.fromRgb({ r: 229, g: 110, b: 238 }, "line")).toBe("#e56eee");
    expect(mapping.fromRgb({ r: 190, g: 234, b: 254 }, "glyph")).toBe("#2ea8e5");
  });

  it("decodes glyph palette IDs independently of stale embedded RGB", () => {
    expect(mapping.fromId(3, "glyph")).toBe("#ffd400");
    expect(mapping.fromId(4, "glyph")).toBe("#5fb236");
    expect(mapping.fromId(5, "glyph")).toBe("#ec4899");
    expect(mapping.fromId(8, "glyph")).toBe("#aaaaaa");
    expect(mapping.fromId(9, "glyph")).toBe("#ffd400");
  });
});
