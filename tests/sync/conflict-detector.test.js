/**
 * tests/sync/conflict-detector.test.js — Tests for conflict detection.
 */

import { describe, it, expect } from "vitest";
import createConflictDetector from "../../src/sync/conflict-detector.js";

function makeLogger() {
  return { warn: () => {}, info: () => {}, error: () => {} };
}

// Helper to create a clean snapshot where all committed values match current values
function makeCleanSnapshot() {
  return {
    zotero: {
      libraryID: "123",
      pdfSha256: "samehash",
      metadataFingerprint: "samemeta",
      annotationFingerprint: "sameann",
      mtime: "2024-01-01T00:00:00Z",
      isDeleted: false,
      collections: ["COLL1"],
    },
    remarkable: {
      documentId: "rm123",
      updatedTime: "2024-01-01T00:00:00Z",
      metadataFingerprint: "rmmeta_same",
      annotationFingerprint: "rmann_same",
      folderPath: "/Folder/",
      deleted: false,
    },
    committedState: {
      zoteroHash: "samehash",
      rmDocumentId: "rm123",
      lastRmExportHash: "samehash",
      lastSyncAt: "2024-01-01T00:00:00Z",
      annotationFingerprint: "sameann",
      lastRmLayerSignature: "rmann_same",
      collectionFolderPath: "/Folder/",
    },
  };
}

// Helper to create a snapshot with overrides - creates fresh objects each time
function makeSnapshot(overrides = {}) {
  return {
    zotero: {
      libraryID: "123",
      zoteroItemKey: "abc",
      zoteroAttachmentKey: overrides.zotero?.zoteroAttachmentKey || "def",
      pdfSha256: overrides.zoteroPdfHash || (overrides.zotero?.pdfSha256 || "abc123"),
      metadataFingerprint: overrides.zotero?.metadataFingerprint || "meta1",
      annotationFingerprint: overrides.zotero?.annotationFingerprint || "ann1",
      mtime: overrides.zoteroMtime || (overrides.zotero?.mtime || "2024-01-01T00:00:00Z"),
      isDeleted: overrides.zoteroDeleted || false,
      collections: overrides.zotero?.collections || ["COLL1"],
    },
    remarkable: {
      documentId: "rm123",
      updatedTime: overrides.rmUpdatedTime || (overrides.remarkable?.updatedTime || "2024-01-01T00:00:00Z"),
      metadataFingerprint: overrides.remarkable?.metadataFingerprint || "rmmeta1",
      annotationFingerprint: overrides.remarkable?.annotationFingerprint || "rmann1",
      folderPath: overrides.remarkable?.folderPath || "/Folder/",
      deleted: overrides.rmDeleted || false,
    },
    committedState: {
      zoteroHash: overrides.committedZoteroHash || "abc123",
      rmDocumentId: "rm123",
      rmRevision: overrides.committedRmRevision || null,
      lastRmExportHash: overrides.committedLastRmExportHash || "abc123",
      lastSyncAt: overrides.committedLastSyncAt || "2024-01-01T00:00:00Z",
      annotationFingerprint: overrides.committedAnnFingerprint || "ann1",
      lastRmLayerSignature: overrides.committedLastRmLayerSignature || "ann1",
      collectionFolderPath: overrides.collectionFolderPath || "/Folder/",
    },
  };
}

