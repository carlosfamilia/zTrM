/**
 * src/zotero/zotero-items.js — Zotero item adapter for zTrM.
 *
 * Provides item retrieval by stable ID/key, scope enumeration, parent/child
 * relationships, bibliographic metadata normalization, and change observation.
 */

/**
 * Create a Zotero items adapter.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Items adapter instance.
 */
function createZoteroItems(logger) {
  /**
   * Retrieve an item by its stable key.
   * @param {string} key - Zotero item key.
   * @param {number} [libraryID] - Library ID (defaults to user library).
   * @returns {Object|null} Normalized item data or null.
   */
  function getItemByKey(key, libraryID) {
    try {
      const lib = libraryID ?? Zotero.Libraries.userLibraryID;
      const item = Zotero.Items.getByLibraryAndKey(lib, key);
      if (!item) return null;

      return normalizeItem(item);
    } catch (e) {
      logger.error(`Failed to get item by key ${key}: ${e.message}`);
      return null;
    }
  }

  /**
   * Retrieve an item by its internal ID.
   * @param {number} id - Zotero item ID.
   * @returns {Object|null} Normalized item data or null.
   */
  function getItemById(id) {
    try {
      const item = Zotero.Items.get(id);
      if (!item) return null;

      return normalizeItem(item);
    } catch (e) {
      logger.error(`Failed to get item by ID ${id}: ${e.message}`);
      return null;
    }
  }

  /**
   * Enumerate items within the configured synchronization scope.
   * @param {Object} [options] - Enumeration options.
   * @param {string[]} [options.collectionKeys] - Filter by collection keys.
   * @param {string} [options.itemType] - Filter by item type (e.g., "bookItem", "journalArticle").
   * @param {boolean} [options.includeAttachments] - Include attachment items.
   * @returns {Object[]} Array of normalized item identities.
   */
  function enumerateScope(options = {}) {
    const { collectionKeys, itemType, includeAttachments } = options;
    const items = [];

    try {
      const libID = Zotero.Libraries.userLibraryID;

      if (collectionKeys && collectionKeys.length > 0) {
        // Enumerate items from specific collections
        for (const collKey of collectionKeys) {
          const coll = Zotero.Collections.getByLibraryAndKey(libID, collKey);
          if (!coll) continue;

          const itemIDs = coll.getItems(true); // recursive
          for (const id of itemIDs) {
            const item = Zotero.Items.get(id);
            if (!item || !item.isRegularItem()) continue;

            // Filter by item type
            if (itemType && item.itemTypeID !== Zotero.ItemTypes.getID(itemType)) continue;

            items.push(normalizeItemIdentity(item));
          }
        }
      } else {
        // Enumerate all items in the user library
        const allItems = Zotero.Items.getByLibraryAndCondition(libID, {
          regularOnly: true,
        });

        for (const item of allItems) {
          // Filter by item type
          if (itemType && item.itemTypeID !== Zotero.ItemTypes.getID(itemType)) continue;

          items.push(normalizeItemIdentity(item));
        }
      }
    } catch (e) {
      logger.error(`Failed to enumerate scope: ${e.message}`);
    }

    return items;
  }

  /**
   * Retrieve the parent bibliographic item for an attachment.
   * @param {Object} attachment - Zotero attachment item (key or object).
   * @returns {Object|null} Normalized parent item or null.
   */
  function getParentItem(attachment) {
    try {
      let item;
      if (typeof attachment === "string") {
        // Assume it's a key
        item = Zotero.Items.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          attachment
        );
      } else if (attachment.key) {
        item = Zotero.Items.getByLibraryAndKey(
          attachment.libraryID ?? Zotero.Libraries.userLibraryID,
          attachment.key
        );
      } else if (attachment.id) {
        item = Zotero.Items.get(attachment.id);
      } else if (attachment.isRegularItem) {
        item = attachment;
      } else {
        return null;
      }

      if (!item) return null;

      const parent = item.parentItem;
      if (!parent || !parent.isRegularItem()) return null;

      return normalizeItem(parent);
    } catch (e) {
      logger.error(`Failed to get parent item: ${e.message}`);
      return null;
    }
  }

  /**
   * Retrieve child attachments of a bibliographic item.
   * @param {Object|string} parentItem - Zotero parent item (key or object).
   * @param {string} [mimeType] - Filter by MIME type (e.g., "application/pdf").
   * @returns {Object[]} Array of normalized attachment info.
   */
  function getChildAttachments(parentItem, mimeType) {
    const attachments = [];

    try {
      let item;
      if (typeof parentItem === "string") {
        item = Zotero.Items.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          parentItem
        );
      } else if (parentItem.key) {
        item = Zotero.Items.getByLibraryAndKey(
          parentItem.libraryID ?? Zotero.Libraries.userLibraryID,
          parentItem.key
        );
      } else if (parentItem.id) {
        item = Zotero.Items.get(parentItem.id);
      } else if (parentItem.isRegularItem) {
        item = parentItem;
      } else {
        return [];
      }

      if (!item) return [];

      const attachmentIDs = item.getAttachments();
      for (const attId of attachmentIDs) {
        const att = Zotero.Items.get(attId);
        if (!att || !att.isAttachment()) continue;

        // Filter by MIME type using Zotero 9 API
        if (mimeType) {
          const isPdf = typeof att.isPDFAttachment === "function"
            ? att.isPDFAttachment()
            : att.attachmentContentType === mimeType;
          if (!isPdf) continue;
        }

        const info = normalizeAttachmentInfo(att);
        if (info) {
          attachments.push(info);
        }
      }
    } catch (e) {
      logger.error(`Failed to get child attachments: ${e.message}`);
    }

    return attachments;
  }

  /**
   * Normalize a Zotero item to stable identity + bibliographic metadata.
   * Returns stable identities rather than long-lived mutable Zotero objects.
   * @param {Object} item - Zotero item object.
   * @returns {Object} Normalized item data.
   */
  function normalizeItem(item) {
    if (!item || !item.key) return null;

    const result = normalizeItemIdentity(item);
    Object.assign(result, normalizeBibliographicMetadata(item));
    return result;
  }

  /**
   * Normalize a Zotero item to a stable identity object.
   * @param {Object} item - Zotero item object.
   * @returns {Object} Stable identity with key, libraryID, itemType.
   */
  function normalizeItemIdentity(item) {
    if (!item || !item.key) return null;

    return {
      key: item.key,
      libraryID: item.libraryID,
      itemType: item.itemType,
      itemTypeLabel: Zotero.ItemTypes.getName(item.itemTypeID),
      dateAdded: item.dateAdded?.toISOString() || null,
      dateModified: item.dateModified?.toISOString() || null,
    };
  }

  /**
   * Normalize bibliographic metadata from a Zotero item.
   * @param {Object} item - Zotero regular item.
   * @returns {Object} Bibliographic metadata.
   */
  function normalizeBibliographicMetadata(item) {
    if (!item || !item.isRegularItem()) return {};

    return {
      title: item.getTitle() || "",
      creators: normalizeCreators(item.getCreators()),
      publicationTitle: item.getField("publicationTitle") || "",
      volume: item.getField("volume") || "",
      issue: item.getField("issue") || "",
      publisher: item.getField("publisher") || "",
      place: item.getField("place") || "",
      date: item.getField("date") || "",
      DOI: item.DOI || null,
      ISBN: item.ISBN || null,
      ISSN: item.ISSN || null,
      url: item.url || null,
      abstract: item.getField("abstractNote") || "",
      language: item.language || null,
      rights: item.getField("rights") || null,
      numberOfPages: item.numberOfPages || 0,
    };
  }

  /**
   * Normalize creator list from a Zotero item.
   * @param {Object[]} creators - Zotero creator objects.
   * @returns {Object[]} Normalized creators array.
   */
  function normalizeCreators(creators) {
    if (!Array.isArray(creators)) return [];

    return creators.map((c) => ({
      firstName: c.firstName || "",
      lastName: c.lastName || "",
      name: c.name || "",
      creatorType: c.creatorType,
      fieldMode: c.fieldMode,
    }));
  }

  /**
   * Normalize attachment item info to a stable object.
   * @param {Object} att - Zotero attachment item.
   * @returns {Object} Normalized attachment info.
   */
  function normalizeAttachmentInfo(att) {
    if (!att || !att.key) return null;

    return {
      key: att.key,
      libraryID: att.libraryID,
      title: att.getTitle() || "",
      mimeType: att.attachmentContentType || "",
      fileName: att.attachmentFilename || null,
      isLinkedFile: att.attachmentLinkMode === Zotero.Attachments.LINK_MODE_LINKED_FILE,
      isStoredFile: att.attachmentLinkMode === Zotero.Attachments.LINK_MODE_IMPORTED_FILE,
      contentType: att.attachmentContentType || null,
    };
  }

  /**
   * Get all regular items in the library with optional filters.
   * @param {Object} [options] - Filter options.
   * @param {string[]} [options.itemTypes] - Item type labels to include.
   * @returns {Object[]} Array of normalized item identities.
   */
  function getAllItems(options = {}) {
    const { itemTypes } = options;
    const items = [];

    try {
      const libID = Zotero.Libraries.userLibraryID;
      const allItems = Zotero.Items.getByLibraryAndCondition(libID, {
        regularOnly: true,
      });

      for (const item of allItems) {
        if (itemTypes && itemTypes.length > 0) {
          const typeLabel = Zotero.ItemTypes.getName(item.itemTypeID);
          if (!itemTypes.includes(typeLabel)) continue;
        }

        items.push(normalizeItemIdentity(item));
      }
    } catch (e) {
      logger.error(`Failed to get all items: ${e.message}`);
    }

    return items;
  }

  /**
   * Register an observer for Zotero library changes.
   * @param {Function} callback - Handler function(event, type, ids, _data).
   * @returns {string|null} Observer ID for later unregistration, or null on failure.
   *
   * @remarks
   * **SHUTDOWN SAFETY:** This function and its counterpart `stopObserving` are
   * currently **unused** anywhere in the codebase. They exist as exported API
   * surface but are not wired up. If/when they are activated, the callback MUST:
   *
   * 1. Check `Zotero.isShuttingDown` before performing any Zotero API calls
   *    (see `plugin-controller.js`'s `_handleItemChange` for the correct pattern).
   * 2. Track pending timers so they can be cleared on `stopObserving()`
   *    or during the plugin's shutdown lifecycle.
   * 3. Avoid deferring work via unguarded `setTimeout` — during shutdown the JS
   *    context may be destroyed mid-timer, triggering the EXACT same segfault
   *    class that was fixed in `bootstrap.js` (ticket: APP_STARTUP reason constant).
   *
   * See the production readiness audit in `FULL_AUDIT.md`.
   * for the full crash reproduction path and mitigation rationale.
   */
  function observeChanges(callback) {
    try {
      const observerID = "ztrm-items-adapter";

      // Track pending timers so stopObserving can cancel them.
      const pendingTimers = [];

      const observer = {
        notify(event, type, ids, _data) {
          if (type === "add" || type === "modify" || type === "delete") {
            // Guard against shutdown: if Zotero is already tearing down,
            // any deferred access to Zotero.* APIs will segfault.
            if (Zotero.isShuttingDown) return;
            // Debounce rapid changes
            pendingTimers.push(setTimeout(() => callback(event, type, ids, _data), 200));
          }
        },
      };

      Zotero.Notifier.registerObserver(
        observer,
        ["item"],
        observerID
      );

      // Attach cleanup method that cancels pending timers.
      observer._cleanup = () => {
        for (const tid of pendingTimers) {
          clearTimeout(tid);
        }
      };

      return observerID;
    } catch (e) {
      logger.error(`Failed to register change observer: ${e.message}`);
      return null;
    }
  }

  /**
   * Unregister a change observer.
   * @param {string} observerID - Observer ID returned by observeChanges().
   */
  function stopObserving(observerID) {
    try {
      if (observerID) {
        Zotero.Notifier.unregisterObserver(observerID);
      }
    } catch (e) {
      logger.error(`Failed to unregister observer ${observerID}: ${e.message}`);
    }
  }

  /**
   * Check if an item exists in the library.
   * @param {string} key - Item key.
   * @param {number} [libraryID] - Library ID.
   * @returns {boolean} True if the item exists.
   */
  function itemExists(key, libraryID) {
    try {
      const lib = libraryID ?? Zotero.Libraries.userLibraryID;
      return !!Zotero.Items.getByLibraryAndKey(lib, key);
    } catch (e) {
      return false;
    }
  }

  /**
   * Get items by their keys in bulk.
   * @param {string[]} keys - Array of item keys.
   * @param {number} [libraryID] - Library ID.
   * @returns {Object[]} Array of normalized items that exist.
   */
  async function getItemsByKey(keys, libraryID) {
    const lib = libraryID ?? Zotero.Libraries.userLibraryID;
    const items = [];

    try {
      const zoteroItems = await Zotero.Items.getAsync(keys, { libraryID: lib });
      for (const item of zoteroItems) {
        if (item && item.key) {
          items.push(normalizeItem(item));
        }
      }
    } catch (e) {
      logger.error(`Failed to get items by keys: ${e.message}`);
    }

    return items;
  }

  return {
    getItemByKey,
    getItemById,
    enumerateScope,
    getParentItem,
    getChildAttachments,
    normalizeItem,
    normalizeItemIdentity,
    normalizeBibliographicMetadata,
    normalizeCreators,
    normalizeAttachmentInfo,
    getAllItems,
    observeChanges,
    stopObserving,
    itemExists,
    getItemsByKey,
  };
}

// Export for classic-script factory namespace (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createZoteroItems = createZoteroItems;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createZoteroItems;
}
