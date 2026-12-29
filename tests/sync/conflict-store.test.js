import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import createConflictStore from "../../src/sync/conflict-store.js";

describe("conflict-store", () => {
  const NOW = "2026-07-21T10:00:00.000Z";

  let data;
  let syncStore;
  let logger;
  let conflictStore;

  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(new Date(NOW));

    data = {};
    syncStore = {
      isInitialized: vi.fn(() => true),
      get: vi.fn((key, fallback) =>
        Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback
      ),
      set: vi.fn((key, value) => {
        data[key] = value;
      }),
    };
    logger = {
      warn: vi.fn(),
      error: vi.fn(),
    };

    conflictStore = createConflictStore(syncStore, logger);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("init", () => {
    it("creates the conflicts section when it does not exist", async () => {
      await conflictStore.init();

      expect(syncStore.set).toHaveBeenCalledWith("conflicts", {});
    });

    it("does not overwrite an existing conflicts section", async () => {
      data.conflicts = { "doc-1": { documentId: "doc-1" } };

      await conflictStore.init();

      expect(syncStore.set).not.toHaveBeenCalled();
    });

    it("surfaces initialization failures", async () => {
      syncStore.get.mockImplementation(() => {
        throw new Error("read failed");
      });

      await expect(conflictStore.init()).rejects.toThrow("read failed");
    });
  });

  describe("validateConflict", () => {
    it("accepts a valid conflict", () => {
      expect(
        conflictStore.validateConflict({
          documentId: "doc-1",
          type: "both_modified",
          status: "pending",
          resolution: { strategy: "keep-local" },
        })
      ).toEqual({ valid: true, errors: [] });
    });

    it("accepts all supported statuses regardless of case", () => {
      for (const status of ["PENDING", "resolved", "Deferred"]) {
        expect(
          conflictStore.validateConflict({
            documentId: "doc-1",
            type: "both_modified",
            status,
          }).valid
        ).toBe(true);
      }
    });

    it("rejects a non-object value", () => {
      expect(conflictStore.validateConflict(null)).toEqual({
        valid: false,
        errors: ["Conflict record must be an object"],
      });
    });

    it("reports all invalid fields", () => {
      const result = conflictStore.validateConflict({
        documentId: "",
        type: 123,
        status: "ignored",
        resolution: "keep-local",
      });

      expect(result.valid).toBe(false);
      expect(result.errors).toEqual([
        "documentId must be a non-empty string",
        "type must be a non-empty string",
        "status must be one of: PENDING, RESOLVED, DEFERRED",
        "resolution must be an object if provided",
      ]);
    });
  });

  describe("saveConflict", () => {
    it("saves a new pending conflict and creates its history", () => {
      conflictStore.saveConflict({
        documentId: "doc-1",
        type: "both_modified",
        description: "Local and remote versions changed",
      });

      expect(data.conflicts["doc-1"]).toEqual({
        documentId: "doc-1",
        type: "both_modified",
        description: "Local and remote versions changed",
        status: "pending",
        createdAt: NOW,
        updatedAt: NOW,
        history: [
          {
            timestamp: NOW,
            status: "pending",
            type: "both_modified",
            description: "Local and remote versions changed",
          },
        ],
      });
      expect(syncStore.set).toHaveBeenCalledWith("conflicts", data.conflicts);
    });

    it("merges an existing conflict and preserves createdAt", () => {
      data.conflicts = {
        "doc-1": {
          documentId: "doc-1",
          type: "old_type",
          status: "deferred",
          createdAt: "2026-07-01T08:00:00.000Z",
          history: [],
        },
      };

      conflictStore.saveConflict({
        documentId: "doc-1",
        type: "new_type",
      });

      expect(data.conflicts["doc-1"]).toMatchObject({
        type: "new_type",
        status: "deferred",
        createdAt: "2026-07-01T08:00:00.000Z",
        updatedAt: NOW,
      });
      expect(data.conflicts["doc-1"].history).toHaveLength(1);
    });

    it("rejects an invalid record without persisting it", () => {
      expect(() => conflictStore.saveConflict({})).toThrow(
        "Invalid conflict record: documentId must be a non-empty string, type must be a non-empty string"
      );
      expect(data.conflicts).toBeUndefined();
    });

    it("keeps only the 20 most recent history entries", () => {
      data.conflicts = {
        "doc-1": {
          documentId: "doc-1",
          type: "both_modified",
          history: Array.from({ length: 20 }, (_, index) => ({ index })),
        },
      };

      conflictStore.saveConflict({
        documentId: "doc-1",
        type: "both_modified",
      });

      expect(data.conflicts["doc-1"].history).toHaveLength(20);
      expect(data.conflicts["doc-1"].history[0]).toEqual({ index: 1 });
      expect(data.conflicts["doc-1"].history[19]).toMatchObject({
        status: "pending",
        type: "both_modified",
      });
    });

    it("logs an error when saving fails", () => {
      syncStore.get.mockImplementation(() => {
        throw new Error("storage unavailable");
      });

      expect(() =>
        conflictStore.saveConflict({ documentId: "doc-1", type: "test" })
      ).toThrow("storage unavailable");

      expect(logger.error).toHaveBeenCalledWith(
        "Failed to save conflict: storage unavailable"
      );
    });
  });

  describe("state transitions", () => {
    beforeEach(() => {
      data.conflicts = {
        "doc-1": {
          documentId: "doc-1",
          type: "both_modified",
          status: "pending",
          createdAt: "2026-07-01T08:00:00.000Z",
          history: [],
        },
      };
    });

    it("resolves a conflict and records the resolution", () => {
      const resolution = { strategy: "keep-remote" };

      conflictStore.resolveConflict("doc-1", resolution);

      expect(data.conflicts["doc-1"]).toMatchObject({
        status: "resolved",
        resolution,
        resolvedAt: NOW,
        updatedAt: NOW,
      });
      expect(data.conflicts["doc-1"].history).toEqual([
        { timestamp: NOW, status: "resolved", resolution },
      ]);
    });

    it("defers a conflict with a reason", () => {
      conflictStore.deferConflict("doc-1", { reason: "Needs review" });

      expect(data.conflicts["doc-1"]).toMatchObject({
        status: "deferred",
        deferredAt: NOW,
        deferReason: "Needs review",
        updatedAt: NOW,
      });
      expect(data.conflicts["doc-1"].history).toEqual([
        {
          timestamp: NOW,
          status: "deferred",
          reason: "Needs review",
        },
      ]);
    });

    it("defers a conflict without options", () => {
      conflictStore.deferConflict("doc-1");

      expect(data.conflicts["doc-1"].deferReason).toBeNull();
    });

    it.each([
      [new Error("merge failed"), "merge failed"],
      ["invalid target", "invalid target"],
    ])("records a resolution failure for %p", (error, expectedMessage) => {
      conflictStore.recordResolutionFailure("doc-1", error);

      expect(data.conflicts["doc-1"].status).toBe("pending");
      expect(data.conflicts["doc-1"].updatedAt).toBe(NOW);
      expect(data.conflicts["doc-1"].history).toEqual([
        {
          timestamp: NOW,
          status: "resolution_failed",
          error: expectedMessage,
        },
      ]);
    });

    it.each([
      ["resolveConflict", { strategy: "keep-local" }],
      ["deferConflict", { reason: "later" }],
      ["recordResolutionFailure", new Error("failed")],
    ])(
      "does nothing when %s receives an unknown document",
      (method, argument) => {
        syncStore.set.mockClear();

        conflictStore[method]("missing", argument);

        expect(syncStore.set).not.toHaveBeenCalled();
      }
    );
  });

  describe("queries and deletion", () => {
    beforeEach(() => {
      data.conflicts = {
        "doc-1": {
          documentId: "doc-1",
          type: "both_modified",
          status: "pending",
          history: [
            { timestamp: "2026-07-01T08:00:00.000Z", status: "pending" },
            { timestamp: "2026-07-02T08:00:00.000Z", status: "deferred" },
          ],
        },
        "doc-2": {
          documentId: "doc-2",
          type: "deleted_remotely",
          status: "deferred",
        },
        "doc-3": {
          documentId: "doc-3",
          type: "both_modified",
          status: "resolved",
        },
      };
    });

    it("returns all conflicts", () => {
      expect(conflictStore.getAllConflicts()).toEqual(
        Object.values(data.conflicts)
      );
    });

    it("returns conflicts for one document", () => {
      expect(conflictStore.getConflictsForDocument("doc-2")).toEqual([
        data.conflicts["doc-2"],
      ]);
      expect(conflictStore.getConflictsForDocument("missing")).toEqual([]);
    });

    it("returns history in reverse chronological insertion order without mutating it", () => {
      const originalHistory = [...data.conflicts["doc-1"].history];

      expect(conflictStore.getConflictHistory("doc-1")).toEqual([
        originalHistory[1],
        originalHistory[0],
      ]);
      expect(data.conflicts["doc-1"].history).toEqual(originalHistory);
      expect(conflictStore.getConflictHistory("missing")).toEqual([]);
    });

    it("counts conflicts by status", () => {
      expect(conflictStore.getPendingCount()).toBe(1);
      expect(conflictStore.getDeferredCount()).toBe(1);
      expect(conflictStore.getResolvedCount()).toBe(1);
    });

    it("deletes one conflict", () => {
      conflictStore.deleteConflict("doc-2");

      expect(data.conflicts["doc-2"]).toBeUndefined();
      expect(Object.keys(data.conflicts)).toEqual(["doc-1", "doc-3"]);
    });

    it("clears all conflicts", () => {
      conflictStore.clearAllConflicts();

      expect(data.conflicts).toEqual({});
    });
  });

  describe("read error fallbacks", () => {
    beforeEach(() => {
      syncStore.get.mockImplementation(() => {
        throw new Error("read failed");
      });
    });

    it.each([
      ["getAllConflicts", []],
      ["getConflictsForDocument", []],
      ["getConflictHistory", []],
      ["getPendingCount", 0],
      ["getDeferredCount", 0],
      ["getResolvedCount", 0],
    ])("%s returns its safe fallback", (method, expected) => {
      const argument = method.includes("Document") || method.includes("History")
        ? "doc-1"
        : undefined;

      expect(conflictStore[method](argument)).toEqual(expected);
      expect(logger.error).toHaveBeenCalled();
    });
  });

  it("exposes immutable statuses and schema version", () => {
    expect(conflictStore.getStatuses()).toEqual({
      PENDING: "pending",
      RESOLVED: "resolved",
      DEFERRED: "deferred",
    });
    expect(Object.isFrozen(conflictStore.getStatuses())).toBe(true);
    expect(createConflictStore.STATUS).toBe(conflictStore.getStatuses());
    expect(conflictStore.getSchemaVersion()).toBe(1);
  });
});
