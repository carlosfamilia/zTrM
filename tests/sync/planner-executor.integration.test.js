import { describe, expect, it, vi } from "vitest";
import createConflictDetector from "../../src/sync/conflict-detector.js";
import createSyncExecutor from "../../src/sync/sync-executor.js";
import createSyncPlanner from "../../src/sync/sync-planner.js";

describe("planner → executor contract", () => {
  it("executes and durably commits a planned initial upload", async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const detector = createConflictDetector(logger);
    const planner = createSyncPlanner(logger, detector);
    const plan = planner.planSync({
      zoteroSnapshots: [{
        libraryID: "1",
        zoteroItemKey: "ITEM",
        zoteroAttachmentKey: "PDF",
        title: "Paper",
        filename: "paper.pdf",
        pdfBytes: new Uint8Array([37, 80, 68, 70, 45]),
        pdfSha256: "a".repeat(64),
      }],
      rmSnapshots: [],
      committedState: {},
      unresolvedConflicts: {},
    });

    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0]).toMatchObject({
      type: "initialUpload",
      key: "1:ITEM:PDF",
      documentKey: "1:ITEM:PDF",
      doc: {
        zoteroItemKey: "ITEM",
        zoteroAttachmentKey: "PDF",
      },
    });

    const documentSyncService = {
      pushDocument: vi.fn().mockResolvedValue({
        type: "success",
        success: true,
        rmDocumentId: "RM-1",
        zoteroHash: "a".repeat(64),
      }),
    };
    const syncStore = {
      saveDocumentMapping: vi.fn(),
      save: vi.fn().mockResolvedValue(undefined),
      removeDocument: vi.fn(),
    };
    const executor = createSyncExecutor(
      logger,
      documentSyncService,
      { saveConflict: vi.fn() },
      syncStore
    );

    const result = await executor.execute(plan.operations);

    expect(result.failed).toEqual([]);
    expect(result.success).toHaveLength(1);
    expect(documentSyncService.pushDocument).toHaveBeenCalledWith(
      expect.objectContaining({ zoteroItemKey: "ITEM" })
    );
    expect(syncStore.saveDocumentMapping).toHaveBeenCalledWith(
      "1:ITEM:PDF",
      expect.objectContaining({
        rmDocumentId: "RM-1",
        zoteroHash: "a".repeat(64),
      })
    );
    expect(syncStore.save).toHaveBeenCalled();
  });
});
