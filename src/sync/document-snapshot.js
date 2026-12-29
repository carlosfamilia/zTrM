/**
 * src/sync/document-snapshot.js — Immutable document snapshots for zTrM sync planning.
 *
 * Creates normalized, frozen snapshot objects from Zotero and reMarkable data sources.
 * Snapshots contain only planner-relevant fields and are treated as immutable.
 */

/**
 * Create a normalized Zotero document snapshot.
 * @param {Object} zoteroData - Raw Zotero item/attachment data.
 * @returns {Object} Frozen Zotero snapshot object.
 */
function createZoteroSnapshot(zoteroData = {}) {
  const snapshot = {
    // Zotero identity (stable)
    libraryID: zoteroData.libraryID || null,
    zoteroItemKey: zoteroData.zoteroItemKey || null,
    zoteroAttachmentKey: zoteroData.zoteroAttachmentKey || null,

    // Title and filename from Zotero
    title: zoteroData.title || zoteroData.name || null,
    filename: zoteroData.filename || null,

    // Local file path
    localPath: zoteroData.localPath || null,

    // PDF content hash (SHA-256)
    pdfSha256: zoteroData.pdfSha256 || zoteroData.sha256 || null,

    // File modification time
    mtime: zoteroData.mtime || zoteroData.lastModified || null,

    // Collection membership
    collections: Array.isArray(zoteroData.collections) ? [...zoteroData.collections] : [],

    // Annotation data from Zotero
    annotations: Array.isArray(zoteroData.annotations) ? zoteroData.annotations.map(a => ({
      annotationKey: a.annotationKey || a.key || null,
      type: a.type || null,
      color: a.color || null,
      text: a.text || a.comment || null,
      page: a.page !== undefined ? Number(a.page) : 0,
      geometry: a.geometry || null,
      points: a.points || null,
      createdAt: a.createdAt || a.created || null,
      updatedAt: a.updatedAt || a.modified || null,
    })) : [],

    // Annotation fingerprint (normalized)
    annotationFingerprint: zoteroData.annotationFingerprint || null,

    // Metadata fingerprint (normalized)
    metadataFingerprint: zoteroData.metadataFingerprint || null,

    // Deletion state
    isDeleted: zoteroData.isDeleted || false,
    dateDeleted: zoteroData.dateDeleted || null,

    // Sync-relevant flags
    isLinked: zoteroData.isLinked || false,
    linkMode: zoteroData.linkMode || null,
    mimeType: zoteroData.mimeType || "application/pdf",

    // Snapshot creation timestamp
    createdAt: Date.now(),
  };

  return Object.freeze({ ...snapshot });
}

/**
 * Create a normalized reMarkable document snapshot.
 * @param {Object} rmData - Raw reMarkable API response data.
 * @returns {Object} Frozen reMarkable snapshot object.
 */
function createRemarkableSnapshot(rmData = {}) {
  const snapshot = {
    // reMarkable identity (stable)
    documentId: rmData.documentId || rmData.id || null,

    // Title and filename
    title: rmData.title || null,
    filename: rmData.filename || null,

    // Remote path/folder
    folderId: rmData.folderId || rmData.parent || null,
    folderPath: rmData.folderPath || null,

    // PDF metadata from reMarkable
    mimeType: rmData.mimeType || "application/pdf",
    fileSize: rmData.fileSize || null,

    // Revision and timestamp
    revision: rmData.revision || null,
    updatedTime: rmData.updatedTime || rmData.lastModified || null,

    // Deletion/trash state
    deleted: rmData.deleted || false,
    trashed: rmData.trashed || false,

    // PDF hash (if available from remote metadata)
    pdfHash: rmData.pdfHash || rmData.sha256 || null,

    // Annotation fingerprint from remote
    annotationFingerprint: rmData.annotationFingerprint || null,

    // Remote metadata fingerprint
    metadataFingerprint: rmData.metadataFingerprint || null,

    // Annotation data from reMarkable
    annotations: Array.isArray(rmData.annotations) ? rmData.annotations.map(a => ({
      annotationId: a.annotationId || a.id || null,
      type: a.type || null,
      color: a.color || null,
      text: a.text || a.comment || null,
      page: a.page !== undefined ? Number(a.page) : 0,
      geometry: a.geometry || null,
      points: a.points || null,
      createdAt: a.createdAt || a.created || null,
      updatedAt: a.updatedAt || a.modified || null,
    })) : [],

    // Snapshot creation timestamp
    createdAt: Date.now(),
  };

  return Object.freeze({ ...snapshot });
}

