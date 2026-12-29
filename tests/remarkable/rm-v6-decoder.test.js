import { describe, expect, it } from "vitest";
import "../../src/core/color-mapping.js";
import { createRmNativeWriter } from "../../src/remarkable/rm-native-writer.js";
import { createRmV6Decoder } from "../../src/remarkable/rm-v6-decoder.js";
import createRmGeometry from "../../src/remarkable/rm-geometry.js";
import createZoteroAnnotations from "../../src/zotero/zotero-annotations.js";

describe("reMarkable v6 decoder", () => {
  const rawWriter = createRmNativeWriter({ debug() {}, warn() {} });
  const writer = {
    ...rawWriter,
    appendAnnotations(existingBytes, annotations, options = {}) {
      return rawWriter.appendAnnotations(existingBytes, annotations, {
        ...options,
        sceneInfo: options.sceneInfo || { paperSize: [1620, 2160] },
      });
    },
  };
  const decoder = createRmV6Decoder();

  it("decodes paper_size after optional SceneInfo fields", () => {
    const header = new TextEncoder().encode(
      "reMarkable .lines file, version=6          "
    );
    const body = Uint8Array.from([
      0x1c, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x2f, 0x00, 0x00,
      0x2c, 0x05, 0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x21, 0x01,
      0x3c, 0x05, 0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x21, 0x01,
      0x5c, 0x08, 0x00, 0x00, 0x00, 0x54, 0x06, 0x00, 0x00, 0x70,
      0x08, 0x00, 0x00,
    ]);
    const block = new Uint8Array(8 + body.length);
    new DataView(block.buffer).setUint32(0, body.length, true);
    block[5] = 0;
    block[6] = 1;
    block[7] = 0x0d;
    block.set(body, 8);
    const bytes = new Uint8Array(header.length + block.length);
    bytes.set(header);
    bytes.set(block, header.length);

    expect(decoder.decodeLayerScene({ bytes }).sceneInfo).toEqual({
      paperSize: [1620, 2160],
    });
  });

  it("round-trips highlight geometry, text, color, and scene identity", () => {
    const bytes = writer.appendAnnotations(null, [{
      type: "highlight",
      text: "A highlighted passage",
      color: "#ffd400",
      rmRects: [{ x: 10, y: 20, w: 30, h: 8 }],
    }]);
    const result = decoder.decodeLayerScene({
      bytes,
      pageIndex: 2,
      pageId: "page-3",
    });

    expect(result.highlights).toHaveLength(1);
    expect(result.highlights[0]).toMatchObject({
      pageIndex: 2,
      pageId: "page-3",
      text: "A highlighted passage",
      rects: [[10, 20, 40, 28]],
      color: "#ffd400",
    });
    expect(result.highlights[0].rmItemId).toMatch(/^\d+:\d+$/);
  });

  it("round-trips ink points, width, color, and scene identity", () => {
    const bytes = writer.appendAnnotations(null, [{
      type: "ink",
      color: "#000000",
      rmWidth: 2,
      rmPoints: [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }],
    }]);
    const result = decoder.decodeLayerScene({
      bytes,
      pageIndex: 0,
      pageId: "page-1",
    });

    expect(result.inkStrokes).toHaveLength(1);
    expect(result.inkStrokes[0].paths[0]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.inkStrokes[0].rmItemId).toMatch(/^\d+:\d+$/);
  });

  it("uses the pen palette for blue and white", () => {
    const bytes = writer.appendAnnotations(null, [
      {
        type: "ink",
        color: "#3b82f6",
        rmWidth: 2,
        rmPoints: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
      },
      {
        type: "ink",
        color: "#ffffff",
        rmWidth: 2,
        rmPoints: [{ x: 5, y: 6 }, { x: 7, y: 8 }],
      },
    ]);
    const result = decoder.decodeLayerScene({
      bytes,
      pageIndex: 0,
      pageId: "page-1",
    });

    expect(result.inkStrokes.map(stroke => stroke.color)).toEqual([
      "#2ea8e5",
      "#ffffff",
    ]);
  });

  it("round-trips a green Zotero ink color to the RM green pen", () => {
    const bytes = writer.appendAnnotations(null, [{
      type: "ink",
      color: "#5fb236",
      rmWidth: 2,
      rmPoints: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
    }]);
    const result = decoder.decodeLayerScene({
      bytes,
      pageIndex: 0,
      pageId: "page-1",
    });

    expect(result.inkStrokes[0].color).toBe("#5fb236");
  });

  it("isolates unknown or truncated blocks", () => {
    const bytes = new TextEncoder().encode(
      "reMarkable .lines file, version=6          "
    );
    expect(decoder.decodeLayerScene({
      bytes,
      pageIndex: 0,
      pageId: "page-1",
    })).toEqual({ highlights: [], notes: [], inkStrokes: [] });
  });

  it("round-trips PDF geometry with the symmetric highlight Y flip", async () => {
    const attachment = {
      id: 7,
      key: "ATTACH",
      libraryID: 1,
      isPDFAttachment: () => true,
    };
    globalThis.Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        getByLibraryAndKey: () => attachment,
      },
      PDFWorker: {
        getRecognizerData: async () => ({ pages: [[600, 800]] }),
      },
    };
    const geometry = createRmGeometry();
    const calibratedWriter = createRmNativeWriter({ debug() {}, warn() {} }, { geometry });
    const adapter = createZoteroAnnotations({
      debug() {}, warn() {}, error() {}, info() {},
    }, { geometry });
    const normalized = {
      content: {
        sceneInfo: { paperSize: [600, 800] },
        customZoomPageHeight: 600,
        customZoomCenterX: 300,
      },
    };
    const source = {
      type: "highlight",
      pageIndex: 0,
      text: "Geometry",
      color: "#ffd400",
      rects: [[60, 80, 180, 120]],
    };
    const prepared = await calibratedWriter.prepareForRm(
      attachment, normalized, [source], [{ width: 600, height: 800 }]
    );
    const bytes = calibratedWriter.appendAnnotations(null, prepared, {
      sceneInfo: normalized.content.sceneInfo,
    });
    const decoded = decoder.decodeLayerScene({
      bytes,
      pageIndex: 0,
      pageId: "page-1",
    });
    const converted = await adapter.normalizeRmGeometry(attachment, {
      ...normalized,
      highlights: decoded.highlights,
      inkStrokes: [],
      notes: [],
    });

    expect(converted.highlights[0].rects[0]).toEqual(
      expect.arrayContaining(source.rects[0].map(value => expect.closeTo(value, 5)))
    );
  });

  it("imports reMarkable ink paths with the vertical Y flip", async () => {
    const attachment = {
      id: 8,
      key: "ATTACH-INK",
      libraryID: 1,
      isPDFAttachment: () => true,
    };
    globalThis.Zotero.PDFWorker.getRecognizerData = async () => ({ pages: [[600, 800]] });
    const geometry = createRmGeometry();
    const adapter = createZoteroAnnotations(
      { debug() {}, warn() {}, error() {}, info() {} },
      { geometry }
    );
    const content = {
      sceneInfo: { paperSize: [600, 800] },
      customZoomPageHeight: 600,
      customZoomCenterX: 300,
    };
    const pdf = { width: 600, height: 800 };
    const first = geometry.pdfToRm(content, pdf, 100, 100, { flipY: true });
    const second = geometry.pdfToRm(content, pdf, 120, 140, { flipY: true });
    const converted = await adapter.normalizeRmGeometry(attachment, {
      content,
      highlights: [],
      inkStrokes: [{ pageIndex: 0, paths: [[first.x, first.y, second.x, second.y]], width: 2 }],
      notes: [],
    });

    expect(converted.inkStrokes[0].paths[0]).toEqual([
      expect.closeTo(100, 5), expect.closeTo(100, 5),
      expect.closeTo(120, 5), expect.closeTo(140, 5),
    ]);
  });
});
