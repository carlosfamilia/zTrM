/**
 * src/zotero/pdf-export.js — PDF export utilities for zTrM.
 *
 * Handles exporting PDFs from Zotero to reMarkable with proper metadata.
 */

/**
 * Create a PDF export manager.
 * @param {Object} logger - Logger instance.
 * @returns {Object} PDF export manager instance.
 */
function createPdfExport(logger) {
  /**
   * Export a PDF to reMarkable.
   * @param {Object} item - Zotero attachment item.
   * @param {Object} rmClient - reMarkable API client.
   * @param {Object} collectionMapper - Collection mapper instance.
   * @returns {Promise<Object>} Export result with RM document ID.
   */
  async function exportToRm(item, rmClient, collectionMapper) {
    if (!item || !rmClient) return null;

    try {
      // Get PDF bytes
      const pdfBytes = await _readPdfFile(item);
      if (!pdfBytes) {
        throw new Error("Failed to read PDF file");
      }

      // Calculate hash
      const pdfHash = await _computeHash(pdfBytes);

      // Get target folder path
      const rmPath = collectionMapper.mapToRmPath(item.parentCollection);

      // Find or create folder on RM
      const parentId = await rmClient.findOrCreateFolder(rmPath);

      // Upload PDF
      const filename = item.getFileName() || `${item.key}.pdf`;
      const response = await rmClient.uploadPdf(parentId, filename, pdfBytes);

      return {
        success: true,
        rmDocumentId: response.docId,
        pdfHash,
        filename,
      };
    } catch (e) {
      logger.error(`Failed to export PDF to reMarkable: ${e.message}`);
      throw e;
    }
  }

  /**
   * Read a PDF file from a Zotero attachment.
   * @param {Object} item - Zotero attachment item.
   * @returns {Promise<Uint8Array|null>} PDF bytes or null.
   */
  async function _readPdfFile(item) {
    try {
      const filePath = item.getFilePath();
      if (!filePath) return null;

      const file = Components.classes["@mozilla.org/file/local;1"]
        .createInstance(Components.interfaces.nsILocalFile);
      file.initWithPath(filePath);

      if (!file.exists()) return null;

      const stream = Components.classes["@mozilla.org/network/file-input-stream;1"]
        .createInstance(Components.interfaces.nsIFileInputStream);
      stream.init(file, 0x01, 0o444, 0);

      const binaryStream = Components.classes["@mozilla.org/binaryinputstream;1"]
        .createInstance(Components.interfaces.nsIBinaryInputStream);
      binaryStream.setInputStream(stream);

      const available = stream.available();
      const bytes = new Uint8Array(available);
      // Use Math.floor for XPConnect uint32 compatibility
      binaryStream.readByteArray(Math.floor(available), bytes);
      stream.close();

      return bytes;
    } catch (e) {
      logger.error(`Failed to read PDF file: ${e.message}`);
      return null;
    }
  }

  /**
   * Compute a hash for PDF bytes.
   * @param {Uint8Array} bytes - PDF bytes.
   * @returns {Promise<string>} Hash string.
   */
  async function _computeHash(bytes) {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const hashBuffer = await crypto.subtle.digest("SHA-256", bytes);
      const hashArray = new Uint8Array(hashBuffer);
      return Array.from(hashArray).map((b) => b.toString(16).padStart(2, "0")).join("");
    }

    // Fallback: simple hash
    let hash = 0;
    for (let i = 0; i < bytes.length; i++) {
      hash = ((hash << 5) - hash) + bytes[i];
      hash = hash & hash;
    }
    return Math.abs(hash).toString(16);
  }

  /**
   * Export annotations from a Zotero attachment.
   * @param {Object} item - Zotero attachment item.
   * @returns {Object[]} Array of annotation objects.
   */
  function exportAnnotations(item) {
    if (!item || !item.isAttachment()) return [];

    const annotations = [];

    for (let i = 0; i < item.numChildren(); i++) {
      const child = item.getChildItemAt(i);
      if (child && child.isNote) {
        const note = child.getNote();
        if (note) {
          annotations.push({
            zoteroKey: child.key,
            note: note,
          });
        }
      }
    }

    return annotations;
  }

  /**
   * Get exportable documents from a collection.
   * @param {Object} collection - Zotero collection object.
   * @returns {Object[]} Array of document objects ready for export.
   */
  function getExportableDocuments(collection) {
    if (!collection) return [];

    const documents = [];

    try {
      for (let i = 0; i < collection.numChildren(); i++) {
        const child = collection.getChildItemAt(i);

        if (child.isCollection) {
          // Recursively get documents from sub-collections
          const subDocs = getExportableDocuments(child);
          documents.push(...subDocs);
        } else if (child.isAttachment) {
          // Use Zotero 9 isPDFAttachment() API with attachmentContentType fallback
          const isPdf = typeof child.isPDFAttachment === "function"
            ? child.isPDFAttachment()
            : child.attachmentContentType === "application/pdf";
          if (isPdf) {
            documents.push({
              item: child,
              parentCollection: collection,
            });
          }
        }
      }
    } catch (e) {
      logger.error(`Failed to get exportable documents: ${e.message}`);
    }

    return documents;
  }

  return {
    exportToRm,
    exportAnnotations,
    getExportableDocuments,
  };
}

// Export for classic-script factory namespace (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createPdfExport = createPdfExport;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createPdfExport;
}