/**
 * tests/sync/sync-planner.test.js — Tests for sync planning.
 */

import { describe, it, expect } from "vitest";
import createSyncPlanner from "../../src/sync/sync-planner.js";
import createConflictDetector from "../../src/sync/conflict-detector.js";

// Helper to create a minimal Zotero snapshot
function makeZoteroSnapshot(overrides = {}) {
  return {
    libraryID: "123",
    zoteroItemKey: "abc",
    zoteroAttachmentKey: overrides.attachmentKey || "def456",
    title: overrides.title || "Test Document",
    filename: "test.pdf",
    localPath: "/path/to/test.pdf",
    pdfSha256: overrides.pdfSha256 ?? "abc123def456",
    mtime: overrides.mtime || "2024-01-01T00:00:00Z",
    collections: overrides.collections || ["COLL1"],
    annotations: overrides.annotations || [],
    annotationFingerprint: overrides.annotationFingerprint || "annhash1",
    metadataFingerprint: overrides.metadataFingerprint || "metahash1",
    isDeleted: overrides.isDeleted || false,
    mimeType: "application/pdf",
  };
}

// Helper to create a minimal reMarkable snapshot
function makeRmSnapshot(overrides = {}) {
  return {
    documentId: overrides.documentId || "rm123",
    title: overrides.title || "Test Document",
    filename: "test.pdf",
    folderId: overrides.folderId || "folder1",
    folderPath: overrides.folderPath || "/Folder/",
    mimeType: "application/pdf",
    revision: overrides.revision || "rev1",
    updatedTime: overrides.updatedTime || "2024-01-01T00:00:00Z",
    deleted: overrides.deleted || false,
    pdfHash: overrides.pdfHash || null,
    annotationFingerprint: overrides.annotationFingerprint || "rmann1",
    metadataFingerprint: overrides.metadataFingerprint || "rmmeta1",
  };
}

// Helper to create committed state
function makeCommittedState(overrides = {}) {
  return {
    zoteroItemKey: "abc",
    zoteroAttachmentKey: "def456",
    zoteroHash: overrides.zoteroHash || "abc123def456",
    rmDocumentId: overrides.rmDocumentId || "rm123",
    rmRevision: overrides.rmRevision || null,
    remoteRevision: overrides.remoteRevision || null,
    lastRmExportHash: overrides.lastRmExportHash || "abc123def456",
    rmPdfHash: overrides.rmPdfHash || null,
    lastSyncAt: overrides.lastSyncAt || "2024-01-01T00:00:00Z",
    annotationFingerprint: overrides.annotationFingerprint || "annhash1",
    lastRmLayerSignature: overrides.lastRmLayerSignature || "rmann1",
    collectionFolderPath: overrides.collectionFolderPath || "/Folder/",
    syncState: overrides.syncState || "synced",
  };
}

function makeLogger() {
  return { warn: () => {}, info: () => {}, error: () => {} };
}

describe("planSync - unchanged documents", () => {
  it("returns no operations when everything is in sync", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "samehash" });
    const committed = makeCommittedState({ zoteroHash: "samehash", lastRmExportHash: "samehash" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations).toEqual([]);
    expect(result.unchanged).toContain("123:abc:def456");
  });
});

describe("planSync - initial upload", () => {
  it("plans initial upload for new local document", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({
      pdfSha256: "newhash",
      attachmentKey: "newkey",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: {},
    });

    expect(result.operations.length).toBeGreaterThan(0);
    const op = result.operations[0];
    expect(op.type).toBe("initialUpload");
    expect(op.key).toContain("newkey");
  });

  it("reuploads a locally retained document after remote deletion", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({ pdfSha256: "local-hash" });
    const committed = makeCommittedState({
      rmDocumentId: "deleted-rm-doc",
      zoteroHash: "local-hash",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [{ documentId: "deleted-rm-doc", deleted: true }],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations).toHaveLength(1);
    expect(result.operations[0].type).toBe("initialUpload");
    expect(result.conflicts).toHaveLength(0);
  });

  it("reuploads after remote deletion even when an old conflict is still pending", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({ pdfSha256: "local-hash" });
    const committed = makeCommittedState({
      rmDocumentId: "deleted-rm-doc",
      zoteroHash: "local-hash",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [{ documentId: "deleted-rm-doc", deleted: true }],
      committedState: { "123:abc:def456": committed },
      unresolvedConflicts: {
        "123:abc:def456": { type: "annotations", status: "pending", conflictId: "old" },
      },
    });

    expect(result.operations).toEqual([
      expect.objectContaining({ type: "initialUpload" }),
    ]);
    expect(result.conflicts).toHaveLength(0);
  });
});

