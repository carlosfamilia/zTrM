import { describe, expect, it, vi } from "vitest";
import createAnnotationSyncService from "../../src/sync/annotation-sync-service.js";

function annotation(overrides = {}) {
  return {
    type: "highlight",
    pageIndex: 0,
    color: "#ffd400",
    text: "Example",
    rects: [[10, 20, 30, 40]],
    fingerprint: "base",
    ...overrides,
  };
}

describe("annotation sync three-way planner", () => {
  const service = createAnnotationSyncService();

  it("treats identical untracked annotations as independent", () => {
    const local = annotation({ zoteroKey: "Z1" });
    const remote = annotation({ rmItemId: "1:1", pageId: "page-1" });
    const plan = service.plan([], [local], [remote]);

    expect(plan.actions.map(action => action.type).sort()).toEqual([
      "export_to_rm",
      "import_to_zotero",
    ]);
    expect(plan.nextRecords).toHaveLength(0);
  });

  it("exports a new native Zotero annotation", () => {
    const local = annotation({ zoteroKey: "Z1" });
    const plan = service.plan([], [local], []);

    expect(plan.actions).toMatchObject([{
      type: "export_to_rm",
      local: { zoteroKey: "Z1" },
    }]);
  });

  it("imports a new reMarkable annotation", () => {
    const remote = annotation({ rmItemId: "1:1" });
    const plan = service.plan([], [], [remote], "prefer_remarkable");

    expect(plan.actions).toMatchObject([{
      type: "import_to_zotero",
      remote: { rmItemId: "1:1" },
    }]);
  });

  it("propagates a Zotero edit when reMarkable remains at the base", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    const local = annotation({ zoteroKey: "Z1", fingerprint: "local-edit" });
    const remote = annotation({ rmItemId: "1:1" });
    const plan = service.plan([record], [local], [remote]);

    expect(plan.actions).toMatchObject([{
      type: "export_to_rm",
      replace: { rmItemId: "1:1" },
    }]);
    expect(plan.conflicts).toHaveLength(0);
  });

  it("propagates deletions when the surviving side is unchanged", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    expect(service.plan(
      [record], [], [annotation({ rmItemId: "1:1" })]
    ).actions[0].type).toBe("delete_rm");
    expect(service.plan(
      [record], [annotation({ zoteroKey: "Z1" })], []
    ).actions[0].type).toBe("delete_zotero");
  });

  it("uses Zotero authority to delete a remote annotation classified as changed", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    const plan = service.plan(
      [record],
      [],
      [annotation({ rmItemId: "1:1", fingerprint: "remote-edit" })],
      "prefer_zotero"
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.actions).toMatchObject([{
      type: "delete_rm",
      remote: { rmItemId: "1:1" },
    }]);
  });

  it("propagates an RM deletion even when the local fingerprint changed", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    const local = annotation({ zoteroKey: "Z1", fingerprint: "local-color-mapping" });
    const plan = service.plan([record], [local], [], "prefer_zotero");

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.actions).toMatchObject([{
      type: "delete_zotero",
      local: { zoteroKey: "Z1" },
    }]);
  });

  it("does not import a one-sided RM fingerprint change under Zotero authority", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    const local = annotation({ zoteroKey: "Z1", fingerprint: "base" });
    const remote = annotation({ rmItemId: "1:1", fingerprint: "round-trip-difference" });
    const plan = service.plan([record], [local], [remote], "prefer_zotero");

    expect(plan.actions).toMatchObject([{
      type: "export_to_rm",
      local: { zoteroKey: "Z1" },
      replace: { rmItemId: "1:1" },
    }]);
    expect(plan.actions.some(action => action.type === "import_to_zotero")).toBe(false);
  });

  it("reports edit/edit and edit/delete conflicts without writing", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    const local = annotation({ zoteroKey: "Z1", fingerprint: "local-edit" });
    const remote = annotation({ rmItemId: "1:1", fingerprint: "remote-edit" });

    expect(service.plan([record], [local], [remote], null).conflicts[0].type)
      .toBe("annotation_edit_conflict");
    expect(service.plan([record], [local], [], null).conflicts[0].type)
      .toBe("annotation_edit_conflict");
  });

  it("implements explicit non-destructive merge resolution", () => {
    const record = {
      logicalAnnotationId: "zotero:Z1",
      zoteroKey: "Z1",
      rmItemId: "1:1",
      baseFingerprint: "base",
    };
    const local = annotation({ zoteroKey: "Z1", fingerprint: "local-edit" });
    const remote = annotation({ rmItemId: "1:1", fingerprint: "remote-edit" });
    const plan = service.plan(
      [record], [local], [remote], "merge_annotations"
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.actions.map(action => action.type).sort()).toEqual([
      "export_to_rm",
      "import_to_zotero",
    ]);
    expect(plan.actions.find(action => action.type === "export_to_rm").replace)
      .toBeUndefined();
  });

  it("exports any untracked local annotation without fingerprint pairing", () => {
    const imported = annotation({
      zoteroKey: "Z1",
      pluginImported: true,
      source: "remarkable",
    });
    expect(service.plan([], [imported], [], "prefer_remarkable").actions).toMatchObject([{
      type: "export_to_rm",
      local: { zoteroKey: "Z1" },
    }]);
  });

  it("does not pair an imported annotation by fingerprint when its record is missing", () => {
    const imported = annotation({
      zoteroKey: "Z1",
      pluginImported: true,
      source: "remarkable",
      fingerprint: "same-content",
    });
    const remote = annotation({
      rmItemId: "1:1",
      fingerprint: "same-content",
    });
    const plan = service.plan([], [imported], [remote], "prefer_zotero");

    expect(plan.actions.map(action => action.type).sort()).toEqual([
      "export_to_rm",
      "import_to_zotero",
    ]);
    expect(plan.nextRecords).toHaveLength(0);
  });

  it("imports a new untracked reMarkable annotation even when Zotero resolves conflicts", () => {
    const remote = annotation({ rmItemId: "1:1" });
    const plan = service.plan([], [], [remote], "prefer_zotero");

    expect(plan.actions).toMatchObject([{
      type: "import_to_zotero",
      remote: { rmItemId: "1:1" },
    }]);
  });
});

