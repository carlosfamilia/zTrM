/**
 * tests/zotero/attachment-utils.test.js — Tests for shared PDF detection helpers.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Zotero global
const mockZotero = {
  Items: { getByLibraryAndKey: vi.fn(), get: vi.fn() },
  Libraries: { userLibraryID: 1 },
  Attachments: { LINK_MODE_LINKED_FILE: 1, LINK_MODE_IMPORTED_FILE: 2 },
};

globalThis.Zotero = mockZotero;

// Import the module under test
const { isPdfAttachment, getPdfAttachments } = await import(
  "../../src/zotero/attachment-utils.js"
);

describe("attachment-utils", () => {
  describe("isPdfAttachment()", () => {
    it("returns false for null/undefined", () => {
      expect(isPdfAttachment(null)).toBe(false);
      expect(isPdfAttachment(undefined)).toBe(false);
    });

    it("returns false for non-attachment items", () => {
      const regularItem = { isAttachment: () => false };
      expect(isPdfAttachment(regularItem)).toBe(false);
    });

    it("uses isPDFAttachment() when available", () => {
      const attachment = {
        isAttachment: () => true,
        isPDFAttachment: () => false,
      };
      expect(isPdfAttachment(attachment)).toBe(false);

      attachment.isPDFAttachment = () => true;
      expect(isPdfAttachment(attachment)).toBe(true);
    });

    it("falls back to attachmentContentType", () => {
      const attachment = {
        isAttachment: () => true,
        attachmentContentType: "application/pdf",
      };
      expect(isPdfAttachment(attachment)).toBe(true);

      attachment.attachmentContentType = "text/plain";
      expect(isPdfAttachment(attachment)).toBe(false);
    });

    it("prefers isPDFAttachment over attachmentContentType", () => {
      const attachment = {
        isAttachment: () => true,
        isPDFAttachment: () => false, // says it's not a PDF
        attachmentContentType: "application/pdf", // but contentType says otherwise
      };
      expect(isPdfAttachment(attachment)).toBe(false);
    });
  });

  describe("getPdfAttachments()", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("returns the item itself if it is a PDF", () => {
      const pdf = {
        isAttachment: () => true,
        isPDFAttachment: () => true,
        getAttachments: undefined,
      };
      const result = getPdfAttachments(pdf);
      expect(result).toEqual([pdf]);
    });

    it("returns child PDF attachments if the item is not itself a PDF", () => {
      const parent = {
        isAttachment: () => false,
        getAttachments: () => [100, 200],
      };

      const pdfChild = {
        isAttachment: () => true,
        isPDFAttachment: () => true,
      };

      const nonPdfChild = {
        isAttachment: () => true,
        isPDFAttachment: () => false,
      };

      mockZotero.Items.get = (id) => {
        return id === 100 ? pdfChild : nonPdfChild;
      };

      const result = getPdfAttachments(parent);
      expect(result).toEqual([pdfChild]);
    });

    it("returns empty array when no child PDFs exist", () => {
      const parent = {
        isAttachment: () => false,
        getAttachments: () => [100],
      };

      const nonPdfChild = {
        isAttachment: () => true,
        isPDFAttachment: () => false,
      };

      mockZotero.Items.get = () => nonPdfChild;

      const result = getPdfAttachments(parent);
      expect(result).toEqual([]);
    });

    it("handles missing getAttachments gracefully", () => {
      const parent = {
        isAttachment: () => false,
        getAttachments: undefined,
      };

      const result = getPdfAttachments(parent);
      expect(result).toEqual([]);
    });

    it("handles multiple PDF children", () => {
      const parent = {
        isAttachment: () => false,
        getAttachments: () => [100, 200, 300],
      };

      const pdf1 = { isAttachment: () => true, isPDFAttachment: () => true };
      const pdf2 = { isAttachment: () => true, isPDFAttachment: () => true };
      const nonPdf = { isAttachment: () => true, isPDFAttachment: () => false };

      mockZotero.Items.get = (id) => {
        if (id === 100) return pdf1;
        if (id === 200) return nonPdf;
        return pdf2;
      };

      const result = getPdfAttachments(parent);
      expect(result).toHaveLength(2);
      expect(result).toContainEqual(pdf1);
      expect(result).toContainEqual(pdf2);
    });

    it("filters out null items from getAttachments", () => {
      const parent = {
        isAttachment: () => false,
        getAttachments: () => [100, 200],
      };

      mockZotero.Items.get = (id) => {
        return id === 100 ? { isAttachment: () => true, isPDFAttachment: () => true } : null;
      };

      const result = getPdfAttachments(parent);
      expect(result).toHaveLength(1);
    });

    it("uses attachmentContentType fallback for child PDFs", () => {
      const parent = {
        isAttachment: () => false,
        getAttachments: () => [100],
      };

      const pdfChild = {
        isAttachment: () => true,
        attachmentContentType: "application/pdf",
      };

      mockZotero.Items.get = () => pdfChild;

      const result = getPdfAttachments(parent);
      expect(result).toEqual([pdfChild]);
    });
  });
});