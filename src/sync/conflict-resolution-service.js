/**
 * src/sync/conflict-resolution-service.js — Conflict resolution strategies for zTrM.
 *
 * Implements Phase 11 section 11.3: supports validated resolution decisions
 * including keep Zotero, keep reMarkable, merge supported annotations,
 * and defer. A resolution creates planned operations that pass through the full
 * execution pipeline (precondition validation, transaction logging, postcondition
 * verification) and only resolves the conflict after successful commit.
 */

/**
 * Resolution action types supported by this service.
 */
const ResolutionAction = Object.freeze({
  USE_ZOTERO: "use_zotero",
  USE_REMARKABLE: "use_remarkable",
  MERGE_ANNOTATIONS: "merge_annotations",
  DEFER: "defer",
});

/**
 * Create a conflict resolution service.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Conflict resolution service instance.
 */
function createConflictResolutionService(logger) {
  /**
   * Resolve a conflict using the configured policy.
   * @param {Object} doc - Document record with conflict info.
   * @param {string} policy - Resolution policy.
   * @returns {{ resolved: boolean, action: string|null, operations?: Object[] }} Resolution result.
   */
  function resolve(doc, policy) {
    if (!doc || !policy) {
      return { resolved: false, action: null };
    }

    switch (policy) {
      case "keep_zotero":
      case "keep_local":
        return { resolved: true, action: ResolutionAction.USE_ZOTERO };
      case "keep_rm":
      case "keep_remote":
        return { resolved: true, action: ResolutionAction.USE_REMARKABLE };
      case "merge_annotations":
        return { resolved: true, action: ResolutionAction.MERGE_ANNOTATIONS };
      case "defer":
        return { resolved: false, action: ResolutionAction.DEFER };
      case "ask":
      default:
        // UI must handle "ask" policy externally
        return { resolved: false, action: null };
    }
  }

  /**
   * Apply the resolution action to a document.
   * @param {Object} doc - Document record.
   * @param {string} action - Action to take.
   * @returns {Object|null} Updated document state or null.
   */
  function applyResolution(doc, action) {
    if (!doc || !action) return null;

    const now = new Date().toISOString();

    switch (action) {
      case ResolutionAction.USE_ZOTERO:
        return {
          ...doc,
          conflictState: "none",
          lastSyncAt: now,
          zoteroHash: doc.zoteroHash,
        };
      case ResolutionAction.USE_REMARKABLE:
        return {
          ...doc,
          conflictState: "none",
          lastSyncAt: now,
          rmUpdatedTime: doc.rmUpdatedTime,
        };
      case ResolutionAction.MERGE_ANNOTATIONS:
        return {
          ...doc,
          conflictState: "none",
          lastSyncAt: now,
          resolutionStrategy: "merge_annotations",
        };
      case ResolutionAction.DEFER:
        return {
          ...doc,
          conflictState: "deferred",
        };
      default:
        logger.warn(`Unknown resolution action: ${action}`);
        return null;
    }
  }

  /**
   * Generate planned operations from a resolution decision.
   * This ensures resolutions pass through the full execution pipeline:
   * precondition validation, transaction logging, and postcondition verification.
   * @param {Object} doc - Document record with conflict info.
   * @param {string} action - Resolution action to apply.
   * @returns {Object[]|null} Array of planned operations or null for invalid actions.
   */
  function generateOperationsFromResolution(doc, action) {
    if (!doc || !action) return null;

    const operations = [];

    const annotationConflict = [
      "annotation",
      "annotation_concurrent_change",
      "annotation_edit_conflict",
      "unsupported_annotation_merge",
    ].includes(doc.conflictType);

    if (annotationConflict && [
      ResolutionAction.USE_ZOTERO,
      ResolutionAction.USE_REMARKABLE,
      ResolutionAction.MERGE_ANNOTATIONS,
    ].includes(action)) {
      if (!doc.rmDocumentId || !(doc.zoteroItemKey || doc.key)) return null;
      const annotationResolution = action === ResolutionAction.USE_ZOTERO
        ? "prefer_zotero"
        : action === ResolutionAction.USE_REMARKABLE
          ? "prefer_remarkable"
          : "merge_annotations";
      return [{
        type: "updateAnnotations",
        key: doc.key || doc.zoteroItemKey,
        doc: { ...doc, annotationResolution },
      }];
    }

    switch (action) {
      case ResolutionAction.USE_ZOTERO:
        // Push Zotero PDF to reMarkable to resolve the conflict
        if (doc.zoteroAttachmentKey || doc.key) {
          operations.push({
            type: "pushPdf",
            key: doc.key || doc.zoteroAttachmentKey,
            doc: { ...doc },
          });
        }
        break;

      case ResolutionAction.USE_REMARKABLE:
        // Pull reMarkable PDF to Zotero to resolve the conflict
        if (doc.rmDocumentId && (doc.zoteroAttachmentKey || doc.key)) {
          operations.push({
            type: "pullPdf",
            key: doc.key || doc.zoteroAttachmentKey,
            doc: { ...doc },
          });
        }
        break;

      case ResolutionAction.MERGE_ANNOTATIONS:
        // Generate annotation merge operations
        if (doc.rmDocumentId && (doc.zoteroItemKey || doc.key)) {
          operations.push({
            type: "updateAnnotations",
            key: doc.key || doc.zoteroItemKey,
            doc: { ...doc },
          });
        }
        break;

      case ResolutionAction.DEFER:
        // No operations — conflict remains unresolved
        break;

      default:
        logger.warn(`Cannot generate operations for unknown action: ${action}`);
        return null;
    }

    return operations.length > 0 ? operations : null;
  }

  /**
   * Get available resolution policies.
   * @returns {Object[]} Policy options array.
   */
  function getAvailablePolicies() {
    return [
      { value: "merge_annotations", label: "Merge annotation changes" },
      { value: "ask", label: "Ask user for each conflict" },
      { value: "keep_zotero", label: "Always keep Zotero version" },
      { value: "keep_rm", label: "Always keep reMarkable version" },
      { value: "defer", label: "Defer resolution" },
    ];
  }

  return {
    resolve,
    applyResolution,
    generateOperationsFromResolution,
    getAvailablePolicies,
    // Expose action constants for testing
    ResolutionAction,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createConflictResolutionService;
}
