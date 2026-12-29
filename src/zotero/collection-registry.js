/**
 * src/zotero/collection-registry.js — Per-library reMarkable collection registry.
 *
 * Manages the mapping between Zotero library IDs and their corresponding
 * "reMarkable" collection keys. Supports multiple libraries, each with its own
 * reMarkable collection. Migrates automatically from the legacy single
 * queueCollection preference.
 */

/**
 * Create a collection registry instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Collection registry instance.
 */
function createCollectionRegistry(logger) {
  /**
   * Internal registry state: { [libraryID_string]: { libraryID, collectionKey } }.
   */
  let _registry = {};

  /**
   * Initialize from preferences. Migrates legacy single queueCollection pref.
   */
  function init() {
    _registry = {};

    try {
      const legacyPref = Zotero.Prefs.get("extensions.ztrm.queueCollection", true);
      if (legacyPref) {
        try {
          const legacy = JSON.parse(legacyPref);
          if (legacy.libraryID && legacy.collectionKey) {
            _registry[String(legacy.libraryID)] = {
              libraryID: legacy.libraryID,
              collectionKey: legacy.collectionKey,
            };
            logger.info(
              `Collection registry: migrated library ${legacy.libraryID} → collection ${legacy.collectionKey}`
            );
          }
        } catch (_e) {
          logger.debug("Collection registry: legacy queueCollection preference is malformed, ignoring");
        }
      }
    } catch (_e) {
      logger.debug("Collection registry: could not read queueCollection preference");
    }

    logger.info(`Collection registry initialized with ${Object.keys(_registry).length} registration(s)`);
  }

  /**
   * Get or create the reMarkable collection for a library.
   * Creates it if it doesn't exist, then registers it.
   * @param {number} libraryID - Zotero library ID.
   * @returns {Promise<Object>} Zotero collection object.
   */
  async function getOrCreateCollection(libraryID) {
    // Check if already registered
    const existing = getCollection(libraryID);
    if (existing) return existing;

    // Search for existing "reMarkable" collection in this library
    const collections = Zotero.Collections.getByLibrary(libraryID) || [];
    let collection = collections.find(
      candidate => candidate.name === "reMarkable" && !candidate.deleted
    );

    // Create if not found
    if (!collection) {
      collection = new Zotero.Collection();
      collection.libraryID = libraryID;
      collection.name = "reMarkable";
      await collection.saveTx();
      logger.info(`Collection registry: created reMarkable collection for library ${libraryID}`);
    }

    // Register it
    registerCollection(libraryID, collection.key);

    return collection;
  }

  /**
   * Get the registered collection for a library, or null.
   * @param {number} libraryID - Zotero library ID.
   * @returns {Object|null} Zotero collection or null.
   */
  function getCollection(libraryID) {
    const reg = _registry[String(libraryID)];
    if (!reg) return null;

    try {
      const collection = Zotero.Collections.getByLibraryAndKey(
        reg.libraryID,
        reg.collectionKey
      );
      if (collection && !collection.deleted) return collection;
    } catch (_e) {
      // Collection may have been deleted — unregister stale entry
    }

    // Stale registration — remove it
    delete _registry[String(libraryID)];
    return null;
  }

  /**
   * Register a collection for a library (called after creation or manual setup).
   * @param {number} libraryID - Zotero library ID.
   * @param {string} collectionKey - Zotero collection key.
   */
  function registerCollection(libraryID, collectionKey) {
    _registry[String(libraryID)] = {
      libraryID,
      collectionKey,
    };

    // Update the legacy preference to point to the primary library (for backward compat)
    try {
      Zotero.Prefs.set(
        "extensions.ztrm.queueCollection",
        JSON.stringify({ libraryID, collectionKey }),
        true
      );
    } catch (_e) {
      // Non-fatal — legacy preference is optional
    }

    logger.info(
      `Collection registry: registered library ${libraryID} → collection ${collectionKey}`
    );
  }

  /**
   * Get all registered library→collection mappings.
   * @returns {Object[]} Array of { libraryID, collectionKey }.
   */
  function getAllRegistrations() {
    return Object.values(_registry);
  }

  /**
   * Unregister a library's collection (cleanup).
   * @param {number} libraryID - Zotero library ID.
   */
  function unregisterCollection(libraryID) {
    delete _registry[String(libraryID)];

    logger.info(`Collection registry: unregistered library ${libraryID}`);
  }

  /**
   * Check if a library is registered.
   * @param {number} libraryID - Zotero library ID.
   * @returns {boolean}
   */
  function isRegistered(libraryID) {
    return String(libraryID) in _registry;
  }

  return { init, getOrCreateCollection, getCollection, registerCollection,
           getAllRegistrations, unregisterCollection, isRegistered };
}

// Export for classic-script factory namespace (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createCollectionRegistry = createCollectionRegistry;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createCollectionRegistry;
}