describe("planSync - update PDF (push)", () => {
  it("plans push when only zotero side changed", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "newlocalhash" });
    const committed = makeCommittedState({ zoteroHash: "oldhash", lastRmExportHash: "oldhash" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: { "123:abc:def456": committed },
    });

    const pushOps = result.operations.filter(op => op.type === "updatePdf");
    expect(pushOps.length).toBeGreaterThan(0);
  });
});

describe("planSync - pull PDF", () => {
  it("plans pull when only rm side changed", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "committedhash" });
    const committed = makeCommittedState({
      zoteroHash: "committedhash",
      lastRmExportHash: "committedhash",
      lastSyncAt: "2023-01-01T00:00:00Z",
    });

    const rmSnap = makeRmSnapshot({ updatedTime: "2024-06-01T00:00:00Z" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
    });

    const pullOps = result.operations.filter(op => op.type === "pullPdf");
    expect(pullOps.length).toBeGreaterThan(0);
  });
});

describe("planSync - conflict detection", () => {
  it("detects pdf concurrent change conflict", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    // Zotero has new PDF hash, committed state shows old hashes on both sides
    const zSnap = makeZoteroSnapshot({ pdfSha256: "newlocalhash" });
    const committed = makeCommittedState({
      zoteroHash: "oldhash",
      lastRmExportHash: "oldhash",
      lastSyncAt: "2023-01-01T00:00:00Z",
    });

    // RM has been updated since last sync
    const rmSnap = makeRmSnapshot({ updatedTime: "2024-06-01T00:00:00Z" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.conflicts.length).toBeGreaterThan(0);
  });

  it("defers to existing unresolved conflict", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot();
    const committed = makeCommittedState();

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: { "123:abc:def456": committed },
      unresolvedConflicts: {
        "123:abc:def456": { type: "pdf", status: "unresolved", conflictId: "c1" },
      },
    });

    expect(result.conflicts.length).toBeGreaterThan(0);
  });
});

describe("planSync - ambiguous PDF selection", () => {
  it("requests user action when multiple PDFs found", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({
      pdfSha256: "hash1",
      attachmentKey: "key1",
    });
    // Add multiple PDF attachments to trigger ambiguity
    zSnap.attachments = [
      { mimeType: "application/pdf", key: "pdf1" },
      { mimeType: "application/pdf", key: "pdf2" },
    ];

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: {},
    });

    // Should have user actions for ambiguous selection
    expect(result.userActions.length).toBeGreaterThan(0);
  });
});

describe("planSync - operation ordering", () => {
  it("orders operations: initialUpload before updatePdf before pullPdf", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap1 = makeZoteroSnapshot({
      pdfSha256: "newhash1",
      attachmentKey: "newkey1",
    });
    const zSnap2 = makeZoteroSnapshot({
      pdfSha256: "newhash2",
      attachmentKey: "key2",
    });

    const committed = makeCommittedState({
      zoteroHash: "oldhash",
      lastRmExportHash: "oldhash",
      lastSyncAt: "2023-01-01T00:00:00Z",
    });

    const rmSnap = makeRmSnapshot({ updatedTime: "2024-06-01T00:00:00Z" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap1, zSnap2],
      rmSnapshots: [rmSnap],
      committedState: {
        "123:abc:newkey1": {},
        "123:abc:key2": committed,
      },
    });

    if (result.operations.length >= 2) {
      const firstOrder = { initialUpload: 0, updatePdf: 1, pullPdf: 2 };
      const secondOrder = { initialUpload: 0, updatePdf: 1, pullPdf: 2 };

      expect(firstOrder[result.operations[0].type]).toBeLessThanOrEqual(
        secondOrder[result.operations[1].type]
      );
    }
  });
});

