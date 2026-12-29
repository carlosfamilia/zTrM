/**
 * src/core/models/annotation.js — Canonical annotation model for zTrM.
 *
 * Defines stable identity fields based on actual working plugin data from old/.
 */

/**
 * Create a new canonical annotation record.
 * @param {Object} data - Partial or complete annotation data.
 * @returns {Object} Canonical annotation record.
 */
function createAnnotation(data = {}) {
  return {
    // Zotero identity
    zoteroKey: data.zoteroKey || null,

    // reMarkable identity
    rmItemId: data.rmItemId || null,

    // Document identity (composite key)
    documentId: data.documentId || null,

    // Page info
    pageIndex: data.pageIndex != null ? Number(data.pageIndex) : 0,

    // Annotation type
    type: data.type || "highlight", // highlight | note | ink

    // Content
    text: data.text || "",
    comment: data.comment || "",

    // Appearance
    color: data.color || "#ffd400",
    opacity: data.opacity != null ? Number(data.opacity) : 1.0,

    // Position (PDF-space rects for highlights/notes)
    position: data.position || null,

    // Ink paths (for ink annotations)
    paths: data.paths || [],

    // Fingerprinting
    baseFingerprint: data.baseFingerprint || null,
    zoteroFingerprint: data.zoteroFingerprint || null,
    rmFingerprint: data.rmFingerprint || null,

    // Sync state tracking
    status: data.status || "pending", // pending | synced | conflict

    // Import tracking
    importedAt: data.importedAt || null,
    exportedAt: data.exportedAt || null,

    // Schema version for forward compatibility
    _schemaVersion: 1,
  };
}

/**
 * Validate an annotation record.
 * @param {Object} ann - Annotation record to validate.
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateAnnotation(ann) {
  const errors = [];

  if (!ann || typeof ann !== "object") {
    return { valid: false, errors: ["Annotation must be an object"] };
  }

  // Type validation
  const validTypes = ["highlight", "note", "ink"];
  if (!validTypes.includes(ann.type)) {
    errors.push(`type must be one of: ${validTypes.join(", ")}`);
  }

  // Page index must be non-negative integer if present
  if (ann.pageIndex != null && (!Number.isInteger(ann.pageIndex) || ann.pageIndex < 0)) {
    errors.push("pageIndex must be a non-negative integer");
  }

  // Color validation (hex color)
  if (ann.color && !/^#[0-9a-fA-F]{6}$/.test(ann.color)) {
    errors.push("color must be a hex color string (e.g., #ffd400)");
  }

  // At least one identity must be present if synced
  if (ann.status === "synced" && !ann.zoteroKey && !ann.rmItemId) {
    errors.push("Synced annotation must have either zoteroKey or rmItemId");
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Create a logical annotation ID linking Zotero and RM sides.
 * @param {Object} ann - Annotation record.
 * @returns {string|null} Logical annotation ID or null.
 */
function logicalAnnotationId(ann) {
  if (!ann) return null;

  // If both sides are present, use the RM item ID as primary
  if (ann.rmItemId) return `rm:${ann.documentId}:${ann.rmItemId}`;
  // If only Zotero key, use that
  if (ann.zoteroKey) return `zot:${ann.documentId}:${ann.zoteroKey}`;
  // If neither, generate from fingerprint
  if (ann.baseFingerprint) return `fp:${ann.documentId}:${ann.baseFingerprint}`;
  return null;
}

/**
 * Create a fingerprint for an annotation.
 * @param {Object} ann - Annotation record.
 * @returns {string|null} Fingerprint string or null.
 */
function createFingerprint(ann) {
  if (!ann || !ann.documentId) return null;

  const parts = [
    ann.documentId,
    String(ann.pageIndex || 0),
    ann.type || "highlight",
    JSON.stringify(ann.position || null),
    ann.color || "#ffd400",
    ann.text || "",
  ];

  // Simple hash-like fingerprint (not cryptographic, just for comparison)
  const raw = parts.join("|");
  return raw;
}

/**
 * Convert RM annotation to Zotero-compatible JSON.
 * @param {Object} rmAnn - reMarkable annotation data.
 * @param {string} documentId - Document identifier.
 * @returns {Object} Zotero annotation JSON.
 */
