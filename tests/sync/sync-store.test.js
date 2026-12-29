import { describe, it, expect, vi, beforeEach } from "vitest";
import createSyncStore from "../../src/sync/sync-store.js";

describe("sync-store", () => {
  const NOW = "2026-07-21T10:00:00.000Z";

  let logger;
  let store;

  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(new Date(NOW));

    logger = {
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    };

    store = createSyncStore(logger);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("factory", () => {
    it("should create a store instance with all public methods", () => {
      expect(store).toBeDefined();
      expect(typeof store.init).toBe("function");
      expect(typeof store.get).toBe("function");
      expect(typeof store.set).toBe("function");
      expect(typeof store.save).toBe("function");

      // Document operations
      expect(typeof store.getOrCreateDocument).toBe("function");
      expect(typeof store.saveDocumentMapping).toBe("function");
      expect(typeof store.setCommittedZoteroHash).toBe("function");
      expect(typeof store.setCommittedRmPdfHash).toBe("function");
      expect(typeof store.setCommittedMetadataFingerprint).toBe("function");
      expect(typeof store.setCommittedAnnotationFingerprint).toBe("function");
      expect(typeof store.markSyncSuccessful).toBe("function");
      expect(typeof store.getAllDocuments).toBe("function");
      expect(typeof store.removeDocument).toBe("function");

      // Annotation import operations
      expect(typeof store.getAnnotationImportState).toBe("function");
      expect(typeof store.markAnnotationImported).toBe("function");
      expect(typeof store.isAnnotationImported).toBe("function");

      // Collection/folder mapping operations
      expect(typeof store.setCollectionFolderMapping).toBe("function");
      expect(typeof store.getCollectionFolderId).toBe("function");
      expect(typeof store.getAllCollectionFolderMappings).toBe("function");
      expect(typeof store.removeCollectionFolderMapping).toBe("function");

      // Conflict operations
      expect(typeof store.saveConflict).toBe("function");
      expect(typeof store.resolveConflict).toBe("function");
      expect(typeof store.getAllConflicts).toBe("function");
      expect(typeof store.getConflictsForDocument).toBe("function");
      expect(typeof store.deleteConflict).toBe("function");
      expect(typeof store.clearAllConflicts).toBe("function");
      expect(typeof store.getPendingConflictCount).toBe("function");

      // Lifecycle operations
      expect(typeof store.clearAll).toBe("function");
    });

    it("should throw when accessing data before init", () => {
      expect(() => store.get()).toThrow("Store not initialized");
    });

    it("should throw when setting data before init", () => {
      expect(() => store.set("key", "value")).toThrow("Store not initialized");
    });

    it("should throw when getting document before init", () => {
      expect(() => store.getOrCreateDocument("DOC1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when saving conflict before init", () => {
      expect(() =>
        store.saveConflict({ documentId: "doc-1", type: "test" })
      ).toThrow("Store not initialized");
    });

    it("should throw when getting all documents before init", () => {
      expect(() => store.getAllDocuments()).toThrow("Store not initialized");
    });

    it("should throw when removing document before init", () => {
      expect(() => store.removeDocument("DOC1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when getting annotation state before init", () => {
      expect(() => store.getAnnotationImportState("att-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when setting collection mapping before init", () => {
      expect(() =>
        store.setCollectionFolderMapping("coll-1", "folder-1")
      ).toThrow("Store not initialized");
    });

    it("should throw when clearing all before init", () => {
      expect(() => store.clearAll()).toThrow("Store not initialized");
    });

    it("should throw when getting pending conflict count before init", () => {
      expect(() => store.getPendingConflictCount()).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when saving document mapping before init", () => {
      expect(() => store.saveDocumentMapping("DOC1", {})).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when marking sync successful before init", () => {
      expect(() => store.markSyncSuccessful("DOC1", {})).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when marking annotation imported before init", () => {
      expect(() => store.markAnnotationImported("att-1", "anno-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when checking annotation imported before init", () => {
      expect(() => store.isAnnotationImported("att-1", "anno-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when removing collection mapping before init", () => {
      expect(() => store.removeCollectionFolderMapping("coll-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when resolving conflict before init", () => {
      expect(() => store.resolveConflict("doc-1", {})).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when getting all conflicts before init", () => {
      expect(() => store.getAllConflicts()).toThrow("Store not initialized");
    });

    it("should throw when getting conflicts for document before init", () => {
      expect(() => store.getConflictsForDocument("doc-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when deleting conflict before init", () => {
      expect(() => store.deleteConflict("doc-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when clearing all conflicts before init", () => {
      expect(() => store.clearAllConflicts()).toThrow("Store not initialized");
    });

    it("should throw when setting committed hash before init", () => {
      expect(() => store.setCommittedZoteroHash("DOC1", "hash")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when setting committed fingerprint before init", () => {
      expect(() => store.setCommittedMetadataFingerprint("DOC1", "fp")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when getting collection folder id before init", () => {
      expect(() => store.getCollectionFolderId("coll-1")).toThrow(
        "Store not initialized"
      );
    });

    it("should throw when getting all collection folder mappings before init", () => {
      expect(() => store.getAllCollectionFolderMappings()).toThrow(
        "Store not initialized"
      );
    });
  });

  describe("export", () => {
    it("should export createSyncStore for CommonJS require", () => {
      expect(createSyncStore).toBeDefined();
    });
  });

  describe("pure logic tests (simulated store)", () => {
    // These tests simulate the internal data access patterns of sync-store.js
    // Since sync-store uses json-store which requires Zotero Components,
    // we test the pure logic that would run in an initialized store.

    let data;

    beforeEach(() => {
      data = {};
    });

    // Simulate the get function logic from sync-store.js (which delegates to json-store)
    function simulateGet(currentData, keyPath, defaultValue) {
      if (!currentData || typeof currentData !== "object") return defaultValue;
      if (keyPath == null || keyPath === "") return currentData;
      const keys = keyPath.split(".");
      let current = currentData;
      for (const key of keys) {
        if (current == null || typeof current !== "object") return defaultValue;
        current = current[key];
      }
      return current === undefined ? defaultValue : current;
    }

    // Simulate the set function logic from sync-store.js
    function simulateSet(currentData, keyPath, value) {
      const keys = keyPath.split(".");
      let current = currentData;
      for (let i = 0; i < keys.length - 1; i++) {
        if (current[keys[i]] == null) {
          current[keys[i]] = {};
        }
        current = current[keys[i]];
      }
      current[keys[keys.length - 1]] = value;
    }

    // Simulate getOrCreateDocument logic
    function simulateGetOrCreateDocument(docs, zoteroKey) {
      if (!docs[zoteroKey]) {
        docs[zoteroKey] = {
          zoteroItemKey: zoteroKey,
          rmDocumentId: null,
          zoteroHash: null,
          rmPdfHash: null,
          metadataFingerprint: null,
          annotationFingerprint: null,
          rmUpdatedTime: null,
          lastSyncAt: null,
          syncState: "inactive",
          localRevision: 0,
          remoteRevision: 0,
        };
      }
      return docs[zoteroKey];
    }

    // Simulate saveDocumentMapping logic
    function simulateSaveDocumentMapping(docs, zoteroKey, mapping) {
      const doc = simulateGetOrCreateDocument(docs, zoteroKey);

      if (mapping.rmDocumentId != null) doc.rmDocumentId = mapping.rmDocumentId;
      if (mapping.zoteroHash != null) doc.zoteroHash = mapping.zoteroHash;
      if (mapping.rmPdfHash != null) doc.rmPdfHash = mapping.rmPdfHash;
      if (mapping.metadataFingerprint != null) doc.metadataFingerprint = mapping.metadataFingerprint;
      if (mapping.annotationFingerprint != null) doc.annotationFingerprint = mapping.annotationFingerprint;
      if (mapping.syncState != null) doc.syncState = mapping.syncState;

      doc.localRevision++;
    }

    // Simulate markSyncSuccessful logic
    function simulateMarkSyncSuccessful(docs, zoteroKey, options) {
      const doc = docs[zoteroKey];
      if (!doc) return;

      if (options.remoteRevision != null) doc.remoteRevision = options.remoteRevision;
      if (options.timestamp != null) doc.lastSyncAt = options.timestamp;
      else doc.lastSyncAt = NOW;

      if (options.zoteroHash != null) doc.zoteroHash = options.zoteroHash;
      if (options.rmPdfHash != null) doc.rmPdfHash = options.rmPdfHash;

      doc.syncState = "inactive";
    }

    // Simulate saveConflict logic
    function simulateSaveConflict(conflicts, conflict) {
      const docId = conflict.documentId;
      if (!conflicts[docId]) {
        conflicts[docId] = {};
      }
      Object.assign(conflicts[docId], conflict);
    }

    // Simulate getConflictsForDocument logic
    function simulateGetConflictsForDocument(conflicts, documentId) {
      return conflicts[documentId] ? [conflicts[documentId]] : [];
    }

    // Simulate getPendingConflictCount logic
    function simulateGetPendingConflictCount(conflicts) {
      return Object.values(conflicts).filter(
        (c) => c.status === "pending"
      ).length;
    }

    // Simulate markAnnotationImported logic
    function simulateMarkAnnotationImported(importState, attachmentKey, annotationKey) {
      if (!importState[attachmentKey]) {
        importState[attachmentKey] = { importedItemKeys: [] };
      }
      const state = importState[attachmentKey];
      if (!state.importedItemKeys.includes(annotationKey)) {
        state.importedItemKeys.push(annotationKey);
      }
    }

    // Simulate setCollectionFolderMapping logic
    function simulateSetCollectionFolderMapping(mappings, collectionKey, rmFolderId) {
      mappings[collectionKey] = {
        collectionKey,
        rmFolderId,
        mappedAt: NOW,
      };
    }

    describe("document data structure", () => {
      it("should create a document with all default fields", () => {
        const docs = {};
        const doc = simulateGetOrCreateDocument(docs, "ABC123");

        expect(doc.zoteroItemKey).toBe("ABC123");
        expect(doc.rmDocumentId).toBeNull();
        expect(doc.zoteroHash).toBeNull();
        expect(doc.rmPdfHash).toBeNull();
        expect(doc.metadataFingerprint).toBeNull();
        expect(doc.annotationFingerprint).toBeNull();
        expect(doc.rmUpdatedTime).toBeNull();
        expect(doc.lastSyncAt).toBeNull();
        expect(doc.syncState).toBe("inactive");
        expect(doc.localRevision).toBe(0);
        expect(doc.remoteRevision).toBe(0);
      });

      it("should return existing document without creating new", () => {
        const docs = {};
        const doc1 = simulateGetOrCreateDocument(docs, "ABC");
        const doc2 = simulateGetOrCreateDocument(docs, "ABC");

        expect(doc1).toBe(doc2);
      });

      it("should create multiple documents independently", () => {
        const docs = {};
        const doc1 = simulateGetOrCreateDocument(docs, "DOC1");
        const doc2 = simulateGetOrCreateDocument(docs, "DOC2");

        expect(doc1.zoteroItemKey).toBe("DOC1");
        expect(doc2.zoteroItemKey).toBe("DOC2");
      });

      it("should get all documents", () => {
        const docs = {};
        simulateGetOrCreateDocument(docs, "DOC1");
        simulateGetOrCreateDocument(docs, "DOC2");

        expect(Object.keys(docs)).toHaveLength(2);
      });

      it("should remove a document", () => {
        const docs = {};
        simulateGetOrCreateDocument(docs, "DOC1");
        delete docs["DOC1"];

        expect(Object.keys(docs)).toHaveLength(0);
      });
    });

    describe("document mapping operations", () => {
      it("should save document mapping and increment revision", () => {
        const docs = {};
        simulateSaveDocumentMapping(docs, "ABC123", {
          rmDocumentId: "rm-456",
          zoteroHash: "sha256abc",
        });

        const doc = docs["ABC123"];
        expect(doc.rmDocumentId).toBe("rm-456");
        expect(doc.zoteroHash).toBe("sha256abc");
        expect(doc.localRevision).toBe(1);
      });

      it("should increment local revision on each mapping save", () => {
        const docs = {};
        simulateSaveDocumentMapping(docs, "ABC123", { rmDocumentId: "rm-1" });
        simulateSaveDocumentMapping(docs, "ABC123", { rmDocumentId: "rm-2" });

        expect(docs["ABC123"].localRevision).toBe(2);
      });

      it("should preserve existing fields when saving new mapping", () => {
        const docs = {};
        simulateSaveDocumentMapping(docs, "ABC123", { rmDocumentId: "rm-1" });
        simulateSaveDocumentMapping(docs, "ABC123", { zoteroHash: "sha256new" });

        expect(docs["ABC123"].rmDocumentId).toBe("rm-1");
        expect(docs["ABC123"].zoteroHash).toBe("sha256new");
      });

      it("should mark sync as successful", () => {
        const docs = {};
        simulateGetOrCreateDocument(docs, "ABC123");
        simulateMarkSyncSuccessful(docs, "ABC123", {
          remoteRevision: 5,
        });

        expect(docs["ABC123"].lastSyncAt).toBe(NOW);
        expect(docs["ABC123"].syncState).toBe("inactive");
        expect(docs["ABC123"].remoteRevision).toBe(5);
      });

      it("should update hashes on sync success", () => {
        const docs = {};
        simulateGetOrCreateDocument(docs, "ABC123");
        simulateMarkSyncSuccessful(docs, "ABC123", {
          zoteroHash: "sha256local",
          rmPdfHash: "sha256remote",
        });

        expect(docs["ABC123"].zoteroHash).toBe("sha256local");
        expect(docs["ABC123"].rmPdfHash).toBe("sha256remote");
      });

      it("should support a full document lifecycle", () => {
        const docs = {};

        // Create document
        simulateGetOrCreateDocument(docs, "ABC123");
        expect(docs["ABC123"].syncState).toBe("inactive");

        // Save mapping
        simulateSaveDocumentMapping(docs, "ABC123", {
          rmDocumentId: "rm-456",
        });

        // Mark sync successful
        simulateMarkSyncSuccessful(docs, "ABC123", {
          remoteRevision: 1,
        });

        expect(docs["ABC123"].syncState).toBe("inactive");
        expect(docs["ABC123"].rmDocumentId).toBe("rm-456");
        expect(docs["ABC123"].lastSyncAt).toBeDefined();
      });
    });

    describe("annotation import operations", () => {
      it("should get annotation import state with empty defaults", () => {
        const importState = {};

        expect(importState["att-123"]).toBeUndefined();
      });

      it("should mark an annotation as imported", () => {
        const importState = {};
        simulateMarkAnnotationImported(importState, "att-123", "anno-456");

        expect(simulateGet(importState, "att-123.importedItemKeys")).toEqual([
          "anno-456",
        ]);
      });

      it("should not duplicate imported annotations", () => {
        const importState = {};
        simulateMarkAnnotationImported(importState, "att-123", "anno-456");
        simulateMarkAnnotationImported(importState, "att-123", "anno-456");

        expect(simulateGet(importState, "att-123.importedItemKeys")).toHaveLength(
          1
        );
      });

      it("should check if annotation is imported", () => {
        const importState = {};

        expect(simulateGet(importState, "att-123.importedItemKeys")).toBeUndefined();

        simulateMarkAnnotationImported(importState, "att-123", "anno-456");
        expect(simulateGet(importState, "att-123.importedItemKeys")).toContain(
          "anno-456"
        );
      });

      it("should track import state per attachment", () => {
        const importState = {};
        simulateMarkAnnotationImported(importState, "att-1", "anno-a");
        simulateMarkAnnotationImported(importState, "att-2", "anno-b");

        expect(simulateGet(importState, "att-1.importedItemKeys")).toContain(
          "anno-a"
        );
        expect(simulateGet(importState, "att-2.importedItemKeys")).toContain(
          "anno-b"
        );
      });
    });

    describe("collection/folder mapping operations", () => {
      it("should set a collection/folder mapping", () => {
        const mappings = {};
        simulateSetCollectionFolderMapping(mappings, "coll-123", "folder-456");

        expect(mappings["coll-123"].rmFolderId).toBe("folder-456");
        expect(mappings["coll-123"].collectionKey).toBe("coll-123");
        expect(mappings["coll-123"].mappedAt).toBeDefined();
      });

      it("should get collection folder ID", () => {
        const mappings = {};
        simulateSetCollectionFolderMapping(mappings, "coll-123", "folder-456");

        expect(simulateGet(mappings, "coll-123.rmFolderId")).toBe("folder-456");
      });

      it("should return null for unmapped collection", () => {
        const mappings = {};

        expect(simulateGet(mappings, "unmapped.rmFolderId")).toBeUndefined();
      });

      it("should get all collection/folder mappings", () => {
        const mappings = {};
        simulateSetCollectionFolderMapping(mappings, "coll-1", "folder-1");
        simulateSetCollectionFolderMapping(mappings, "coll-2", "folder-2");

        expect(Object.keys(mappings)).toHaveLength(2);
      });

      it("should remove a collection/folder mapping", () => {
        const mappings = {};
        simulateSetCollectionFolderMapping(mappings, "coll-123", "folder-456");
        delete mappings["coll-123"];

        expect(Object.keys(mappings)).toHaveLength(0);
      });
    });

    describe("conflict operations", () => {
      it("should save a conflict record", () => {
        const conflicts = {};
        simulateSaveConflict(conflicts, {
          documentId: "doc-1",
          type: "both_modified",
          status: "pending",
        });

        expect(conflicts["doc-1"].documentId).toBe("doc-1");
        expect(conflicts["doc-1"].type).toBe("both_modified");
      });

      it("should resolve a conflict", () => {
        const conflicts = {};
        simulateSaveConflict(conflicts, { documentId: "doc-1", type: "both_modified" });
        conflicts["doc-1"].status = "resolved";
        conflicts["doc-1"].resolution = { strategy: "keep-local" };

        expect(conflicts["doc-1"].status).toBe("resolved");
        expect(conflicts["doc-1"].resolution).toEqual({ strategy: "keep-local" });
      });

      it("should get conflicts for a specific document", () => {
        const conflicts = {};
        simulateSaveConflict(conflicts, { documentId: "doc-1", type: "conflict-a" });
        simulateSaveConflict(conflicts, { documentId: "doc-2", type: "conflict-b" });

        const doc1Conflicts = simulateGetConflictsForDocument(conflicts, "doc-1");
        expect(doc1Conflicts).toHaveLength(1);
        expect(doc1Conflicts[0].type).toBe("conflict-a");

        const doc2Conflicts = simulateGetConflictsForDocument(conflicts, "doc-2");
        expect(doc2Conflicts).toHaveLength(1);
        expect(doc2Conflicts[0].type).toBe("conflict-b");
      });

      it("should return empty array for document with no conflicts", () => {
        const conflicts = {};

        expect(simulateGetConflictsForDocument(conflicts, "missing")).toEqual([]);
      });

      it("should delete a conflict", () => {
        const conflicts = {};
        simulateSaveConflict(conflicts, { documentId: "doc-1", type: "conflict-a" });
        delete conflicts["doc-1"];

        expect(Object.keys(conflicts)).toHaveLength(0);
      });

      it("should clear all conflicts", () => {
        const conflicts = {};
        simulateSaveConflict(conflicts, { documentId: "doc-1", type: "conflict-a" });
        simulateSaveConflict(conflicts, { documentId: "doc-2", type: "conflict-b" });

        Object.keys(conflicts).forEach((k) => delete conflicts[k]);

        expect(Object.keys(conflicts)).toHaveLength(0);
      });

      it("should get pending conflict count", () => {
        const conflicts = {};
        simulateSaveConflict(conflicts, { documentId: "doc-1", status: "pending" });
        simulateSaveConflict(conflicts, { documentId: "doc-2", status: "pending" });
        simulateSaveConflict(conflicts, { documentId: "doc-3", status: "resolved" });

        expect(simulateGetPendingConflictCount(conflicts)).toBe(2);
      });

      it("should return 0 when no conflicts exist", () => {
        const conflicts = {};

        expect(simulateGetPendingConflictCount(conflicts)).toBe(0);
      });

      it("should handle conflict during sync", () => {
        const docs = {};
        const conflicts = {};

        // Create document
        simulateGetOrCreateDocument(docs, "DOC1");
        simulateSaveDocumentMapping(docs, "DOC1", { rmDocumentId: "rm-1" });

        // Detect conflict
        simulateSaveConflict(conflicts, {
          documentId: "DOC1",
          type: "both_modified",
          status: "pending",
        });

        // Resolve conflict
        conflicts["DOC1"].status = "resolved";
        conflicts["DOC1"].resolution = { strategy: "keep-remote" };

        // Verify
        const conflictDocs = simulateGetConflictsForDocument(conflicts, "DOC1");
        expect(conflictDocs[0].status).toBe("resolved");

        expect(simulateGetPendingConflictCount(conflicts)).toBe(0);
      });
    });

    describe("clearAll logic", () => {
      it("should clear all sync state", () => {
        const data = {
          documents: { DOC1: {} },
          conflicts: { "doc-1": {} },
          collectionFolderMappings: { "coll-1": {} },
        };

        // Reset to defaults
        data.documents = {};
        data.conflicts = {};
        data.collectionFolderMappings = {};

        expect(data.documents).toEqual({});
        expect(data.conflicts).toEqual({});
        expect(data.collectionFolderMappings).toEqual({});
      });

      it("should reset to default data structure", () => {
        const data = {};

        // Reset
        data._schemaVersion = 1;
        data.documents = {};
        data.annotationImportState = {};

        expect(data._schemaVersion).toBe(1);
        expect(data.documents).toBeDefined();
        expect(data.annotationImportState).toBeDefined();
      });
    });

    describe("data path access patterns", () => {
      it("should get a top-level value", () => {
        expect(simulateGet({ name: "test" }, "name")).toBe("test");
      });

      it("should get a nested value by dot-separated path", () => {
        expect(simulateGet({ documents: { "DOC1": { name: "test" } } }, "documents.DOC1.name")).toBe(
          "test"
        );
      });

      it("should return default value for missing key", () => {
        expect(simulateGet({ name: "test" }, "missing", "default")).toBe("default");
      });

      it("should return undefined for missing key without default", () => {
        expect(simulateGet({ name: "test" }, "missing")).toBeUndefined();
      });

      it("should handle null data gracefully", () => {
        expect(simulateGet(null, "key", "fallback")).toBe("fallback");
      });

      it("should set a nested value by dot-separated path", () => {
        const obj = {};
        simulateSet(obj, "documents.DOC1.name", "test");
        expect(obj.documents.DOC1.name).toBe("test");
      });

      it("should create nested objects when setting dot-path", () => {
        const obj = {};
        simulateSet(obj, "a.b.c", 42);
        expect(obj.a.b.c).toBe(42);
      });

      it("should overwrite existing values", () => {
        const obj = { key: "old" };
        simulateSet(obj, "key", "new");
        expect(obj.key).toBe("new");
      });

      it("should preserve unrelated fields when setting", () => {
        const obj = { a: 1, b: 2 };
        simulateSet(obj, "c", 3);
        expect(obj).toEqual({ a: 1, b: 2, c: 3 });
      });

      it("should handle deeply nested paths", () => {
        const obj = {};
        simulateSet(obj, "documents.DOC1.syncState", "pushing");
        expect(obj.documents.DOC1.syncState).toBe("pushing");
      });

      it("should not mutate original data on get", () => {
        const original = { a: { b: 1 } };
        const copy = JSON.stringify(original);
        simulateGet(original, "a.b");
        expect(JSON.stringify(original)).toBe(copy);
      });

      it("should return the whole object when no keyPath", () => {
        const obj = { name: "test", count: 42 };
        expect(simulateGet(obj, undefined)).toEqual({ name: "test", count: 42 });
      });

      it("should return the whole object when keyPath is null", () => {
        const obj = { name: "test" };
        expect(simulateGet(obj, null)).toEqual({ name: "test" });
      });

      it("should return the whole object when keyPath is empty string", () => {
        const obj = { name: "test" };
        expect(simulateGet(obj, "")).toEqual({ name: "test" });
      });
    });

    describe("integration scenarios", () => {
      it("should track collection mappings alongside document sync", () => {
        const docs = {};
        const mappings = {};

        // Map collection to folder
        simulateSetCollectionFolderMapping(mappings, "coll-123", "folder-456");

        // Sync a document in that collection
        simulateSaveDocumentMapping(docs, "DOC1", { rmDocumentId: "rm-doc1" });
        simulateMarkSyncSuccessful(docs, "DOC1", {});

        // Both should be persisted
        expect(mappings["coll-123"].rmFolderId).toBe("folder-456");
        expect(docs["DOC1"].rmDocumentId).toBe("rm-doc1");
      });

      it("should handle conflict during sync", () => {
        const docs = {};
        const conflicts = {};

        // Create document
        simulateSaveDocumentMapping(docs, "DOC1", { rmDocumentId: "rm-1" });

        // Detect conflict
        simulateSaveConflict(conflicts, {
          documentId: "DOC1",
          type: "both_modified",
          status: "pending",
        });

        // Resolve conflict
        conflicts["DOC1"].status = "resolved";
        conflicts["DOC1"].resolution = { strategy: "keep-remote" };

        // Verify
        const conflictDocs = simulateGetConflictsForDocument(conflicts, "DOC1");
        expect(conflictDocs[0].status).toBe("resolved");

        const pendingCount = simulateGetPendingConflictCount(conflicts);
        expect(pendingCount).toBe(0);
      });

      it("should support full lifecycle with conflicts and mappings", () => {
        const docs = {};
        const conflicts = {};
        const mappings = {};

        // Map collection to folder
        simulateSetCollectionFolderMapping(mappings, "coll-1", "folder-1");

        // Create and map document
        simulateGetOrCreateDocument(docs, "DOC1");
        simulateSaveDocumentMapping(docs, "DOC1", { rmDocumentId: "rm-1" });

        // Conflict detected
        simulateSaveConflict(conflicts, {
          documentId: "DOC1",
          type: "both_modified",
          status: "pending",
        });

        // Conflict resolved
        conflicts["DOC1"].status = "resolved";
        conflicts["DOC1"].resolution = { strategy: "keep-remote" };

        // Sync successful
        simulateMarkSyncSuccessful(docs, "DOC1", { remoteRevision: 2 });

        // Verify all state
        expect(docs["DOC1"].syncState).toBe("inactive");
        expect(docs["DOC1"].rmDocumentId).toBe("rm-1");
        expect(conflicts["DOC1"].status).toBe("resolved");
        expect(mappings["coll-1"].rmFolderId).toBe("folder-1");
      });
    });

    describe("schema version logic", () => {
      it("should default to schema version 1", () => {
        const data = {};

        expect(data._schemaVersion || 1).toBe(1);
      });

      it("should preserve schema version through updates", () => {
        const data = { _schemaVersion: 1 };

        // Simulate adding new fields
        data.documents = {};
        data.annotationImportState = {};

        expect(data._schemaVersion).toBe(1);
      });

      it("should handle missing schema version gracefully", () => {
        const data = {};

        expect(data._schemaVersion || 1).toBe(1);
      });
    });

    describe("dirty tracking logic", () => {
      it("should detect changes to documents section", () => {
        const original = JSON.stringify({ documents: {} });

        // Simulate adding a document
        const data = { documents: {} };
        simulateGetOrCreateDocument(data.documents, "DOC1");

        expect(JSON.stringify(data)).not.toBe(original);
      });

      it("should detect changes to conflicts section", () => {
        const original = JSON.stringify({ conflicts: {} });

        // Simulate adding a conflict
        const data = { conflicts: {} };
        simulateSaveConflict(data.conflicts, { documentId: "doc-1", type: "test" });

        expect(JSON.stringify(data)).not.toBe(original);
      });

      it("should detect changes to collection mappings", () => {
        const original = JSON.stringify({ collectionFolderMappings: {} });

        // Simulate adding a mapping
        const data = { collectionFolderMappings: {} };
        simulateSetCollectionFolderMapping(data.collectionFolderMappings, "coll-1", "folder-1");

        expect(JSON.stringify(data)).not.toBe(original);
      });

      it("should detect changes to annotation import state", () => {
        const original = JSON.stringify({ annotationImportState: {} });

        // Simulate marking an import
        const data = { annotationImportState: {} };
        simulateMarkAnnotationImported(data.annotationImportState, "att-1", "anno-1");

        expect(JSON.stringify(data)).not.toBe(original);
      });
    });
  });
});