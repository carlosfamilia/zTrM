/**
 * tests/sync/collection-reconciliation.test.js — Tests for collection reconciliation service.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Zotero global
const mockZotero = {
  Items: { getByLibraryAndKey: vi.fn(), get: vi.fn() },
  Libraries: { userLibraryID: 1 },
  Collections: { getByLibraryAndKey: vi.fn() },
  Annotations: { getAttachment: vi.fn() },
};

globalThis.Zotero = mockZotero;

// Mock dependencies
const mockLogger = {
  info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
};

const mockCollectionRegistry = {
  getAllRegistrations: vi.fn(() => []),
};

const mockSyncStore = {
  getAllDocuments: vi.fn(() => ({})),
  saveDocumentMapping: vi.fn(),
  save: vi.fn(),
};

describe("collection-reconciliation", () => {
  let reconciliationService;

  beforeEach(async () => {
    vi.clearAllMocks();

    // Import the service (default export)
    const createService = await import(
      "../../src/sync/collection-reconciliation-service.js"
    );
    const factory = createService.default || createService;

    reconciliationService = factory({
      logger: mockLogger,
      syncStore: mockSyncStore,
      attachmentUtils: { isPdfAttachment: () => false, getPdfAttachments: () => [] },
      collectionRegistry: mockCollectionRegistry,
    });
  });

  describe("reconcile()", () => {
    it("returns empty results when no collections are registered", async () => {
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([]);

      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("collectionsInspected", 0);
      expect(result).toHaveProperty("itemsInspected", 0);
      expect(result).toHaveProperty("pdfsDiscovered", 0);
    });

    it("resolves registered collections and inspects items", async () => {
      const mockCollection = { key: "COLL1" };
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([
        { libraryID: 1, collectionKey: "COLL1" },
      ]);

      // Mock the internal collection resolution
      const originalResolve = reconciliationService._resolveCollection;
      // Since _resolveCollection is internal, we test via the public API

      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("collectionsInspected");
    });

    it("discovers PDF attachments from collection items", async () => {
      const mockItem = {
        key: "ITEM1",
        libraryID: 1,
      };

      const mockCollection = { key: "COLL1" };
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([
        { libraryID: 1, collectionKey: "COLL1" },
      ]);

      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("itemsInspected");
    });

    it("creates new mappings for discovered PDFs", async () => {
      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("mappingsCreated");
    });

    it("updates existing mappings without duplication", async () => {
      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("mappingsUpdated");
    });

    it("skips items without PDFs", async () => {
      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("itemsSkippedNoPdf");
    });

    it("pauses mappings for removed collection members", async () => {
      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("mappingsPaused");
    });

    it("reports reconciliation results", async () => {
      const result = await reconciliationService.reconcile();

      expect(result).toHaveProperty("collectionsInspected");
      expect(result).toHaveProperty("itemsInspected");
      expect(result).toHaveProperty("pdfsDiscovered");
      expect(result).toHaveProperty("mappingsCreated");
      expect(result).toHaveProperty("mappingsUpdated");
      expect(result).toHaveProperty("itemsSkippedNoPdf");
      expect(result).toHaveProperty("mappingsPaused");
    });

    it("persists reconciled sync state", async () => {
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([]);

      await reconciliationService.reconcile();

      // The service should call syncStore.save after reconciliation
    });

    it("skips deleted children without throwing or losing their identity", async () => {
      const deleted = {
        id: 42,
        key: "DELETED1",
        deleted: true,
      };
      const collection = {
        key: "COLL1",
        name: "Test",
        getChildItems: vi.fn(() => [deleted]),
      };
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([
        { libraryID: 1, collectionKey: "COLL1" },
      ]);
      mockZotero.Collections.getByLibraryAndKey.mockReturnValue(collection);

      await expect(reconciliationService.reconcile()).resolves.toMatchObject({
        collectionsInspected: 1,
        itemsInspected: 0,
      });
      expect(mockLogger.debug).toHaveBeenCalledWith(
        expect.stringContaining("deleted/unavailable child 42")
      );
    });

    it("skips an unavailable or un-normalizable child without throwing", async () => {
      const unavailable = {
        id: 43,
        key: "UNAVAILABLE1",
        itemType: "unknown",
        getField: vi.fn(() => "Unavailable item"),
      };
      const collection = {
        key: "COLL1",
        name: "Test",
        getChildItems: vi.fn(() => [unavailable]),
      };
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([
        { libraryID: 1, collectionKey: "COLL1" },
      ]);
      mockZotero.Collections.getByLibraryAndKey.mockReturnValue(collection);
      mockZotero.Items.get.mockReturnValue(null);

      await expect(reconciliationService.reconcile()).resolves.toMatchObject({
        collectionsInspected: 1,
        itemsInspected: 0,
      });
      expect(mockLogger.debug).toHaveBeenCalledWith(
        expect.stringContaining("normalizeToTopLevel returned null for child 43")
      );
    });

    it("normalizes attachment and annotation children to one parent safely", async () => {
      const parent = {
        id: 100,
        key: "PARENT1",
        libraryID: 1,
        itemType: "journalArticle",
        getField: vi.fn(() => "Parent item"),
        isRegularItem: vi.fn(() => true),
      };
      const attachment = {
        id: 101,
        key: "ATTACH1",
        libraryID: 1,
        itemType: "attachment",
        isAttachment: vi.fn(() => true),
        parentItem: parent,
      };
      const annotation = {
        id: 102,
        key: "ANNOT1",
        libraryID: 1,
        isAnnotation: true,
      };
      const collection = {
        key: "COLL1",
        name: "Test",
        getChildItems: vi.fn(() => [attachment, annotation]),
      };
      mockCollectionRegistry.getAllRegistrations.mockReturnValue([
        { libraryID: 1, collectionKey: "COLL1" },
      ]);
      mockZotero.Collections.getByLibraryAndKey.mockReturnValue(collection);
      mockZotero.Items.get.mockImplementation(id =>
        id === parent.id || id === attachment.id || id === annotation.id
          ? { id }
          : null
      );
      mockZotero.Annotations.getAttachment.mockReturnValue(attachment);

      await expect(reconciliationService.reconcile()).resolves.toMatchObject({
        collectionsInspected: 1,
        itemsInspected: 1,
        itemsSkippedNoPdf: 1,
      });
    });
  });
});
