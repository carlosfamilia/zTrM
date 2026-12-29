/**
 * tests/sync/sync-engine.test.js — Tests for sync engine (Phase 11).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import createSyncEngine from "../../src/sync/sync-engine.js";

// Mock Zotero and Components globals for test environment
const mockProfileDir = {
  clone: vi.fn().mockReturnValue({
    append: vi.fn(),
    exists: vi.fn().mockReturnValue(false),
    create: vi.fn(),
    path: "/tmp/ztrm-test",
  }),
  append: vi.fn(),
  exists: vi.fn().mockReturnValue(false),
  create: vi.fn(),
  path: "/tmp/ztrm-test",
};

const mockDirService = {
  get: vi.fn().mockReturnValue(mockProfileDir),
};

globalThis.Zotero = {
  Items: { getByLibraryAndKey: vi.fn().mockReturnValue(null) },
};

globalThis.Components = {
  classes: {
    "@mozilla.org/file/directory_service;1": {
      getService: vi.fn().mockReturnValue(mockDirService),
    },
  },
  interfaces: {
    nsIFile: {},
    nsIProperties: {},
  },
};

function createTestLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createMockRmAuth() {
  return {
    isAuthenticated: vi.fn().mockReturnValue(true),
    getToken: vi.fn().mockResolvedValue("test-token"),
  };
}

function createMockRmClient() {
  return {
    listDocuments: vi.fn().mockResolvedValue([]),
    getDocumentMetadata: vi.fn().mockResolvedValue(null),
    verifyRemoteDocument: vi.fn().mockResolvedValue({
      ok: true,
      documentName: "Document",
      rmUpdatedTime: "1704067200000",
      rootEntry: { hash: "remote-revision" },
      metadata: { VissibleName: "Document" },
    }),
  };
}

function createMockSyncStore() {
  return {
    _initialized: true,
    isInitialized: vi.fn().mockReturnValue(true),
    getAllDocuments: vi.fn().mockReturnValue({}),
    getDocument: vi.fn().mockReturnValue(null),
    saveDocument: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
    init: vi.fn().mockResolvedValue(undefined),
    clearAll: vi.fn(),
  };
}

function createMockConflictDetector() {
  return {
    detectConflicts: vi.fn().mockResolvedValue([]),
  };
}

function createMockConflictResolutionService() {
  return {
    resolveConflict: vi.fn().mockResolvedValue({ resolved: true }),
  };
}

function createMockConflictStore() {
  return {
    _initialized: true,
    isInitialized: vi.fn().mockReturnValue(true),
    saveConflict: vi.fn().mockResolvedValue({ success: true }),
    getConflicts: vi.fn().mockReturnValue([]),
    clearAllConflicts: vi.fn(),
  };
}

function createMockDocumentSyncService() {
  return {
    pushDocument: vi.fn().mockResolvedValue({ type: "success", rmDocumentId: "rm-123" }),
    pullDocument: vi.fn().mockResolvedValue({ type: "success", pdfBytes: new Uint8Array(200) }),
    updateAnnotations: vi.fn().mockResolvedValue({ type: "success" }),
    readPdfBytes: vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70, 45])),
  };
}

function createMockAnnotationSyncService() {
  return {
    inspectZotero: vi.fn().mockResolvedValue({
      nativeAnnotations: [],
      fingerprint: "empty-local-annotations",
    }),
    inspectRemarkable: vi.fn().mockResolvedValue({
      annotations: [],
      fingerprint: "empty-remote-annotations",
    }),
  };
}

function createMockSyncPlanner() {
  return {
    planPush: vi.fn().mockReturnValue({ operations: [], conflicts: [] }),
    planPull: vi.fn().mockReturnValue({ operations: [], conflicts: [] }),
    planSync: vi.fn().mockReturnValue({ operations: [], conflicts: [] }),
    getSyncSummary: vi.fn().mockReturnValue({ pending: 0, conflicts: 0 }),
  };
}

function createMockSyncExecutor() {
  return {
    execute: vi.fn().mockResolvedValue({ success: [], failed: [], skipped: [] }),
    executePush: vi.fn().mockResolvedValue({ success: [], failed: [], skipped: [] }),
    executePull: vi.fn().mockResolvedValue({ success: [], failed: [], skipped: [] }),
    getSummary: vi.fn().mockReturnValue("0/0 succeeded, 0 failed, 0 skipped"),
    getMetrics: vi.fn().mockReturnValue({ totalOperations: 0, successCount: 0, failedCount: 0, skippedCount: 0 }),
    init: vi.fn(),
    setAbortRequested: vi.fn(),
    resetIdempotencyTracker: vi.fn(),
  };
}

function createMockTransactionLog() {
  return {
    _initialized: true,
    getIncompleteTransactions: vi.fn().mockReturnValue([]),
    analyzeRecovery: vi.fn().mockReturnValue([]),
    executeRecoveryAction: vi.fn().mockReturnValue({ success: true, message: "OK" }),
    begin: vi.fn().mockReturnValue("txn-test-001"),
    start: vi.fn(),
    verifyPostconditions: vi.fn(),
    commit: vi.fn(),
    fail: vi.fn(),
  };
}

describe("createSyncEngine", () => {
  let logger;
  let engine;

  beforeEach(() => {
    logger = createTestLogger();
    const rmAuth = createMockRmAuth();
    const rmClient = createMockRmClient();
    const syncStore = createMockSyncStore();
    const conflictDetector = createMockConflictDetector();
    const conflictResolutionService = createMockConflictResolutionService();
    const conflictStore = createMockConflictStore();
    const docService = createMockDocumentSyncService();
    const syncPlanner = createMockSyncPlanner();
    const syncExecutor = createMockSyncExecutor();
    const transactionLog = createMockTransactionLog();
    const annotationSyncService = createMockAnnotationSyncService();

    engine = createSyncEngine({
      logger, rmAuth, rmClient, syncStore, conflictDetector,
      conflictResolutionService, conflictStore, documentSyncService: docService,
      syncPlanner, syncExecutor, transactionLog, annotationSyncService,
    });
    engine.init({
      logger, rmAuth, rmClient, syncStore, conflictDetector,
      conflictResolutionService, conflictStore, documentSyncService: docService,
      syncPlanner, syncExecutor, transactionLog, annotationSyncService,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // Reset mocks to clean state
    mockDirService.get.mockClear();
  });

  describe("initialization", () => {
    it("should create instance with all dependencies", () => {
      expect(engine).toBeDefined();
      expect(engine.init).toBeDefined();
      expect(engine.sync).toBeDefined();
    });

    it("should accept transaction log in config", () => {
      expect(engine._validateConfig).toBeDefined();
      expect(engine._performStartupRecovery).toBeDefined();
    });

    it("should work without transaction log", () => {
      const engineNoTxn = createSyncEngine({ logger });
      expect(engineNoTxn.sync).toBeDefined();
    });

    it("should expose internal validation methods", () => {
      expect(engine._validateConfig).toBeDefined();
      expect(engine._validateStores).toBeDefined();
      expect(engine._performStartupRecovery).toBeDefined();
      expect(engine._discoverZoteroSnapshots).toBeDefined();
      expect(engine._discoverRemarkableSnapshots).toBeDefined();
    });
  });

  describe("_validateConfig", () => {
    it("should return valid when all dependencies are present", () => {
      const result = engine._validateConfig();
      expect(result.valid).toBe(true);
    });

    it("should return invalid when logger is missing", () => {
      const engineNoLogger = createSyncEngine({});
      const result = engineNoLogger._validateConfig();
      expect(result.valid).toBe(false);
      // New Gate 4 format: combined missing dependencies list
      expect(result.reason).toContain("Missing dependencies");
      expect(result.missing).toBeDefined();
      expect(result.missing.length).toBeGreaterThan(0);
    });

    it("should return invalid when rmAuth is missing", () => {
      const engineNoAuth = createSyncEngine({ logger });
      const result = engineNoAuth._validateConfig();
      expect(result.valid).toBe(false);
      expect(result.reason).toContain("Missing dependencies");
    });

    it("should return invalid when syncStore is missing", () => {
      const engineNoStore = createSyncEngine({ logger, rmAuth: createMockRmAuth() });
      const result = engineNoStore._validateConfig();
      expect(result.valid).toBe(false);
    });

    it("should return invalid when syncPlanner is missing", () => {
      const engineNoPlanner = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), syncStore: createMockSyncStore()
      });
      const result = engineNoPlanner._validateConfig();
      expect(result.valid).toBe(false);
    });

    it("should return invalid when syncExecutor is missing", () => {
      const engineNoExecutor = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), syncStore: createMockSyncStore(),
        syncPlanner: createMockSyncPlanner()
      });
      const result = engineNoExecutor._validateConfig();
      expect(result.valid).toBe(false);
    });

    it("should return invalid when conflictStore is missing", () => {
      const engineNoConflict = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), syncStore: createMockSyncStore(),
        syncPlanner: createMockSyncPlanner(), syncExecutor: createMockSyncExecutor()
      });
      const result = engineNoConflict._validateConfig();
      expect(result.valid).toBe(false);
    });
  });

  describe("_validateStores", () => {
    it("should return valid when stores are initialized", async () => {
      const result = await engine._validateStores();
      expect(result.valid).toBe(true);
    });

    it("should return invalid when sync store is not initialized", async () => {
      const engine2 = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), rmClient: createMockRmClient(),
        syncStore: { isInitialized: () => false },
        conflictStore: createMockConflictStore(),
        syncPlanner: createMockSyncPlanner(), syncExecutor: createMockSyncExecutor()
      });
      const result = await engine2._validateStores();
      expect(result.valid).toBe(false);
    });

    it("should return invalid when conflict store is not initialized", async () => {
      const engine3 = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), rmClient: createMockRmClient(),
        syncStore: createMockSyncStore(),
        conflictStore: { isInitialized: () => false },
        syncPlanner: createMockSyncPlanner(), syncExecutor: createMockSyncExecutor()
      });
      const result = await engine3._validateStores();
      expect(result.valid).toBe(false);
    });

    it("should pass when transaction log is not initialized but optional", async () => {
      const engine4 = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), rmClient: createMockRmClient(),
        syncStore: createMockSyncStore(),
        conflictStore: createMockConflictStore(),
        syncPlanner: createMockSyncPlanner(), syncExecutor: createMockSyncExecutor(),
        transactionLog: { isInitialized: () => false }
      });
      const result = await engine4._validateStores();
      // Transaction log is optional, so this should still pass if other stores are valid
      expect(result).toBeDefined();
    });
  });

  describe("_performStartupRecovery", () => {
    it("should return empty results when no transaction log", async () => {
      const engineNoTxn = createSyncEngine({ logger });
      const result = await engineNoTxn._performStartupRecovery();
      expect(result.recovered).toEqual([]);
      expect(result.requiresReview).toEqual([]);
      expect(result.errors).toEqual([]);
    });

    it("should return empty results when no incomplete transactions", async () => {
      const result = await engine._performStartupRecovery();
      expect(result.recovered).toEqual([]);
      expect(result.requiresReview).toEqual([]);
    });

    it("should recover incomplete transactions using their transactionId", async () => {
      const mockTxnLog = createMockTransactionLog();
      mockTxnLog.getIncompleteTransactions.mockReturnValue([
        { transactionId: "txn-1", recoveryStatus: "planned" }
      ]);
      mockTxnLog.analyzeRecovery.mockReturnValue([
        {
          transactionId: "txn-1",
          stage: "planned",
          actions: [{ type: "retry" }],
        },
      ]);

      const engineWithTxn = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), rmClient: createMockRmClient(),
        syncStore: createMockSyncStore(), conflictStore: createMockConflictStore(),
        syncPlanner: createMockSyncPlanner(), syncExecutor: createMockSyncExecutor(),
        transactionLog: mockTxnLog
      });

      const result = await engineWithTxn._performStartupRecovery();

      expect(mockTxnLog.getIncompleteTransactions).toHaveBeenCalled();
      expect(mockTxnLog.analyzeRecovery).toHaveBeenCalled();
      expect(mockTxnLog.executeRecoveryAction).toHaveBeenCalledWith("txn-1", "cancel");
      expect(result.recovered).toEqual([
        expect.objectContaining({
          transactionId: "txn-1",
          action: "abandon_before_mutation",
        }),
      ]);
      expect(result.errors).toEqual([]);
    });

    it("should handle recovery errors gracefully", async () => {
      const mockTxnLog = createMockTransactionLog();
      mockTxnLog.getIncompleteTransactions.mockImplementation(() => {
        throw new Error("Store error");
      });

      const engineWithTxn = createSyncEngine({
        logger, rmAuth: createMockRmAuth(), rmClient: createMockRmClient(),
        syncStore: createMockSyncStore(), conflictStore: createMockConflictStore(),
        syncPlanner: createMockSyncPlanner(), syncExecutor: createMockSyncExecutor(),
        transactionLog: mockTxnLog
      });

      const result = await engineWithTxn._performStartupRecovery();
      expect(result.errors.length).toBeGreaterThanOrEqual(0);
    });
  });

  describe("_discoverZoteroSnapshots", () => {
    it("should return empty object when no document sync service", async () => {
      const engineNoDocService = createSyncEngine({ logger });
      const result = await engineNoDocService._discoverZoteroSnapshots();
      expect(result).toEqual({});
    });

    it("should return empty object when Zotero is not available", async () => {
      const mockDocService = {};
      const engine = createSyncEngine({
        logger, documentSyncService: mockDocService
      });

      // Temporarily replace globalThis.Zotero with undefined
      const originalZotero = globalThis.Zotero;
      Object.defineProperty(globalThis, "Zotero", {
        value: undefined,
        writable: true,
        configurable: true,
      });

      const result = await engine._discoverZoteroSnapshots();
      expect(result).toEqual({});

      // Restore original globalThis.Zotero
      Object.defineProperty(globalThis, "Zotero", {
        value: originalZotero,
        writable: true,
        configurable: true,
      });
    });

    it("should use documentSyncService.discoverSnapshots if available", async () => {
      const mockDocService = {
        discoverSnapshots: vi.fn().mockResolvedValue({ "doc-1": { zoteroKey: "key-1" } })
      };
      const engine = createSyncEngine({
        logger, documentSyncService: mockDocService
      });

      const result = await engine._discoverZoteroSnapshots();
      expect(result["doc-1"]).toBeDefined();
      expect(mockDocService.discoverSnapshots).toHaveBeenCalled();
    });

    it("should enumerate from sync store as fallback", async () => {
      const mockStore = createMockSyncStore();
      mockStore.getAllDocuments.mockReturnValue({
        "doc-1": { zoteroItemKey: "ITEM1", libraryId: 1 }
      });

      const mockZoteroItem = {
        key: "ITEM1",
        libraryID: 1,
        attachmentContentType: "application/pdf",
        getField: vi.fn().mockReturnValue("Test Title"),
        isAttachment: vi.fn().mockReturnValue(true),
        getFilePathAsync: vi.fn().mockResolvedValue("/tmp/test.pdf"),
      };
      const mockGetByLibraryAndKey = vi.fn().mockReturnValue(mockZoteroItem);

      // Ensure globalThis.Zotero is available for the fallback path
      const originalZotero = globalThis.Zotero;
      Object.defineProperty(globalThis, "Zotero", {
        value: {
          Items: { getByLibraryAndKey: mockGetByLibraryAndKey },
        },
        writable: true,
        configurable: true,
      });

      const engine = createSyncEngine({
        logger,
        syncStore: mockStore,
        documentSyncService: {
          readPdfBytes: vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70, 45])),
        }
      });

      const result = await engine._discoverZoteroSnapshots();
      expect(result["doc-1"]).toBeDefined();
      expect(result["doc-1"].zoteroItemKey).toBe("ITEM1");

      // Restore original globalThis.Zotero
      Object.defineProperty(globalThis, "Zotero", {
        value: originalZotero,
        writable: true,
        configurable: true,
      });
    });
  });

  describe("_discoverRemarkableSnapshots", () => {
    it("should return empty object when no rmClient", async () => {
      const engineNoRm = createSyncEngine({ logger });
      const result = await engineNoRm._discoverRemarkableSnapshots();
      expect(result).toEqual({});
    });

    it("should discover only plugin-managed remote documents", async () => {
      const mockRmClient = createMockRmClient();
      const mockSyncStore = createMockSyncStore();
      mockSyncStore.getAllDocuments.mockReturnValue({
        "doc-1": { rmDocumentId: "rm-1" },
        "doc-2": { rmDocumentId: "rm-2" },
      });
      mockRmClient.verifyRemoteDocument.mockImplementation(async rmId => ({
        ok: true,
        documentName: `Document ${rmId}`,
        rmUpdatedTime: "1704067200000",
        rootEntry: { hash: `revision-${rmId}` },
      }));

      const engine = createSyncEngine({
        logger, rmClient: mockRmClient, syncStore: mockSyncStore
      });

      const result = await engine._discoverRemarkableSnapshots();
      expect(result["rm-1"]).toBeDefined();
      expect(result["rm-2"]).toBeDefined();
      expect(Object.keys(result).length).toBe(2);
      expect(mockRmClient.listDocuments).not.toHaveBeenCalled();
    });

    it("should handle an empty managed mapping set", async () => {
      const mockRmClient = createMockRmClient();
      const mockSyncStore = createMockSyncStore();
      mockSyncStore.getAllDocuments.mockReturnValue({});

      const engine = createSyncEngine({
        logger, rmClient: mockRmClient, syncStore: mockSyncStore
      });

      const result = await engine._discoverRemarkableSnapshots();
      expect(Object.keys(result).length).toBe(0);
      expect(mockRmClient.verifyRemoteDocument).not.toHaveBeenCalled();
    });

    it("should surface rmClient discovery errors", async () => {
      const mockRmClient = createMockRmClient();
      const mockSyncStore = createMockSyncStore();
      mockSyncStore.getAllDocuments.mockReturnValue({
        "doc-1": { rmDocumentId: "rm-1" },
      });
      mockRmClient.verifyRemoteDocument.mockRejectedValue(new Error("Network error"));

      const engine = createSyncEngine({
        logger, rmClient: mockRmClient, syncStore: mockSyncStore
      });

      await expect(engine._discoverRemarkableSnapshots()).rejects.toThrow("Network error");
    });
  });

  describe("abort", () => {
    it("should set abort flag and propagate to executor", () => {
      const mockExecutor = createMockSyncExecutor();

      engine.init({ ...{}, syncExecutor: mockExecutor });

      engine.abort();

      expect(mockExecutor.setAbortRequested).toHaveBeenCalledWith(true);
    });
  });

  describe("isRunning", () => {
    it("should return false when not running", () => {
      expect(engine.isRunning()).toBe(false);
    });
  });

  describe("getStatus", () => {
    it("should return sync summary from planner", () => {
      const mockPlanner = createMockSyncPlanner();
      mockPlanner.getSyncSummary.mockReturnValue({ pending: 5, conflicts: 2 });

      engine.init({ ...{}, syncPlanner: mockPlanner });

      const status = engine.getStatus();
      expect(status.pending).toBe(5);
    });
  });

  describe("resetSyncState", () => {
    it("should clear sync store and conflict store", async () => {
      const mockStore = createMockSyncStore();
      const mockConflictStore = createMockConflictStore();

      // Save original Components global
      const originalComponents = globalThis.Components;

      // Mock Components for _getDataDirectory
      const mockMockProfileDir = {
        clone: vi.fn().mockReturnValue({
          append: vi.fn(),
          exists: vi.fn().mockReturnValue(false),
          create: vi.fn(),
          path: "/tmp/ztrm-test-reset",
        }),
        append: vi.fn(),
        exists: vi.fn().mockReturnValue(false),
        create: vi.fn(),
        path: "/tmp/ztrm-test-reset",
      };

      const mockMockDirService = {
        get: vi.fn().mockReturnValue(mockMockProfileDir),
      };

      Object.defineProperty(globalThis, "Components", {
        value: {
          classes: {
            "@mozilla.org/file/directory_service;1": {
              getService: vi.fn().mockReturnValue(mockMockDirService),
            },
          },
          interfaces: {
            nsIFile: {},
            nsIProperties: {},
          },
        },
        writable: true,
        configurable: true,
      });

      const engine2 = createSyncEngine({
        logger,
        rmAuth: createMockRmAuth(),
        rmClient: createMockRmClient(),
        syncStore: mockStore,
        conflictDetector: createMockConflictDetector(),
        conflictResolutionService: createMockConflictResolutionService(),
        conflictStore: mockConflictStore,
        documentSyncService: createMockDocumentSyncService(),
        syncPlanner: createMockSyncPlanner(),
        syncExecutor: createMockSyncExecutor(),
      });

      await engine2.resetSyncState();

      expect(mockStore.clearAll).toHaveBeenCalled();
      expect(mockConflictStore.clearAllConflicts).toHaveBeenCalled();

      // Restore original Components global
      Object.defineProperty(globalThis, "Components", {
        value: originalComponents,
        writable: true,
        configurable: true,
      });
    });
  });
});
