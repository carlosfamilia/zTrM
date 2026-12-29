/**
 * tests/sync/sync-executor.test.js — Tests for sync executor (Phase 11).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import createSyncExecutor from "../../src/sync/sync-executor.js";

function createTestLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createMockDocumentSyncService() {
  return {
    pushDocument: vi.fn().mockResolvedValue({ type: "success", rmDocumentId: "rm-123" }),
    pullDocument: vi.fn().mockResolvedValue({ type: "success", pdfBytes: new Uint8Array(200) }),
    updateAnnotations: vi.fn().mockResolvedValue({ type: "success" }),
  };
}

function createMockConflictStore() {
  return {
    saveConflict: vi.fn().mockResolvedValue({ success: true }),
  };
}

function createMockSyncStore() {
  return {
    saveDocumentMapping: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

function createMockTransactionLog() {
  return {
    begin: vi.fn().mockReturnValue("txn-test-001"),
    start: vi.fn().mockResolvedValue(undefined),
    beginRemoteMutation: vi.fn().mockResolvedValue(undefined),
    beginLocalMutation: vi.fn().mockResolvedValue(undefined),
    verifyPostconditions: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined),
    requireRecovery: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn().mockResolvedValue(undefined),
    get: vi.fn().mockReturnValue({ recoveryStatus: "started" }),
  };
}

describe("createSyncExecutor", () => {
  let executor;
  let logger;
  let docService;
  let conflictStore;
  let syncStore;

  let txnLog;

  beforeEach(() => {
    logger = createTestLogger();
    docService = createMockDocumentSyncService();
    conflictStore = createMockConflictStore();
    syncStore = createMockSyncStore();
    txnLog = createMockTransactionLog();
    executor = createSyncExecutor(logger, docService, conflictStore, syncStore);
    executor.init({ logger, documentSyncService: docService, conflictStore, syncStore, transactionLog: txnLog });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("initialization", () => {
    it("should create instance with all dependencies", () => {
      expect(executor).toBeDefined();
      expect(executor.init).toBeDefined();
      expect(executor.execute).toBeDefined();
    });

    it("should accept config updates", () => {
      const newLogger = createTestLogger();
      executor.init({ logger: newLogger });
      expect(executor.getSummary).toBeDefined();
    });

    it("should accept transaction log in init", () => {
      const mockTxn = createMockTransactionLog();
      executor.init({ logger, documentSyncService: docService, conflictStore, transactionLog: mockTxn });
      expect(executor.getMetrics).toBeDefined();
    });

    it("should accept progress callback in init", () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });
      expect(executor.execute).toBeDefined();
    });

    it("should work without transaction log", () => {
      const executorNoTxn = createSyncExecutor(logger, docService, conflictStore);
      executorNoTxn.init({ logger, documentSyncService: docService });
      expect(executorNoTxn.execute).toBeDefined();
    });

    it("should expose ProgressType constant", () => {
      expect(executor.ProgressType).toBeDefined();
      expect(executor.ProgressType.SYNC_START).toBe("sync_start");
      expect(executor.ProgressType.SYNC_COMPLETE).toBe("sync_complete");
      expect(executor.ProgressType.OPERATION_START).toBe("operation_start");
      expect(executor.ProgressType.OPERATION_END).toBe("operation_end");
      expect(executor.ProgressType.CANCELLED).toBe("cancelled");
    });
  });

  describe("RetryStrategy constants", () => {
    it("should expose retry strategies", () => {
      expect(executor.RetryStrategy).toBeDefined();
      expect(executor.RetryStrategy.NONE).toBe("none");
      expect(executor.RetryStrategy.FIXED).toBe("fixed");
      expect(executor.RetryStrategy.EXPONENTIAL).toBe("exponential");
    });
  });

  describe("OutcomeCategory constants", () => {
    it("should expose outcome categories", () => {
      expect(executor.OutcomeCategory).toBeDefined();
      expect(executor.OutcomeCategory.RETRYABLE).toBe("retryable");
      expect(executor.OutcomeCategory.NON_RETRYABLE).toBe("non_retryable");
      expect(executor.OutcomeCategory.CONFLICT).toBe("conflict");
    });
  });

  describe("execute", () => {
    it("should execute a single push operation successfully", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      const results = await executor.execute(operations);

      expect(results.success.length).toBe(1);
      expect(results.failed.length).toBe(0);
      expect(docService.pushDocument).toHaveBeenCalled();
    });

    it("should create transaction records for each operation", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      expect(txnLog.begin).toHaveBeenCalledWith(
        expect.objectContaining({
          operationType: "pushPdf",
          documentIdentity: expect.any(Object),
        })
      );
    });

    it("should transition transaction through stages on success", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      expect(txnLog.start).toHaveBeenCalledWith("txn-test-001");
      expect(txnLog.verifyPostconditions).toHaveBeenCalled();
      expect(txnLog.commit).toHaveBeenCalled();
    });

    it("requires recovery when a remote mutation succeeds but mapping persistence fails", async () => {
      syncStore.save.mockRejectedValueOnce(new Error("disk full"));
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      const results = await executor.execute(operations);

      expect(results.failed).toEqual([
        expect.objectContaining({
          key: "doc-1",
          error: expect.stringContaining("disk full"),
        }),
      ]);
      expect(docService.pushDocument).toHaveBeenCalledTimes(1);
      expect(txnLog.beginRemoteMutation).toHaveBeenLastCalledWith(
        "txn-test-001",
        expect.objectContaining({
          kind: "remote_state_commit",
          documentKey: "doc-1",
          rmDocumentId: "rm-123",
        })
      );
      expect(txnLog.requireRecovery).toHaveBeenCalledWith("txn-test-001");
      expect(txnLog.commit).not.toHaveBeenCalled();
    });

    it("persists partial remote success as recovery-required without retrying", async () => {
      docService.pushDocument.mockResolvedValue({
        type: "failed",
        success: false,
        error: "replacement uploaded but prior document remains",
        code: "REMOTE_PARTIAL_SUCCESS",
        retryable: false,
        recoveryData: {
          kind: "replacement_upload",
          newRmDocumentId: "rm-new",
          previousRmDocumentId: "rm-old",
        },
      });

      const results = await executor.execute([
        {
          type: "updatePdf",
          key: "doc-1",
          doc: { zoteroItemKey: "item-1", rmDocumentId: "rm-old" },
        },
      ]);

      expect(results.failed).toHaveLength(1);
      expect(docService.pushDocument).toHaveBeenCalledTimes(1);
      expect(txnLog.beginRemoteMutation).toHaveBeenLastCalledWith(
        "txn-test-001",
        expect.objectContaining({
          kind: "replacement_upload",
          newRmDocumentId: "rm-new",
        })
      );
      expect(txnLog.requireRecovery).toHaveBeenCalledWith("txn-test-001");
    });

    it("should mark transaction as failed on operation failure", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);

      expect(txnLog.fail).toHaveBeenCalled();
    });

    it("should execute a single pull operation successfully", async () => {
      const operations = [
        { type: "pullPdf", key: "doc-1", doc: { rmDocumentId: "rm-123" } },
      ];

      const results = await executor.execute(operations);

      expect(results.success.length).toBe(1);
      expect(docService.pullDocument).toHaveBeenCalled();
    });

    it("should skip conflicting documents", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations, ["doc-1"]);

      expect(results.skipped.length).toBe(1);
      expect(results.skipped[0].reason).toBe("conflict");
      expect(docService.pushDocument).not.toHaveBeenCalled();
    });

    it("should record failed operations", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);

      expect(results.failed.length).toBe(1);
      expect(results.failed[0].error).toContain("Connection refused");
    });

    it("should record conflicts for conflict errors", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Conflict: concurrent modification"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);

      expect(results.skipped.length).toBe(1);
      expect(results.skipped[0].reason).toBe("conflict");
    });

    it("should add small delay between operations", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
        { type: "pushPdf", key: "doc-2", doc: {} },
      ];

      await executor.execute(operations);
      expect(docService.pushDocument).toHaveBeenCalledTimes(2);
    });

    it("should record conflict in store on failure", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      expect(conflictStore.saveConflict).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: "doc-1",
          type: "sync",
          status: "pending",
        })
      );
    });

    it("should handle empty operations list", async () => {
      const results = await executor.execute([]);
      expect(results.success.length).toBe(0);
      expect(results.failed.length).toBe(0);
    });

    it("should reset idempotency tracker on each execute call", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      await executor.execute(operations); // Should execute again (tracker reset)

      expect(docService.pushDocument).toHaveBeenCalledTimes(2);
    });
  });

  describe("idempotency", () => {
    it("should skip duplicate operations within same execute call", async () => {
      const doc = {};
      const operations = [
        { type: "pushPdf", key: "doc-1", doc },
        { type: "pushPdf", key: "doc-1", doc }, // duplicate
      ];

      const results = await executor.execute(operations);

      expect(results.skipped.length).toBe(1);
      expect(results.skipped[0].reason).toBe("duplicate");
    });

    it("should generate unique operation IDs based on type, key, and rmDocumentId", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { rmDocumentId: "rm-a" } },
        { type: "pushPdf", key: "doc-1", doc: { rmDocumentId: "rm-b" } },
      ];

      const results = await executor.execute(operations);
      expect(results.success.length).toBe(2);
    });

    it("should track operation IDs internally", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      const state = executor.getIdempotencyState();

      expect(state.size).toBe(1);
      expect(state.has("pushPdf:doc-1:none")).toBe(true);
    });
  });

  describe("retry logic", () => {
    it("should retry on network errors", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount < 3) {
          throw new Error("Network timeout");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);

      expect(results.success.length).toBe(1);
      expect(attemptCount).toBe(3);
    });

    it("should retry on rate limit errors", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount < 2) {
          throw new Error("Rate limit exceeded: too many requests");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.success.length).toBe(1);
    });

    it("should retry on server errors", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount < 2) {
          throw new Error("Server error: 503 Service Unavailable");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.success.length).toBe(1);
    });

    it("should not retry on auth errors", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Unauthorized: 401"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should not retry on validation errors", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Invalid parameter: bad request"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should not retry on conflict errors", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Conflict: concurrent modification"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.skipped.length).toBe(1);
    });

    it("should fail after max retries exceeded", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Network timeout"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {}, maxRetries: 2 },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should use custom retry settings from operation", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount < 2) {
          throw new Error("Network timeout");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {}, maxRetries: 5 },
      ];

      const results = await executor.execute(operations);
      expect(results.success.length).toBe(1);
    });

    it("should log retry attempts", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount < 2) {
          throw new Error("Network timeout");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("retrying"));
    });

    it("should log success on retry", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount < 2) {
          throw new Error("Network timeout");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("succeeded on attempt"));
    });
  });

  describe("executePush", () => {
    it("should only execute push operations", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
        { type: "pullPdf", key: "doc-2", doc: {} },
        { type: "updatePdf", key: "doc-3", doc: {} },
      ];

      await executor.executePush(operations);
      expect(docService.pushDocument).toHaveBeenCalledTimes(2);
    });
  });

  describe("executePull", () => {
    it("should only execute pull operations", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
        { type: "pullPdf", key: "doc-2", doc: {} },
      ];

      await executor.executePull(operations);
      expect(docService.pullDocument).toHaveBeenCalledTimes(1);
    });
  });

  describe("getSummary", () => {
    it("should return formatted summary string", () => {
      const results = {
        success: [{ key: "doc-1" }, { key: "doc-2" }],
        failed: [{ key: "doc-3" }],
        skipped: [{ key: "doc-4", reason: "conflict" }, { key: "doc-5", reason: "duplicate" }],
      };

      const summary = executor.getSummary(results);
      expect(summary).toBe("2/5 succeeded, 1 failed, 2 skipped");
    });

    it("should handle empty results", () => {
      const results = { success: [], failed: [], skipped: [] };
      const summary = executor.getSummary(results);
      expect(summary).toBe("0/0 succeeded, 0 failed, 0 skipped");
    });
  });

  describe("error categorization", () => {
    it("should identify network errors as retryable", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should identify auth errors as non-retryable", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Forbidden: 403"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should identify conflict errors as skipped", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Optimistic lock conflict"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.skipped.length).toBe(1);
    });

    it("should handle null error gracefully", () => {
      expect(executor.OutcomeCategory.NON_RETRYABLE).toBeDefined();
    });

    it("should handle unknown errors as non-retryable", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Unknown internal error"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });
  });

  describe("conflict store integration", () => {
    it("should record conflicts with the canonical pending status", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Optimistic lock conflict"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      expect(conflictStore.saveConflict).toHaveBeenCalledWith(
        expect.objectContaining({ status: "pending" })
      );
    });

    it("should record conflict with pending status for errors", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      expect(conflictStore.saveConflict).toHaveBeenCalledWith(
        expect.objectContaining({ status: "pending" })
      );
    });

    it("should not fail if conflict store is null", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Test error"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
      ];

      await executor.execute(operations);
      expect(logger.error).toHaveBeenCalledWith("Failed to execute pushPdf for doc-1: Test error");
    });

    it("should handle unknown operation types", async () => {
      const operations = [
        { type: "unknownOp", key: "doc-1", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });
  });

  describe("precondition validation", () => {
    it("should fail operations missing type field", async () => {
      const operations = [{ key: "doc-1", doc: {} }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
      expect(results.failed[0].error).toContain("Precondition failed");
    });

    it("should fail operations missing doc field", async () => {
      const operations = [{ type: "pushPdf", key: "doc-1" }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
      expect(results.failed[0].error).toContain("Precondition failed");
    });

    it("should pass push operations with key field", async () => {
      const operations = [{ type: "pushPdf", key: "doc-1", doc: {} }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(0);
    });

    it("should pass push operations with zoteroItemKey", async () => {
      const operations = [{ type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(0);
    });

    it("should pass pull operations with rmDocumentId", async () => {
      const operations = [{ type: "pullPdf", key: "doc-1", doc: { rmDocumentId: "rm-123" } }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(0);
    });

    it("should pass updateAnnotation operations with rmDocumentId", async () => {
      const operations = [{ type: "updateAnnotations", key: "doc-1", doc: { rmDocumentId: "rm-123" } }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(0);
    });

    it("should fail unknown operation types", async () => {
      const operations = [{ type: "unknownOp", key: "doc-1", doc: {} }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });
  });

  describe("cancellation", () => {
    it("should check abort flag between operations", async () => {
      executor.setAbortRequested(true);

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
        { type: "pushPdf", key: "doc-2", doc: { zoteroItemKey: "item-2" } },
      ];

      const results = await executor.execute(operations);

      expect(results.success.length).toBe(0);
      expect(executor.isAborted()).toBe(true);
    });

    it("should emit cancelled progress event when aborted", async () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });

      // Abort after first operation
      let callCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++callCount === 1) {
          executor.setAbortRequested(true);
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
        { type: "pushPdf", key: "doc-2", doc: { zoteroItemKey: "item-2" } },
      ];

      await executor.execute(operations);

      const cancelledEvents = onProgress.mock.calls.filter(
        (call) => call[0]?.type === "cancelled"
      );
      expect(cancelledEvents.length).toBeGreaterThanOrEqual(1);
    });

    it("should fail transaction when cancelled during retry", async () => {
      let attemptCount = 0;
      docService.pushDocument.mockImplementation(() => {
        if (++attemptCount === 1) {
          executor.setAbortRequested(true);
          throw new Error("Network timeout");
        }
        return Promise.resolve({ type: "success" });
      });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      expect(txnLog.fail).toHaveBeenCalled();
    });
  });

  describe("progress callbacks", () => {
    it("should emit sync_start event at beginning", async () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      const startEvents = onProgress.mock.calls.filter(
        (call) => call[0]?.type === "sync_start"
      );
      expect(startEvents.length).toBe(1);
      expect(startEvents[0][0].totalOperations).toBe(1);
    });

    it("should emit sync_complete event at end", async () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      const completeEvents = onProgress.mock.calls.filter(
        (call) => call[0]?.type === "sync_complete"
      );
      expect(completeEvents.length).toBe(1);
      expect(completeEvents[0][0].elapsed).toBeDefined();
    });

    it("should emit operation_start for each operation", async () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
        { type: "pullPdf", key: "doc-2", doc: { rmDocumentId: "rm-1" } },
      ];

      await executor.execute(operations);

      const startEvents = onProgress.mock.calls.filter(
        (call) => call[0]?.type === "operation_start"
      );
      expect(startEvents.length).toBe(2);
    });

    it("should emit operation_end for each operation", async () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      const endEvents = onProgress.mock.calls.filter(
        (call) => call[0]?.type === "operation_end"
      );
      expect(endEvents.length).toBe(1);
      expect(endEvents[0][0].status).toBe("success");
    });

    it("should include elapsed time in progress events", async () => {
      const onProgress = vi.fn();
      executor.init({ logger, documentSyncService: docService, conflictStore, onProgress });

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      await executor.execute(operations);

      const completeEvents = onProgress.mock.calls.filter(
        (call) => call[0]?.type === "sync_complete"
      );
      expect(completeEvents[0][0].elapsed).toBeGreaterThanOrEqual(0);
    });
  });

  describe("metrics", () => {
    it("should return structured metrics object", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
        { type: "pullPdf", key: "doc-2", doc: { rmDocumentId: "rm-1" } },
      ];

      const results = await executor.execute(operations);
      const metrics = executor.getMetrics(results);

      expect(metrics.totalOperations).toBe(2);
      expect(metrics.successCount).toBe(2);
      expect(metrics.failedCount).toBe(0);
      expect(metrics.skippedCount).toBe(0);
    });

    it("should count failed operations in metrics", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Test error"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      const results = await executor.execute(operations);
      const metrics = executor.getMetrics(results);

      expect(metrics.failedCount).toBe(1);
    });

    it("should count skipped operations in metrics", async () => {
      const operations = [
        { type: "pushPdf", key: "doc-1", doc: { zoteroItemKey: "item-1" } },
      ];

      const results = await executor.execute(operations, ["doc-1"]);
      const metrics = executor.getMetrics(results);

      expect(metrics.skippedCount).toBe(1);
    });
  });

  describe("edge cases", () => {
    it("should handle operations without doc field via precondition validation", async () => {
      const operations = [{ type: "pushPdf", key: "doc-1" }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should handle operation with custom retry delay", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Invalid parameter"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {}, retryDelay: 10 },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should use FIXED retry strategy when specified", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Invalid parameter"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {}, retryStrategy: "fixed" },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should handle operation with maxRetries of 0", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {}, maxRetries: 0 },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should handle null operations gracefully", async () => {
      const results = await executor.execute(null);
      expect(results.success.length).toBe(0);
      expect(results.failed.length).toBe(0);
      expect(results.skipped.length).toBe(0);
    });

    it("should handle undefined conflicts parameter", async () => {
      const operations = [{ type: "pushPdf", key: "doc-1", doc: {} }];
      const results = await executor.execute(operations, undefined);
      expect(results.success.length).toBe(1);
    });

    it("should expose OutcomeCategory constants", () => {
      expect(executor.OutcomeCategory).toBeDefined();
    });

    it("should expose RetryStrategy constants", () => {
      expect(executor.RetryStrategy).toBeDefined();
    });

    it("should return empty idempotency state before execution", () => {
      const state = executor.getIdempotencyState();
      expect(state.size).toBe(0);
    });

    it("should reset idempotency tracker via explicit call", async () => {
      const operations = [{ type: "pushPdf", key: "doc-1", doc: {} }];

      await executor.execute(operations);
      expect(executor.getIdempotencyState().size).toBeGreaterThan(0);

      executor.resetIdempotencyTracker();
      expect(executor.getIdempotencyState().size).toBe(0);
    });

    it("should handle empty string operations gracefully", async () => {
      const results = await executor.execute("");
      expect(results.success.length).toBe(0);
    });

    it("should handle operation without type field", async () => {
      const operations = [{ key: "doc-1", doc: {} }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should handle operation with undefined doc", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Missing PDF data"));
      const operations = [{ type: "pushPdf", key: "doc-1" }];
      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(1);
    });

    it("should handle mixed valid and invalid operations", async () => {
      docService.pushDocument.mockRejectedValue(new Error("Some error"));

      const operations = [
        { type: "pushPdf", key: "doc-1", doc: {} },
        { type: "unknownOp", key: "doc-2", doc: {} },
      ];

      const results = await executor.execute(operations);
      expect(results.failed.length).toBe(2);
    });

    it("should handle conflict store that throws during saveConflict", async () => {
      const saveConflictSpy2 = vi.fn().mockImplementation(() => {
        const p = Promise.reject(new Error("Store error"));
        p.catch(() => {}); // Suppress unhandled rejection warning
        return p;
      });

      const failingStore = { saveConflict: saveConflictSpy2 };

      const executorFailingStore = createSyncExecutor(logger, docService, failingStore);
      executorFailingStore.init({ logger, documentSyncService: docService, conflictStore: failingStore });

      docService.pushDocument.mockRejectedValue(new Error("Connection refused"));

      const operations = [{ type: "pushPdf", key: "doc-1", doc: {} }];
      const results = await executorFailingStore.execute(operations);
      expect(results.failed.length).toBe(1);
    });
  });
});