describe("annotation sync execution", () => {
  it("exports a Zotero highlight, verifies its scene identity, and commits it", async () => {
    const attachment = {
      id: 10,
      key: "ATTACH",
      libraryID: 1,
      isPDFAttachment: () => true,
    };
    const localAnnotations = [annotation({ key: "LOCAL1", fingerprint: undefined })];
    const localItem = { key: "LOCAL1", isAnnotation: () => true };
    const remoteAnnotations = [];
    globalThis.Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        getByLibraryAndKey: (_libraryID, key) =>
          key === "ATTACH" ? attachment : (key === "LOCAL1" ? localItem : null),
      },
    };
    const records = [];
    const syncStore = {
      getAnnotationRecords: vi.fn(() => records.map(record => ({ ...record }))),
      setAnnotationRecords: vi.fn((_key, next) => {
        records.splice(0, records.length, ...next.map(record => ({ ...record })));
      }),
      save: vi.fn().mockResolvedValue(undefined),
    };
    const fingerprint = {
      computeAnnotationFingerprint: vi.fn(async value =>
        JSON.stringify([value.type, value.pageIndex, value.text, value.rects])
      ),
      computeBatchFingerprint: vi.fn(async values =>
        JSON.stringify(values.map(value => value.fingerprint).sort())
      ),
    };
    const writer = {
      prepareForRm: vi.fn(async (_attachment, _normalized, values) =>
        values.map(value => ({ ...value, rmRects: [{ x: 1, y: 2, w: 3, h: 4 }] }))
      ),
      appendAnnotations: vi.fn((_bytes, values) => {
        for (const value of values) {
          value.rmWrittenItemId = "9:90";
          remoteAnnotations.push({
            ...value,
            rmItemId: "9:90",
            pageId: "page-1",
            rects: value.rects,
          });
        }
        return new Uint8Array([1, 2, 3]);
      }),
      removeSceneItems: vi.fn(bytes => bytes),
    };
    const service = createAnnotationSyncService({
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      syncStore,
      rmClient: {
        downloadDocumentPackage: vi.fn(async () => ({
          docId: "RM1",
          pdfBytes: new TextEncoder().encode("%PDF-annotation-test"),
          rmLayers: remoteAnnotations.length
            ? [{ entryId: "RM1/page-1.rm", bytes: new Uint8Array([1, 2, 3]) }]
            : [],
        })),
        updateDocumentRmLayers: vi.fn(async () => ({
          entryHash: "revision-2",
          modifiedClient: "2026-07-23T00:00:00.000Z",
        })),
      },
      rmAnnotationParser: {
        normalizeDocumentPackage: vi.fn(() => ({
          content: { pages: ["page-1"] },
          highlights: remoteAnnotations.map(value => ({ ...value })),
          inkStrokes: [],
          notes: [],
          warnings: [],
        })),
      },
      rmV6Decoder: { decodeLayerScene() {} },
      rmNativeWriter: writer,
      zoteroAnnotations: {
        enumerateAnnotations: vi.fn(() =>
          localAnnotations.map(value => ({ ...value }))
        ),
        isPluginAnnotation: vi.fn(() => false),
        normalizeRmGeometry: vi.fn(async (_attachment, value) => value),
        getPdfPageMetrics: vi.fn(async () => [{ width: 600, height: 800 }]),
      },
      annotationFingerprint: fingerprint,
    });

    const result = await service.syncDocument({
      documentKey: "DOC1",
      libraryID: 1,
      zoteroAttachmentKey: "ATTACH",
      rmDocumentId: "RM1",
      attachment,
    });

    expect(result).toMatchObject({
      type: "success",
      exported: 1,
      rmRevision: "revision-2",
      postconditionsVerified: true,
    });
    expect(records).toMatchObject([{
      zoteroKey: "LOCAL1",
      rmItemId: "9:90",
      rmPageId: "page-1",
    }]);
    expect(syncStore.save).toHaveBeenCalledOnce();
  });

  it("imports a remote highlight, verifies it, and commits its identities", async () => {
    const attachment = {
      id: 10,
      key: "ATTACH",
      libraryID: 1,
      isPDFAttachment: () => true,
    };
    const items = new Map();
    const localAnnotations = [];
    globalThis.Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        getByLibraryAndKey: (_libraryID, key) =>
          key === "ATTACH" ? attachment : items.get(key),
      },
    };
    const records = [];
    const syncStore = {
      getAnnotationRecords: vi.fn(() => records.map(record => ({ ...record }))),
      setAnnotationRecords: vi.fn((_key, next) => {
        records.splice(0, records.length, ...next.map(record => ({ ...record })));
      }),
      save: vi.fn().mockResolvedValue(undefined),
    };
    const remoteHighlight = annotation({
      rmItemId: "2:20",
      pageId: "page-1",
      text: "From reMarkable",
    });
    const zoteroAnnotations = {
      enumerateAnnotations: vi.fn(() => localAnnotations.map(value => ({ ...value }))),
      isPluginAnnotation: vi.fn(item => item.pluginImported === true),
      normalizeRmGeometry: vi.fn(async (_attachment, value) => value),
      _normalizedToAnnotationJson: vi.fn(value => ({ ...value })),
      createHighlight: vi.fn(async (_attachment, json) => {
        const key = "IMPORTED1";
        items.set(key, { key, pluginImported: true, isAnnotation: () => true });
        localAnnotations.push({
          ...json,
          key,
          libraryID: 1,
          pluginImported: true,
        });
        return { success: true, key };
      }),
    };
    const fingerprint = {
      computeAnnotationFingerprint: vi.fn(async value =>
        JSON.stringify([
          value.type,
          value.pageIndex,
          value.color,
          value.text,
          value.rects,
        ])
      ),
      computeBatchFingerprint: vi.fn(async values =>
        JSON.stringify(values.map(value => value.fingerprint).sort())
      ),
    };
    const service = createAnnotationSyncService({
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      syncStore,
      rmClient: {
        downloadDocumentPackage: vi.fn(async () => ({
          docId: "RM1",
          pdfBytes: new TextEncoder().encode("%PDF-annotation-test"),
          rmLayers: [],
        })),
      },
      rmAnnotationParser: {
        normalizeDocumentPackage: vi.fn(() => ({
          content: {},
          highlights: [remoteHighlight],
          inkStrokes: [],
          notes: [],
          warnings: [],
        })),
      },
      rmV6Decoder: { decodeLayerScene() {} },
      rmNativeWriter: {},
      zoteroAnnotations,
      annotationFingerprint: fingerprint,
    });

    const result = await service.syncDocument({
      documentKey: "DOC1",
      libraryID: 1,
      zoteroAttachmentKey: "ATTACH",
      rmDocumentId: "RM1",
      attachment,
    });

    expect(result.type).toBe("success");
    expect(result.imported).toBe(1);
    expect(records).toMatchObject([{
      zoteroKey: "IMPORTED1",
      rmItemId: "2:20",
    }]);
    expect(syncStore.save).toHaveBeenCalledOnce();
  });

  it("marks a failed mutation for recovery without committing state", async () => {
    const attachment = {
      id: 10,
      key: "ATTACH",
      libraryID: 1,
      isPDFAttachment: () => true,
    };
    globalThis.Zotero = {
      Libraries: { userLibraryID: 1 },
      Items: {
        getByLibraryAndKey: (_libraryID, key) =>
          key === "ATTACH" ? attachment : null,
      },
    };
    const syncStore = {
      getAnnotationRecords: vi.fn(() => []),
      setAnnotationRecords: vi.fn(),
      save: vi.fn(),
    };
    const remoteHighlight = annotation({ rmItemId: "2:20", pageId: "page-1" });
    const service = createAnnotationSyncService({
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      syncStore,
      rmClient: {
        downloadDocumentPackage: vi.fn(async () => ({
          docId: "RM1",
          pdfBytes: new TextEncoder().encode("%PDF-annotation-test"),
          rmLayers: [],
        })),
      },
      rmAnnotationParser: {
        normalizeDocumentPackage: vi.fn(() => ({
          content: {},
          highlights: [remoteHighlight],
          inkStrokes: [],
          notes: [],
          warnings: [],
        })),
      },
      rmV6Decoder: { decodeLayerScene() {} },
      rmNativeWriter: {},
      zoteroAnnotations: {
        enumerateAnnotations: vi.fn(() => []),
        normalizeRmGeometry: vi.fn(async (_attachment, value) => value),
        _normalizedToAnnotationJson: vi.fn(value => ({ ...value })),
        createHighlight: vi.fn(async () => null),
      },
      annotationFingerprint: {
        computeAnnotationFingerprint: vi.fn(async () => "remote"),
        computeBatchFingerprint: vi.fn(async () => "batch"),
      },
    });

    await expect(service.syncDocument({
      documentKey: "DOC1",
      zoteroAttachmentKey: "ATTACH",
      rmDocumentId: "RM1",
      attachment,
    })).rejects.toMatchObject({
      code: "ANNOTATION_SYNC_PARTIAL",
      retryable: false,
      recoveryData: {
        kind: "annotation_sync",
        documentKey: "DOC1",
        requiresPostconditionAudit: true,
      },
    });
    expect(syncStore.setAnnotationRecords).not.toHaveBeenCalled();
  });
});
