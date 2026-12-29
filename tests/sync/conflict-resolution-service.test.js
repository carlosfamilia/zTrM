/**
 * tests/sync/conflict-resolution-service.test.js — Tests for conflict resolution service (Phase 11).
 */

import { describe, it, expect, beforeEach } from "vitest";
import createConflictResolutionService from "../../src/sync/conflict-resolution-service.js";

function createTestLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };
}

function createTestDoc() {
  return {
    key: "doc-1",
    zoteroItemKey: "ITEM1",
    zoteroAttachmentKey: "ATT1",
    rmDocumentId: "rm-abc-123",
    zoteroHash: "sha256-zotero",
    rmUpdatedTime: "2024-01-01T00:00:00.000Z",
    conflictState: "conflict",
  };
}

describe("createConflictResolutionService", () => {
  let service;
  let logger;

  beforeEach(() => {
    logger = createTestLogger();
    service = createConflictResolutionService(logger);
  });

  describe("ResolutionAction constants", () => {
    it("should expose ResolutionAction constant", () => {
      expect(service.ResolutionAction).toBeDefined();
      expect(service.ResolutionAction.USE_ZOTERO).toBe("use_zotero");
      expect(service.ResolutionAction.USE_REMARKABLE).toBe("use_remarkable");
      expect(service.ResolutionAction.MERGE_ANNOTATIONS).toBe("merge_annotations");
      expect(service.ResolutionAction.DEFER).toBe("defer");
    });
  });

  describe("resolve", () => {
    it("should return unresolved for missing doc", () => {
      const result = service.resolve(null, "keep_zotero");
      expect(result.resolved).toBe(false);
      expect(result.action).toBeNull();
    });

    it("should return unresolved for missing policy", () => {
      const result = service.resolve(createTestDoc(), null);
      expect(result.resolved).toBe(false);
      expect(result.action).toBeNull();
    });

    it("should resolve with empty doc (validation happens elsewhere)", () => {
      // Empty object is truthy, so it passes the !doc check.
      // Full document validation happens at higher levels (sync-engine, executor).
      const result = service.resolve({}, "keep_zotero");
      expect(result.resolved).toBe(true);
      expect(result.action).toBe("use_zotero");
    });

    it("should return unresolved for empty policy string", () => {
      const result = service.resolve(createTestDoc(), "");
      expect(result.resolved).toBe(false);
      expect(result.action).toBeNull();
    });

    it("should resolve keep_zotero policy", () => {
      const doc = createTestDoc();
      const result = service.resolve(doc, "keep_zotero");
      expect(result.resolved).toBe(true);
      expect(result.action).toBe("use_zotero");
    });

    it("should resolve keep_rm policy", () => {
      const doc = createTestDoc();
      const result = service.resolve(doc, "keep_rm");
      expect(result.resolved).toBe(true);
      expect(result.action).toBe("use_remarkable");
    });

    it("should resolve merge_annotations policy", () => {
      const doc = createTestDoc();
      const result = service.resolve(doc, "merge_annotations");
      expect(result.resolved).toBe(true);
      expect(result.action).toBe("merge_annotations");
    });

    it("should resolve defer policy as unresolved", () => {
      const doc = createTestDoc();
      const result = service.resolve(doc, "defer");
      expect(result.resolved).toBe(false);
      expect(result.action).toBe("defer");
    });

    it("should return unresolved for ask policy", () => {
      const doc = createTestDoc();
      const result = service.resolve(doc, "ask");
      expect(result.resolved).toBe(false);
      expect(result.action).toBeNull();
    });

    it("should default to unresolved for unknown policy", () => {
      const doc = createTestDoc();
      const result = service.resolve(doc, "unknown_policy");
      expect(result.resolved).toBe(false);
      expect(result.action).toBeNull();
    });
  });

  describe("applyResolution", () => {
    it("should return null for missing doc", () => {
      expect(service.applyResolution(null, "use_zotero")).toBeNull();
    });

    it("should return null for missing action", () => {
      expect(service.applyResolution(createTestDoc(), null)).toBeNull();
    });

    it("should clear conflict state for use_zotero", () => {
      const doc = createTestDoc();
      const result = service.applyResolution(doc, "use_zotero");
      expect(result.conflictState).toBe("none");
      expect(result.lastSyncAt).toBeDefined();
    });

    it("should clear conflict state for use_remarkable", () => {
      const doc = createTestDoc();
      const result = service.applyResolution(doc, "use_remarkable");
      expect(result.conflictState).toBe("none");
      expect(result.lastSyncAt).toBeDefined();
    });

    it("should set merge_annotations strategy", () => {
      const doc = createTestDoc();
      const result = service.applyResolution(doc, "merge_annotations");
      expect(result.conflictState).toBe("none");
      expect(result.resolutionStrategy).toBe("merge_annotations");
    });

    it("should set deferred state for defer action", () => {
      const doc = createTestDoc();
      const result = service.applyResolution(doc, "defer");
      expect(result.conflictState).toBe("deferred");
    });

    it("should warn for unknown action", () => {
      const doc = createTestDoc();
      const result = service.applyResolution(doc, "unknown_action");
      expect(result).toBeNull();
    });

    it("should preserve existing document properties", () => {
      const doc = createTestDoc();
      const result = service.applyResolution(doc, "merge_annotations");
      expect(result.key).toBe("doc-1");
      expect(result.zoteroItemKey).toBe("ITEM1");
      expect(result.rmDocumentId).toBe("rm-abc-123");
    });
  });

  describe("generateOperationsFromResolution", () => {
    it("should return null for missing doc", () => {
      expect(service.generateOperationsFromResolution(null, "use_zotero")).toBeNull();
    });

    it("should return null for missing action", () => {
      expect(service.generateOperationsFromResolution(createTestDoc(), null)).toBeNull();
    });

    it("should generate pushPdf operation for use_zotero", () => {
      const doc = createTestDoc();
      const ops = service.generateOperationsFromResolution(doc, "use_zotero");
      expect(Array.isArray(ops)).toBe(true);
      expect(ops.length).toBeGreaterThan(0);
      expect(ops[0].type).toBe("pushPdf");
      expect(ops[0].doc.rmDocumentId).toBe("rm-abc-123");
    });

    it("should generate pullPdf operation for use_remarkable", () => {
      const doc = createTestDoc();
      const ops = service.generateOperationsFromResolution(doc, "use_remarkable");
      expect(Array.isArray(ops)).toBe(true);
      expect(ops.length).toBeGreaterThan(0);
      expect(ops[0].type).toBe("pullPdf");
    });

    it("should generate updateAnnotations operation for merge_annotations", () => {
      const doc = createTestDoc();
      const ops = service.generateOperationsFromResolution(doc, "merge_annotations");
      expect(Array.isArray(ops)).toBe(true);
      expect(ops.length).toBeGreaterThan(0);
      expect(ops[0].type).toBe("updateAnnotations");
    });

    it("maps annotation conflict choices to annotation-only operations", () => {
      const doc = {
        ...createTestDoc(),
        conflictType: "annotation_concurrent_change",
      };
      const local = service.generateOperationsFromResolution(
        doc, "use_zotero"
      );
      const remote = service.generateOperationsFromResolution(
        doc, "use_remarkable"
      );
      const merge = service.generateOperationsFromResolution(
        doc, "merge_annotations"
      );

      expect(local[0]).toMatchObject({
        type: "updateAnnotations",
        doc: { annotationResolution: "prefer_zotero" },
      });
      expect(remote[0]).toMatchObject({
        type: "updateAnnotations",
        doc: { annotationResolution: "prefer_remarkable" },
      });
      expect(merge[0]).toMatchObject({
        type: "updateAnnotations",
        doc: { annotationResolution: "merge_annotations" },
      });
    });

    it("should return null for defer (no operations generated)", () => {
      const doc = createTestDoc();
      const ops = service.generateOperationsFromResolution(doc, "defer");
      // defer produces no operations, so returns null (not empty array)
      expect(ops).toBeNull();
    });

    it("should return null for unknown action", () => {
      const doc = createTestDoc();
      expect(service.generateOperationsFromResolution(doc, "unknown_action")).toBeNull();
    });

    it("should generate operations using zoteroAttachmentKey when key is missing", () => {
      const doc = {
        zoteroItemKey: "ITEM1",
        zoteroAttachmentKey: "ATT1",
        rmDocumentId: "rm-abc-123",
      };
      const ops = service.generateOperationsFromResolution(doc, "use_zotero");
      expect(ops[0].key).toBe("ATT1");
    });

    it("should generate operations using key when zoteroAttachmentKey is missing", () => {
      const doc = {
        key: "doc-1",
        zoteroItemKey: "ITEM1",
        rmDocumentId: "rm-abc-123",
      };
      const ops = service.generateOperationsFromResolution(doc, "use_zotero");
      expect(ops[0].key).toBe("doc-1");
    });

    it("should return null for use_zotero when no attachment key available", () => {
      const doc = {
        zoteroItemKey: "ITEM1",
        rmDocumentId: "rm-abc-123",
      };
      const ops = service.generateOperationsFromResolution(doc, "use_zotero");
      expect(ops).toBeNull();
    });

    it("should return null for use_remarkable when no attachment key available", () => {
      const doc = {
        zoteroItemKey: "ITEM1",
        rmDocumentId: "rm-abc-123",
      };
      const ops = service.generateOperationsFromResolution(doc, "use_remarkable");
      expect(ops).toBeNull();
    });

    it("should return null for merge_annotations when no document identity", () => {
      const doc = {};
      const ops = service.generateOperationsFromResolution(doc, "merge_annotations");
      expect(ops).toBeNull();
    });
  });

  describe("getAvailablePolicies", () => {
    it("should return all available policies", () => {
      const policies = service.getAvailablePolicies();
      expect(Array.isArray(policies)).toBe(true);
      expect(policies.length).toBe(5);
    });

    it("should include all expected policy values", () => {
      const policies = service.getAvailablePolicies();
      const values = policies.map((p) => p.value);

      expect(values).toContain("ask");
      expect(values).toContain("keep_zotero");
      expect(values).toContain("keep_rm");
      expect(values).toContain("merge_annotations");
      expect(values).toContain("defer");
    });

    it("should include labels for each policy", () => {
      const policies = service.getAvailablePolicies();
      policies.forEach((policy) => {
        expect(policy.value).toBeDefined();
        expect(policy.label).toBeDefined();
      });
    });
  });

  describe("integration: resolve + applyResolution", () => {
    it("should produce consistent results for keep_zotero flow", () => {
      const doc = createTestDoc();
      const resolution = service.resolve(doc, "keep_zotero");
      expect(resolution.resolved).toBe(true);

      const applied = service.applyResolution(doc, resolution.action);
      expect(applied.conflictState).toBe("none");
    });

    it("should produce consistent results for merge_annotations flow", () => {
      const doc = createTestDoc();
      const resolution = service.resolve(doc, "merge_annotations");
      expect(resolution.resolved).toBe(true);

      const applied = service.applyResolution(doc, resolution.action);
      expect(applied.conflictState).toBe("none");
    });

    it("should produce consistent results for defer flow", () => {
      const doc = createTestDoc();
      const resolution = service.resolve(doc, "defer");
      expect(resolution.resolved).toBe(false);

      const applied = service.applyResolution(doc, resolution.action);
      expect(applied.conflictState).toBe("deferred");
    });

    it("should generate operations that match resolution action", () => {
      const doc = createTestDoc();
      // Policy is "keep_rm", action will be "use_remarkable"
      const resolution = service.resolve(doc, "keep_rm");
      expect(resolution.resolved).toBe(true);
      expect(resolution.action).toBe("use_remarkable");

      const ops = service.generateOperationsFromResolution(doc, resolution.action);
      expect(ops[0].type).toBe("pullPdf");
    });
  });

  describe("edge cases", () => {
    it("should handle doc with only key field for use_zotero", () => {
      const doc = { key: "doc-1" };
      const ops = service.generateOperationsFromResolution(doc, "use_zotero");
      expect(ops).not.toBeNull();
      expect(ops[0].key).toBe("doc-1");
    });

    it("should handle doc with only zoteroItemKey for merge_annotations", () => {
      const doc = { zoteroItemKey: "ITEM1" };
      const ops = service.generateOperationsFromResolution(doc, "merge_annotations");
      expect(ops).toBeNull(); // needs rmDocumentId too
    });

    it("should handle doc with all fields for merge_annotations", () => {
      const doc = createTestDoc();
      const ops = service.generateOperationsFromResolution(doc, "merge_annotations");
      expect(ops[0].doc.zoteroItemKey).toBe("ITEM1");
      expect(ops[0].doc.rmDocumentId).toBe("rm-abc-123");
    });

    it("should handle undefined logger gracefully", () => {
      const serviceNoLogger = createConflictResolutionService(undefined);
      const result = serviceNoLogger.resolve(createTestDoc(), "keep_zotero");
      expect(result.resolved).toBe(true);
    });

    it("should handle policy as number (falsy)", () => {
      const result = service.resolve(createTestDoc(), 0);
      expect(result.resolved).toBe(false);
    });

    it("should handle policy as empty string", () => {
      const result = service.resolve(createTestDoc(), "");
      expect(result.resolved).toBe(false);
    });
  });
});
