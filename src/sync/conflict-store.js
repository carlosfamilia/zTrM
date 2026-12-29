/**
 * src/sync/conflict-store.js — Conflict state persistence for zTrM.
 *
 * Wraps syncStore's built-in conflict methods and adds:
 * - Conflict history (array of events per document)
 * - Schema validation on load/save
 * - Explicit deferred status support
 */

/**
 * Default schema version for conflict records.
 */
const CONFLICT_SCHEMA_VERSION = 1;

/**
 * Conflict status constants.
 */
const STATUS = Object.freeze({
  PENDING: "pending",
  RESOLVED: "resolved",
  DEFERRED: "deferred",
});

/**
 * Create a conflict store.
 * @param {Object} syncStore - Sync store instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Conflict store instance.
 */
function createConflictStore(syncStore, logger) {
  const _PREFIX = "conflicts";
  let _initialized = false;

  /**
   * Initialize the conflict store (no-op, stateless wrapper around syncStore).
   * @returns {Promise<void>}
   */
  async function init() {
    if (!syncStore?.isInitialized?.()) {
      throw new Error("Sync store must be initialized before conflict store");
    }
    const data = syncStore.get(_PREFIX, null);
    if (!data) syncStore.set(_PREFIX, {});
    _initialized = true;
  }

  function isInitialized() {
    return _initialized;
  }

  /**
   * Validate a conflict record's structure.
   * @param {Object} conflict - Conflict record to validate.
   * @returns {{valid: boolean, errors: string[]}} Validation result.
   */
  function validateConflict(conflict) {
    const errors = [];

    if (!conflict || typeof conflict !== "object") {
      return { valid: false, errors: ["Conflict record must be an object"] };
    }

    if (!conflict.documentId || typeof conflict.documentId !== "string") {
      errors.push("documentId must be a non-empty string");
    }

    if (!conflict.type || typeof conflict.type !== "string") {
      errors.push("type must be a non-empty string");
    }

    if (conflict.status && !STATUS[conflict.status.toUpperCase()]) {
      errors.push(`status must be one of: ${Object.keys(STATUS).join(", ")}`);
    }

    if (conflict.resolution && typeof conflict.resolution !== "object") {
      errors.push("resolution must be an object if provided");
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Save a conflict record with history tracking.
   * @param {Object} conflict - Conflict record to save.
   */
  function saveConflict(conflict) {
    try {
      const validation = validateConflict(conflict);
      if (!validation.valid) {
        throw new Error(`Invalid conflict record: ${validation.errors.join(", ")}`);
      }

      const key = conflict.documentId || `temp_${Date.now()}`;
      const existingData = syncStore.get(_PREFIX, {});
      const existing = existingData[key] || {};

      // Build history entry from this conflict event
      const historyEntry = {
        timestamp: new Date().toISOString(),
        status: conflict.status || STATUS.PENDING,
        type: conflict.type || "unknown",
        description: conflict.description || null,
      };

      // Merge with existing data, preserving creation time
      const merged = {
        ...existing,
        ...conflict,
        documentId: key,
        status: conflict.status || (existing.status || STATUS.PENDING),
        updatedAt: new Date().toISOString(),
        createdAt: existing.createdAt || new Date().toISOString(),
      };

      // Append to history array
      const history = existing.history || [];
      history.push(historyEntry);

      // Limit history to last 20 entries
      if (history.length > 20) {
        history.splice(0, history.length - 20);
      }

      merged.history = history;
      existingData[key] = merged;
      syncStore.set(_PREFIX, existingData);
      return merged;
    } catch (e) {
      logger.error(`Failed to save conflict: ${e.message}`);
      throw e;
    }
  }

  /**
   * Resolve a conflict record.
   * @param {string} documentId - Document identifier.
   * @param {Object} resolution - Resolution details.
   */
  function resolveConflict(documentId, resolution) {
    try {
      const key = documentId;
      const currentData = syncStore.get(_PREFIX, {});

      if (currentData[key]) {
        const existing = currentData[key];
        const historyEntry = {
          timestamp: new Date().toISOString(),
          status: STATUS.RESOLVED,
          resolution,
        };

        currentData[key] = {
          ...existing,
          status: STATUS.RESOLVED,
          resolution,
          resolvedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        // Append resolution to history
        const history = existing.history || [];
        history.push(historyEntry);
        if (history.length > 20) {
          history.splice(0, history.length - 20);
        }
        currentData[key].history = history;

        syncStore.set(_PREFIX, currentData);
        return currentData[key];
      }
      return null;
    } catch (e) {
      logger.error(`Failed to resolve conflict for ${documentId}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Defer a conflict (mark for later review).
   * @param {string} documentId - Document identifier.
   * @param {Object} [options] - Defer options.
   */
  function deferConflict(documentId, options = {}) {
    try {
      const key = documentId;
      const currentData = syncStore.get(_PREFIX, {});

      if (currentData[key]) {
        const existing = currentData[key];
        const historyEntry = {
          timestamp: new Date().toISOString(),
          status: STATUS.DEFERRED,
          reason: options.reason || null,
        };

        currentData[key] = {
          ...existing,
          status: STATUS.DEFERRED,
          deferredAt: new Date().toISOString(),
          deferReason: options.reason || null,
          updatedAt: new Date().toISOString(),
        };

        // Append defer to history
        const history = existing.history || [];
        history.push(historyEntry);
        if (history.length > 20) {
          history.splice(0, history.length - 20);
        }
        currentData[key].history = history;

        syncStore.set(_PREFIX, currentData);
        return currentData[key];
      }
      return null;
    } catch (e) {
      logger.error(`Failed to defer conflict for ${documentId}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Record a resolution failure.
   * @param {string} documentId - Document identifier.
   * @param {Error|string} error - Failure reason.
   */
  function recordResolutionFailure(documentId, error) {
    try {
      const key = documentId;
      const currentData = syncStore.get(_PREFIX, {});

      if (currentData[key]) {
        const existing = currentData[key];
        const failureEntry = {
          timestamp: new Date().toISOString(),
          status: "resolution_failed",
          error: error instanceof Error ? error.message : String(error),
        };

        // Append failure to history
        const history = existing.history || [];
        history.push(failureEntry);
        if (history.length > 20) {
          history.splice(0, history.length - 20);
        }

        currentData[key] = {
          ...existing,
          history,
          updatedAt: new Date().toISOString(),
        };

        syncStore.set(_PREFIX, currentData);
      }
    } catch (e) {
      logger.error(`Failed to record resolution failure for ${documentId}: ${e.message}`);
    }
  }

  /**
   * Delete a conflict record.
   * @param {string} documentId - Document identifier.
   */
  function deleteConflict(documentId) {
    try {
      const currentData = syncStore.get(_PREFIX, {});
      delete currentData[documentId];
      syncStore.set(_PREFIX, currentData);
    } catch (e) {
      logger.error(`Failed to delete conflict for ${documentId}: ${e.message}`);
    }
  }

  /**
   * Clear all conflict records.
   */
  function clearAllConflicts() {
    try {
      syncStore.set(_PREFIX, {});
    } catch (e) {
      logger.error(`Failed to clear conflicts: ${e.message}`);
    }
  }

  /**
   * Get all conflict records.
   * @returns {Object[]} Conflict records array.
   */
  function getAllConflicts() {
    try {
      const data = syncStore.get(_PREFIX, {});
      return Object.values(data);
    } catch (e) {
      logger.error(`Failed to get conflicts: ${e.message}`);
      return [];
    }
  }

  /**
   * Get conflict records for a specific document.
   * @param {string} documentId - Document identifier.
   * @returns {Object[]} Conflict records array.
   */
  function getConflictsForDocument(documentId) {
    try {
      const data = syncStore.get(_PREFIX, {});
      return Object.values(data).filter((c) => c.documentId === documentId);
    } catch (e) {
      logger.error(`Failed to get conflicts for ${documentId}: ${e.message}`);
      return [];
    }
  }

  /**
   * Get conflict history for a specific document.
   * @param {string} documentId - Document identifier.
   * @returns {Object[]} History entries array (most recent first).
   */
  function getConflictHistory(documentId) {
    try {
      const data = syncStore.get(_PREFIX, {});
      const conflict = Object.values(data).find((c) => c.documentId === documentId);
      if (conflict && conflict.history) {
        return [...conflict.history].reverse(); // Most recent first
      }
      return [];
    } catch (e) {
      logger.error(`Failed to get conflict history for ${documentId}: ${e.message}`);
      return [];
    }
  }

  /**
   * Get pending conflict count.
   * @returns {number}
   */
  function getPendingCount() {
    try {
      const data = syncStore.get(_PREFIX, {});
      return Object.values(data).filter((c) => c.status === STATUS.PENDING).length;
    } catch (e) {
      logger.error(`Failed to get pending count: ${e.message}`);
      return 0;
    }
  }

  /**
   * Get deferred conflict count.
   * @returns {number}
   */
  function getDeferredCount() {
    try {
      const data = syncStore.get(_PREFIX, {});
      return Object.values(data).filter((c) => c.status === STATUS.DEFERRED).length;
    } catch (e) {
      logger.error(`Failed to get deferred count: ${e.message}`);
      return 0;
    }
  }

  /**
   * Get resolved conflict count.
   * @returns {number}
   */
  function getResolvedCount() {
    try {
      const data = syncStore.get(_PREFIX, {});
      return Object.values(data).filter((c) => c.status === STATUS.RESOLVED).length;
    } catch (e) {
      logger.error(`Failed to get resolved count: ${e.message}`);
      return 0;
    }
  }

  /**
   * Get all status constants (for external access).
   * @returns {Object} Status constants.
   */
  function getStatuses() {
    return STATUS;
  }

  /**
   * Get the conflict schema version.
   * @returns {number}
   */
  function getSchemaVersion() {
    return CONFLICT_SCHEMA_VERSION;
  }

  return {
    init,
    validateConflict,
    getAllConflicts,
    getConflictsForDocument,
    getConflictHistory,
    saveConflict,
    resolveConflict,
    deferConflict,
    recordResolutionFailure,
    deleteConflict,
    clearAllConflicts,
    getPendingCount,
    getDeferredCount,
    getResolvedCount,
    getStatuses,
    getSchemaVersion,
    isInitialized,
  };
}

// Export status constants for external access
createConflictStore.STATUS = STATUS;

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createConflictStore;
}
