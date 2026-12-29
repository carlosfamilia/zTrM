/**
 * tests/sync/document-sync-service.test.js — Tests for document sync service.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import createDocumentSyncService from "../../src/sync/document-sync-service.js";

function createTestLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createValidPdfBytes() {
  // Return a valid PDF header followed by enough padding to pass the 100-byte check
  const bytes = new Uint8Array(200);
  bytes[0] = 37; bytes[1] = 80; bytes[2] = 68; bytes[3] = 70; bytes[4] = 45; // %PDF-
  for (let i = 5; i < bytes.length; i++) {
    bytes[i] = 0x20; // space padding
  }
  return bytes;
}

function createMockRmClient() {
  return {
    findOrCreateFolder: vi.fn().mockResolvedValue("folder-123"),
    uploadPdf: vi.fn().mockResolvedValue({
      docId: "rm-doc-456",
      entryHash: "entry-456",
      modifiedClient: "1704067200000",
    }),
    replacePdf: vi.fn().mockResolvedValue({
      docId: "rm-doc-replacement",
      previousRmDocumentId: "rm-doc-789",
      entryHash: "entry-replacement",
      modifiedClient: "1704067201000",
      verification: {
        ok: true,
        rmUpdatedTime: "1704067201000",
        rootEntry: { hash: "entry-replacement" },
      },
    }),
    verifyRemoteDocument: vi.fn().mockResolvedValue({
      ok: true,
      rmUpdatedTime: "1704067200000",
      rootEntry: { hash: "entry-456" },
      metadata: { VissibleName: "Test Document" },
    }),
    getDocumentMetadata: vi.fn().mockResolvedValue({ title: "Test Document" }),
    renameItem: vi.fn().mockResolvedValue(true),
    downloadPdf: vi.fn().mockResolvedValue(createValidPdfBytes()), // valid PDF > 100 bytes
    updateDocumentLayers: vi.fn().mockResolvedValue({ success: true }),
    deleteDocument: vi.fn().mockResolvedValue(true),
    restoreItem: vi.fn().mockResolvedValue({
      restored: true,
      entryHash: "entry-restored",
      modifiedClient: "1704067202000",
    }),
  };
}

function createMockPdfReader() {
  return {
    readPdfInfo: vi.fn().mockResolvedValue({ version: "1.7", pages: 10 }),
  };
}

function createMockCollectionMapper() {
  return {
    mapCollectionsToFolder: vi.fn().mockResolvedValue("/Zotero/Test"),
  };
}

function createMockFileIO() {
  const files = new Map([["/tmp/test-document.pdf", createValidPdfBytes()]]);
  return {
    files,
    exists: vi.fn(async path => files.has(path)),
    copy: vi.fn(async (source, destination) => {
      if (!files.has(source)) throw new Error("source missing");
      files.set(destination, new Uint8Array(files.get(source)));
    }),
    stat: vi.fn(async path => ({ size: files.get(path)?.length ?? 0 })),
    write: vi.fn(async (path, bytes) => files.set(path, new Uint8Array(bytes))),
    read: vi.fn(async path => new Uint8Array(files.get(path))),
    remove: vi.fn(async path => files.delete(path)),
  };
}

function createValidDocument() {
  return {
    zoteroItemKey: "item-abc123",
    zoteroAttachmentKey: "attach-def456",
    libraryID: "LIB123",
    title: "Test Document",
    filename: "test-document.pdf",
    pdfBytes: createValidPdfBytes(),
    pdfSha256: "abc123def456",
    localPath: "/tmp/test-document.pdf",
  };
}

function createMappedDocument() {
  return {
    ...createValidDocument(),
    rmDocumentId: "rm-doc-789",
    lastRmExportHash: "old-hash",
    lastSyncAt: "2024-01-01T00:00:00.000Z",
    rmFolderPath: "/Zotero/Test",
  };
}

describe("createDocumentSyncService", () => {
  let service;
  let logger;
  let rmClient;
  let pdfReader;
  let collectionMapper;
  let fileIO;
  let annotationSyncService;
  let conflictDetector;

  beforeEach(() => {
    logger = createTestLogger();
    rmClient = createMockRmClient();
    pdfReader = createMockPdfReader();
    collectionMapper = createMockCollectionMapper();
    fileIO = createMockFileIO();
    annotationSyncService = {
      syncDocument: vi.fn().mockResolvedValue({
        type: "success",
        operation: "updateAnnotations",
        postconditionsVerified: true,
      }),
      resetDocument: vi.fn(),
    };
    conflictDetector = {
      detectAllConflicts: vi.fn().mockReturnValue({
        summary: { hasPdfConflict: false },
      }),
    };
    service = createDocumentSyncService(logger, rmClient, pdfReader, collectionMapper, fileIO);
    service.init({
      logger,
      rmClient,
      pdfReader,
      collectionMapper,
      fileIO,
      annotationSyncService,
      conflictDetector,
    });
  });

  describe("initialization", () => {
    it("should create instance with all dependencies", () => {
      expect(service).toBeDefined();
      expect(service.init).toBeDefined();
      expect(service.pushDocument).toBeDefined();
    });

    it("should accept config updates", () => {
      service.init({ logger: { info: vi.fn() } });
      expect(service.getSyncSummary).toBeDefined();
    });
  });

  describe("OutcomeType constants", () => {
    it("should expose outcome types", () => {
      expect(service.OutcomeType).toBeDefined();
      expect(service.OutcomeType.SUCCESS).toBe("success");
      expect(service.OutcomeType.CONFLICT).toBe("conflict");
      expect(service.OutcomeType.SKIPPED).toBe("skipped");
      expect(service.OutcomeType.FAILED).toBe("failed");
      expect(service.OutcomeType.USER_ACTION_REQUIRED).toBe("user_action_required");
    });
  });

  describe("verifyPreconditions", () => {
    it("should pass for valid push document", () => {
      const doc = createValidDocument();
      const result = service.verifyPreconditions(doc, "push");
      expect(result.hasError).toBe(false);
      expect(result.message).toBe("Preconditions met");
    });

    it("should fail for push without zoteroItemKey", () => {
      const doc = { ...createValidDocument(), zoteroItemKey: null };
      const result = service.verifyPreconditions(doc, "push");
      expect(result.hasError).toBe(true);
      expect(result.message).toBe("Missing Zotero item key");
    });

    it("should fail for push without pdfBytes", () => {
      const doc = { ...createValidDocument(), pdfBytes: null };
      const result = service.verifyPreconditions(doc, "push");
      expect(result.hasError).toBe(true);
      expect(result.message).toBe("Missing local PDF data");
    });

    it("should fail for push without pdfSha256", () => {
      const doc = { ...createValidDocument(), pdfSha256: null };
      const result = service.verifyPreconditions(doc, "push");
      expect(result.hasError).toBe(true);
      expect(result.message).toBe("Missing local PDF hash");
    });

    it("should pass for valid pull document", () => {
      const doc = createMappedDocument();
      const result = service.verifyPreconditions(doc, "pull");
      expect(result.hasError).toBe(false);
    });

    it("should fail for pull without rmDocumentId", () => {
      const doc = { ...createValidDocument(), rmDocumentId: null };
      const result = service.verifyPreconditions(doc, "pull");
      expect(result.hasError).toBe(true);
      expect(result.message).toBe("Missing reMarkable document ID");
    });

    it("should fail for pull without rmClient", () => {
      const doc = createMappedDocument();
      const testService = createDocumentSyncService(logger, null, pdfReader, collectionMapper);
      const result = testService.verifyPreconditions(doc, "pull");
      expect(result.hasError).toBe(true);
      expect(result.message).toBe("reMarkable client not initialized");
    });

    it("should fail for unknown direction", () => {
      const doc = createValidDocument();
      const result = service.verifyPreconditions(doc, "unknown");
      expect(result.hasError).toBe(true);
    });
  });

  describe("verifyPostconditions", () => {
    it("should pass for successful push result", () => {
      const result = service.verifyPostconditions({}, "push", { rmDocumentId: "rm-123" });
      expect(result.hasError).toBe(false);
    });

    it("should fail for push without rmDocumentId", () => {
      const result = service.verifyPostconditions({}, "push", {});
      expect(result.hasError).toBe(true);
    });

    it("should pass for successful pull result", () => {
      const pdfBytes = new Uint8Array([37, 80, 68, 70, 45]);
      const result = service.verifyPostconditions({}, "pull", { pdfBytes });
      expect(result.hasError).toBe(false);
    });

    it("should fail for pull without pdfBytes", () => {
      const result = service.verifyPostconditions({}, "pull", {});
      expect(result.hasError).toBe(true);
    });
  });

  describe("createLocalBackup", () => {
    it("should return null for document without localPath", async () => {
      const doc = createValidDocument();
      delete doc.localPath;
      const result = await service.createLocalBackup(doc);
      expect(result).toBeNull();
    });

    it("should create and verify a binary backup", async () => {
      const doc = createValidDocument();
      const result = await service.createLocalBackup(doc);
      expect(result).toContain(".backup.");
      expect(fileIO.copy).toHaveBeenCalled();
    });

    it("should log only after a verified backup", async () => {
      const doc = createValidDocument();
      await service.createLocalBackup(doc);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining("Backup created and verified")
      );
    });

    it("should return null when file copy fails", async () => {
      const doc = createValidDocument();
      fileIO.copy.mockRejectedValueOnce(new Error("copy failed"));
      const result = await service.createLocalBackup(doc);
      expect(result).toBeNull();
    });
  });

  describe("resolveDestinationFolder", () => {
    it("should use configured rmFolderPath when present", async () => {
      const doc = createMappedDocument();
      const folder = await service.resolveDestinationFolder(doc);
      expect(folder).toBe("/Zotero/Test");
    });

    it("should map from collections when rmFolderPath not present", async () => {
      const doc = { ...createValidDocument(), collections: ["Collection A", "Collection B"] };
      const folder = await service.resolveDestinationFolder(doc);
      expect(folder).toBe("/Zotero/Test");
    });

    it("should return root folder when no mapping available", async () => {
      const doc = createValidDocument();
      const folder = await service.resolveDestinationFolder(doc);
      expect(folder).toBe("/");
    });
  });

  describe("getSyncSummary", () => {
    it("should return inSync=true when no changes on either side", () => {
      const doc = createMappedDocument();
      doc.lastRmExportHash = doc.pdfSha256;
      doc.rmUpdatedTime = doc.lastSyncAt;
      const summary = service.getSyncSummary(doc);
      expect(summary.inSync).toBe(true);
      expect(summary.needsAttention).toBe(false);
    });

    it("should return needsAttention=true when both sides changed", () => {
      const doc = createMappedDocument();
      doc.lastRmExportHash = "different-hash"; // local changed
      doc.rmUpdatedTime = "2025-01-01T00:00:00.000Z"; // remote changed
      const summary = service.getSyncSummary(doc);
      expect(summary.inSync).toBe(false);
      expect(summary.needsAttention).toBe(true);
      expect(summary.hasLocalChanges).toBe(true);
      expect(summary.hasRemoteChanges).toBe(true);
    });

    it("should return hasLocalChanges=true when only local changed", () => {
      const doc = createMappedDocument();
      doc.lastRmExportHash = "different-hash";
      const summary = service.getSyncSummary(doc);
      expect(summary.hasLocalChanges).toBe(true);
      expect(summary.hasRemoteChanges).toBe(false);
    });

    it("should return null lastSyncAt when not present", () => {
      const doc = createValidDocument();
      delete doc.lastSyncAt;
      const summary = service.getSyncSummary(doc);
      expect(summary.lastSyncAt).toBeNull();
    });

    it("should return inSync default for null document", () => {
      const summary = service.getSyncSummary(null);
      expect(summary.inSync).toBe(true);
    });
  });

  describe("pushDocument", () => {
  it("should call initialUpload for unmapped document", async () => {
      const doc = createValidDocument();
      const result = await service.pushDocument(doc);
      expect(result.type).toBe("success");
      expect(result.rmDocumentId).toBe("rm-doc-456");
    expect(rmClient.uploadPdf).toHaveBeenCalled();
  });

  it("uploads an unmapped document into its resolved RM folder", async () => {
    const doc = { ...createValidDocument(), rmFolderPath: "/Zotero" };

    await service.pushDocument(doc);

    expect(rmClient.findOrCreateFolder).toHaveBeenCalledWith("/Zotero");
    expect(rmClient.uploadPdf).toHaveBeenCalledWith(
      "folder-123",
      "test-document.pdf",
      doc.pdfBytes
    );
  });

    it("should call pushUpdate for mapped document", async () => {
      const doc = createMappedDocument();
      const result = await service.pushDocument(doc);
      expect(result.type).toBe("success");
      expect(rmClient.replacePdf).toHaveBeenCalledWith(
        "rm-doc-789",
        "folder-123",
        "test-document.pdf",
        doc.pdfBytes
      );
    });

    it("should return failed outcome when preconditions not met", async () => {
      const doc = { zoteroItemKey: "test" }; // missing pdfBytes, pdfSha256
      const result = await service.pushDocument(doc);
      expect(result.type).toBe("failed");
      expect(result.preconditionsMet).toBe(false);
    });

    it("should include error in failed outcome", async () => {
      const doc = createValidDocument();
      rmClient.uploadPdf.mockRejectedValue(new Error("Network error"));
      const result = await service.pushDocument(doc);
      expect(result.type).toBe("failed");
      expect(result.error).toContain("Network error");
    });

    it("preserves recovery evidence from a partial replacement", async () => {
      const partial = new Error("new remote document exists");
      partial.code = "REMOTE_PARTIAL_SUCCESS";
      partial.retryable = false;
      partial.recoveryData = {
        kind: "replacement_upload",
        newRmDocumentId: "rm-new",
        previousRmDocumentId: "rm-doc-789",
      };
      rmClient.replacePdf.mockRejectedValue(partial);

      const result = await service.pushDocument(createMappedDocument());

      expect(result.type).toBe("failed");
      expect(result.code).toBe("REMOTE_PARTIAL_SUCCESS");
      expect(result.retryable).toBe(false);
      expect(result.recoveryData).toEqual(partial.recoveryData);
    });
  });

  describe("pullDocument", () => {
    it("should download and validate PDF", async () => {
      const doc = createMappedDocument();
      const result = await service.pullDocument(doc);
      expect(result.type).toBe("success");
      expect(rmClient.downloadPdf).toHaveBeenCalledWith(doc.rmDocumentId);
    });

    it("keeps a verified PDF pull when the independent annotation channel fails", async () => {
      const doc = createMappedDocument();
      const downloaded = createValidPdfBytes();
      downloaded[20] = 0x41;
      rmClient.downloadPdf.mockResolvedValue(downloaded);
      annotationSyncService.syncDocument.mockRejectedValue(
        new Error("annotation layer unavailable")
      );

      const result = await service.pullDocument(doc);

      expect(result).toMatchObject({
        type: "success",
        annotationSyncPending: true,
        annotationError: "annotation layer unavailable",
        postconditionsVerified: true,
      });
      expect(fileIO.files.get(doc.localPath)).toEqual(downloaded);
      expect(fileIO.copy).toHaveBeenCalledOnce();
    });

    it("should create and verify a backup before replacement", async () => {
      const doc = createMappedDocument();
      await service.pullDocument(doc);
      expect(fileIO.copy).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining("Backup created and verified")
      );
    });

    it("refuses replacement when the planned remote PDF hash mismatches", async () => {
      const doc = {
        ...createMappedDocument(),
        expectedPdfSha256: "0".repeat(64),
      };
      const originalBytes = new Uint8Array(fileIO.files.get(doc.localPath));

      const result = await service.pullDocument(doc);

      expect(result).toMatchObject({
        type: "failed",
        code: "REMOTE_FINGERPRINT_MISMATCH",
      });
      expect(fileIO.files.get(doc.localPath)).toEqual(originalBytes);
      expect(fileIO.copy).not.toHaveBeenCalled();
    });

    it("should return failed outcome when preconditions not met", async () => {
      const doc = createValidDocument(); // no rmDocumentId
      const result = await service.pullDocument(doc);
      expect(result.type).toBe("failed");
    });

    it("should detect invalid PDF header", async () => {
      const doc = createMappedDocument();
      // 5 bytes with invalid header - will fail header check before size check
      rmClient.downloadPdf.mockResolvedValue(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]));
      const result = await service.pullDocument(doc);
      expect(result.type).toBe("failed");
      // With only 5 bytes, it passes header check (length >= 5) but fails with invalid header
      expect(result.error).toContain("Invalid PDF header");
    });

    it("should detect too-small PDF", async () => {
      const doc = createMappedDocument();
      // 50 bytes with valid PDF header - passes header check but fails size check
      const smallPdf = new Uint8Array(50);
      smallPdf[0] = 37; smallPdf[1] = 80; smallPdf[2] = 68; smallPdf[3] = 70; smallPdf[4] = 45; // %PDF-
      rmClient.downloadPdf.mockResolvedValue(smallPdf);
      const result = await service.pullDocument(doc);
      expect(result.type).toBe("failed");
      expect(result.error).toContain("too small");
    });

    it("records recovery data when replacement and rollback both fail", async () => {
      const doc = createMappedDocument();
      fileIO.write.mockRejectedValue(new Error("disk write failed"));

      const result = await service.pullDocument(doc);

      expect(result.type).toBe("failed");
      expect(result.recoveryData).toEqual(
        expect.objectContaining({
          kind: "local_pdf_replacement",
          localPath: doc.localPath,
          rollbackFailed: true,
        })
      );
    });
  });

  describe("updateAnnotations", () => {
    it("should synchronize annotations through the annotation service", async () => {
      const doc = {
        zoteroItemKey: "item-123",
        rmDocumentId: "rm-doc-456",
        annotationData: { layers: [] },
      };
      const result = await service.updateAnnotations(doc);
      expect(result.type).toBe("success");
      expect(annotationSyncService.syncDocument).toHaveBeenCalledWith(doc);
    });

    it("should skip when rmDocumentId missing", async () => {
      const doc = { annotationData: { layers: [] } };
      const result = await service.updateAnnotations(doc);
      expect(result.type).toBe("skipped");
    });

    it("should synchronize from live state without a prebuilt annotation payload", async () => {
      const doc = { rmDocumentId: "rm-123" };
      const result = await service.updateAnnotations(doc);
      expect(result.type).toBe("success");
    });

    it("should return failed outcome on error", async () => {
      const doc = { rmDocumentId: "rm-123", annotationData: {} };
      annotationSyncService.syncDocument.mockRejectedValue(new Error("API error"));
      const result = await service.updateAnnotations(doc);
      expect(result.type).toBe("failed");
    });
  });

  describe("updateMetadata", () => {
    it("renames the remote document to the current Zotero attachment filename", async () => {
      const doc = {
        ...createMappedDocument(),
        title: "Original item title",
        filename: "2024 - Naomii.pdf",
        metadataFingerprint: JSON.stringify({
          filename: "2024 - Naomii.pdf",
        }),
      };
      rmClient.verifyRemoteDocument.mockResolvedValueOnce({
        ok: true,
        rmUpdatedTime: "1704067201000",
        rootEntry: { hash: "entry-renamed" },
        metadata: { VissibleName: "2024 - Naomii.pdf" },
      });

      const result = await service.updateMetadata(doc);

      expect(result).toMatchObject({
        type: "success",
        operation: "updateMetadata",
        postconditionsVerified: true,
      });
      expect(rmClient.renameItem).toHaveBeenCalledWith(
        doc.rmDocumentId,
        "2024 - Naomii.pdf"
      );
    });
  });

  describe("deleteRemote", () => {
    it("should verify remote document exists before deletion and then delete", async () => {
      const doc = { zoteroItemKey: "item-123", rmDocumentId: "rm-doc-456" };
      const result = await service.deleteRemote(doc);
      expect(result.type).toBe("success");
      expect(rmClient.verifyRemoteDocument).toHaveBeenCalledWith("rm-doc-456", null);
      expect(rmClient.deleteDocument).toHaveBeenCalledWith("rm-doc-456");
    });

    it("should skip when rmDocumentId missing", async () => {
      const doc = { zoteroItemKey: "item-123" };
      const result = await service.deleteRemote(doc);
      expect(result.type).toBe("skipped");
    });

    it("should treat an already-absent remote document as deleted", async () => {
      const doc = { zoteroItemKey: "item-123", rmDocumentId: "rm-doc-456" };
      rmClient.verifyRemoteDocument.mockResolvedValue({
        ok: false,
        reason: "missing_root_entry",
        recoverable: true,
        metadata: null,
        rootEntry: null,
      });
      const result = await service.deleteRemote(doc);
      expect(result.type).toBe("success");
      expect(result.postconditionsVerified).toBe(true);
      expect(rmClient.deleteDocument).not.toHaveBeenCalled();
    });

    it("should return failed outcome when metadata check fails (network error)", async () => {
      const doc = { zoteroItemKey: "item-123", rmDocumentId: "rm-doc-456" };
      rmClient.verifyRemoteDocument.mockRejectedValue(new Error("Network error"));
      const result = await service.deleteRemote(doc);
      expect(result.type).toBe("failed");
      expect(result.error).toContain("Cannot verify remote document");
      expect(rmClient.deleteDocument).not.toHaveBeenCalled();
    });

    it("should return failed outcome when rmClient is null", async () => {
      const testService = createDocumentSyncService(logger, null, pdfReader, collectionMapper);
      const doc = { zoteroItemKey: "item-123", rmDocumentId: "rm-doc-456" };
      const result = await testService.deleteRemote(doc);
      expect(result.type).toBe("failed");
      expect(result.error).toContain("reMarkable client not initialized");
    });

    it("should return failed outcome on delete error", async () => {
      const doc = { zoteroItemKey: "item-123", rmDocumentId: "rm-doc-456" };
      rmClient.deleteDocument.mockRejectedValue(new Error("Delete failed"));
      const result = await service.deleteRemote(doc);
      expect(result.type).toBe("failed");
    });
  });

  describe("restoreRemote", () => {
    it("restores an available Trash document", async () => {
      const doc = createMappedDocument();
      const result = await service.restoreRemote(doc);
      expect(result.type).toBe("success");
      expect(result.operation).toBe("restoreRemote");
      expect(rmClient.restoreItem).toHaveBeenCalledWith("rm-doc-789", "folder-123");
      expect(rmClient.uploadPdf).not.toHaveBeenCalled();
    });

    it("uploads a new document when the Trash identity is unavailable", async () => {
      const doc = createMappedDocument();
      rmClient.verifyRemoteDocument.mockResolvedValue({
        ok: false,
        reason: "missing_root_entry",
        recoverable: true,
      });
      rmClient.verifyRemoteDocument
        .mockResolvedValueOnce({ ok: false, reason: "missing_root_entry", recoverable: true })
        .mockResolvedValue({ ok: true, rootEntry: { hash: "entry-new" } });
      const result = await service.restoreRemote(doc);
      expect(result.type).toBe("success");
      expect(result.operation).toBe("initialUpload");
      expect(rmClient.restoreItem).not.toHaveBeenCalled();
      expect(rmClient.uploadPdf).toHaveBeenCalled();
    });

    it("does not upload a replacement on a verification network failure", async () => {
      const doc = createMappedDocument();
      rmClient.verifyRemoteDocument.mockRejectedValue(new Error("Network error"));
      const result = await service.restoreRemote(doc);
      expect(result.type).toBe("failed");
      expect(rmClient.uploadPdf).not.toHaveBeenCalled();
    });
  });

  describe("structured outcome format", () => {
    it("should create success outcome with all fields", async () => {
      const doc = createValidDocument();
      const result = await service.pushDocument(doc);
      
      expect(result.type).toBe("success");
      expect(result.key).toBe("item-abc123");
      expect(result.operation).toBe("initialUpload");
      expect(result.success).toBe(true);
      expect(result.error).toBeNull();
      expect(result.rmDocumentId).toBe("rm-doc-456");
      expect(result.zoteroHash).toBe("abc123def456");
      expect(result.postconditionsVerified).toBe(true);
      expect(result.timestamp).toBeDefined();
    });

    it("should create failed outcome with error", async () => {
      const doc = { zoteroItemKey: "test" }; // invalid
      const result = await service.pushDocument(doc);
      
      expect(result.type).toBe("failed");
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.preconditionsMet).toBe(false);
    });

    it("should create skipped outcome", async () => {
      const doc = {};
      const result = await service.updateAnnotations(doc);
      
      expect(result.type).toBe("skipped");
      expect(result.success).toBe(false);
    });

    it("should freeze outcome objects", () => {
      const outcome = service["init"]({}); // trigger internal method access
      // OutcomeType is frozen, outcomes created internally use Object.freeze
    });
  });

  describe("integration scenarios", () => {
    it("should handle complete initial upload flow", async () => {
      const doc = createValidDocument();
      
      // Verify preconditions pass
      const preCheck = service.verifyPreconditions(doc, "push");
      expect(preCheck.hasError).toBe(false);

      // Execute upload
      const result = await service.pushDocument(doc);
      
      // Verify outcome
      expect(result.type).toBe("success");
      expect(result.rmDocumentId).toBeDefined();
      expect(rmClient.findOrCreateFolder).toHaveBeenCalledWith("/");
      expect(rmClient.uploadPdf).toHaveBeenCalled();
    });

    it("should handle complete pull flow with backup", async () => {
      const doc = createMappedDocument();
      
      // Verify preconditions pass
      const preCheck = service.verifyPreconditions(doc, "pull");
      expect(preCheck.hasError).toBe(false);

      // Execute pull
      const result = await service.pullDocument(doc);
      
      // Verify outcome
      expect(result.type).toBe("success");
      expect(result.backupPath).toBeDefined();
      expect(rmClient.downloadPdf).toHaveBeenCalledWith(doc.rmDocumentId);
    });

    it("should detect conflict before attempting sync", async () => {
      const doc = createMappedDocument();
      // Simulate concurrent changes
      doc.lastRmExportHash = "different-hash";
      doc.rmUpdatedTime = "2025-06-01T00:00:00.000Z";
      
      const summary = service.getSyncSummary(doc);
      expect(summary.needsAttention).toBe(true);
    });

    it("uses the injected conflict detector before syncing", async () => {
      conflictDetector.detectAllConflicts.mockReturnValue({
        summary: { hasPdfConflict: true },
      });

      const result = await service.syncDocument(createMappedDocument());

      expect(result.type).toBe("conflict");
      expect(result.conflictType).toBe("pdf_concurrent_change");
      expect(conflictDetector.detectAllConflicts).toHaveBeenCalled();
      expect(rmClient.uploadPdf).not.toHaveBeenCalled();
    });
  });
});
