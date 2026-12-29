import { beforeEach, describe, expect, it, vi } from "vitest";
import createZoteroAnnotations from "../../src/zotero/zotero-annotations.js";
import createRmGeometry from "../../src/remarkable/rm-geometry.js";

function annotationItem(key, json, comment = "") {
  return {
    key,
    libraryID: 1,
    annotationComment: comment,
    annotationType: json.annotationType,
    dateCreated: new Date("2026-01-01T00:00:00.000Z"),
    dateModified: new Date("2026-01-02T00:00:00.000Z"),
    isAnnotation: () => true,
    getAnnotationJSON: () => json,
    eraseTx: vi.fn().mockResolvedValue(undefined),
  };
}

describe("Zotero annotation adapter", () => {
  let attachment;
  let byKey;
  let byId;
  let logger;
  let adapter;

  beforeEach(() => {
    byKey = new Map();
    byId = new Map();
    attachment = {
      id: 7,
      key: "ATTACH",
      libraryID: 1,
      isPDFAttachment: () => true,
      getAnnotations: vi.fn(() => []),
    };
    byKey.set("ATTACH", attachment);
    byId.set(7, attachment);
    logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    globalThis.Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        get: id => byId.get(id),
        getByLibraryAndKey: (_libraryID, key) => byKey.get(key),
      },
      PDFWorker: {
        getRecognizerData: vi.fn(async () => ({ pages: [[600, 800], { width: 300, height: 400 }] })),
      },
      Annotations: {
        saveFromJSON: vi.fn().mockResolvedValue(undefined),
      },
      DataObjectUtilities: {
        generateKey: vi.fn(() => "GENERATED"),
      },
    };
    adapter = createZoteroAnnotations(logger, { geometry: createRmGeometry() });
  });

  it("enumerates numeric Zotero item references and normalizes supported types", () => {
    const highlight = annotationItem("H1", {
      annotationType: "highlight",
      color: "#ffd400",
      text: "passage",
      position: { pageIndex: 0, rects: [[40, 20, 10, 30], ["bad"]] },
    });
    const ink = annotationItem("I1", {
      annotationType: "ink",
      position: { pageIndex: 1, width: 2, paths: [[1, 2, 3, 4], [1, 2, 3]] },
    });
    const note = annotationItem("N1", {
      annotationType: "note",
      comment: "note",
      position: { pageIndex: 0, rects: [[12, 13, 34, 35]] },
    });
    byId.set(101, highlight);
    attachment.getAnnotations.mockReturnValue([101, ink, note]);

    expect(adapter.enumerateAnnotations(attachment)).toMatchObject([
      { key: "H1", type: "highlight", text: "passage", rects: [[10, 20, 40, 30]] },
      { key: "I1", type: "ink", width: 2, paths: [[1, 2, 3, 4]] },
    ]);
  });

  it("reads annotations from Zotero annotation fields when JSON helper is unavailable", () => {
    const highlight = {
      key: "REAL-API",
      libraryID: 1,
      annotationType: "highlight",
      annotationColor: "#808080",
      annotationText: "grey passage",
      annotationComment: "",
      annotationPosition: JSON.stringify({
        pageIndex: 2,
        rects: [[10, 20, 40, 30]],
      }),
      isAnnotation: () => true,
    };
    attachment.getAnnotations.mockReturnValue([highlight]);

    expect(adapter.enumerateAnnotations(attachment)).toMatchObject([{
      key: "REAL-API",
      type: "highlight",
      color: "#808080",
      text: "grey passage",
      pageIndex: 2,
      rects: [[10, 20, 40, 30]],
    }]);
  });

  it("accepts Zotero date fields returned as strings", () => {
    const annotation = annotationItem("STRING-DATE", {
      annotationType: "highlight",
      position: { pageIndex: 0, rects: [[1, 2, 10, 12]] },
    });
    annotation.dateCreated = "2026-08-08 10:00:00";
    annotation.dateModified = "2026-08-08 10:01:00";
    attachment.getAnnotations.mockReturnValue([annotation]);

    expect(adapter.enumerateAnnotations(attachment)[0]).toMatchObject({
      createdAt: expect.stringMatching(/^2026-08-08T/),
      modifiedAt: expect.stringMatching(/^2026-08-08T/),
    });
  });

  it("does not enumerate anchored notes while note support is disabled", () => {
    const textAnnotation = annotationItem("TEXT-ANNOTATION", {
      annotationType: "text",
      text: "text annotation",
      position: { pageIndex: 1, rects: [[12, 13, 34, 35]] },
    });
    attachment.getAnnotations.mockReturnValue([textAnnotation]);

    expect(adapter.enumerateAnnotations(attachment)).toEqual([]);
  });

  it("validates page indexes and coordinate ranges", async () => {
    await expect(adapter.validatePageIndex(1, attachment)).resolves.toEqual({ valid: true });
    await expect(adapter.validatePageIndex(2, attachment)).resolves.toMatchObject({
      valid: false,
      error: expect.stringContaining("out of range"),
    });
    await expect(adapter.validatePageIndex(0, "MISSING")).resolves.toEqual({
      valid: false,
      error: "Attachment not found",
    });

    expect(adapter.validateCoordinateRanges([[1, 2, 3, 4]])).toBe(true);
    expect(adapter.validateCoordinateRanges([[3, 2, 1, 4]])).toBe(false);
    expect(adapter.validateCoordinateRanges([[1, 2, 1.1, 4]])).toBe(false);
    expect(adapter.validateCoordinateRanges("invalid")).toBe(false);
  });

  it("creates tagged highlight, ink, and note annotations", async () => {
    const highlight = adapter._normalizedToAnnotationJson({
      type: "highlight",
      pageIndex: 0,
      rects: [[1, 2, 3, 4]],
      comment: "source",
    }, 0);
    const ink = adapter._normalizedToAnnotationJson({
      type: "ink",
      pageIndex: 1,
      paths: [[1, 2, 3, 4]],
      width: 2,
    }, 1);
    const note = adapter._normalizedToAnnotationJson({
      type: "note",
      pageIndex: 0,
      anchorX: 20,
      anchorY: 30,
      comment: "memo",
    }, 2);

    await expect(adapter.createHighlight(attachment, highlight)).resolves.toMatchObject({
      key: "GENERATED",
      type: "highlight",
      success: true,
    });
    await expect(adapter.createInk(attachment, ink)).resolves.toMatchObject({
      type: "ink",
      success: true,
    });
    await expect(adapter.createNote(attachment, note)).resolves.toMatchObject({
      type: "note",
      success: true,
    });
    expect(Zotero.Annotations.saveFromJSON).toHaveBeenCalledTimes(3);
    expect(highlight.comment).toMatch(/^\[zTrM-RM\]/);
  });

  it("can create an imported annotation without a bookkeeping tag", () => {
    const json = adapter._normalizedToAnnotationJson({
      type: "highlight",
      pageIndex: 0,
      rects: [[1, 2, 3, 4]],
      comment: "remote note",
    }, 0, { markImported: false });

    expect(json.comment).toBe("remote note");
    expect(json.comment).not.toMatch(/^\[zTrM-RM\]/);
  });

  it("identifies plugin annotations and detects canonical duplicates", () => {
    const imported = annotationItem("A1", {
      annotationType: "highlight",
      position: { pageIndex: 0, rects: [[1, 2, 3, 4]] },
    }, "[zTrM-RM] source");
    const native = annotationItem("A2", {
      annotationType: "highlight",
      position: { pageIndex: 0, rects: [[5, 6, 7, 8]] },
    }, "native");
    byKey.set("A1", imported);
    byKey.set("A2", native);
    attachment.getAnnotations.mockReturnValue([imported, native]);

    expect(adapter.isPluginAnnotation(imported)).toBe(true);
    expect(adapter.isPluginAnnotation("A2")).toBe(false);
    expect(adapter.getPluginAnnotations(attachment)).toEqual([{
      key: "A1",
      libraryID: 1,
      type: "highlight",
      comment: "[zTrM-RM] source",
    }]);
    const value = {
      type: "highlight",
      pageIndex: 0,
      color: "#ffd400",
      text: "same",
      rects: [[1, 2, 3, 4]],
    };
    expect(adapter.isDuplicate([value], { ...value })).toBe(true);
    expect(adapter.isDuplicate([value], { ...value, text: "different" })).toBe(false);
  });

  it("loads page metrics and converts all reMarkable geometry types", async () => {
    await expect(adapter.getPdfPageMetrics(attachment)).resolves.toEqual([
      { width: 600, height: 800, rotation: 0, landscape: false },
      { width: 300, height: 400, rotation: 0, landscape: false },
    ]);
    const result = await adapter.normalizeRmGeometry(attachment, {
      content: {
        sceneInfo: { paperSize: [600, 800] },
        customZoomPageHeight: 600,
        customZoomCenterX: 300,
      },
      highlights: [{
        pageIndex: 0,
        text: "same",
        rects: [[0, 0, 600, 600], [10, 10, 10.2, 10.2]],
      }],
      inkStrokes: [{
        pageIndex: 0,
        width: 2,
        paths: [[0, 0, 300, 300], [1, 2]],
      }],
      notes: [
        { pageIndex: 0, text: "same", anchorX: 300, anchorY: 300 },
        { pageIndex: 0, text: "unique", anchorX: 300, anchorY: 300 },
        { pageIndex: 0, text: "floating" },
      ],
    });

    expect(result.highlights[0].rects).toHaveLength(1);
    expect(result.inkStrokes[0].paths).toHaveLength(1);
    expect(result.inkStrokes[0].width).toBeGreaterThanOrEqual(0.5);
    expect(result.notes.map(note => note.text)).toEqual(["unique", "floating"]);
    expect(result.notes[0]).toMatchObject({ anchorX: 600, anchorY: 300 });
  });

  it("detects rotated landscape pages from PDFWorker rotation", async () => {
    Zotero.PDFWorker.getRecognizerData.mockResolvedValueOnce({
      pages: [{ width: 600, height: 800, rotation: 90 }],
    });
    await expect(adapter.getPdfPageMetrics(attachment)).resolves.toEqual([
      { width: 600, height: 800, rotation: 90, landscape: true },
    ]);
  });
});
