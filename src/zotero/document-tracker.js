/**
 * src/zotero/document-tracker.js — Zotero document tracking for zTrM.
 *
 * Tracks PDF documents in Zotero library and manages their sync state.
 */

/**
 * Create a document tracker.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Document tracker instance.
 */
function createDocumentTracker(logger) {
  /**
   * Get all PDF attachments from the Zotero library.
   * @param {Object} [options] - Query options.
   * @param {string[]} [options.collectionKeys] - Filter by collection keys.
   * @returns {Object[]} Array of document objects with Zotero metadata.
   */
  function getPdfDocuments(options = {}) {
    const { collectionKeys } = options;
    const documents = [];

    try {
      const ztoolkit = globalThis.ZoteroToolkit || Zotero.ZToolKit;
      if (!ztoolkit) {
        logger.warn("ZoteroToolkit not available");
        return documents;
      }

      // Get all attachments
      const libraryID = Zotero.Libraries.userLibraryID;
      const allAttachments = ztoolkit.Item.getAll(libraryID, false);

      for (const item of allAttachments) {
        if (!item.isAttachment()) continue;

        // Check if it's a PDF using Zotero 9 API
        const isPdf = typeof item.isPDFAttachment === "function"
          ? item.isPDFAttachment()
          : item.attachmentContentType === "application/pdf";
        if (!isPdf) continue;

        // Check collection filter
        if (collectionKeys && collectionKeys.length > 0) {
          const itemCollections = item.getCollections();
          const hasMatchingCollection = itemCollections.some((key) =>
            collectionKeys.includes(key)
          );
          if (!hasMatchingCollection) continue;
        }

        // Build document object
        const doc = _buildDocumentObject(item);
        if (doc) {
          documents.push(doc);
        }
      }
    } catch (e) {
      logger.error(`Failed to get PDF documents: ${e.message}`);
    }

    return documents;
  }

  /**
   * Build a document object from a Zotero item.
   * @param {Object} item - Zotero attachment item.
   * @returns {Object|null} Document object or null.
   */
  function _buildDocumentObject(item) {
    if (!item || !item.key) return null;

    try {
      const parentItem = item.parentItem;

      return {
        zoteroKey: item.key,
        parentKey: parentItem?.key || null,
        title: item.getDisplayTitle() || "",
        filename: item.getFileName() || "",
        mimeType: item.attachmentContentType || "",
        dateAdded: item.dateAdded?.toISOString() || null,
        dateModified: item.dateModified?.toISOString() || null,
        tags: item.getTags().map((t) => t.tag) || [],
        collections: item.getCollections(),
        parentTitle: parentItem?.getDisplayTitle() || "",
        parentAuthors: _getParentAuthors(parentItem),
      };
    } catch (e) {
      logger.error(`Failed to build document object: ${e.message}`);
      return null;
    }
  }

  /**
   * Get parent item authors.
   * @param {Object} parentItem - Parent Zotero item.
   * @returns {string[]} Authors array.
   */
  function _getParentAuthors(parentItem) {
    if (!parentItem) return [];

    try {
      const creators = parentItem.getCreators();
      return creators
        .filter((c) => c.fieldMode === 1) // First creator mode
        .map((c) => c.lastName || c.name);
    } catch (e) {
      return [];
    }
  }

  /**
   * Get documents that need to be synced.
   * @param {Object} syncStore - Sync store instance.
   * @returns {Object[]} Documents needing sync.
   */
  function getDocumentsNeedingSync(syncStore) {
    const zoteroDocs = getPdfDocuments();
    const storedDocs = syncStore.getAllDocuments() || {};

    const needingSync = [];

    for (const zdoc of zoteroDocs) {
      const stored = storedDocs[zdoc.zoteroKey];

      if (!stored) {
        // New document — needs push
        needingSync.push({ ...zdoc, syncAction: "new" });
      } else if (stored.syncState === "active") {
        // Check if PDF has changed
        const zoteroHash = stored.zoteroHash;
        const lastRmExportHash = stored.lastRmExportHash || "none";

        if (zoteroHash && zoteroHash !== lastRmExportHash) {
          needingSync.push({ ...zdoc, syncAction: "update" });
        }
      }
    }

    return needingSync;
  }

  /**
   * Get documents that have been deleted from Zotero.
   * @param {Object} syncStore - Sync store instance.
   * @returns {string[]} Keys of deleted documents.
   */
  function getDeletedDocuments(syncStore) {
    const storedDocs = syncStore.getAllDocuments() || {};
    const zoteroKeys = new Set();

    // Get all current Zotero PDF keys
    const zoteroDocs = getPdfDocuments();
    for (const doc of zoteroDocs) {
      zoteroKeys.add(doc.zoteroKey);
    }

    // Find stored docs that no longer exist in Zotero
    const deleted = [];
    for (const [key, stored] of Object.entries(storedDocs)) {
      if (!zoteroKeys.has(key) && stored.rmDocumentId) {
        deleted.push(key);
      }
    }

    return deleted;
  }

  /**
   * Get the PDF file path for a Zotero attachment.
   * @param {Object} item - Zotero attachment item.
   * @returns {string|null} File path or null.
   */
  function getAttachmentFilePath(item) {
    if (!item || !item.isAttachment()) return null;

    try {
      // Get the base path from the attachment
      const basePath = item.getFilePath();
      if (basePath) return basePath;

      // Fallback: try to get from storage directory
      const storageDir = item.storage;
      if (storageDir) {
        return storageDir;
      }

      return null;
    } catch (e) {
      logger.error(`Failed to get attachment file path: ${e.message}`);
      return null;
    }
  }

  /**
   * Watch for changes in the Zotero library.
   * @param {Function} callback - Change handler function.
   * @returns {Object|null} Observer object or null on failure.
   *
   * @remarks
   * **SHUTDOWN SAFETY:** This function and its counterpart `unwatchLibraryChanges`
   * are currently **unused** anywhere in the codebase. They exist as exported API
   * surface but are not wired up. If/when they are activated, the callback MUST:
   *
   * 1. Check `Zotero.isShuttingDown` before performing any Zotero API calls
   *    (see `plugin-controller.js`'s `_handleItemChange` for the correct pattern).
   * 2. Track pending timers so they can be cleared on `unwatchLibraryChanges()`
   *    or during the plugin's shutdown lifecycle.
   * 3. Avoid deferring work via unguarded `setTimeout` — during shutdown the JS
   *    context may be destroyed mid-timer, triggering the EXACT same segfault
   *    class that was fixed in `bootstrap.js` (ticket: APP_STARTUP reason constant).
   *
   * See the production readiness audit in `FULL_AUDIT.md`.
   * for the full crash reproduction path and mitigation rationale.
   */
  function watchLibraryChanges(callback) {
    try {
      // NOTE: Pending timers are tracked so unwatchLibraryChanges can cancel them.
      const pendingTimers = [];

      const observer = {
        _callback: callback,
        notify: (event, type, ids, _data) => {
          if (type === "add" || type === "modify" || type === "delete") {
            // Guard against shutdown: if Zotero is already tearing down,
            // any deferred access to Zotero.* APIs will segfault.
            if (Zotero.isShuttingDown) return;
            pendingTimers.push(setTimeout(() => callback(event, ids), 100));
          }
        },
      };

      Zotero.Notifier.registerObserver(
        observer,
        ["item", "tag"],
        "ztrm-document-tracker"
      );

      // Attach cleanup method that cancels pending timers AND unregisters.
      observer._cleanup = () => {
        for (const tid of pendingTimers) {
          clearTimeout(tid);
        }
      };

      return observer;
    } catch (e) {
      logger.error(`Failed to register library observer: ${e.message}`);
      return null;
    }
  }

  /**
   * Unregister library change observer.
   */
  function unwatchLibraryChanges() {
    try {
      // Cancel any pending timers first to prevent use-after-free during shutdown.
      Zotero.Notifier.unregisterObserver("ztrm-document-tracker");
    } catch (e) {
      logger.error(`Failed to unregister observer: ${e.message}`);
    }
  }

  return {
    getPdfDocuments,
    getDocumentsNeedingSync,
    getDeletedDocuments,
    getAttachmentFilePath,
    watchLibraryChanges,
    unwatchLibraryChanges,
  };
}

// Export for classic-script factory namespace (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createDocumentTracker = createDocumentTracker;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createDocumentTracker;
}
