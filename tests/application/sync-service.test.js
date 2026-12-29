import { beforeEach, describe, expect, it, vi } from "vitest";
import createSyncService from "../../src/application/sync-service.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("application sync service", () => {
  let logger;
  let syncEngine;
  let notificationManager;

  beforeEach(() => {
    logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    syncEngine = {
      sync: vi.fn().mockResolvedValue({
        success: [],
        failed: [],
        skipped: [],
        conflicts: [],
        cancelled: false,
      }),
      abort: vi.fn(),
      getStatus: vi.fn().mockReturnValue({ active: 0 }),
    };
    notificationManager = {
      showProgress: vi.fn(),
      showSyncResults: vi.fn(),
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };
  });

  function create(overrides = {}) {
    return createSyncService({
      logger,
      syncEngine,
      notificationManager,
      ...overrides,
    });
  }

  it.each([
    [{ success: [{ operation: "initialUpload" }] }, "Upload successful."],
    [{ success: [{ operation: "updatePdf" }] }, "Upload successful."],
    [{ unchangedCount: 1 }, "Everything is up to date."],
    [{ unchangedCount: 1, needsAttention: true }, "Some documents need attention."],
    [{ reconciliationResults: { collectionsInspected: 1, pdfsDiscovered: 0 } }, "No PDFs found"],
  ])("shares sync feedback for %j", async (changes, message) => {
    syncEngine.sync.mockResolvedValue({
      success: [], zoteroSnapshots: { doc: {} },
      reconciliationResults: { collectionsInspected: 1, pdfsDiscovered: 1 },
      ...changes,
    });
    const result = await create().sync();
    expect(result.syncMessage || result.syncNotice).toContain(message);
    expect(notificationManager.showSyncResults).toHaveBeenCalledWith(result);
  });

  it("reports a successful cycle through the application-facing API", async () => {
    const service = create();
    const onComplete = vi.fn();
    service.onComplete(onComplete);

    const result = await service.sync();

    expect(result.failed).toEqual([]);
    expect(notificationManager.showSyncResults).toHaveBeenCalledWith(result);
    expect(onComplete).toHaveBeenCalledWith(result);
  });

  it("aborts active work and suppresses stale UI updates after destroy", async () => {
    const pending = deferred();
    syncEngine.sync.mockReturnValue(pending.promise);
    const service = create();

    const syncPromise = service.sync();
    service.destroy();
    pending.resolve({
      success: [],
      failed: [],
      skipped: [],
      conflicts: [],
      cancelled: true,
    });
    await syncPromise;

    expect(syncEngine.abort).toHaveBeenCalled();
    expect(notificationManager.showSyncResults).not.toHaveBeenCalled();
  });

  it("rejects new sync requests after disposal", async () => {
    const service = create();
    service.destroy();

    await expect(service.sync()).rejects.toThrow("Sync service has been disposed");
    expect(syncEngine.sync).not.toHaveBeenCalled();
  });

  it("persists recovery conflicts without opening automatic resolution UI", async () => {
    const conflict = {
      documentId: "doc-1",
      type: "recovery",
      status: "pending",
    };
    syncEngine.sync.mockResolvedValue({
      success: [],
      failed: [],
      skipped: [],
      conflicts: [conflict],
    });
    const conflictStore = {
      saveConflict: vi.fn().mockResolvedValue(undefined),
    };
    const conflictDialog = {
      show: vi.fn(),
    };
    const service = create({
      syncExecutor: { execute: vi.fn() },
      conflictStore,
      conflictResolutionService: {},
      conflictDialog,
    });

    await service.sync();

    expect(conflictStore.saveConflict).toHaveBeenCalledWith(conflict);
    expect(conflictDialog.show).not.toHaveBeenCalled();
  });

  it("reopens an already-recorded conflict so it can be resolved", async () => {
    const conflict = {
      documentId: "doc-1",
      key: "doc-1",
      type: "sync",
      reason: "existing_unresolved_conflict",
    };
    const storedConflict = {
      ...conflict,
      status: "pending",
      snapshot: { zotero: {}, remarkable: {}, committedState: {} },
    };
    syncEngine.sync.mockResolvedValue({
      success: [], failed: [], skipped: [], conflicts: [conflict],
    });
    const conflictStore = {
      saveConflict: vi.fn(),
      deferConflict: vi.fn(),
      getConflictsForDocument: vi.fn(() => [storedConflict]),
    };
    const conflictDialog = { show: vi.fn().mockResolvedValue(null) };
    const service = create({
      syncExecutor: { execute: vi.fn() },
      conflictStore,
      conflictResolutionService: {},
      conflictDialog,
    });

    await service.sync();

    expect(conflictDialog.show).toHaveBeenCalledWith(storedConflict);
    expect(conflictStore.saveConflict).toHaveBeenCalledWith(expect.objectContaining({
      documentId: "doc-1",
    }));
  });
});
