/**
 * src/core/models/conflict.js — Canonical conflict model for zTrM.
 */

/**
 * Create a new canonical conflict record.
 * @param {Object} data - Partial or complete conflict data.
 * @returns {Object} Canonical conflict record.
 */
function createConflict(data = {}) {
  return {
    // Document identity
    documentId: data.documentId || null,

    // Conflict type
    type: data.type || "pdf", // pdf | annotation | metadata

    // Side descriptions
    zoteroSide: data.zoteroSide || null,
    rmSide: data.rmSide || null,

    // Resolution state
    status: data.status || "pending", // pending | resolved | ignored

    // Resolution details
    resolution: data.resolution || null, // keep_zotero | keep_rm | merge_annotations

    // Metadata
    createdAt: data.createdAt || null,
    resolvedAt: data.resolvedAt || null,

    // Schema version for forward compatibility
    _schemaVersion: 1,
  };
}

/**
 * Validate a conflict record.
 * @param {Object} conflict - Conflict record to validate.
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateConflict(conflict) {
  const errors = [];

  if (!conflict || typeof conflict !== "object") {
    return { valid: false, errors: ["Conflict must be an object"] };
  }

  // Type validation
  const validTypes = ["pdf", "annotation", "metadata"];
  if (!validTypes.includes(conflict.type)) {
    errors.push(`type must be one of: ${validTypes.join(", ")}`);
  }

  // Status validation
  const validStatuses = ["pending", "resolved", "ignored"];
  if (!validStatuses.includes(conflict.status)) {
    errors.push(`status must be one of: ${validStatuses.join(", ")}`);
  }

  // Resolution validation if present
  const validResolutions = ["keep_zotero", "keep_rm", "merge_annotations"];
  if (conflict.resolution && !validResolutions.includes(conflict.resolution)) {
    errors.push(`resolution must be one of: ${validResolutions.join(", ")}`);
  }

  return { valid: errors.length === 0, errors };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    createConflict,
    validateConflict,
  };
}
