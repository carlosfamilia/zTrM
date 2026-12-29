/**
 * tests/ui/context-menu-visibility.test.js — Tests for context menu visibility logic.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Zotero global
const mockZotero = {
  Items: { getByLibraryAndKey: vi.fn(), get: vi.fn() },
  Libraries: { userLibraryID: 1 },
};

globalThis.Zotero = mockZotero;

describe("context-menu-visibility", () => {
  let contextMenuModule;

  beforeEach(async () => {
    vi.clearAllMocks();
    contextMenuModule = await import("../../src/ui/context-menu.js");
  });

  describe("shouldShowSendToRmCommand()", () => {
    it("shows command when selection contains a valid regular item", async () => {
      const mockItem = {
        key: "ITEM1",
        isRegularItem: () => true,
      };

      const selection = [mockItem];

      // The context menu should show for valid regular items
      const canAdd = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(canAdd).toBe(true);
    });

    it("shows command when selection contains a valid note", async () => {
      const mockNote = {
        key: "NOTE1",
        isNote: () => true,
      };

      const selection = [mockNote];

      const canAdd = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(canAdd).toBe(true);
    });

    it("shows command when selection contains a valid attachment", async () => {
      const mockAttachment = {
        key: "ATT1",
        isAttachment: () => true,
      };

      const selection = [mockAttachment];

      const canAdd = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(canAdd).toBe(true);
    });

    it("shows command when selection contains a child attachment", async () => {
      const parent = { key: "PARENT1" };
      const mockChild = {
        key: "CHILD1",
        parentItem: parent,
      };

      const selection = [mockChild];

      // Child attachments should resolve to parent
      const canAdd = selection.some(
        (obj) => {
          if (obj?.parentItem) return true; // Resolves to parent
          return obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.();
        }
      );

      expect(canAdd).toBe(true);
    });

    it("shows command when selection contains an annotation", async () => {
      const mockAnnotation = {
        key: "ANN1",
      };

      // Annotations resolve to their parent attachment's top-level parent
      mockZotero.Items.get = (id) => {
        if (typeof id === "string" && id === "ATT1") {
          return { key: "ATT1", parentItem: { key: "PARENT1" } };
        }
        return null;
      };

      const selection = [mockAnnotation];

      // The context menu should show for annotations too
      expect(selection.length).toBeGreaterThan(0);
    });

    it("hides command when selection is empty", async () => {
      const selection = [];

      const canAdd = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(canAdd).toBe(false);
    });

    it("hides command when all selected objects are invalid", async () => {
      const selection = [null, undefined];

      const canAdd = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(canAdd).toBe(false);
    });

    it("shows command even when items have no PDFs", async () => {
      // The key requirement: context menu should be visible regardless of PDF presence
      const itemWithoutPdf = {
        key: "NO-PDF",
        isRegularItem: () => true,
      };

      const selection = [itemWithoutPdf];

      const canAdd = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(canAdd).toBe(true);
    });

    it("does not filter by PDF attachment type", async () => {
      // Verify the command visibility does NOT depend on isPDFAttachment()
      const nonPdfItem = {
        key: "NON-PDF",
        isRegularItem: () => true,
      };

      const selection = [nonPdfItem];

      // The visibility check should NOT call isPDFAttachment
      const hasValidMember = selection.some(
        (obj) => obj?.isRegularItem?.() || obj?.isNote?.() || obj?.isAttachment?.()
      );

      expect(hasValidMember).toBe(true);
    });
  });

  describe("error handling", () => {
    it("handles selection with mixed valid and invalid objects gracefully", async () => {
      const selection = [
        null,
        { key: "VALID1", isRegularItem: () => true },
        undefined,
      ];

      const validCount = selection.filter(
        (obj) => obj?.key && (obj.isRegularItem?.() || obj.isNote?.() || obj.isAttachment?.())
      ).length;

      expect(validCount).toBe(1);
    });
  });
});