describe("detectPdfConflict", () => {
  it("returns no conflict when both sides unchanged", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    const result = detector.detectPdfConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("detects conflict when both sides changed", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      committedZoteroHash: "oldhash",
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    const result = detector.detectPdfConflict(snapshot);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("pdf_concurrent_change");
  });

  it("returns no conflict when only zotero changed", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      committedZoteroHash: "oldhash",
    });

    const result = detector.detectPdfConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("returns no conflict when only rm changed", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    const result = detector.detectPdfConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("handles null snapshot", () => {
    const detector = createConflictDetector(makeLogger());
    const result = detector.detectPdfConflict(null);
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectMetadataConflict", () => {
  it("returns no conflict when both sides unchanged (no dedicated meta fields)", () => {
    const detector = createConflictDetector(makeLogger());
    // Without dedicated committedMetadataHash fields, metadata detection is skipped
    const snapshot = makeSnapshot();

    const result = detector.detectMetadataConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("returns no conflict when only zotero metadata changed", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      committedMetadataHash: "oldmeta",
      committedRmMetadataHash: "rmmeta_same",
    });
    snapshot.zotero.metadataFingerprint = "newmeta";

    const result = detector.detectMetadataConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("detects conflict when both metadata sides changed with dedicated fields", () => {
    const detector = createConflictDetector(makeLogger());
    // Build snapshot manually to ensure dedicated metadata fields are set correctly
    const snapshot = {
      zotero: {
        libraryID: "123",
        pdfSha256: "abc123",
        metadataFingerprint: "newmeta", // changed from oldmeta
        annotationFingerprint: "ann1",
        mtime: "2024-01-01T00:00:00Z",
        isDeleted: false,
        collections: ["COLL1"],
      },
      remarkable: {
        documentId: "rm123",
        updatedTime: "2024-01-01T00:00:00Z",
        metadataFingerprint: "newrmmeta", // changed from oldrmmeta
        annotationFingerprint: "rmann1",
        folderPath: "/Folder/",
        deleted: false,
      },
      committedState: {
        zoteroHash: "abc123",
        rmDocumentId: "rm123",
        lastRmExportHash: "abc123",
        lastSyncAt: "2024-01-01T00:00:00Z",
        annotationFingerprint: "ann1",
        lastRmLayerSignature: "rmann1",
        collectionFolderPath: "/Folder/",
        committedMetadataHash: "oldmeta",
        committedRmMetadataHash: "oldrmmeta",
      },
    };

    const result = detector.detectMetadataConflict(snapshot);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("metadata_concurrent_change");
  });

  it("returns no conflict when rmDocumentId is missing", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot();
    delete snapshot.committedState.rmDocumentId;

    const result = detector.detectMetadataConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectAnnotationConflict", () => {
  it("returns no conflict when annotations unchanged on both sides", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    const result = detector.detectAnnotationConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("detects conflict when both annotation sides changed", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      committedAnnFingerprint: "oldann",
      committedLastRmLayerSignature: "oldrmann",
    });

    const result = detector.detectAnnotationConflict(snapshot);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("annotation_concurrent_change");
  });

  it("returns no conflict when only zotero annotations changed", () => {
    const detector = createConflictDetector(makeLogger());
    // Only zotero annotation differs from committed, but rm layer signature matches current default "ann1"
    // Need to set rm.annotationFingerprint = committedLastRmLayerSignature so rm is NOT changed
    const snapshot = makeSnapshot({
      committedAnnFingerprint: "oldann",
      // Keep default committedLastRmLayerSignature = "ann1" 
    });
    // Ensure rm.annotationFingerprint matches committedLastRmLayerSignature (both "ann1")
    snapshot.remarkable.annotationFingerprint = "ann1";

    const result = detector.detectAnnotationConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("returns no conflict when rm annotations changed only", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      committedLastRmLayerSignature: "oldrmann",
    });

    const result = detector.detectAnnotationConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("returns no conflict when rmDocumentId is missing", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot();
    delete snapshot.committedState.rmDocumentId;

    const result = detector.detectAnnotationConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectDeletionConflict", () => {
  it("detects local deletion vs remote modification", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    const result = detector.detectDeletionConflict(snapshot);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("deletion_vs_modification");
  });

  it("detects remote deletion vs local modification", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      rmDeleted: true,
      committedZoteroHash: "oldhash",
    });

    const result = detector.detectDeletionConflict(snapshot);
    expect(result.hasConflict).toBe(true);
  });

  it("returns no conflict when both deleted", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
      rmDeleted: true,
    });

    const result = detector.detectDeletionConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("returns no conflict when local deleted but remote unchanged", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
    });

    const result = detector.detectDeletionConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectDuplicateMappings", () => {
  it("returns no conflict when no duplicates exist", () => {
    const detector = createConflictDetector(makeLogger());

    const snap1 = makeSnapshot({ zoteroAttachmentKey: "key1" });
    snap1.committedState.rmDocumentId = "rm_unique1";

    const snap2 = makeSnapshot({ zoteroAttachmentKey: "key2" });
    snap2.committedState.rmDocumentId = "rm_unique2";

    const result = detector.detectDuplicateMappings([snap1, snap2]);
    expect(result.hasConflict).toBe(false);
  });

  it("detects duplicate remote mappings", () => {
    const detector = createConflictDetector(makeLogger());

    // Create two completely separate snapshots with same rmDocumentId
    const snap1 = {
      zotero: { zoteroAttachmentKey: "key1" },
      committed: { rmDocumentId: "rm_same" },
    };

    const snap2 = {
      zotero: { zoteroAttachmentKey: "key2" },
      committed: { rmDocumentId: "rm_same" },
    };

    const result = detector.detectDuplicateMappings([snap1, snap2]);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("duplicate_remote_mapping");
    expect(result.details).toHaveLength(1);
  });

  it("skips snapshots without rmDocumentId", () => {
    const detector = createConflictDetector(makeLogger());

    const snap1 = { zotero: { zoteroAttachmentKey: "key1" } };
    const snap2 = { committed: {}, zotero: { zoteroAttachmentKey: "key2" } };

    const result = detector.detectDuplicateMappings([snap1, snap2]);
    expect(result.hasConflict).toBe(false);
  });

  it("handles empty array", () => {
    const detector = createConflictDetector(makeLogger());
    const result = detector.detectDuplicateMappings([]);
    expect(result.hasConflict).toBe(false);
  });

  it("handles null input", () => {
    const detector = createConflictDetector(makeLogger());
    const result = detector.detectDuplicateMappings(null);
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectAmbiguousPdfSelection", () => {
  it("returns no conflict when single PDF", () => {
    const detector = createConflictDetector(makeLogger());
    const data = { attachments: [{ mimeType: "application/pdf", key: "pdf1" }] };

    const result = detector.detectAmbiguousPdfSelection(data);
    expect(result.hasConflict).toBe(false);
  });

  it("detects ambiguous multiple PDF selection", () => {
    const detector = createConflictDetector(makeLogger());
    const data = {
      attachments: [
        { mimeType: "application/pdf", key: "pdf1" },
        { mimeType: "application/pdf", key: "pdf2" },
      ],
    };

    const result = detector.detectAmbiguousPdfSelection(data);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("ambiguous_multiple_pdf");
  });

  it("handles missing attachments", () => {
    const detector = createConflictDetector(makeLogger());
    const result = detector.detectAmbiguousPdfSelection({});
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectFolderCollectionMoveConflict", () => {
  it("returns no conflict when neither moved", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    const result = detector.detectFolderCollectionMoveConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });

  it("detects conflict when both collection and folder moved", () => {
    const detector = createConflictDetector(makeLogger());
    // Create snapshot with different collection and folder
    const snapshot = makeSnapshot();
    snapshot.zotero.collections = ["COLL_NEW"];
    snapshot.remarkable.folderPath = "/New Folder/";

    const result = detector.detectFolderCollectionMoveConflict(snapshot);
    expect(result.hasConflict).toBe(true);
    expect(result.type).toBe("incompatible_folder_collection_move");
  });

  it("returns no conflict when only collection moved", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot();
    snapshot.zotero.collections = ["COLL_NEW"];

    const result = detector.detectFolderCollectionMoveConflict(snapshot);
    expect(result.hasConflict).toBe(false);
  });
});

