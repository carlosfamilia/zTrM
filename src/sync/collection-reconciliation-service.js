/**
 * src/sync/collection-reconciliation-service.js — Collection reconciliation service.
 *
 * Reconciles the reMarkable collection(s) against durable sync-state mappings
 * before snapshot discovery runs during synchronization. Creates or updates
 * document mappings for discovered PDFs, queues remote deletion for removed items,
 * and preserves provenance so downstream discovery can filter correctly.
 *
 * Injected via composition root with explicit dependencies — no global lookups.
 */

/**
 * Create a collection reconciliation service instance.
 * @param {Object} config - Service configuration.
 * @param {Object} config.logger - Logger instance.
 * @param {Object} config.syncStore - Sync store for reading/writing mappings.
 * @param {Object} config.attachmentUtils - Attachment utils (isPdfAttachment, getPdfAttachments).
 * @param {Object} config.collectionRegistry - Collection registry (getAllRegistrations).
 * @param {Object} [config.collectionMapper] - Zotero-to-reMarkable path mapper.
 * @param {Object} [config.rmClient] - reMarkable client for Trash recovery.
 * @returns {Object} Reconciliation service instance.
 */
function createCollectionReconciliationService({ logger, syncStore, attachmentUtils, collectionRegistry, collectionMapper, rmClient }) {

  /**
   * Run reconciliation against all registered reMarkable collections.
   * Returns structured evidence for sync results.
   * @returns {Promise<Object>} Reconciliation results.
   */
  async function reconcile() {
    const registrations = collectionRegistry.getAllRegistrations();

    logger.info(
      `Collection reconciliation: ${registrations?.length || 0} registration(s) found`
    );

    if (!registrations || registrations.length === 0) {
      logger.debug("Collection reconciliation: no registered collections, skipping");
      return _emptyResults();
    }

    const results = {
      collectionsInspected: 0,
      itemsInspected: 0,
      pdfsDiscovered: 0,
      mappingsCreated: 0,
      mappingsUpdated: 0,
      itemsSkippedNoPdf: 0,
      itemsSkippedFileUnavailable: 0,
      mappingsPaused: 0,
      mappingsActivated: 0,
    };

    for (const registration of registrations) {
      logger.info(
        `Collection reconciliation: resolving library ${registration.libraryID}, collection ${registration.collectionKey}`
      );

      const collection = await _resolveCollection(registration);
      if (!collection) {
        logger.warn(
          `Collection reconciliation: collection not found for library ${registration.libraryID}, key ${registration.collectionKey}, skipping`
        );
        continue;
      }

      const childItems = collection.getChildItems(false) || [];
      logger.info(
        `Collection reconciliation: resolved collection "${collection.name}" (${collection.key}) with ${childItems.length} child items`
      );

      results.collectionsInspected++;
      await _reconcileCollection(collection, registration.libraryID, results);
    }

    logger.info(
      `Collection reconciliation complete: ${results.pdfsDiscovered} PDFs discovered, ` +
      `${results.mappingsCreated} new mappings, ${results.mappingsUpdated} updated, ` +
      `${results.itemsSkippedNoPdf} skipped (no PDF), ${results.itemsSkippedFileUnavailable} unavailable, ` +
      `${results.mappingsPaused} paused`
    );

    return results;
  }

  /**
   * Reconcile a single collection against sync-store mappings.
   * @param {Object} collection - Zotero collection object.
   * @param {number} libraryID - Library ID for provenance tracking.
   * @param {Object} results - Accumulator object (mutated in place).
   */
  async function _reconcileCollection(collection, libraryID, results) {
    // Zotero 9 API: getChildItems() returns item objects; getChildItems(true) returns IDs.
    // We need item objects directly — no Zotero.Items.get() call needed.
    const childItems = collection.getChildItems(); // returns array of Zotero.Item objects
    logger.info(
      `Collection reconciliation [${collection.key}]: got ${childItems.length} child item objects`
    );

    const existingDocs = syncStore.getAllDocuments();
    // The registered Zotero collection is the sync queue, not a destination
    // folder name. Route its PDFs to the configured RM root (for example
    // /Zotero), and persist that path with the mapping used by the uploader.
    const rmFolderPath = collectionMapper?.getRootFolder?.() || null;
    logger.info(
      `Collection reconciliation [${collection.key}]: existing sync-store documents: ${Object.keys(existingDocs || {}).length}`
    );

    // Track which top-level parents we've seen (by libraryID:parentKey)
    const processedParents = new Set();

    for (const child of childItems) { // child is already a Zotero.Item object
      const childIdentity = _childIdentity(child);
      logger.debug(
        `Collection reconciliation [${collection.key}]: processing child item ${childIdentity}`
      );
      if (!child || child.deleted) {
        logger.debug(`Collection reconciliation [${collection.key}]: skipping deleted/unavailable child ${childIdentity}`);
        continue;
      }

      logger.info(
        `Collection reconciliation [${collection.key}]: child item: "${_safeItemTitle(child)}" type=${child.itemType || "unknown"} isRegularItem=${child.isRegularItem?.() || false}`
      );

      // Normalize to top-level parent (correction #1, #11)
      const topLevel = _normalizeToTopLevel(child);
      if (!topLevel || !topLevel.key) {
        logger.debug(`Collection reconciliation [${collection.key}]: normalizeToTopLevel returned null for child ${childIdentity}`);
        continue;
      }

      logger.info(
        `Collection reconciliation [${collection.key}]: topLevel: "${topLevel.getField('title')}" key=${topLevel.key} libraryID=${topLevel.libraryID}`
      );

      const parentKey = `${topLevel.libraryID}:${topLevel.key}`;
      if (processedParents.has(parentKey)) {
        logger.debug(`Collection reconciliation [${collection.key}]: already processed parent ${parentKey}, skipping`);
        continue;
      }
      processedParents.add(parentKey);

      results.itemsInspected++;

      // Discover ALL PDF attachments (correction #5)
      logger.info(
        `Collection reconciliation [${collection.key}]: calling getPdfAttachments on "${topLevel.getField('title')}" (key=${topLevel.key})`
      );
      const pdfAttachments = attachmentUtils.getPdfAttachments(topLevel);
      logger.info(
        `Collection reconciliation [${collection.key}]: getPdfAttachments returned ${pdfAttachments.length} PDF(s)`
      );

      if (pdfAttachments.length === 0) {
        // No PDF attachment at all → waiting for PDF (correction #13)
        results.itemsSkippedNoPdf++;
        continue;
      }

      for (const pdf of pdfAttachments) {
        const documentKey = _buildDocumentKey(topLevel, pdf);

        // Check file availability (correction #13)
        const filePath = _getAttachmentFilePath(pdf);
        if (!filePath) {
          results.itemsSkippedFileUnavailable++;
          // Create/update mapping with error state
          _updateMapping(documentKey, {
            libraryID: topLevel.libraryID,
            zoteroItemKey: topLevel.key,
            zoteroAttachmentItemID: pdf.id,
            zoteroAttachmentKey: pdf.key,
            syncState: "pdf_unavailable",
            managementSource: "zotero-collection",
            sourceCollectionLibraryID: libraryID,
            sourceCollectionKey: collection.key,
            rmFolderPath,
            managed: true,
          });
          continue;
        }

        // Valid PDF with file → eligible for sync
        const title = topLevel.getField?.("title") || pdf.getField?.("title") || "Untitled";
        const filename = pdf.getFileName?.() || pdf.attachmentFilename || null;

        if (existingDocs[documentKey]) {
          // Existing mapping — update provenance and managed state (correction #3)
          const existing = existingDocs[documentKey];

          // Preserve remote identity and committed state (correction #7)
          const preserved = {
            rmDocumentId: existing.rmDocumentId,
            rmCommittedHash: existing.rmCommittedHash,
            zoteroCommittedHash: existing.zoteroCommittedHash,
            annotations: existing.annotations || [],
            recoveryEvidence: existing.recoveryEvidence || null,
          };

          const wasPaused = ["paused", "pending_delete", "trashed"].includes(existing.syncState);
          const requiresRestore = existing.syncState === "trashed";

          _updateMapping(documentKey, {
            ...existing,
            title,
            filename,
            localPath: filePath || existing.localPath,
            managementSource: "zotero-collection",
            sourceCollectionLibraryID: libraryID,
            sourceCollectionKey: collection.key,
            rmFolderPath,
            managed: true,
            syncState: requiresRestore
              ? "pending_restore"
              : (wasPaused ? "pending" : (existing.syncState || "pending")),
            ...preserved, // Restore remote identity fields
          });

          results.mappingsUpdated++;
          if (wasPaused) results.mappingsActivated++;
        } else {
          // Reuse an exact, unique document already in reMarkable Trash.
          // This also repairs mappings removed by older versions that did not
          // retain the remote identity after a successful soft delete.
          let trashed = null;
          if (rmClient?.findTrashedDocument) {
            trashed = await rmClient.findTrashedDocument(filename);
          }
          if (trashed) {
            logger.info(
              `Collection reconciliation: recovering trashed document ${trashed.id} for ${documentKey}`
            );
          }

          // New mapping (correction #12)
          _createMapping(documentKey, {
            libraryID: topLevel.libraryID,
            zoteroItemKey: topLevel.key,
            zoteroAttachmentItemID: pdf.id,
            zoteroAttachmentKey: pdf.key,
            title,
            filename,
            localPath: filePath || null,
            syncState: trashed ? "pending_restore" : "pending",
            rmDocumentId: trashed?.id || null,
            recoveryEvidence: trashed ? {
              source: "remarkable-trash",
              matchedBy: "exact-visible-name",
              matchedAt: new Date().toISOString(),
            } : null,
            queuedAt: new Date().toISOString(),
            discoveredAt: new Date().toISOString(),
            managementSource: "zotero-collection",
            sourceCollectionLibraryID: libraryID,
            sourceCollectionKey: collection.key,
            rmFolderPath,
            managed: true,
          });
          results.mappingsCreated++;
        }
        results.pdfsDiscovered++;
      }
    }

    // Queue mappings that were previously managed by this collection but are
    // no longer present. The sync engine will perform a guarded remote delete
    // and remove the mapping after the remote confirms deletion.
    for (const [docKey, doc] of Object.entries(existingDocs)) {
      if (_isManagedByCollection(doc, libraryID, collection.key) &&
          !processedParents.has(`${doc.libraryID}:${doc.zoteroItemKey}`)) {
        _queueDeletion(docKey, doc);
        results.mappingsPaused++;
      }
    }
  }

  // ========================================================================
  // Helpers
  // ========================================================================

  function _childIdentity(child) {
    if (!child) return "unknown";
    return child.id ?? child.key ?? "unknown";
  }

  function _safeItemTitle(item) {
    try {
      return item?.getField?.("title") || item?.title || "Untitled";
    } catch (_e) {
      return item?.title || "Untitled";
    }
  }

  /**
   * Build a stable document key from library, parent item, and attachment.
   */
  function _buildDocumentKey(topLevel, pdfAttachment) {
    return `${pdfAttachment.libraryID}:${topLevel.key}:${pdfAttachment.key}`;
  }

  /**
   * Check if a mapping is managed by the given collection.
   */
  function _isManagedByCollection(doc, libraryID, collectionKey) {
    // Include legacy paused mappings created before collection removals were
    // represented as pending remote deletions. They retain the collection
    // provenance but have managed=false, so excluding them would strand the
    // remote document permanently.
    if (doc?.managementSource === "zotero-collection") {
      return doc?.sourceCollectionLibraryID === libraryID &&
             doc?.sourceCollectionKey === collectionKey &&
             (doc?.managed === true || doc?.syncState === "paused");
    }

    // Mappings created before collection provenance was persisted are legacy
    // collection mappings in this plugin's current model. Treat them as
    // collection-managed so removing the item cannot cause a later upload.
    return !doc?.managementSource &&
           !doc?.sourceCollectionLibraryID &&
           !doc?.sourceCollectionKey &&
           doc?.managed !== false &&
           Boolean(doc?.zoteroItemKey && doc?.zoteroAttachmentKey);
  }

  /**
   * Queue a mapping for guarded remote deletion.
   */
  function _queueDeletion(documentKey, doc) {
    logger.info(
      `Collection reconciliation: queueing remote deletion for ${documentKey} (removed from collection)`
    );
    syncStore.saveDocumentMapping(documentKey, {
      ...doc,
      managed: false,
      syncState: "pending_delete",
      deletionQueuedAt: new Date().toISOString(),
    });
  }

  /**
   * Create a new mapping in the sync store.
   */
  function _createMapping(documentKey, mapping) {
    logger.info(
      `Collection reconciliation: created new mapping ${documentKey} for library ${mapping.libraryID}`
    );
    syncStore.saveDocumentMapping(documentKey, mapping);
  }

  /**
   * Update an existing mapping in the sync store.
   */
  function _updateMapping(documentKey, mapping) {
    logger.info(
      `Collection reconciliation: updated mapping ${documentKey}`
    );
    syncStore.saveDocumentMapping(documentKey, mapping);
  }

  /**
   * Resolve a collection from registration data.
   */
  async function _resolveCollection(registration) {
    try {
      return Zotero.Collections.getByLibraryAndKey(
        registration.libraryID,
        registration.collectionKey
      );
    } catch (_e) {
      return null;
    }
  }

  /**
   * Normalize any selected Zotero object to a top-level item suitable for collection membership.
   */
  function _normalizeToTopLevel(item) {
    if (!item) return null;

    // Deleted or unavailable → skip
    if (item.deleted) return null;
    try {
      const resolved = item.id != null ? Zotero.Items.get(item.id) : item;
      if (item.id != null && !resolved) return null;
    } catch (_e) { return null; }

    // Regular item → itself
    if (item.isRegularItem?.()) return item;

    // Note → itself
    if (item.isNote?.()) return item;

    // Attachment → itself (standalone) or parent
    if (item.isAttachment?.()) {
      const parent = item.parentItem;
      return parent && !parent.deleted ? _normalizeToTopLevel(parent) : item;
    }

    // Annotation → owning attachment's top-level parent
    if (item.isAnnotation) {
      try {
        const attachment = Zotero.Annotations.getAttachment(item);
        if (attachment) return _normalizeToTopLevel(attachment);
      } catch (_e) { /* Annotations API may not exist in all environments */ }
      return null;
    }

    // Unknown type → skip
    return null;
  }

  /**
   * Get the file path for an attachment item.
   */
  function _getAttachmentFilePath(attachment) {
    try {
      if (typeof attachment.getFilePath === "function") return attachment.getFilePath();
      if (typeof attachment.getPath === "function") return attachment.getPath();
      // Linked attachments may have the path in getFilePath
    } catch (_e) { /* ignore */ }
    return null;
  }

  /**
   * Return empty reconciliation results.
   */
  function _emptyResults() {
    return {
      collectionsInspected: 0,
      itemsInspected: 0,
      pdfsDiscovered: 0,
      mappingsCreated: 0,
      mappingsUpdated: 0,
      itemsSkippedNoPdf: 0,
      itemsSkippedFileUnavailable: 0,
      mappingsPaused: 0,
      mappingsActivated: 0,
    };
  }

  return { reconcile };
}

// Export for classic-script factory namespace (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createCollectionReconciliationService = createCollectionReconciliationService;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createCollectionReconciliationService;
}