describe("planPush", () => {
  it("plans only push operations", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "newhash" });
    const committed = makeCommittedState({ zoteroHash: "oldhash" });

    const result = planner.planPush({
      zoteroSnapshots: [zSnap],
      committedState: { "123:abc:def456": committed },
    });

    for (const op of result.operations) {
      expect(["initialUpload", "updatePdf", "updateMetadata"].includes(op.type)).toBe(true);
    }
  });
});

describe("planPull", () => {
  it("plans only pull operations", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "committedhash" });
    const committed = makeCommittedState({
      zoteroHash: "committedhash",
      lastRmExportHash: "committedhash",
      lastSyncAt: "2023-01-01T00:00:00Z",
    });

    const rmSnap = makeRmSnapshot({ updatedTime: "2024-06-01T00:00:00Z" });

    const result = planner.planPull({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
    });

    for (const op of result.operations) {
      expect(["pullPdf", "updateAnnotations"].includes(op.type)).toBe(true);
    }
  });
});

describe("independent PDF and annotation channels", () => {
  it("does not pull an unchanged PDF when only reMarkable layers changed", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({
      pdfSha256: "same-pdf",
      annotationFingerprint: "same-local-annotations",
    });
    const rmSnap = makeRmSnapshot({
      revision: "new-document-revision",
      pdfHash: "same-pdf",
      annotationFingerprint: "changed-rm-annotations",
    });
    const committed = makeCommittedState({
      zoteroHash: "same-pdf",
      rmPdfHash: "same-pdf",
      remoteRevision: "old-document-revision",
      annotationFingerprint: "same-local-annotations",
      lastRmLayerSignature: "old-rm-annotations",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations).toHaveLength(1);
    expect(result.operations[0].type).toBe("updateAnnotations");
    expect(result.operations[0].doc.annotationDirection)
      .toBe("remarkable_to_zotero");
  });

  it("propagates configured Zotero authority to annotation conflicts", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({
      pdfSha256: "same-pdf",
      annotationFingerprint: "new-zotero-annotations",
    });
    const rmSnap = makeRmSnapshot({
      pdfHash: "same-pdf",
      annotationFingerprint: "new-rm-annotations",
    });
    const committed = makeCommittedState({
      zoteroHash: "same-pdf",
      rmPdfHash: "same-pdf",
      annotationFingerprint: "old-annotations",
      lastRmLayerSignature: "old-rm-annotations",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
      config: { annotationResolution: "prefer_zotero" },
    });

    expect(result.conflicts).toHaveLength(0);
    expect(result.operations[0]).toMatchObject({
      type: "updateAnnotations",
      doc: {
        annotationResolution: "prefer_zotero",
        annotationDirection: "zotero_to_remarkable",
      },
    });
  });
});

describe("getSyncSummary", () => {
  it("returns correct counts for synced documents", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const committed = {
      "doc1": makeCommittedState({ zoteroHash: "same", lastRmExportHash: "same" }),
      "doc2": makeCommittedState({ zoteroHash: "same", lastRmExportHash: "same" }),
      "doc3": makeCommittedState({ zoteroHash: "new", lastRmExportHash: "old" }),
      "doc4": { conflictState: "conflict", rmDocumentId: "rm1" },
    };

    const summary = planner.getSyncSummary({ committedState: committed });

    expect(summary.total).toBe(4);
    expect(summary.active).toBe(4);
  });

  it("returns zero counts for empty state", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const summary = planner.getSyncSummary({ committedState: {} });

    expect(summary.total).toBe(0);
    expect(summary.active).toBe(0);
    expect(summary.synced).toBe(0);
  });
});

