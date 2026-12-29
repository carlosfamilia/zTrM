/**
 * tests/sync/document-snapshot.test.js — Tests for immutable document snapshots.
 */

import { describe, it, expect } from "vitest";
import {
  createZoteroSnapshot,
  createRemarkableSnapshot,
  createCombinedSnapshot,
  extractPlannerContext,
  isFrozen,
  validateSnapshot,
} from "../../src/sync/document-snapshot.js";

describe("createZoteroSnapshot", () => {
  it("creates a frozen snapshot from minimal data", () => {
    const snap = createZoteroSnapshot({
      libraryID: "123",
      zoteroItemKey: "abc",
      zoteroAttachmentKey: "def",
    });

    expect(snap.libraryID).toBe("123");
    expect(snap.zoteroItemKey).toBe("abc");
    expect(snap.zoteroAttachmentKey).toBe("def");
    expect(isFrozen(snap)).toBe(true);
  });

  it("includes annotation data when provided", () => {
    const snap = createZoteroSnapshot({
      libraryID: "123",
      zoteroItemKey: "abc",
      zoteroAttachmentKey: "def",
      pdfSha256: "abc123",
      annotations: [
        { key: "ann1", type: "highlight", color: "yellow", page: 0 },
      ],
    });

    expect(snap.pdfSha256).toBe("abc123");
    expect(snap.annotations).toHaveLength(1);
    expect(snap.annotations[0].annotationKey).toBe("ann1");
    expect(snap.annotations[0].type).toBe("highlight");
  });

  it("includes collection membership", () => {
    const snap = createZoteroSnapshot({
      libraryID: "123",
      zoteroItemKey: "abc",
      collections: ["COLL1", "COLL2"],
    });

    expect(snap.collections).toEqual(["COLL1", "COLL2"]);
  });

  it("handles deletion state", () => {
    const snap = createZoteroSnapshot({
      isDeleted: true,
      dateDeleted: "2024-01-01T00:00:00Z",
    });

    expect(snap.isDeleted).toBe(true);
    expect(snap.dateDeleted).toBe("2024-01-01T00:00:00Z");
  });

  it("does not allow mutation of frozen snapshot", () => {
    const snap = createZoteroSnapshot({ libraryID: "123" });

    expect(() => {
      snap.libraryID = "changed";
    }).toThrow();
  });

  it("creates a copy of collections array", () => {
    const input = ["COLL1"];
    const snap = createZoteroSnapshot({ libraryID: "123", collections: input });

    input.push("COLL2");
    expect(snap.collections).toEqual(["COLL1"]);
  });
});

describe("createRemarkableSnapshot", () => {
  it("creates a frozen snapshot from minimal data", () => {
    const snap = createRemarkableSnapshot({
      documentId: "rm123",
      title: "Test Document",
    });

    expect(snap.documentId).toBe("rm123");
    expect(snap.title).toBe("Test Document");
    expect(isFrozen(snap)).toBe(true);
  });

  it("includes folder/path info", () => {
    const snap = createRemarkableSnapshot({
      documentId: "rm123",
      folderId: "folder1",
      folderPath: "/My Folder/",
    });

    expect(snap.folderId).toBe("folder1");
    expect(snap.folderPath).toBe("/My Folder/");
  });

  it("includes annotation data", () => {
    const snap = createRemarkableSnapshot({
      documentId: "rm123",
      annotations: [
        { id: "ann1", type: "highlight", color: "blue" },
      ],
    });

    expect(snap.annotations).toHaveLength(1);
    expect(snap.annotations[0].annotationId).toBe("ann1");
  });

  it("handles deletion/trash state", () => {
    const snap = createRemarkableSnapshot({
      documentId: "rm123",
      deleted: true,
    });

    expect(snap.deleted).toBe(true);
  });

  it("does not allow mutation of frozen snapshot", () => {
    const snap = createRemarkableSnapshot({ documentId: "rm123" });

    expect(() => {
      snap.documentId = "changed";
    }).toThrow();
  });
});

describe("createCombinedSnapshot", () => {
  it("combines zotero and remarkable snapshots with committed state", () => {
    const zSnap = createZoteroSnapshot({ libraryID: "123", pdfSha256: "abc" });
    const rSnap = createRemarkableSnapshot({ documentId: "rm123" });
    const committed = { zoteroHash: "abc", rmDocumentId: "rm123" };

    const combined = createCombinedSnapshot(zSnap, rSnap, committed);

    expect(combined.zotero.libraryID).toBe("123");
    expect(combined.remarkable.documentId).toBe("rm123");
    expect(combined.committedState.zoteroHash).toBe("abc");
    expect(isFrozen(combined)).toBe(true);
  });

  it("freezes committed state as well", () => {
    const combined = createCombinedSnapshot({}, {}, { zoteroHash: "abc" });

    expect(() => {
      combined.committedState.zoteroHash = "changed";
    }).toThrow();
  });

  it("handles empty snapshots", () => {
    const combined = createCombinedSnapshot({}, {}, {});

    expect(combined.zotero).toEqual({});
    expect(combined.remarkable).toEqual({});
    expect(combined.committedState.zoteroHash).toBeNull();
  });
});

describe("extractPlannerContext", () => {
  it("extracts relevant fields from a document record", () => {
    const doc = {
      libraryID: "123",
      zoteroItemKey: "abc",
      zoteroAttachmentKey: "def",
      rmDocumentId: "rm123",
      title: "Test",
      pdfSha256: "hash123",
      zoteroHash: "hash123",
      rmUpdatedTime: "2024-01-01T00:00:00Z",
      lastRmExportHash: "oldhash",
      collectionKey: "COLL1",
    };

    const context = extractPlannerContext(doc);

    expect(context.libraryID).toBe("123");
    expect(context.rmDocumentId).toBe("rm123");
    expect(context.pdfSha256).toBe("hash123");
    expect(isFrozen(context)).toBe(true);
  });

  it("handles null input", () => {
    expect(extractPlannerContext(null)).toBeNull();
    expect(extractPlannerContext(undefined)).toBeNull();
  });

  it("handles partial document record", () => {
    const context = extractPlannerContext({ libraryID: "123" });

    expect(context.libraryID).toBe("123");
    expect(context.rmDocumentId).toBeNull();
  });
});

describe("validateSnapshot", () => {
  it("validates a zotero snapshot with required fields", () => {
    const snap = createZoteroSnapshot({ libraryID: "123", zoteroItemKey: "abc" });
    const result = validateSnapshot(snap, "zotero");

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("rejects zotero snapshot without identity", () => {
    const snap = createZoteroSnapshot({});
    const result = validateSnapshot(snap, "zotero");

    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("libraryID");
  });

  it("validates a remarkable snapshot with required fields", () => {
    const snap = createRemarkableSnapshot({ documentId: "rm123" });
    const result = validateSnapshot(snap, "remarkable");

    expect(result.valid).toBe(true);
  });

  it("rejects remarkable snapshot without documentId", () => {
    const snap = createRemarkableSnapshot({});
    const result = validateSnapshot(snap, "remarkable");

    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("documentId");
  });

  it("rejects non-object snapshots", () => {
    expect(validateSnapshot(null, "zotero").valid).toBe(false);
    expect(validateSnapshot("string", "remarkable").valid).toBe(false);
  });
});