/**
 * Create a combined sync snapshot for planning.
 * @param {Object} zoteroSnapshot - Zotero document snapshot.
 * @param {Object} rmSnapshot - reMarkable document snapshot.
 * @param {Object} syncState - Committed sync state record.
 * @returns {Object} Frozen combined snapshot.
 */
function createCombinedSnapshot(zoteroSnapshot, rmSnapshot, syncState = {}) {
  const snapshot = {
    // Document identity (from both sides)
    zotero: Object.freeze({ ...zoteroSnapshot }),
    remarkable: Object.freeze({ ...rmSnapshot }),

    // Committed sync state (base of trust)
    committedState: {
      zoteroHash: syncState.zoteroHash || null,
      rmDocumentId: syncState.rmDocumentId || null,
      rmRevision: syncState.rmRevision || null,
      rmPdfHash: syncState.rmPdfHash || null,
      lastRmExportHash: syncState.lastRmExportHash || null,
      lastSyncAt: syncState.lastSyncAt || null,
      annotationFingerprint: syncState.annotationFingerprint || null,
      lastRmLayerSignature: syncState.lastRmLayerSignature || null,
      collectionFolderPath: syncState.collectionFolderPath || null,
    },

    // Snapshot metadata
    snapshotTime: Date.now(),
  };

  return Object.freeze({ ...snapshot, committedState: Object.freeze(snapshot.committedState) });
}

/**
 * Extract planner-relevant fields from a document record.
 * @param {Object} doc - Document record from sync store.
 * @returns {Object} Frozen planner context.
 */
function extractPlannerContext(doc) {
  if (!doc) return null;

  const context = {
    libraryID: doc.libraryID || null,
    zoteroItemKey: doc.zoteroItemKey || null,
    zoteroAttachmentKey: doc.zoteroAttachmentKey || null,
    rmDocumentId: doc.rmDocumentId || null,
    title: doc.title || null,
    pdfSha256: doc.pdfSha256 || doc.zoteroHash || null,
    rmUpdatedTime: doc.rmUpdatedTime || null,
    zoteroHash: doc.zoteroHash || null,
    zoteroMtime: doc.zoteroMtime || null,
    lastRmExportHash: doc.lastRmExportHash || null,
    rmPdfHash: doc.rmPdfHash || null,
    lastSyncAt: doc.lastSyncAt || null,
    collectionKey: doc.collectionKey || null,
    rmFolderPath: doc.rmFolderPath || null,
    annotationFingerprint: doc.annotationFingerprint || null,
    lastRmLayerSignature: doc.lastRmLayerSignature || null,
    annotationSyncState: doc.annotationSyncState || null,
    conflictState: doc.conflictState || "none",
    syncState: doc.syncState || "inactive",
  };

  return Object.freeze({ ...context });
}

/**
 * Check if a snapshot is frozen (immutable).
 * @param {Object} obj - Object to check.
 * @returns {boolean}
 */
function isFrozen(obj) {
  return Object.isFrozen(obj);
}

/**
 * Validate a snapshot has required identity fields.
 * @param {Object} snapshot - Snapshot to validate.
 * @param {string} side - "zotero" or "remarkable".
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateSnapshot(snapshot, side) {
  const errors = [];

  if (!snapshot || typeof snapshot !== "object") {
    return { valid: false, errors: [`Snapshot must be an object for side: ${side}`] };
  }

  if (side === "zotero") {
    if (!snapshot.libraryID && !snapshot.zoteroItemKey) {
      errors.push("Zotero snapshot must have libraryID or zoteroItemKey");
    }
  } else if (side === "remarkable") {
    if (!snapshot.documentId) {
      errors.push("reMarkable snapshot must have documentId");
    }
  }

  return { valid: errors.length === 0, errors };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    createZoteroSnapshot,
    createRemarkableSnapshot,
    createCombinedSnapshot,
    extractPlannerContext,
    isFrozen,
    validateSnapshot,
  };
}
