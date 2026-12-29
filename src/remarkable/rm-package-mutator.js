/**
 * src/remarkable/rm-package-mutator.js — reMarkable package mutator for annotation layer updates.
 *
 * Creates mutation payloads for updating RM document annotation layers.
 */

/**
 * Create an RM package mutator.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Package mutator instance.
 */
function createRmPackageMutator(logger) {
  /**
   * Create layer write operations for new annotations.
   * @param {Object[]} newAnnotations - New annotation data.
   * @returns {Object[]} Layer write operations array.
   */
  function createLayerWrites(newAnnotations) {
    if (!newAnnotations || !Array.isArray(newAnnotations)) return [];

    const writes = [];

    for (const ann of newAnnotations) {
      if (!ann || !ann.id) continue;

      writes.push({
        id: ann.id,
        hash: ann.hash || null,
        data: ann.data || null,
      });
    }

    return writes;
  }

  /**
   * Create layer delete operations for removed annotations.
   * @param {string[]} deletedIds - Array of annotation IDs to delete.
   * @returns {Object[]} Layer delete operations array.
   */
  function createLayerDeletes(deletedIds) {
    if (!deletedIds || !Array.isArray(deletedIds)) return [];

    return deletedIds.map((id) => ({
      id: id,
      delete: true,
    }));
  }

  /**
   * Merge existing and new layer entries.
   * @param {Object[]} existingEntries - Existing layer entries from package.
   * @param {Object[]} newAnnotations - New/updated annotation data.
   * @returns {Object[]} Merged entries array.
   */
  function mergeLayerEntries(existingEntries, newAnnotations) {
    const merged = {};

    // Start with existing entries
    if (existingEntries && Array.isArray(existingEntries)) {
      for (const entry of existingEntries) {
        if (entry && entry.id) {
          merged[entry.id] = { ...entry };
        }
      }
    }

    // Apply new/updated annotations
    if (newAnnotations && Array.isArray(newAnnotations)) {
      for (const ann of newAnnotations) {
        if (!ann || !ann.id) continue;

        merged[ann.id] = {
          id: ann.id,
          hash: ann.hash || null,
          data: ann.data || null,
        };
      }
    }

    return Object.values(merged);
  }

  /**
   * Build a complete layer update payload.
   * @param {Object} options - Update options.
   * @param {Object[]} [options.existingEntries] - Existing layer entries.
   * @param {Object[]} [options.newAnnotations] - New/updated annotations.
   * @param {string[]} [options.deletedIds] - IDs of deleted annotations.
   * @returns {Object} Layer update payload.
   */
  function buildLayerUpdatePayload(options = {}) {
    const { existingEntries, newAnnotations, deletedIds } = options;

    // Merge existing and new entries
    const mergedEntries = mergeLayerEntries(existingEntries, newAnnotations);

    // Create delete operations
    const deletes = createLayerDeletes(deletedIds || []);

    return {
      itemEntries: mergedEntries,
      deletes: deletes,
    };
  }

  /**
   * Calculate layer signature from entries.
   * @param {Object[]} entries - Layer entries.
   * @returns {string} Signature string (entry_id:hash pairs, sorted).
   */
  function calculateLayerSignature(entries) {
    if (!entries || !Array.isArray(entries)) return "";

    const signatures = entries
      .filter((e) => e && e.id)
      .map((e) => `${e.id}:${e.hash || ""}`)
      .sort()
      .join("|");

    return signatures;
  }

  /**
   * Detect layer changes between two entry sets.
   * @param {Object[]} oldEntries - Previous entries.
   * @param {Object[]} newEntries - New entries.
   * @returns {{ added: string[], removed: string[], modified: string[] }} Change detection result.
   */
  function detectLayerChanges(oldEntries, newEntries) {
    const oldMap = new Map();
    const newMap = new Map();

    if (oldEntries && Array.isArray(oldEntries)) {
      for (const entry of oldEntries) {
        if (entry && entry.id) {
          oldMap.set(entry.id, entry);
        }
      }
    }

    if (newEntries && Array.isArray(newEntries)) {
      for (const entry of newEntries) {
        if (entry && entry.id) {
          newMap.set(entry.id, entry);
        }
      }
    }

    const added = [];
    const removed = [];
    const modified = [];

    // Find added and modified entries
    for (const [id, newEntry] of newMap) {
      const oldEntry = oldMap.get(id);
      if (!oldEntry) {
        added.push(id);
      } else if (oldEntry.hash !== newEntry.hash) {
        modified.push(id);
      }
    }

    // Find removed entries
    for (const [id] of oldMap) {
      if (!newMap.has(id)) {
        removed.push(id);
      }
    }

    return { added, removed, modified };
  }

  /**
   * Validate layer entry format.
   * @param {Object} entry - Layer entry to validate.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateLayerEntry(entry) {
    const errors = [];

    if (!entry || typeof entry !== "object") {
      return { valid: false, errors: ["Layer entry must be an object"] };
    }

    if (!entry.id || typeof entry.id !== "string") {
      errors.push("Layer entry must have a string 'id' field");
    }

    return { valid: errors.length === 0, errors };
  }

  return {
    createLayerWrites,
    createLayerDeletes,
    mergeLayerEntries,
    buildLayerUpdatePayload,
    calculateLayerSignature,
    detectLayerChanges,
    validateLayerEntry,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createRmPackageMutator;
}