describe("init", () => {
  it("updates logger and conflictDetector when reinitialized", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const newLogger = { warn: () => {}, info: () => {} };
    const newDetector = createConflictDetector(makeLogger());

    planner.init({ logger: newLogger, conflictDetector: newDetector });
  });
});

describe("deterministic planning", () => {
  it("produces same output for identical inputs", () => {
    const detector = createConflictDetector(makeLogger());
    const planner1 = createSyncPlanner(makeLogger(), detector);
    const planner2 = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "testhash" });
    const committed = makeCommittedState({ zoteroHash: "oldhash" });

    const result1 = planner1.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: { "123:abc:def456": committed },
    });

    const result2 = planner2.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: { "123:abc:def456": committed },
    });

    expect(result1.operations.length).toBe(result2.operations.length);
    expect(result1.conflicts.length).toBe(result2.conflicts.length);
  });
});

describe("operation preconditions and postconditions", () => {
  it("includes preconditions in initialUpload operation", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({
      pdfSha256: "newhash",
      attachmentKey: "newkey",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: {},
    });

    const op = result.operations.find(o => o.type === "initialUpload");
    expect(op).toBeDefined();
    expect(op.preconditions).toBeDefined();
    expect(op.postconditions).toBeDefined();
  });

  it("includes preconditions in updatePdf operation", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const zSnap = makeZoteroSnapshot({ pdfSha256: "newhash" });
    const committed = makeCommittedState({ zoteroHash: "oldhash" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [],
      committedState: { "123:abc:def456": committed },
    });

    const op = result.operations.find(o => o.type === "updatePdf");
    expect(op).toBeDefined();
    expect(op.preconditions).toBeDefined();
    expect(op.postconditions).toBeDefined();
  });
});

describe("rm-only documents", () => {
  it("does not delete a remote document when the local hash is merely unavailable", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({ pdfSha256: "" });
    const committed = makeCommittedState();

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [makeRmSnapshot()],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations.some(op => op.type === "deleteRemote")).toBe(false);
    expect(result.userActions).toEqual([
      expect.objectContaining({ type: "local_attachment_unavailable" }),
    ]);
  });

  it("deletes remotely only after collection reconciliation confirms removal", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({ pdfSha256: "" });
    const committed = makeCommittedState({ syncState: "pending_delete" });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [makeRmSnapshot()],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations.some(op => op.type === "deleteRemote")).toBe(true);
  });

  it("never plans deletion for an unmanaged remote document", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);

    const rmSnap = makeRmSnapshot({ documentId: "rm_only_1" });

    const result = planner.planSync({
      zoteroSnapshots: [],
      rmSnapshots: [rmSnap],
      committedState: {},
    });

    expect(result.operations.some(op => op.type === "deleteRemote")).toBe(false);
    expect(result.userActions).toEqual([
      expect.objectContaining({
        type: "remote_document_unmanaged",
        rmDocumentId: "rm_only_1",
      }),
    ]);
  });
});

describe("remote revision tracking", () => {
  it("does not report a remote change when the revision is unchanged", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({ pdfSha256: "samehash" });
    const rmSnap = makeRmSnapshot({
      revision: "revision-1",
      updatedTime: "2025-01-01T00:00:00Z",
    });
    const committed = makeCommittedState({
      zoteroHash: "samehash",
      remoteRevision: "revision-1",
      lastSyncAt: "2024-01-01T00:00:00Z",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it("plans a pull when the managed remote revision changes", () => {
    const detector = createConflictDetector(makeLogger());
    const planner = createSyncPlanner(makeLogger(), detector);
    const zSnap = makeZoteroSnapshot({ pdfSha256: "samehash" });
    const rmSnap = makeRmSnapshot({ revision: "revision-2" });
    const committed = makeCommittedState({
      zoteroHash: "samehash",
      remoteRevision: "revision-1",
    });

    const result = planner.planSync({
      zoteroSnapshots: [zSnap],
      rmSnapshots: [rmSnap],
      committedState: { "123:abc:def456": committed },
    });

    expect(result.operations).toEqual([
      expect.objectContaining({ type: "pullPdf" }),
    ]);
  });
});
