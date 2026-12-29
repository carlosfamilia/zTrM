/**
 * src/core/models/sync-record.js — Canonical sync record model for zTrM.
 *
 * Defines stable identity fields based on actual working plugin data from old/.
 */

/**
 * Create a new canonical sync record.
 * @param {Object} data - Partial or complete sync record data.
 * @returns {Object} Canonical sync record.
 */
function createSyncRecord(data = {}) {
  return {
    // Document identity
    documentId: data.documentId || null,

    // Zotero side
    zoteroKey: data.zoteroKey || null,
    zoteroHash: data.zoteroHash || null,
    zoteroMtime: data.zoteroMtime || null,

    // reMarkable side
    rmDocumentId: data.rmDocumentId || null,
    rmUpdatedTime: data.rmUpdatedTime || null,
    rmEntryHash: data.rmEntryHash || null,

    // Annotation sync state
    annotationSyncState: data.annotationSyncState || null,
    annotationImportState: data.annotationImportState || { importedItemKeys: [] },

    // Last export tracking
    lastRmExportHash: data.lastRmExportHash || null,
    lastRmLayerSignature: data.lastRmLayerSignature || null,

    // Sync metadata
    lastSyncAt: data.lastSyncAt || null,
    syncDirection: data.syncDirection || "both", // push | pull | both

    // Schema version for forward compatibility
    _schemaVersion: 1,
  };
}

/**
 * Validate a sync record.
 * @param {Object} rec - Sync record to validate.
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateSyncRecord(rec) {
  const errors = [];

  if (!rec || typeof rec !== "object") {
    return { valid: false, errors: ["Sync record must be an object"] };
  }

  // At least one side must have identity
  const hasZoteroSide = rec.zoteroKey != null;
  const hasRmSide = rec.rmDocumentId != null;

  if (!hasZoteroSide && !hasRmSide) {
    errors.push("Sync record must have either Zotero key or reMarkable document ID");
  }

  // Hash validation if present
  const hashRegex = /^[0-9a-fA-F]{64}$/;
  if (rec.zoteroHash && !hashRegex.test(rec.zoteroHash)) {
    errors.push("zoteroHash must be a 64-character hex string");
  }

  return { valid: errors.length === 0, errors };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    createSyncRecord,
    validateSyncRecord,
  };
}