function rmToZoteroJson(rmAnn, documentId) {
  const typeMap = {
    highlight: "highlight",
    note: "note",
    ink: "ink",
  };

  const colorMap = {
    highlight: "#ffd400",
    note: "#f59e0b",
  };

  const pageLabel = String((rmAnn.pageIndex || 0) + 1); // RM is 0-based, Zotero uses 1-based labels

  const zoteroAnn = {
    type: typeMap[rmAnn.type] || "highlight",
    color: rmAnn.color || colorMap[rmAnn.type] || "#ffd400",
    opacity: rmAnn.opacity != null ? Number(rmAnn.opacity) : 1.0,
    pageLabel: pageLabel,
    sortIndex: `${String(pageLabel).padStart(5, "0")}|${String(Math.round(rmAnn.position?.top || 0)).padStart(6, "0")}|${String(Math.round(rmAnn.position?.left || 0)).padStart(5, "0")}`,
    text: rmAnn.text || "",
  };

  // Add position rects for highlights/notes
  if (rmAnn.position && rmAnn.position.rects) {
    zoteroAnn.position = { rects: rmAnn.position.rects };
  } else if (rmAnn.position && rmAnn.position.x != null) {
    zoteroAnn.position = { rects: [[rmAnn.position.x, rmAnn.position.y, rmAnn.position.w, rmAnn.position.h]] };
  }

  // Add ink paths for ink annotations
  if (rmAnn.type === "ink" && rmAnn.paths) {
    zoteroAnn.position = zoteroAnn.position || {};
    zoteroAnn.position.paths = rmAnn.paths;
  }

  // Add comment with document ID prefix for identification
  if (rmAnn.comment) {
    zoteroAnn.comment = `[zTrM-RM] ${documentId} | ${rmAnn.comment}`;
  } else {
    zoteroAnn.comment = `[zTrM-RM] ${documentId}`;
  }

  return zoteroAnn;
}

/**
 * Convert Zotero annotation to RM-compatible data.
 * @param {Object} zoteroAnn - Zotero annotation JSON.
 * @param {string} documentId - Document identifier.
 * @returns {Object|null} RM annotation data or null if incompatible.
 */
function zoteroToRmJson(zoteroAnn, documentId) {
  if (!zoteroAnn || !zoteroAnn.type) return null;

  const typeMap = {
    highlight: "highlight",
    note: "note",
    ink: "ink",
  };

  const colorMap = {
    highlight: "#ffd400",
    note: "#f59e0b",
  };

  // Convert pageLabel (1-based string) to pageIndex (0-based number)
  let pageIndex = 0;
  if (zoteroAnn.pageLabel != null) {
    const pageNum = parseInt(String(zoteroAnn.pageLabel), 10);
    pageIndex = Math.max(0, pageNum - 1);
  }

  const rmAnn = {
    type: typeMap[zoteroAnn.type] || "highlight",
    color: zoteroAnn.color || colorMap[zoteroAnn.type] || "#ffd400",
    opacity: zoteroAnn.opacity != null ? Number(zoteroAnn.opacity) : 1.0,
    pageIndex: pageIndex,
  };

  // Extract position rects from Zotero annotation JSON
  if (zoteroAnn.position && zoteroAnn.position.rects) {
    const rects = zoteroAnn.position.rects;
    if (rects.length > 0) {
      rmAnn.position = {
        x: rects[0][0],
        y: rects[0][1],
        w: rects[0][2] - rects[0][0],
        h: rects[0][3] - rects[0][1],
      };
    }
  }

  // Extract ink paths for ink annotations
  if (zoteroAnn.type === "ink" && zoteroAnn.position?.paths) {
    rmAnn.paths = zoteroAnn.position.paths;
  }

  // Extract comment, stripping the document ID prefix
  if (zoteroAnn.comment) {
    const prefix = `[zTrM-RM] ${documentId}`;
    rmAnn.comment = zoteroAnn.comment.startsWith(prefix)
      ? zoteroAnn.comment.slice(prefix.length).replace(/^ \|? /, "") || null
      : zoteroAnn.comment;
  }

  return rmAnn;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    createAnnotation,
    validateAnnotation,
    logicalAnnotationId,
    createFingerprint,
    rmToZoteroJson,
    zoteroToRmJson,
  };
}