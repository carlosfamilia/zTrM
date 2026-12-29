/**
 * src/zotero/collection-mapper.js — Zotero collection to reMarkable folder mapping for zTrM.
 *
 * Maps Zotero collections to reMarkable folder paths and handles the bidirectional mapping.
 */

/**
 * Create a collection mapper.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Collection mapper instance.
 */
function createCollectionMapper(logger) {
  /**
   * Get the root folder path from preferences.
   * @returns {string} Root folder path (default: "/Zotero").
   */
  function getRootFolder() {
    try {
      return Zotero.Prefs.get("extensions.ztrm.rmRootFolder", true) || "/Zotero";
    } catch (e) {
      return "/Zotero";
    }
  }

  /**
   * Map a Zotero collection to a reMarkable folder path.
   * @param {Object} collection - Zotero collection object.
   * @returns {string} reMarkable folder path (e.g., "/Zotero/CollectionName").
   */
  function mapToRmPath(collection) {
    if (!collection) return getRootFolder();

    try {
      const root = getRootFolder();
      const name = collection.name || "Untitled";

      // Sanitize the collection name for RM folder
      const sanitized = _sanitizeFolderName(name);

      if (root === "/") {
        return `/${sanitized}`;
      }

      return `${root}/${sanitized}`;
    } catch (e) {
      logger.error(`Failed to map collection to RM path: ${e.message}`);
      return getRootFolder();
    }
  }

  /**
   * Map a Zotero library to a reMarkable root folder.
   * @param {string} libraryName - Zotero library name.
   * @returns {string} reMarkable root folder path.
   */
  function mapLibraryToFolder(libraryName) {
    if (!libraryName) return getRootFolder();

    const root = getRootFolder();
    const sanitized = _sanitizeFolderName(libraryName);

    if (root === "/") {
      return `/${sanitized}`;
    }

    return `${root}/${sanitized}`;
  }

  /**
   * Get all Zotero collections for a user.
   * @returns {Object[]} Array of collection objects with key and name.
   */
  function getAllCollections() {
    const collections = [];

    try {
      const zoo = new Zotero.ZoteroServerConnection();
      // Use the actual Zotero API to get collections
      const processCollections = (colls) => {
        for (const coll of colls) {
          collections.push({
            key: coll.key,
            name: coll.name,
            parentKey: coll.parentCollection?.key || null,
          });

          // Recursively get child collections
          const children = coll.childCollections;
          if (children && children.length > 0) {
            processCollections(children);
          }
        }
      };

      // Get top-level collections
      const ztoolkit = globalThis.ZoteroToolkit || Zotero.ZToolKit;
      if (ztoolkit?.Collection) {
        const all = ztoolkit.Collection.getAll(Zotero.Libraries.userLibraryID);
        processCollections(all);
      }
    } catch (e) {
      logger.error(`Failed to get collections: ${e.message}`);
    }

    return collections;
  }

  /**
   * Get child collections for a parent collection.
   * @param {string} parentKey - Parent collection key.
   * @returns {Object[]} Child collections array.
   */
  function getChildCollections(parentKey) {
    const children = [];

    try {
      const ztoolkit = globalThis.ZoteroToolkit || Zotero.ZToolKit;
      if (ztoolkit?.Collection) {
        const parent = ztoolkit.Collection.get(parentKey);
        if (parent) {
          const childCols = parent.childCollections;
          for (const coll of childCols) {
            children.push({
              key: coll.key,
              name: coll.name,
            });
          }
        }
      }
    } catch (e) {
      logger.error(`Failed to get child collections: ${e.message}`);
    }

    return children;
  }

  /**
   * Get the full path of a collection (including parent paths).
   * @param {Object} collection - Zotero collection object.
   * @returns {string} Full path (e.g., "/Zotero/Parent/Child").
   */
  function getCollectionFullPath(collection) {
    if (!collection) return getRootFolder();

    try {
      const parts = [];
      let current = collection;

      // Walk up the hierarchy
      while (current) {
        parts.unshift(_sanitizeFolderName(current.name || "Untitled"));

        const parent = current.parentCollection;
        current = parent && parent.name ? parent : null;
      }

      const root = getRootFolder();
      if (root === "/") {
        return `/${parts.join("/")}`;
      }

      return `${root}/${parts.join("/")}`;
    } catch (e) {
      logger.error(`Failed to get collection full path: ${e.message}`);
      return getRootFolder();
    }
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
   * Parse a reMarkable folder path back to Zotero collection key.
   * @param {string} rmPath - reMarkable folder path.
   * @returns {string|null} Zotero collection key or null for root.
   */
  function parseRmPath(rmPath) {
    if (!rmPath) return null;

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

    // For now, return the first part as collection name
    // In a full implementation, this would map back to Zotero keys
    const parts = relative.split("/");
    return parts[0] || null;
  }

  /**
   * Resolve one or more Zotero collection keys to a reMarkable folder path.
   * The sync collection itself is rooted at the configured RM root folder;
   * callers may pass collection names/objects when using per-collection
   * routing, but the first resolvable collection determines the path.
   * @param {Array} collections - Collection keys or collection objects.
   * @returns {Promise<string>} Remote folder path.
   */
  async function mapCollectionsToFolder(collections = []) {
    const values = Array.isArray(collections) ? collections : [collections];
    for (const value of values) {
      const collection = typeof value === "object"
        ? value
        : Zotero.Collections?.getByLibraryAndKey?.(
          Zotero.Libraries?.userLibraryID,
          value
        );
      if (collection) return getCollectionFullPath(collection);
    }
    return getRootFolder();
  }

  return {
    getRootFolder,
    mapToRmPath,
    mapLibraryToFolder,
    getAllCollections,
    getChildCollections,
    getCollectionFullPath,
    mapCollectionsToFolder,
    parseRmPath,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createCollectionMapper;
}
