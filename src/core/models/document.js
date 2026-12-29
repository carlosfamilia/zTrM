/**
 * src/core/models/document.js — Canonical document model for zTrM.
 *
 * Defines stable identity fields based on actual working plugin data from old/.
 */

/**
 * Create a new canonical document record.
 * @param {Object} data - Partial or complete document data.
 * @returns {Object} Canonical document record.
 */
function createDocument(data = {}) {
  return {
    // Zotero identity
    libraryID: data.libraryID || null,
    zoteroItemKey: data.zoteroItemKey || null,
    zoteroAttachmentKey: data.zoteroAttachmentKey || null,

    // reMarkable identity
    rmDocumentId: data.rmDocumentId || null,

    // Basic metadata
    title: data.title || "Untitled",
    filename: data.filename || null,
    mimeType: data.mimeType || "application/pdf",

    // Local file info
    localPath: data.localPath || null,

    // Remote path info
    remotePath: data.remotePath || null,

    // Collection/folder mapping
    collectionKey: data.collectionKey || null,
    rmFolderPath: data.rmFolderPath || null,

    // Fingerprinting
    pdfSha256: data.pdfSha256 || null,
    metadataFingerprint: data.metadataFingerprint || null,
    annotationFingerprint: data.annotationFingerprint || null,

    // Revision tracking
    localRevision: data.localRevision || null,
    remoteRevision: data.remoteRevision || null,

    // State tracking
    syncState: data.syncState || "inactive", // active | inactive
    inactiveReason: data.inactiveReason || null,

    // Deletion/replacement tracking
    previousRmDocumentId: data.previousRmDocumentId || null,

    // Sync metadata
    lastSyncAt: data.lastSyncAt || null,
    zoteroHash: data.zoteroHash || null,
    zoteroMtime: data.zoteroMtime || null,
    rmUpdatedTime: data.rmUpdatedTime || null,
    rmEntryHash: data.rmEntryHash || null,
    lastRmExportHash: data.lastRmExportHash || null,
    lastRmLayerSignature: data.lastRmLayerSignature || null,

    // Annotation sync state
    annotationSyncState: data.annotationSyncState || null,
    annotationImportState: data.annotationImportState || null,

    // Conflict tracking
    conflictState: data.conflictState || "none", // none | conflict
    conflictDetails: data.conflictDetails || null,

    // Schema version for forward compatibility
    _schemaVersion: 1,
  };
}

/**
 * Validate a document record.
 * @param {Object} doc - Document record to validate.
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateDocument(doc) {
  const errors = [];

  if (!doc || typeof doc !== "object") {
    return { valid: false, errors: ["Document must be an object"] };
  }

  // At least one identity must be present
  const hasZoteroIdentity = doc.libraryID != null && doc.zoteroItemKey;
  const hasRmIdentity = doc.rmDocumentId != null;

  if (!hasZoteroIdentity && !hasRmIdentity) {
    errors.push("Document must have either Zotero identity (libraryID + zoteroItemKey) or reMarkable identity (rmDocumentId)");
  }

  // Keys must be strings if present
  if (doc.zoteroItemKey != null && typeof doc.zoteroItemKey !== "string") {
    errors.push("zoteroItemKey must be a string");
  }
  if (doc.zoteroAttachmentKey != null && typeof doc.zoteroAttachmentKey !== "string") {
    errors.push("zoteroAttachmentKey must be a string");
  }
  if (doc.rmDocumentId != null && typeof doc.rmDocumentId !== "string") {
    errors.push("rmDocumentId must be a string");
  }

  // Hashes must be valid hex if present
  const hashRegex = /^[0-9a-fA-F]{64}$/;
  if (doc.pdfSha256 && !hashRegex.test(doc.pdfSha256)) {
    errors.push("pdfSha256 must be a 64-character hex string");
  }
  if (doc.zoteroHash && !hashRegex.test(doc.zoteroHash)) {
    errors.push("zoteroHash must be a 64-character hex string");
  }

  // Sync state validation
  const validStates = ["active", "inactive"];
  if (doc.syncState && !validStates.includes(doc.syncState)) {
    errors.push(`syncState must be one of: ${validStates.join(", ")}`);
  }

  // Conflict state validation
  const validConflictStates = ["none", "conflict"];
  if (doc.conflictState && !validConflictStates.includes(doc.conflictState)) {
    errors.push(`conflictState must be one of: ${validConflictStates.join(", ")}`);
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Create a document identity key for lookups.
 * @param {Object} doc - Document record.
 * @returns {string} Composite identity key.
 */
function documentIdentityKey(doc) {
  if (!doc) return null;
  const parts = [];
  if (doc.libraryID != null) parts.push(String(doc.libraryID));
  if (doc.zoteroItemKey) parts.push(doc.zoteroItemKey);
  if (doc.zoteroAttachmentKey) parts.push(doc.zoteroAttachmentKey);
  return parts.join(":") || null;
}

/**
 * Check if a document is fully synced (active with both sides mapped).
 * @param {Object} doc - Document record.
 * @returns {boolean}
 */
function isFullySynced(doc) {
  if (!doc) return false;
  return doc.syncState === "active" &&
    doc.zoteroItemKey != null &&
    doc.zoteroAttachmentKey != null &&
    doc.rmDocumentId != null;
}

/**
 * Check if a document has pending changes on the Zotero side.
 * @param {Object} doc - Document record.
 * @param {string} currentZoteroHash - Current local PDF hash.
 * @returns {boolean}
 */
function hasLocalChanges(doc, currentZoteroHash) {
  if (!doc || !currentZoteroHash) return false;
  return doc.zoteroHash !== currentZoteroHash;
}

/**
 * Check if a document has pending changes on the reMarkable side.
 * @param {Object} doc - Document record.
 * @param {string} currentRmUpdatedTime - Current remote modified time.
 * @returns {boolean}
 */
function hasRemoteChanges(doc, currentRmUpdatedTime) {
  if (!doc || !currentRmUpdatedTime) return false;
  return doc.rmUpdatedTime !== currentRmUpdatedTime;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    createDocument,
    validateDocument,
    documentIdentityKey,
    isFullySynced,
    hasLocalChanges,
    hasRemoteChanges,
  };
}