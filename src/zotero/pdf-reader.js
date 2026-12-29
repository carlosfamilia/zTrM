/**
 * src/zotero/pdf-reader.js — PDF file reading utilities for zTrM.
 *
 * Handles reading and extracting PDF files from Zotero attachments.
 */

/**
 * Create a PDF reader instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} PDF reader instance.
 */
function createPdfReader(logger) {
  /**
   * Read PDF bytes from a Zotero attachment.
   * @param {Object} item - Zotero attachment item.
   * @returns {Promise<Uint8Array|null>} PDF bytes or null on error.
   */
   async function readPdfBytes(item) {
     if (!item || !item.isAttachment()) return null;

     try {
       // Get the file path from the attachment (Zotero 9 uses getFilePath)
       const filePath = item.getFilePath?.() || item.getPath?.();
       if (!filePath) return null;

       // Read the file as binary using IOUtils.read() (same approach as old working version)
       const bytes = await _readFileAsBytes(filePath);
       return bytes;
     } catch (e) {
       logger.error(`Failed to read PDF from item ${item.key}: ${e.message}`);
       return null;
     }
   }

  /**
   * Read a file as bytes using IOUtils.read().
   * @param {string} filePath - File path.
   * @returns {Promise<Uint8Array>} File bytes.
   */
  async function _readFileAsBytes(filePath) {
    // Use IOUtils.read() — same approach as the old working version (old/src/pdf-utils.js)
    // Zotero.File.getContentsAsync reads as TEXT by default, which corrupts binary PDF data
    // IOUtils.read() returns Uint8Array for binary files — this is the correct approach
    const bytes = await IOUtils.read(filePath);
    return bytes;
  }

  /**
   * Get the PDF file path from an attachment.
   * @param {Object} item - Zotero attachment item.
   * @returns {string|null} File path or null.
   */
   function getAttachmentPath(item) {
     if (!item || !item.isAttachment()) return null;

     try {
       // Zotero 9 uses getFilePath, fallback to getPath
       return item.getFilePath?.() || item.getPath?.();
    } catch (e) {
      logger.error(`Failed to get attachment path: ${e.message}`);
      return null;
    }
  }

  /**
   * Compute SHA-256 hash of a PDF file.
   * @param {string} filePath - File path.
   * @returns {Promise<string>} Hex hash string.
   */
  async function computePdfHash(filePath) {
    const bytes = await _readFileAsBytes(filePath);

    // Use the built-in crypto API if available
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const hashBuffer = await crypto.subtle.digest("SHA-256", bytes);
      const hashArray = new Uint8Array(hashBuffer);
      return Array.from(hashArray).map((b) => b.toString(16).padStart(2, "0")).join("");
    }

    // Fallback: simple hash (not cryptographically secure)
    return _simpleHash(bytes);
  }

  /**
   * Compute a simple hash for bytes.
   * @param {Uint8Array} bytes - Byte array.
   * @returns {string} Hash string.
   */
  function _simpleHash(bytes) {
    let hash = 0;
    for (let i = 0; i < bytes.length; i++) {
      hash = ((hash << 5) - hash) + bytes[i];
      hash = hash & hash;
    }
    return Math.abs(hash).toString(16);
  }

  /**
   * Get PDF metadata from a file.
   * @param {string} filePath - File path.
   * @returns {Object|null} PDF metadata or null.
   */
  async function getPdfMetadata(filePath) {
    // Basic PDF metadata extraction
    try {
      const bytes = await _readFileAsBytes(filePath);
      if (!bytes || bytes.length < 10) return null;

      // Check PDF header
      const header = new TextDecoder().decode(bytes.slice(0, 5));
      if (!header.startsWith("%PDF-")) {
        return null;
      }

      // Try to extract title from metadata
      const text = new TextDecoder().decode(bytes.slice(0, Math.min(bytes.length, 10240)));
      const titleMatch = text.match(/\/Title\s*\(([^)]+)\)/);
      const authorMatch = text.match(/\/Author\s*\(([^)]+)\)/);

      return {
        version: header,
        title: titleMatch ? titleMatch[1] : null,
        author: authorMatch ? authorMatch[1] : null,
      };
    } catch (e) {
      logger.error(`Failed to get PDF metadata: ${e.message}`);
      return null;
    }
  }

  return {
    readPdfBytes,
    getAttachmentPath,
    computePdfHash,
    getPdfMetadata,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createPdfReader;
}
