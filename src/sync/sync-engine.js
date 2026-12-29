/**
 * src/sync/sync-engine.js — Main sync orchestration engine for zTrM.
 *
 * Coordinates all sync components to perform full or partial sync cycles.
 * Includes startup recovery, snapshot discovery, config/store validation,
 * and structured progress reporting.
 */

// Cc, Ci are provided as globals by Zotero's bootstrap context.

/**
 * Create the main sync engine.
 * @param {Object} config - Engine configuration.
 * @returns {Object} Sync engine instance.
 */
function createSyncEngine(config = {}) {
  const { logger, rmAuth, rmClient, syncStore, conflictDetector, conflictResolutionService,
    conflictStore, documentSyncService, syncPlanner, syncExecutor, transactionLog,
    annotationSyncService, collectionReconciliationService, preferenceService } = config;

  let _logger = logger;
  let _rmAuth = rmAuth;
  let _rmClient = rmClient;
  let _syncStore = syncStore;
  let _conflictDetector = conflictDetector;
  let _conflictResolutionService = conflictResolutionService;
  let _conflictStore = conflictStore;
  let _documentSyncService = documentSyncService;
  let _syncPlanner = syncPlanner;
  let _syncExecutor = syncExecutor;
  let _transactionLog = transactionLog || null;
  let _annotationSyncService = annotationSyncService || null;
  let _collectionReconciliationService = collectionReconciliationService || null;
  let _preferenceService = preferenceService || null;

  let _isRunning = false;
  let _abortRequested = false;

  function _annotationResolutionPolicy() {
    const policy = _preferenceService?.getDefaultResolutionPolicy?.() || "merge_annotations";
    if (policy === "keep_remote") return "prefer_remarkable";
    if (policy === "merge_annotations") return "merge_annotations";
    if (policy === "ask") return "ask";
    return "prefer_zotero";
  }

  /**
   * Initialize the sync engine with config.
   * @param {Object} [config] - Configuration object with all service instances.
   * @param {Object} [config.logger] - Logger instance.
   * @param {Object} [config.rmAuth] - reMarkable auth manager.
   * @param {Object} [config.rmClient] - reMarkable API client.
   * @param {Object} [config.syncStore] - Sync store instance.
   * @param {Object} [config.conflictDetector] - Conflict detector instance.
   * @param {Object} [config.conflictResolutionService] - Conflict resolution service.
   * @param {Object} [config.conflictStore] - Conflict store instance.
   * @param {Object} [config.documentSyncService] - Document sync service.
   * @param {Object} [config.syncPlanner] - Sync planner instance.
   * @param {Object} [config.syncExecutor] - Sync executor instance.
   * @param {Object} [config.transactionLog] - Transaction log instance.
   * @param {Object} [config.collectionReconciliationService] - Collection reconciliation service.
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
    if (config?.rmAuth) _rmAuth = config.rmAuth;
    if (config?.rmClient) _rmClient = config.rmClient;
    if (config?.syncStore) _syncStore = config.syncStore;
    if (config?.conflictDetector) _conflictDetector = config.conflictDetector;
    if (config?.conflictResolutionService) _conflictResolutionService = config.conflictResolutionService;
    if (config?.conflictStore) _conflictStore = config.conflictStore;
    if (config?.documentSyncService) _documentSyncService = config.documentSyncService;
    if (config?.syncPlanner) _syncPlanner = config.syncPlanner;
    if (config?.syncExecutor) _syncExecutor = config.syncExecutor;
    if (config?.transactionLog) _transactionLog = config.transactionLog;
    if (config?.annotationSyncService) _annotationSyncService = config.annotationSyncService;
    if (config?.collectionReconciliationService) _collectionReconciliationService = config.collectionReconciliationService;
    if (config?.preferenceService) _preferenceService = config.preferenceService;
  }

  /**
   * Validate sync configuration before starting.
   * Gate 4: Ensure no required dependency is undefined at runtime.
   * @returns {{ valid: boolean, reason?: string, missing?: string[] }}
   */
  function _validateConfig() {
    const missing = [];

    if (!_logger) missing.push("Logger");
    if (!_rmAuth) missing.push("reMarkable auth manager");
    if (!_rmClient) missing.push("reMarkable client");
    if (!_syncStore) missing.push("Sync store");
    if (!_conflictDetector) missing.push("Conflict detector");
    if (!_conflictResolutionService) missing.push("Conflict resolution service");
    if (!_conflictStore) missing.push("Conflict store");
    if (!_documentSyncService) missing.push("Document sync service");
    if (!_syncPlanner) missing.push("Sync planner");
    if (!_syncExecutor) missing.push("Sync executor");
    if (!_annotationSyncService) missing.push("Annotation sync service");

    // Collection reconciliation is optional — only required if explicitly passed
    if (missing.length > 0) {
      return { valid: false, reason: `Missing dependencies: ${missing.join(", ")}`, missing };
    }

    return { valid: true };
  }

  /**
   * Validate stores are accessible and have correct schema version.
   * @returns {{ valid: boolean, reason?: string }}
   */
  async function _validateStores() {
    if (!_syncStore?.isInitialized?.()) {
      return { valid: false, reason: "Sync store not initialized" };
    }
    if (!_conflictStore?.isInitialized?.()) {
      return { valid: false, reason: "Conflict store not initialized" };
    }
    if (_transactionLog?.isInitialized && !_transactionLog.isInitialized()) {
      return { valid: false, reason: "Transaction log not initialized" };
    }
    return { valid: true };
  }

  /**
   * Perform startup recovery: check for incomplete transactions and resolve them.
   * @returns {Promise<Object>} Recovery results.
   */
  async function _performStartupRecovery() {
    const recoveryResults = { recovered: [], requiresReview: [], errors: [] };

    if (!_transactionLog) return recoveryResults;

    try {
      const incompleteTxns = _transactionLog.getIncompleteTransactions();
      if (incompleteTxns.length === 0) return recoveryResults;

      _logger.info(`Found ${incompleteTxns.length} incomplete transaction(s) at startup, analyzing recovery...`);

      // Build a simple state inspector for recovery analysis
      const stateInspector = {
        fileExists: (path) => {
          try {
            if (!path) return false;
            const file = Components.classes["@mozilla.org/file/local;1"]
              .createInstance(Components.interfaces.nsIFile);
            file.initWithPath(path);
            return file.exists();
          } catch (e) {
            return false;
          }
        },
        operationCompleted: (remoteState) => {
          if (!remoteState) return false;
          // Simple heuristic: if remote state has a documentId, operation likely completed
          return !!remoteState.documentId || !!remoteState.rmDocumentId;
        },
      };

      // analyzeRecovery also reports ordinary failed transactions. Startup
      // recovery must only act on transactions that are actually incomplete.
      const incompleteIds = new Set(incompleteTxns.map(txn => txn.transactionId));
      const suggestions = _transactionLog
        .analyzeRecovery(stateInspector)
        .filter(suggestion => incompleteIds.has(suggestion.transactionId));

      for (const suggestion of suggestions) {
        try {
          // Transactions that never reached a mutation can be safely abandoned:
          // the normal planner will recreate any still-needed operation.
          if (suggestion.stage === "planned" || suggestion.stage === "started") {
            const result = _transactionLog.executeRecoveryAction(
              suggestion.transactionId,
              "cancel"
            );
            await _transactionLog.flush?.();

            if (result.success) {
              recoveryResults.recovered.push({
                transactionId: suggestion.transactionId,
                action: "abandon_before_mutation",
                description: "Abandoned an interrupted transaction before any mutation",
              });
              _logger.info(`Safely abandoned pre-mutation transaction ${suggestion.transactionId}`);
            } else {
              recoveryResults.errors.push({
                transactionId: suggestion.transactionId,
                error: result.message,
              });
            }
          } else {
            // Persist as conflict for user review
            recoveryResults.requiresReview.push({
              transactionId: suggestion.transactionId,
              stage: suggestion.stage,
              actions: suggestion.actions,
            });

            // Save as conflict if we have document identity
            if (suggestion.documentIdentity) {
              const documentId =
                suggestion.documentIdentity.documentKey ||
                suggestion.documentIdentity.zoteroKey ||
                suggestion.documentIdentity.rmDocumentId ||
                suggestion.transactionId;
              try {
                await _conflictStore.saveConflict({
                  documentId,
                  type: "recovery",
                  error: `Incomplete transaction at stage: ${suggestion.stage}`,
                  status: "pending",
                  recoveryData: suggestion,
                  createdAt: new Date().toISOString(),
                });
              } catch (e) {
                _logger.warn(`Failed to persist recovery conflict: ${e.message}`);
              }
            }
          }
        } catch (e) {
          recoveryResults.errors.push({
            transactionId: suggestion.transactionId,
            error: e.message,
          });
        }
      }

      if (recoveryResults.requiresReview.length > 0) {
        await _syncStore.save();
      }
      _logger.info(`Startup recovery complete: ${recoveryResults.recovered.length} recovered, ${recoveryResults.requiresReview.length} require review`);
    } catch (e) {
      _logger.error(`Startup recovery failed: ${e.message}`);
      recoveryResults.errors.push({ error: e.message });
    }

    return recoveryResults;
  }

  /**
   * Discover current Zotero document snapshots.
   * Enumerates eligible PDF attachments and builds snapshot data.
   * @returns {Promise<Object>} Map of zoteroKey -> snapshot.
   */
  async function _discoverZoteroSnapshots() {
    const snapshots = {};

    if (!_documentSyncService || !globalThis.Zotero) return snapshots;

    try {
      // Use the document sync service's snapshot discovery if available
      if (_documentSyncService.discoverSnapshots) {
        return await _documentSyncService.discoverSnapshots();
      }

      // Fallback: enumerate from sync store + current item state
      const mappings = _syncStore.getAllDocuments();
      for (const [key, mapping] of Object.entries(mappings)) {
        if (!mapping || !mapping.zoteroItemKey) continue;
        // Collection membership is authoritative. A document queued for
        // deletion, retained in Trash, paused, or explicitly unmanaged must
        // not re-enter planning merely because its Zotero attachment still
        // exists locally.
        if (mapping.managed === false ||
            ["pending_delete", "trashed", "paused"].includes(mapping.syncState)) {
          continue;
        }

        try {
          const attachmentKey = mapping.zoteroAttachmentKey || mapping.zoteroItemKey;
          const libraryID = mapping.libraryID || mapping.libraryId || Zotero.Libraries.userLibraryID;
          const item = Zotero.Items.getByLibraryAndKey(libraryID, attachmentKey);
          if (!item || !item.isAttachment()) continue;
          const localPath = item.getFilePath?.() || item.getPath?.() || mapping.localPath || null;
          const pdfBytes = await _pdfBytesForSnapshot(item, localPath);
          if (!pdfBytes?.length) throw new Error("PDF bytes are unavailable");
          const pdfSha256 = await _sha256Hex(pdfBytes);

          const snapshot = {
            libraryID,
            zoteroItemKey: mapping.zoteroItemKey,
            zoteroAttachmentKey: attachmentKey,
            title: item.getField("title") || "",
            filename: item.getFileName?.() || mapping.filename || null,
            localPath,
            pdfBytes,
            pdfSha256,
            annotations: [],
            annotationFingerprint: mapping.annotationFingerprint || null,
            // Zotero's attachment filename may be generated from author, year,
            // and other metadata. It is the only metadata mirrored to the RM
            // document name, so title-only edits do not trigger a rename.
            metadataFingerprint: JSON.stringify({
              filename: (item.getFileName?.() || mapping.filename || "").trim(),
            }),
            collectionPath: mapping.collectionPath || "",
            rmDocumentId: mapping.rmDocumentId || null,
            rmFolderPath: mapping.rmFolderPath || null,
            syncState: mapping.syncState || "synced",
          };

          if (_annotationSyncService?.inspectZotero) {
            const annotationSnapshot = await _annotationSyncService.inspectZotero({
              ...mapping,
              libraryID,
              zoteroAttachmentKey: attachmentKey,
              attachment: item,
            });
            snapshot.annotations = annotationSnapshot.nativeAnnotations;
            snapshot.annotationFingerprint = annotationSnapshot.fingerprint;
          }

          snapshots[key] = snapshot;
        } catch (e) {
          throw new Error(`Failed to discover Zotero snapshot for ${key}: ${e.message}`);
        }
      }
    } catch (e) {
      throw new Error(`Zotero snapshot discovery failed: ${e.message}`);
    }

    return snapshots;
  }

  /**
   * Discover current reMarkable document snapshots.
   * Fetches remote metadata for known documents.
   * @returns {Promise<Object>} Map of rmDocumentId -> snapshot.
   */
  async function _discoverRemarkableSnapshots() {
    const snapshots = {};

    if (!_rmClient) return snapshots;

    try {
      const mappings = _syncStore.getAllDocuments() || {};
      const managedIds = Array.from(new Set(
        Object.values(mappings)
          .filter(mapping =>
            mapping?.syncState === "pending_delete" ||
            (mapping?.managed !== false && mapping?.syncState !== "paused")
          )
          .map(mapping => mapping?.rmDocumentId)
          .filter(Boolean)
      ));

      // Discovery is deliberately scoped to plugin-managed identities. An
      // unrelated cloud document must never become a deletion/import candidate.
      for (const rmId of managedIds) {
        const mapping = Object.values(mappings)
          .find(candidate => candidate?.rmDocumentId === rmId);
        if (_rmClient.verifyRemoteDocument) {
          const verification = await _rmClient.verifyRemoteDocument(rmId, null);
          if (!verification.ok) {
            if (["missing_root_entry", "metadata_deleted"].includes(verification.reason)) {
              snapshots[rmId] = {
                rmDocumentId: rmId,
                documentId: rmId,
                deleted: true,
                revision: verification.rootEntry?.hash || null,
                updatedTime: verification.metadata?.ModifiedClient || null,
                syncState: mapping?.syncState || null,
                managed: mapping?.managed,
              };
              continue;
            }
            throw new Error(
              `Remote inventory is incomplete for ${rmId}: ${verification.reason}`
            );
          }

          snapshots[rmId] = {
            rmDocumentId: rmId,
            documentId: rmId,
            visibleName: verification.documentName || "",
            revision: verification.rootEntry?.hash || null,
            deleted: false,
            updatedAt: verification.rmUpdatedTime || null,
            updatedTime: verification.rmUpdatedTime || null,
            syncState: mapping?.syncState || null,
            managed: mapping?.managed,
          };
          if (_annotationSyncService?.inspectRemarkable) {
            const annotationSnapshot = await _annotationSyncService.inspectRemarkable({
              ...mapping,
              rmDocumentId: rmId,
            });
            snapshots[rmId].annotations = annotationSnapshot.annotations;
            snapshots[rmId].annotationFingerprint = annotationSnapshot.fingerprint;
            snapshots[rmId].pdfHash = annotationSnapshot.pdfHash;
          }
          continue;
        }

        const metadata = await _rmClient.getDocumentMetadata?.(rmId);
        if (!metadata) {
          throw new Error(`Remote metadata unavailable for managed document ${rmId}`);
        }
        snapshots[rmId] = {
          rmDocumentId: rmId,
          documentId: rmId,
          visibleName: metadata.VissibleName || "",
          deleted: metadata.Deleted === true,
          updatedAt: metadata.ModifiedClient || null,
          updatedTime: metadata.ModifiedClient || null,
          syncState: mapping?.syncState || null,
          managed: mapping?.managed,
        };
      }
    } catch (e) {
      throw new Error(`reMarkable snapshot discovery failed: ${e.message}`);
    }

    return snapshots;
  }

  /**
   * Filter out paused/unmanaged snapshots from discovery results.
   * Only managed documents with active syncState should participate in sync.
   * @param {Object} snapshots - Map of documentKey -> snapshot.
   * @returns {Object} Filtered snapshots excluding paused/unmanaged entries.
   */
  function _filterPausedSnapshots(snapshots) {
    const filtered = {};
    for (const [key, snapshot] of Object.entries(snapshots)) {
      if (!snapshot) continue;

      // Skip paused or unmanaged documents (correction #3, #14)
      if (snapshot.syncState === "paused" || snapshot.syncState === "pending_delete" ||
          (snapshot.managed === false && snapshot.syncState !== "pending_delete")) {
        _logger.debug(`Snapshot discovery: skipping paused/unmanaged document ${key}`);
        continue;
      }

      filtered[key] = snapshot;
    }
    return filtered;
  }

  async function _pdfBytesForSnapshot(item, localPath) {
    if (_documentSyncService?.readPdfBytes) {
      return await _documentSyncService.readPdfBytes(item);
    }
    if (typeof IOUtils !== "undefined" && localPath) return await IOUtils.read(localPath);
    throw new Error("No PDF reader is configured");
  }

  async function _sha256Hex(bytes) {
    if (!globalThis.crypto?.subtle) throw new Error("SHA-256 implementation is unavailable");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Run a full sync cycle with startup recovery, validation, snapshot discovery,
   * and structured progress reporting.
   * @param {Object} options - Sync options.
   * @param {string} [options.direction] - "push" | "pull" | "both".
   * @param {boolean} [options.force] - Force sync even if no changes detected.
   * @param {Function} [options.onProgress] - Progress callback.
   * @returns {Promise<Object>} Sync results with metadata.
   */
  async function sync(options = {}) {
    const { direction = "both", force = false, onProgress } = options;

    if (_isRunning) {
      throw new Error("Sync is already running");
    }

    _isRunning = true;
    _abortRequested = false;
    const syncStart = Date.now();

    try {
      // Step 1: Validate configuration
      const configValidation = _validateConfig();
      if (!configValidation.valid) {
        throw new Error(`Configuration validation failed: ${configValidation.reason}`);
      }

      // Step 2: Initialize stores in dependency order.
      const dataDir = await _getDataDirectory();
      if (!_syncStore.isInitialized?.()) await _syncStore.init(dataDir);
      if (!_conflictStore.isInitialized?.()) await _conflictStore.init();
      if (_transactionLog?.init && (!_transactionLog.isInitialized || !_transactionLog.isInitialized())) {
        await _transactionLog.init();
      }

      // Step 3: Validate public readiness contracts.
      const storeValidation = await _validateStores();
      if (!storeValidation.valid) {
        throw new Error(`Store validation failed: ${storeValidation.reason}`);
      }

      // Step 4: Perform startup recovery for incomplete transactions
      const recoveryResults = await _performStartupRecovery();
      if (recoveryResults.errors.length > 0) {
        throw new Error(
          `Startup recovery failed: ${recoveryResults.errors.map(entry => entry.error).join("; ")}`
        );
      }

      // Reconcile the configured RM root on every sync, including a no-op
      // document cycle. This allows a root-folder preference rename to be
      // applied even when no PDF upload or restore needs destination lookup.
      if (_rmClient?.findOrCreateFolder && typeof Zotero !== "undefined") {
        const configuredRoot = Zotero.Prefs?.get?.("extensions.ztrm.rmRootFolder", true) || "/Zotero";
        try {
          await _rmClient.findOrCreateFolder(configuredRoot);
        } catch (error) {
          _logger.warn(`Configured reMarkable root reconciliation failed: ${error.message}`);
        }
      }

      // Step 5: Reconcile reMarkable collection(s) against sync-store mappings.
      // This discovers PDFs from the collection, creates/updates durable mappings,
      // pauses mappings for removed items, and preserves remote identity.
      let reconciliationResults = null;
      if (_collectionReconciliationService?.reconcile) {
        _logger.info("Starting collection reconciliation before sync...");
        reconciliationResults = await _collectionReconciliationService.reconcile();
      }

      // Step 6: Discover current snapshots from both sides (using reconciled mappings)
      const zoteroSnapshots = await _discoverZoteroSnapshots();
      const rmSnapshots = await _discoverRemarkableSnapshots();

      // Filter out paused/unmanaged snapshots (correction #14)
      const activeZoteroSnapshots = _filterPausedSnapshots(zoteroSnapshots);
      const activeRmSnapshots = _filterPausedSnapshots(rmSnapshots);

      // Step 7: Get document mappings from sync store (use active snapshots for empty check)
      const allDocuments = _syncStore.getAllDocuments() || {};
      // Collection reconciliation deliberately keeps paused mappings so their
      // remote identity can be restored if the item is added back later. They
      // must not, however, participate in the current plan (otherwise a stale
      // conflict can be raised for a document that is no longer managed).
      const documents = Object.fromEntries(
        Object.entries(allDocuments).filter(([, mapping]) =>
          mapping?.syncState === "pending_delete" ||
          (mapping?.managed !== false && mapping?.syncState !== "paused")
        )
      );
      if (Object.keys(documents).length === 0 && Object.keys(activeZoteroSnapshots).length === 0) {
        const stats = reconciliationResults;
        let syncNotice = "No documents to sync.";
        if (stats?.collectionsInspected === 0) {
          syncNotice = 'No active collection. Right-click an article and choose "Send to reMarkable", then sync again.';
        } else if (stats?.itemsSkippedFileUnavailable) {
          syncNotice = "PDF unavailable. Open the PDF in Zotero to download it, then sync again.";
        } else if (stats?.pdfsDiscovered === 0) {
          syncNotice = "No PDFs found in the reMarkable collection.";
        }
        _logger.info(syncNotice);
        return {
          success: [], failed: [], skipped: [], conflicts: [],
          recoveryResults, zoteroSnapshots: activeZoteroSnapshots, rmSnapshots: activeRmSnapshots,
          reconciliationResults, syncNotice, elapsed: 0
        };
      }

      const unresolvedConflicts = Object.fromEntries(
        (_conflictStore.getAllConflicts?.() || [])
          .filter(conflict => conflict.status === "pending" || conflict.status === "deferred")
          // Executor-generated records describe a failed attempt, not a
          // user-resolution conflict. They must not prevent the next sync
          // from retrying the operation.
          .filter(conflict => !(conflict.type === "sync" && conflict.error))
          .filter(conflict => documents[conflict.documentId])
          .map(conflict => [conflict.documentId, conflict])
      );

      // Step 8: Plan sync operations using reconciled, filtered snapshots for conflict detection
      const plannerOptions = {
        zoteroSnapshots: Object.values(activeZoteroSnapshots),
        rmSnapshots: Object.values(activeRmSnapshots),
        committedState: documents,
        unresolvedConflicts,
        config: {
          direction,
          force,
          annotationResolution: _annotationResolutionPolicy(),
        },
      };
      let plan;
      if (direction === "push") {
        plan = _syncPlanner.planPush(plannerOptions);
      } else if (direction === "pull") {
        plan = _syncPlanner.planPull(plannerOptions);
      } else {
        plan = _syncPlanner.planSync(plannerOptions);
      }

      // Add recovery info to plan
      plan.recoveryResults = recoveryResults;
      plan.zoteroSnapshots = activeZoteroSnapshots;
      plan.rmSnapshots = activeRmSnapshots;
      plan.reconciliationResults = reconciliationResults;

      _logger.info(`Sync plan: ${plan.operations.length} operations, ${plan.conflicts.length} conflicts`);

      // Step 9: Configure executor with progress callback and transaction log
      const progressCallback = onProgress || plan.onProgress;
      _syncExecutor.init({
        logger: _logger,
        documentSyncService: _documentSyncService,
        conflictStore: _conflictStore,
        syncStore: _syncStore,
        transactionLog: _transactionLog,
        onProgress: progressCallback,
      });

      // Wire abort control to executor
      if (_syncExecutor.setAbortRequested) {
        _syncExecutor.setAbortRequested(_abortRequested);
      }

      // Step 10: Execute sync operations
      const results = await _syncExecutor.execute(plan.operations, plan.conflicts);

      // Step 11: Flush remaining non-document state. Successful documents
      // were already committed independently by the executor.
      await _syncStore.save();

      const elapsed = Date.now() - syncStart;
      const summary = _syncExecutor.getSummary(results);

      _logger.info(`Sync complete: ${summary} (${elapsed}ms)`);

      return {
        ...results,
        summary,
        unchangedCount: plan.unchanged?.length || 0,
        needsAttention: Boolean(plan.warnings?.length || plan.skipped?.length || plan.userActions?.length),
        elapsed,
        recoveryResults,
        zoteroSnapshots: activeZoteroSnapshots,
        rmSnapshots: activeRmSnapshots,
        reconciliationResults,
        metrics: _syncExecutor.getMetrics?.(results) || null,
      };
    } catch (e) {
      _logger.error(`Sync failed: ${e.message}`);

      // Ensure abort flag is cleared on unexpected errors
      if (_syncExecutor.setAbortRequested) {
        _syncExecutor.setAbortRequested(false);
      }

      throw e;
    } finally {
      _isRunning = false;
      // Reset abort flag in executor
      if (_syncExecutor.setAbortRequested) {
        _syncExecutor.setAbortRequested(false);
      }
    }
  }

  /**
   * Run a push-only sync.
   * @returns {Promise<Object>} Sync results.
   */
  async function pushSync() {
    return await sync({ direction: "push" });
  }

  /**
   * Run a pull-only sync.
   * @returns {Promise<Object>} Sync results.
   */
  async function pullSync() {
    return await sync({ direction: "pull" });
  }

  /**
   * Abort a running sync.
   */
  function abort() {
    _abortRequested = true;

    // Propagate abort to executor
    if (_syncExecutor.setAbortRequested) {
      _syncExecutor.setAbortRequested(true);
    }

    _logger.info("Sync abort requested");
  }

  /**
   * Check if sync is currently running.
   * @returns {boolean}
   */
  function isRunning() {
    return _isRunning;
  }

  /**
   * Get sync status summary.
   * @returns {Object} Status object.
   */
  function getStatus() {
    const documents = _syncStore.getAllDocuments();
    return _syncPlanner.getSyncSummary(documents);
  }

  /**
   * Get the data directory path.
   * @returns {Promise<string>} Data directory path.
   */
  async function _getDataDirectory() {
    // Use the plugin's profile directory for persistent storage
    const file = Components.classes["@mozilla.org/file/directory_service;1"]
      .getService(Components.interfaces.nsIProperties);
    const profileDir = file.get("ProfD", Components.interfaces.nsIFile);

    // Create zTrM-specific directory
    const ztrmDir = profileDir.clone();
    ztrmDir.append("zTrM");

    if (!ztrmDir.exists()) {
      ztrmDir.create(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o755);
    }

    return ztrmDir.path;
  }

  /**
   * Reset sync state (clear all mappings).
   */
  async function resetSyncState() {
    const dataDir = await _getDataDirectory();
    await _syncStore.init(dataDir);
    _syncStore.clearAll();
    _conflictStore.clearAllConflicts();
    await _syncStore.save();
    _logger.info("Sync state reset");
  }

  return {
    init,
    sync,
    pushSync,
    pullSync,
    abort,
    isRunning,
    getStatus,
    resetSyncState,
    // Phase 11: Expose internal methods for testing/inspection
    _validateConfig,
    _validateStores,
    _performStartupRecovery,
    _discoverZoteroSnapshots,
    _discoverRemarkableSnapshots,
    _filterPausedSnapshots,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createSyncEngine;
}
