/**
 * src/application/plugin-controller.js — Main plugin lifecycle controller for zTrM.
 *
 * Coordinates all services during Zotero startup, shutdown, enable, and disable.
 */

// Cc, Ci are provided as globals by Zotero's bootstrap context.
/**
 * Create the plugin controller.
 * @param {Object} config - Controller configuration with all service instances.
 * @returns {Object} Plugin controller instance.
 */
function createPluginController(config = {}) {
  const { logger, rmAuth, rmClient, credentialStore, syncStore, conflictDetector,
    conflictResolutionService, conflictStore, documentSyncService, syncPlanner,
    syncExecutor, syncEngine, prefsPanel, notificationManager,
    pdfReader, collectionMapper, documentTracker, pdfExport,
    ztrmAnnotations, transactionLog, version = "unknown" } = config;

  let _isInitialized = false;
  let _observerId = null;
  const _pendingTasks = new Set();
  const _backgroundErrors = [];

  function _validateDependencies() {
    const required = {
      logger, rmAuth, rmClient, credentialStore, syncStore, conflictDetector,
      conflictResolutionService, conflictStore, documentSyncService,
      syncPlanner, syncExecutor, syncEngine, pdfReader, documentTracker,
      transactionLog,
    };
    const missing = Object.entries(required)
      .filter(([_name, value]) => !value)
      .map(([name]) => name);
    if (missing.length) {
      throw new Error(`Plugin controller missing dependencies: ${missing.join(", ")}`);
    }
  }

  function _trackBackgroundTask(promise, label) {
    const tracked = Promise.resolve(promise)
      .catch(error => {
        _backgroundErrors.push({ label, error });
        logger.error(`${label} failed: ${error.message}`);
      })
      .finally(() => _pendingTasks.delete(tracked));
    _pendingTasks.add(tracked);
  }

  async function _runInitStage(label, operation) {
    logger.info(`Initializing ${label}...`);
    try {
      const result = await operation();
      logger.info(`${label} initialized`);
      return result;
    } catch (error) {
      const normalized = error instanceof Error
        ? error
        : new Error(`${label} failed without error details: ${String(error)}`);
      logger.error(`${label} initialization failed: ${normalized.message}`);
      throw normalized;
    }
  }

  /**
   * Initialize all services and start the plugin.
   */
  async function init() {
    if (_isInitialized) return;

    try {
      _validateDependencies();
      logger.info("Initializing zTrM plugin...");

      // Initialize credential store first (needed by auth)
      await _runInitStage("credential store", () => credentialStore.init());

      // Initialize sync store
      const dataDir = await _runInitStage(
        "plugin data directory",
        () => _getDataDirectory()
      );
      await _runInitStage("sync store", () => syncStore.init(dataDir));

      // Initialize conflict store
      await _runInitStage("conflict store", () => conflictStore.init());
      await _runInitStage(
        "transaction log",
        () => transactionLog?.init?.()
      );

      // Build service dependencies
      const authConfig = { logger, credentialStore };
      rmAuth.init(authConfig);

      const clientConfig = { logger, rmAuth };
      rmClient.init(clientConfig);

      // Initialize application services
      
      // Initialize sync services
      const conflictDetectorConfig = { logger };
      conflictDetector.init(conflictDetectorConfig);

      const syncPlannerConfig = { logger, conflictDetector };
      syncPlanner.init(syncPlannerConfig);

      const docSyncConfig = {
        logger,
        rmClient,
        pdfReader,
        collectionMapper,
        conflictDetector,
      };
      documentSyncService.init(docSyncConfig);

      const syncExecutorConfig = { logger, documentSyncService, conflictStore, syncStore, transactionLog };
      syncExecutor.init(syncExecutorConfig);

      const syncEngineConfig = {
        logger, rmAuth, rmClient, syncStore, conflictDetector,
        conflictResolutionService, conflictStore, documentSyncService,
        syncPlanner, syncExecutor,
        transactionLog,
      };
      syncEngine.init(syncEngineConfig);

      // Register Zotero observer for library changes
      _registerObservers();

      _isInitialized = true;
      logger.info("zTrM plugin initialized");

    } catch (e) {
      try { _unregisterObservers(); } catch (_cleanupError) {}
      logger.error(`Failed to initialize zTrM plugin: ${e.message}`);
      throw e;
    }
  }

  /**
    * Shutdown the plugin gracefully.
    *
    * During Zotero shutdown, file I/O services (IOUtils, profile directory) may
    * already be torn down.  Operations that fail with "Data is not ready" or
    * NS_ERROR_NOT_AVAILABLE (0x8046001e) are expected and must be treated as
    * non-fatal — throwing would prevent the shutdown promise from resolving,
    * causing Zotero to hang indefinitely.
    *
    * @param {Object} options - Shutdown options.
    * @param {boolean} [options.appShutdown=false] - True when called during
    *   Zotero APP_SHUTDOWN.  When true, skip any cleanup that touches native
    *   windows or file I/O that may already be torn down.
    */
    async function shutdown(options = {}) {
      const { appShutdown = false } = options;
      const errors = [];
      try {
        logger.info("Shutting down zTrM plugin...");

        // During APP_SHUTDOWN, Zotero's Notifier system may already be torn
        // down.  Calling unregisterObserver after that point can throw or
        // trigger UI updates (ProgressWindow) while Gecko's window watcher is
        // being destroyed — a known segfault trigger.  Skip unregistering if
        // we know Zotero is shutting down; the OS will clean up.
        if (!appShutdown) {
          try { _unregisterObservers(); } catch (e) { errors.push(e); }
        } else {
          // Still null out the observer ID so we don't hold stale references.
          _observerId = null;
        }

        // During Zotero shutdown, background tasks (PDF bookkeeping triggered
        // by item notifier events) may block forever because Zotero's internal
        // file I/O and item services are already torn down.  We do NOT wait
        // for them — the Gecko event loop stops processing timers during
        // shutdown, so any await-based timeout would also hang.  Pending
        // tasks are simply abandoned; their data will be recovered on next
        // startup if needed.
        _pendingTasks.clear();

        // Drain background errors (log only during shutdown).
        for (const failure of _backgroundErrors.splice(0)) {
          errors.push(new Error(`${failure.label}: ${failure.error.message}`));
        }

        // NOTE: We do NOT attempt transactionLog.flush() or syncStore.save()
        // during shutdown.  Zotero's file I/O services (IOUtils, profile dir)
        // may already be torn down, and any pending promise — even fire-and-
        // forget — can block the Zotero event loop and prevent shutdown.  The
        // sync store will be reloaded on next startup; any unflushed state is
        // recovered via the transaction log.

      } finally {
        _isInitialized = false;
      }

      // Log warnings but do NOT throw — throwing during shutdown blocks Zotero.
      if (errors.length) {
        logger.warn(`zTrM shutdown encountered ${errors.length} warning(s): ${errors.map(e => e.message).join("; ")}`);
      }
      logger.info("zTrM plugin shut down");
    }

  /**
   * Enable the plugin (after Zotero upgrade or manual enable).
   */
  async function enable() {
    try {
      logger.info("Enabling zTrM plugin...");

      // Re-initialize if needed
      if (!_isInitialized) {
        await init();
      }

      logger.info("zTrM plugin enabled");
    } catch (e) {
      logger.error(`Failed to enable zTrM plugin: ${e.message}`);
      throw e;
    }
  }

  /**
   * Disable the plugin.
   */
  async function disable() {
    try {
      logger.info("Disabling zTrM plugin...");

      await shutdown();

      logger.info("zTrM plugin disabled");
    } catch (e) {
      logger.error(`Failed to disable zTrM plugin: ${e.message}`);
      throw e;
    }
  }

  /**
   * Check if the plugin is initialized.
   * @returns {boolean}
   */
  function isInitialized() {
    return _isInitialized;
  }

  /**
   * Get the plugin version.
   * @returns {string} Version string.
   */
  function getVersion() {
    return version;
  }

  /**
   * Register Zotero observers for relevant events.
   */
  function _registerObservers() {
    try {
      // Watch for item changes (add, modify, delete)
      _observerId = Zotero.Notifier.registerObserver(
        {
          notify: (event, type, ids, data) => {
            if (type === "item" && (event === "add" || event === "modify" || event === "delete")) {
              _handleItemChange(event, type, Array.from(ids), data);
            }
          },
        },
        ["item"],
        "ztrm-controller"
      ) || "ztrm-controller";

      logger.info("Registered Zotero observers");
    } catch (e) {
      logger.error(`Failed to register observers: ${e.message}`);
      throw e;
    }
  }

  /**
   * Unregister Zotero observers.
   */
  function _unregisterObservers() {
    try {
      if (!_observerId) return;
      Zotero.Notifier.unregisterObserver(_observerId);
      _observerId = null;
      logger.info("Unregistered Zotero observers");
    } catch (e) {
      // During Zotero shutdown, Notifier may already be torn down.
      // Do NOT throw — throwing here blocks the shutdown promise chain.
      logger.warn(`Failed to unregister observers (non-fatal): ${e.message}`);
    }
  }

  /**
   * Handle Zotero item changes.
   * @param {string} event - Event type (add, modify, delete).
   * @param {string} type - Item type.
   * @param {string[]} ids - Item IDs.
   */
  function _handleItemChange(event, type, ids, _data) {
    try {
      // CRITICAL: During Zotero shutdown, the item store is torn down.
      // Calling Zotero.Items.get() on a shut-down store causes a native crash
      // (segmentation fault) or hangs indefinitely.  Guard against this by
      // returning immediately when Zotero is already shutting down.
      if (typeof Zotero !== "undefined" && Zotero.isShuttingDown) {
        return;
      }

      if (!syncStore) return;

      if (event === "delete") {
        _trackBackgroundTask(_handlePdfDeletion(ids), "PDF deletion bookkeeping");
        return;
      }
      if (!documentTracker) return;

      // Get affected Zotero items
      const items = [];
      for (const id of ids) {
        // Double-check: Zotero.Items.get() can throw during shutdown even if
        // isShuttingDown was false at entry (race condition).
        try {
          const item = Zotero.Items.get(id);
          if (item && item.isAttachment()) {
            const isPdf = typeof item.isPDFAttachment === "function"
              ? item.isPDFAttachment()
              : item.attachmentContentType === "application/pdf";
            if (isPdf) {
              items.push(item);
            }
          }
        } catch (e) {
          // Item no longer exists or store is torn down — skip.
          logger.warn(`Item ${id} not available during item change notification: ${e.message}`);
        }
      }

      if (items.length === 0) return;

      // Update sync state if needed
      if (event === "modify") {
        _trackBackgroundTask(_handlePdfModification(items), "PDF modification bookkeeping");
      }

      // Item notifications are background bookkeeping. Do not show a
      // user-facing "Ready" notification here: Zotero emits PDF modify
      // notifications for annotation edits as well, which otherwise makes
      // every highlight/comment appear to trigger a sync-status popup.

    } catch (e) {
      logger.error(`Failed to handle item change: ${e.message}`);
      _backgroundErrors.push({ label: "Item notification", error: e });
    }
  }

  /**
   * Handle PDF deletion from Zotero.
   * @param {number[]} itemIDs - Deleted Zotero item IDs.
   */
  async function _handlePdfDeletion(itemIDs) {
    try {
      const deletedIDs = new Set(itemIDs.map(Number));
      for (const [documentKey, doc] of Object.entries(syncStore.getAllDocuments?.() || {})) {
        if (deletedIDs.has(Number(doc.zoteroAttachmentItemID))) {
          syncStore.saveDocumentMapping(documentKey, {
            syncState: "deleted",
            isDeleted: true,
            deletedAt: new Date().toISOString(),
          });
        }
      }

      await syncStore.save();
    } catch (e) {
      logger.error(`Failed to handle PDF deletion: ${e.message}`);
      throw e;
    }
  }

  /**
   * Handle PDF modification in Zotero.
   * @param {Object[]} items - Modified PDF attachments.
   */
  async function _handlePdfModification(items) {
    try {
      for (const item of items) {
        const entry = Object.entries(syncStore.getAllDocuments?.() || {})
          .find(([_key, candidate]) =>
            candidate.zoteroAttachmentKey === item.key ||
            Number(candidate.zoteroAttachmentItemID) === Number(item.id)
          );
        if (!entry) continue;
        const [documentKey, doc] = entry;
        if (doc?.rmDocumentId) {
          // Invalidate the hash to trigger re-sync
          const pdfPath = documentTracker.getAttachmentFilePath(item);
          if (pdfPath) {
            const newHash = await pdfReader.computePdfHash(pdfPath);
            if (newHash !== doc.zoteroHash) {
              syncStore.saveDocumentMapping(documentKey, {
                zoteroHash: newHash,
                lastRmExportHash: null, // Mark as needing sync
              });
            }
          }
        }
      }

      await syncStore.save();
    } catch (e) {
      logger.error(`Failed to handle PDF modification: ${e.message}`);
      throw e;
    }
  }

  /**
   * Get the data directory path.
   * @returns {Promise<string>} Data directory path.
   */
  async function _getDataDirectory() {
    const file = Components.classes["@mozilla.org/file/directory_service;1"]
      .getService(Components.interfaces.nsIProperties);
    const profileDir = file.get("ProfD", Components.interfaces.nsIFile);

    const ztrmDir = profileDir.clone();
    ztrmDir.append("zTrM");

    if (!ztrmDir.exists()) {
      ztrmDir.create(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o755);
    }

    return ztrmDir.path;
  }

  /**
   * Expose the controller to Zotero global for UI access.
   */
  function exposeToZotero() {
    try {
      if (!Zotero.zTrM) {
        Zotero.zTrM = {};
      }

      // The application-level sync service and canonical auth adapter are
      // exposed by the composition root. Keep orchestration internals private.

    } catch (e) {
      logger.error(`Failed to expose controller: ${e.message}`);
    }
  }

  return {
    init,
    shutdown,
    enable,
    disable,
    isInitialized,
    getVersion,
    exposeToZotero,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createPluginController;
}

// Register in classic-script factory namespace for zTrM (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createPluginController = createPluginController;
}