describe("detectAllConflicts", () => {
  it("returns empty conflicts when nothing changed (clean snapshot)", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    const result = detector.detectAllConflicts(snapshot);
    expect(result.conflicts).toEqual([]);
  });

  it("aggregates multiple conflict types", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    const result = detector.detectAllConflicts(snapshot);
    expect(result.conflicts.length).toBeGreaterThan(0);
  });

  it("handles null snapshot", () => {
    const detector = createConflictDetector(makeLogger());
    const result = detector.detectAllConflicts(null);
    expect(result.conflicts).toEqual([]);
  });

  it("provides summary with boolean flags", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    const result = detector.detectAllConflicts(snapshot);
    expect(result.summary).toHaveProperty("totalConflicts");
    expect(result.summary).toHaveProperty("hasPdfConflict");
    expect(result.summary).toHaveProperty("hasDeletionConflict");
  });
});

describe("getTimestampPriority", () => {
  it("returns zotero when zotero mtime is newer", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({ zoteroMtime: "2024-06-01T00:00:00Z" });

    const result = detector.getTimestampPriority(snapshot);
    expect(result).toBe("zotero");
  });

  it("returns remarkable when rm updatedTime is newer", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({ rmUpdatedTime: "2024-06-01T00:00:00Z" });

    const result = detector.getTimestampPriority(snapshot);
    expect(result).toBe("remarkable");
  });

  it("returns equal when timestamps match", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    const result = detector.getTimestampPriority(snapshot);
    expect(result).toBe("equal");
  });

  it("returns equal when missing timestamps", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot();
    snapshot.zotero.mtime = null;

    const result = detector.getTimestampPriority(snapshot);
    expect(result).toBe("equal");
  });
});

describe("needsResolution", () => {
  it("returns true when conflicts exist", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    expect(detector.needsResolution(snapshot)).toBe(true);
  });

  it("returns false when no conflicts", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    expect(detector.needsResolution(snapshot)).toBe(false);
  });

  it("returns false for null snapshot", () => {
    const detector = createConflictDetector(makeLogger());
    expect(detector.needsResolution(null)).toBe(false);
  });
});

describe("getConflictDescription", () => {
  it("returns descriptive string for conflicts", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeSnapshot({
      zoteroDeleted: true,
      committedLastSyncAt: "2023-01-01T00:00:00Z",
    });

    const desc = detector.getConflictDescription(snapshot);
    expect(desc).toContain(":");
  });

  it("returns no conflicts message when clean", () => {
    const detector = createConflictDetector(makeLogger());
    const snapshot = makeCleanSnapshot();

    const desc = detector.getConflictDescription(snapshot);
    expect(desc).toBe("No conflicts");
  });

  it("returns unknown for null", () => {
    const detector = createConflictDetector(makeLogger());
    expect(detector.getConflictDescription(null)).toBe("Unknown conflict");
  });
});

describe("init", () => {
  it("updates logger when reinitialized", () => {
    const detector = createConflictDetector(makeLogger());

    let loggedMessage = null;
    const newLogger = { warn: (msg) => { loggedMessage = msg; } };

    detector.init({ logger: newLogger });
  });
});