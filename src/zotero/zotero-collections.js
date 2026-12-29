/**
 * src/zotero/zotero-collections.js — Zotero collection adapter for zTrM.
 *
 * Provides collection membership, hierarchy traversal, path normalization,
 * sync scope identification, and RM folder mapping.
 */

/**
 * Create a Zotero collections adapter.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Collections adapter instance.
 */
function createZoteroCollections(logger) {
  const DEFAULT_ROOT_FOLDER = "/Zotero";

  /**
   * Get the root folder path from preferences.
   * @returns {string} Root folder path (default: "/Zotero").
   */
  function getRootFolder() {
    try {
      return Zotero.Prefs.get("extensions.ztrm.rmRootFolder", true) || DEFAULT_ROOT_FOLDER;
    } catch (e) {
      return DEFAULT_ROOT_FOLDER;
    }
  }

  /**
   * Get the configured sync scope (collection keys to synchronize).
   * Empty array means all collections.
   * @returns {string[]} Array of collection keys.
   */
  function getSyncScope() {
    try {
      const scopeRaw = Zotero.Prefs.get("extensions.ztrm.syncScope", true);
      if (!scopeRaw) return []; // Empty = all collections
      const parsed = JSON.parse(scopeRaw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      logger.warn(`Failed to parse sync scope: ${e.message}`);
      return [];
    }
  }

  /**
   * Retrieve collection membership for an item.
   * Returns the chain of collections from top-level to immediate parent.
   * @param {string} itemKey - Zotero item key.
   * @param {number} [libraryID] - Library ID (defaults to user library).
   * @returns {Object[]} Array of collection info objects, ordered from root to leaf.
   */
  function getCollectionMembership(itemKey, libraryID) {
    try {
      const lib = libraryID ?? Zotero.Libraries.userLibraryID;
      const item = Zotero.Items.getByLibraryAndKey(lib, itemKey);
      if (!item) return [];

      const collectionKeys = item.getCollections();
      if (collectionKeys.length === 0) return [];

      // Build the chain from root to leaf
      const visited = new Set();
      const result = [];

      // First, collect all collections in the membership chain
      for (const key of collectionKeys) {
        const coll = Zotero.Collections.getByLibraryAndKey(lib, key);
        if (!coll || visited.has(key)) continue;
        visited.add(key);

        // Walk up to parents
        let parent = coll.parentCollection;
        while (parent && parent.name) {
          if (visited.has(parent.key)) break;
          visited.add(parent.key);
          parent = parent.parentCollection;
        }
      }

      // Now build ordered chain from root to each collection
      for (const key of collectionKeys) {
        const chain = _buildCollectionChain(key, lib, visited);
        result.push(...chain);
      }

      // Deduplicate while preserving order
      const seen = new Set();
      return result.filter((c) => {
        if (seen.has(c.key)) return false;
        seen.add(c.key);
        return true;
      });
    } catch (e) {
      logger.error(`Failed to get collection membership for ${itemKey}: ${e.message}`);
      return [];
    }
  }

  /**
   * Build a collection chain from root to the given collection.
   * @param {string} key - Collection key.
   * @param {number} libraryID - Library ID.
   * @param {Set} [allowedKeys] - Set of allowed collection keys.
   * @returns {Object[]} Ordered chain from root to leaf.
   */
  function _buildCollectionChain(key, libraryID, allowedKeys) {
    const chain = [];
    let current = Zotero.Collections.getByLibraryAndKey(libraryID, key);

    // Walk up to root
    const ancestors = [];
    while (current && current.name) {
      if (!allowedKeys || allowedKeys.has(current.key)) {
        ancestors.unshift(current);
      } else {
        break;
      }
      const parent = current.parentCollection;
      if (parent && parent.name) {
        current = parent;
      } else {
        break;
      }
    }

    return ancestors;
  }

  /**
   * Traverse the collection hierarchy starting from a given collection.
   * Returns a tree structure with children recursively resolved.
   * @param {string} collectionKey - Collection key to start from.
   * @returns {Object} Collection tree node.
   */
  function traverseHierarchy(collectionKey) {
    try {
      const coll = Zotero.Collections.getByLibraryAndKey(
        Zotero.Libraries.userLibraryID,
        collectionKey
      );
      if (!coll) return null;

      return _buildCollectionTree(coll);
    } catch (e) {
      logger.error(`Failed to traverse hierarchy from ${collectionKey}: ${e.message}`);
      return null;
    }
  }

  /**
   * Build a collection tree node recursively.
   * @param {Object} collection - Zotero collection object.
   * @returns {Object} Tree node with key, name, children.
   */
  function _buildCollectionTree(collection) {
    const node = {
      key: collection.key,
      name: collection.name || "Untitled",
      libraryID: collection.libraryID,
      children: [],
    };

    try {
      const childCols = collection.childCollections;
      if (childCols && childCols.length > 0) {
        for (const child of childCols) {
          node.children.push(_buildCollectionTree(child));
        }
      }
    } catch (e) {
      logger.warn(`Failed to get children of collection ${collection.key}: ${e.message}`);
    }

    return node;
  }

  /**
   * Normalize a collection key to a path string.
   * @param {string} collectionKey - Zotero collection key.
   * @param {number} [libraryID] - Library ID.
   * @returns {string} Normalized path (e.g., "/Zotero/Parent/Child").
   */
  function normalizePath(collectionKey, libraryID) {
    try {
      const lib = libraryID ?? Zotero.Libraries.userLibraryID;
      const coll = Zotero.Collections.getByLibraryAndKey(lib, collectionKey);
      if (!coll) return getRootFolder();

      const parts = [];
      let current = coll;

      while (current && current.name) {
        parts.unshift(_sanitizeFolderName(current.name));
        const parent = current.parentCollection;
        if (parent && parent.name) {
          current = parent;
        } else {
          break;
        }
      }

      const root = getRootFolder();
      if (root === "/") {
        return `/${parts.join("/")}`;
      }

      return `${root}/${parts.join("/")}`;
    } catch (e) {
      logger.error(`Failed to normalize path for ${collectionKey}: ${e.message}`);
      return getRootFolder();
    }
  }

  /**
   * Map a collection key to a reMarkable folder path.
   * @param {string} collectionKey - Zotero collection key.
   * @param {number} [libraryID] - Library ID.
   * @returns {string} reMarkable folder path (e.g., "/Zotero/CollectionName").
   */
  function mapToRmFolder(collectionKey, libraryID) {
    return normalizePath(collectionKey, libraryID);
  }

  /**
   * Detect collections that have been moved (parent changed).
   * Compares stored path mappings against current hierarchy.
   * @param {Object} storedMapping - Previous collection-to-path mapping.
   * @returns {Object[]} Array of { key, oldPath, newPath } for moved collections.
   */
  function detectMovedCollections(storedMapping) {
    if (!storedMapping || typeof storedMapping !== "object") return [];

    const moves = [];
    try {
      for (const [key, oldPath] of Object.entries(storedMapping)) {
        const newPath = normalizePath(key);
        if (newPath !== oldPath) {
          moves.push({ key, oldPath, newPath });
        }
      }
    } catch (e) {
      logger.error(`Failed to detect moved collections: ${e.message}`);
    }

    return moves;
  }

  /**
   * Detect collections that have been renamed.
   * @param {Object} storedMapping - Previous collection-to-path mapping.
   * @returns {Object[]} Array of { key, oldName, newName } for renamed collections.
   */
  function detectRenamedCollections(storedMapping) {
    if (!storedMapping || typeof storedMapping !== "object") return [];

    const renames = [];
    try {
      for (const [key, oldPath] of Object.entries(storedMapping)) {
        const coll = Zotero.Collections.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          key
        );
        if (!coll) continue;

        const currentName = coll.name || "Untitled";
        // Extract old name from the stored path (last segment after root)
        const root = getRootFolder();
        let oldName = currentName; // Default to current if we can't parse
        if (root !== "/" && oldPath.startsWith(root + "/")) {
          const pathParts = oldPath.slice(root.length + 1).split("/");
          if (pathParts.length > 0) {
            oldName = pathParts[pathParts.length - 1];
          }
        }

        if (oldName !== currentName) {
          renames.push({ key, oldName, newName: currentName });
        }
      }
    } catch (e) {
      logger.error(`Failed to detect renamed collections: ${e.message}`);
    }

    return renames;
  }

  /**
   * Get all collections in the user library.
   * @param {number} [libraryID] - Library ID (defaults to user library).
   * @returns {Object[]} Array of all collections with key, name, parentKey.
   */
  function getAllCollections(libraryID) {
    const lib = libraryID ?? Zotero.Libraries.userLibraryID;
    const collections = [];

    try {
      const allCols = Zotero.Collections.getByLibrary(lib);
      for (const coll of allCols) {
        collections.push({
          key: coll.key,
          name: coll.name || "Untitled",
          libraryID: coll.libraryID,
          parentKey: coll.parentCollection?.key || null,
        });
      }
    } catch (e) {
      logger.error(`Failed to get all collections: ${e.message}`);
    }

    return collections;
  }

  /**
   * Sanitize a folder name for reMarkable.
   * @param {string} name - Raw folder name.
   * @returns {string} Sanitized name.
   */
  function _sanitizeFolderName(name) {
    if (!name || typeof name !== "string") return "Untitled";

    // Remove characters that might cause issues
    let sanitized = name.replace(/[<>:"/\\|?*]/g, "");

    // Collapse multiple spaces
    sanitized = sanitized.replace(/\s+/g, " ").trim();

    // Limit length
    if (sanitized.length > 100) {
      sanitized = sanitized.slice(0, 100);
    }

    return sanitized || "Untitled";
  }

  /**
   * Parse a reMarkable folder path back to a collection key.
   * @param {string} rmPath - reMarkable folder path.
   * @returns {string|null} Zotero collection key or null for root.
   */
  function parseRmPath(rmPath) {
    if (!rmPath || typeof rmPath !== "string") return null;

    const root = getRootFolder();
    let relative = rmPath;

    // Remove root prefix
    if (relative.startsWith(root)) {
      relative = relative.slice(root.length);
    }

    // Remove leading slash
    if (relative.startsWith("/")) {
      relative = relative.slice(1);
    }

    if (!relative) return null;

    // Match the last path segment against collection names
    const parts = relative.split("/");
    const targetName = parts[parts.length - 1];

    // Search for a collection with this name
    const allCols = getAllCollections();
    for (const coll of allCols) {
      if (coll.name === targetName) {
        return coll.key;
      }
    }

    // Fallback: return the name as a pseudo-key (caller should handle)
    return targetName;
  }

  /**
   * Get the root folder path.
   * @returns {string} Root folder path.
   */
  function getRootFolderSetting() {
    return getRootFolder();
  }

  /**
   * Update the root folder path in preferences.
   * @param {string} newPath - New root folder path.
   */
  function setRootFolder(newPath) {
    try {
      Zotero.Prefs.set("extensions.ztrm.rmRootFolder", newPath || DEFAULT_ROOT_FOLDER, true);
    } catch (e) {
      logger.error(`Failed to set root folder: ${e.message}`);
    }
  }

  return {
    getRootFolder: getRootFolderSetting,
    setRootFolder,
    getSyncScope,
    getCollectionMembership,
    traverseHierarchy,
    normalizePath,
    mapToRmFolder,
    detectMovedCollections,
    detectRenamedCollections,
    getAllCollections,
    parseRmPath,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createZoteroCollections;
}