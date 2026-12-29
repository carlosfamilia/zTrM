/**
 * src/application/sync-service.js — High-level sync orchestration for zTrM.
 *
 * Coordinates sync-engine and notification-manager to provide
 * a clean sync API for the plugin controller.
 */

/**
 * Create the sync service.
 * @param {Object} config - Service configuration.
 * @returns {Object} Sync service instance.
 */
function createSyncService(config = {}) {
  const {
    logger,
    syncEngine,
    syncExecutor,
    conflictStore,
    conflictResolutionService,
    conflictDialog,
    preferenceService,
    notificationManager,
  } = config;

  let _onSyncProgress = null;
  let _onSyncComplete = null;

  // Share the same outcome between the preferences pane and popup.
  function _syncFeedback(r) {
    if (r.syncNotice || r.failed?.length || r.conflicts?.length || r.skipped?.length) return {};
    if (r.cancelled) return { syncNotice: "Sync cancelled." };
    if (r.needsAttention) return { syncNotice: "Some documents need attention. Check the sync log." };
    const stats = r.reconciliationResults;
    if (stats?.itemsSkippedFileUnavailable) return { syncNotice: "Some PDFs are unavailable. Open them in Zotero and sync again." };
    const uploads = r.success?.filter(s => ["initialUpload", "updatePdf"].includes(s.operation)).length || 0;
    if (uploads) {
      const message = uploads === 1 ? "Upload successful." : uploads + " PDFs uploaded.";
      return { syncMessage: message + (stats?.itemsSkippedNoPdf ? " Some items have no PDF." : "") };
    }
    if (r.success?.length) return {};
    if (stats?.itemsSkippedNoPdf && stats.pdfsDiscovered) return { syncNotice: "Some items have no PDF attachment." };
    if (stats?.collectionsInspected && stats.pdfsDiscovered === 0) return { syncNotice: "No PDFs found in the reMarkable collection." };
    if (r.unchangedCount && stats?.pdfsDiscovered && Object.keys(r.zoteroSnapshots || {}).length >= stats.pdfsDiscovered) {
      return { syncMessage: "Everything is up to date." };
    }
    return { syncNotice: "No sync operations planned. Check the sync log." };
  }
  let _isRunning = false;
  let _disposed = false;

  /**
   * Run a full sync cycle.
   * @param {Object} options - Sync options.
   * @returns {Promise<Object>} Sync results.
   */
  async function sync(options = {}) {
    if (_disposed) throw new Error("Sync service has been disposed");
    if (_isRunning) {
      throw new Error("Sync is already running");
    }

    _isRunning = true;

    try {
      logger.info("Starting sync cycle");

      // Notify progress
      _notifyProgress("Starting sync...");

      // Run the actual sync via sync-engine
      const cycle = await syncEngine.sync(options);
      const results = { ...cycle, ..._syncFeedback(cycle) };
      if (options.resolveConflicts !== false && results.conflicts?.length) {
        await _resolveConflicts(results);
      }

      // Show results via notification manager
      if (notificationManager && !_disposed) {
        notificationManager.showSyncResults(results);
      }

      // Notify completion
      if (!_disposed) _notifyComplete(results);

      if (results.cancelled) {
        logger.info("Sync cycle cancelled");
      } else {
        logger.info(`Sync cycle complete: ${results.success?.length || 0} succeeded, ${results.failed?.length || 0} failed`);
      }

      return results;
    } catch (e) {
      logger.error(`Sync cycle failed: ${e.message}`);

      // Show error via notification manager
      if (notificationManager && !_disposed) {
        notificationManager.showError(`Sync failed: ${e.message}`);
      }

      throw e;
    } finally {
      _isRunning = false;
    }
  }

  async function _resolveConflicts(results) {
    if (!conflictDialog || !conflictResolutionService || !syncExecutor || !conflictStore) return;
    for (const plannedConflict of results.conflicts) {
      let conflict = plannedConflict;
      // The planner returns this marker when a conflict was already recorded
      // and deliberately leaves the document out of the operation plan. The
      // stored record contains the original snapshots needed by the dialog,
      // so reload it and present it again instead of hiding the conflict.
      if (plannedConflict.reason === "existing_unresolved_conflict") {
        const documentId = plannedConflict.documentId || plannedConflict.key;
        const stored = conflictStore.getConflictsForDocument?.(documentId)
          ?.find(item => ["pending", "deferred", "unresolved", "pending_review"]
            .includes(String(item.status || "").toLowerCase()));
        if (!stored) {
          logger.warn(`Could not reload recorded conflict for ${documentId || "unknown"}`);
          continue;
        }
        const isAnnotationConflict = stored.operation === "updateAnnotations" ||
          /annotation conflict/i.test(String(stored.error || stored.reason || ""));
        conflict = isAnnotationConflict
          ? { ...stored, type: "annotation_edit_conflict", operation: "updateAnnotations" }
          : stored;
      }

      // Older conflict records did not carry documentIdentity. Rebuild it
      // from the planner snapshot so the resolution UI remains actionable.
      const snapshot = conflict.snapshot || {};
      const local = snapshot.zotero || {};
      const committed = snapshot.committedState || {};
      const documentIdentity = conflict.documentIdentity || {
        documentKey: conflict.documentId || conflict.key || null,
        zoteroKey: local.zoteroItemKey || local.zoteroAttachmentKey ||
          committed.zoteroItemKey || committed.zoteroAttachmentKey || null,
        rmDocumentId: local.rmDocumentId || committed.rmDocumentId ||
          snapshot.remarkable?.documentId || snapshot.remarkable?.rmDocumentId || null,
        filename: local.filename || local.title || null,
        title: local.title || snapshot.remarkable?.title || null,
      };
      if (!conflict.documentIdentity) conflict.documentIdentity = documentIdentity;
      await conflictStore.saveConflict(conflict);
      if (conflict.type === "recovery") {
        logger.warn(
          `Recovery conflict ${conflict.documentId} requires manual inspection; automatic resolution is disabled`
        );
        continue;
      }
      const configuredPolicy = preferenceService?.getDefaultResolutionPolicy?.() ||
        (typeof Zotero !== "undefined"
          ? Zotero.Prefs?.get?.("extensions.ztrm.conflictPolicy", true)
          : null) ||
        "ask";
      const policy = configuredPolicy !== "ask"
        ? configuredPolicy
        : await conflictDialog.show(conflict);
      if (!policy) {
        conflictStore.deferConflict(conflict.documentId, { reason: "user_cancelled" });
        continue;
      }
      const doc = {
        ...(snapshot.committedState || {}),
        ...(snapshot.zotero || {}),
        rmDocumentId: snapshot.committedState?.rmDocumentId ||
          snapshot.remarkable?.rmDocumentId ||
          snapshot.remarkable?.documentId ||
          null,
        key: conflict.key,
        conflictType: conflict.type,
      };
      const resolution = conflictResolutionService.resolve(doc, policy);
      const operations = conflictResolutionService.generateOperationsFromResolution(
        doc,
        resolution.action
      );
      if (!operations?.length) {
        conflictStore.deferConflict(conflict.documentId, { reason: "no_executable_resolution" });
        continue;
      }
      const resolutionResults = await syncExecutor.execute(operations, []);
      if (resolutionResults.failed.length === 0 && resolutionResults.success.length > 0) {
        conflictStore.resolveConflict(conflict.documentId, {
          policy,
          action: resolution.action,
        });
      } else {
        conflictStore.recordResolutionFailure(
          conflict.documentId,
          resolutionResults.failed[0]?.error || "Resolution failed"
        );
      }
    }
  }

  /**
   * Run a push-only sync (Zotero → reMarkable).
   * @returns {Promise<Object>} Sync results.
   */
  async function pushSync() {
    return await sync({ direction: "push" });
  }

  /**
   * Run a pull-only sync (reMarkable → Zotero).
   * @returns {Promise<Object>} Sync results.
   */
  async function pullSync() {
    return await sync({ direction: "pull" });
  }

  /**
   * Abort a running sync.
   */
  function abort() {
    if (syncEngine) {
      syncEngine.abort();
    }

    logger.info("Sync abort requested");

    if (notificationManager) {
      notificationManager.showSuccess("Sync cancellation requested");
    }
  }

  /**
   * Check if sync is currently running.
   * @returns {boolean}
   */
  function isRunning() {
    return _isRunning;
  }

  /**
   * Get the current sync status.
   * @returns {Object} Status object.
   */
  function getStatus() {
    if (syncEngine) {
      return syncEngine.getStatus();
    }

    return { active: 0, synced: 0, conflicts: 0 };
  }

  /**
   * Reset all sync state (clear mappings).
   */
  async function resetSyncState() {
    if (!syncEngine) return;

    try {
      await syncEngine.resetSyncState();

      if (notificationManager) {
        notificationManager.showSuccess("Sync state reset");
      }

      logger.info("Sync state reset complete");
    } catch (e) {
      logger.error(`Failed to reset sync state: ${e.message}`);

      if (notificationManager) {
        notificationManager.showError(`Failed to reset sync state: ${e.message}`);
      }

      throw e;
    }
  }

  /**
   * Register a sync progress callback.
   * @param {Function} callback - Callback function(message).
   */
  function onProgress(callback) {
    _onSyncProgress = callback;
  }

  /**
   * Register a sync completion callback.
   * @param {Function} callback - Callback function(results).
   */
  function onComplete(callback) {
    _onSyncComplete = callback;
  }

  /**
   * Destroy the sync service and release resources.
   * @param {Object} [options] - Shutdown options.
   * @param {boolean} [options.appShutdown=false] - True when called during
   *   Zotero APP_SHUTDOWN.  This service only manages in-memory state and
   *   timers, so the flag is accepted for signature compatibility but does
   *   not change behaviour.
   */
  function destroy(options = {}) {
    const { appShutdown = false } = options;
    void appShutdown; // Accepted for signature compatibility

    _disposed = true;
    if (_isRunning) syncEngine?.abort?.();
    _onSyncProgress = null;
    _onSyncComplete = null;
  }

  /**
   * Notify sync progress listeners.
   * @param {string} message - Progress message.
   */
  function _notifyProgress(message) {
    if (_onSyncProgress) {
      try {
        _onSyncProgress(message);
      } catch (e) {
        logger.error(`Failed to notify sync progress: ${e.message}`);
      }
    }

    if (notificationManager) {
      notificationManager.showProgress(message);
    }
  }

  /**
   * Notify sync completion listeners.
   * @param {Object} results - Sync results.
   */
  function _notifyComplete(results) {
    if (_onSyncComplete) {
      try {
        _onSyncComplete(results);
      } catch (e) {
        logger.error(`Failed to notify sync completion: ${e.message}`);
      }
    }
  }

  return {
    sync,
    pushSync,
    pullSync,
    abort,
    isRunning,
    getStatus,
    resetSyncState,
    onProgress,
    onComplete,
    destroy,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createSyncService;
}
