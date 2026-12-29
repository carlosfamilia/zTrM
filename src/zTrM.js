/**
 * src/zTrM.js — Main entry point for zTrM plugin.
 *
 * Wires together all modules and exposes the plugin API to Zotero.
 *
 * NOTE: Cc, Ci, Cu, and Services are provided as globals inside bootstrap functions.
 * Modules loaded via loadSubScript() use Zotero.Services for XPCOM access.
 */

// Gate 1.1: Initialize the canonical factory namespace used by all classic-script modules.
globalThis.zTrMModules ??= Object.create(null);

function _redactEarlyLog(value) {
  let text = typeof value === "string" ? value : String(value);
  text = text.replace(/Bearer\s+[0-9a-zA-Z_.=/-]+/gi, "Bearer [REDACTED]");
  text = text.replace(/(["'](?:authorization|x-rm-token)["']\s*:\s*["'])[^"']+(["'])/gi, "$1[REDACTED]$2");
  text = text.replace(/(["'](?:api[_-]?key|device[_-]?token|user[_-]?token|token|credential)["']\s*:\s*["'])[^"']+(["'])/gi, "$1[REDACTED]$2");
  return text;
}

var zTrM = {
  id: null,
  version: null,
  rootURI: null,
  initialized: false,

  // Service instances
  _logger: null,
  _preferenceService: null,
  _credentialStore: null,
  _syncStore: null,
  _conflictStore: null,
  _conflictDetector: null,
  _conflictResolutionService: null,
  _syncPlanner: null,
  _syncExecutor: null,
  _documentSyncService: null,
  _rmAuth: null,
  _rmClient: null,
  _syncEngine: null,
  _notificationManager: null,
  _syncService: null,
  _pluginController: null,
  _contextMenu: null,
  _transactionLog: null,
  _pdfReader: null,
  _collectionMapper: null,
  _documentTracker: null,
  _pdfExport: null,
  _zoteroAnnotations: null,
  _conflictDialog: null,
  _rmAnnotationParser: null,
  _rmNativeWriter: null,
  _collectionRegistry: null,
  _collectionReconciliationService: null,

  /**
   * Initialize the plugin.
   * @param {Object} config - Plugin configuration.
   */
  init({ id, version, rootURI, window: mainWindow }) {
    if (this.initialized) return;
    this.id = id;
    this.version = version;
    this.rootURI = rootURI;
    this._window = mainWindow;
    this.initialized = true;
  },

  /**
   * Log a message — uses the structured logger when available,
   * falls back to Zotero.debug for early startup messages.
   * @param {string} msg - Message to log.
   */
  log(msg) {
    if (this._logger && this._logger.debug) {
      // Logger is initialized — use it (respects debug level setting).
      this._logger.debug(msg);
    } else {
      // Logger not yet ready — output immediately.
      Zotero.debug(`zTrM: ${_redactEarlyLog(msg)}`);
    }
  },

  /**
   * Load a module script and return the loaded global scope.
   * @param {string} path - Module path relative to chrome root.
   * @returns {Object} The window object where the module was loaded.
   */
  _loadModule(path) {
    const uri = this.rootURI + path;
    // Classic Zotero sub-scripts share the target window's global lexical
    // scope. Evaluating a module containing top-level `const`/`let` a second
    // time therefore throws a redeclaration SyntaxError during disable/
    // re-enable or uninstall/reinstall in the same Zotero process. Keep a
    // per-window load registry and reuse the factories already exported by
    // the first evaluation. A full Zotero restart is required to load changed
    // scripts, which is also the safe behavior for the development reload.
    const loadedModules = this._window.zTrMLoadedModules ||= Object.create(null);
    if (loadedModules[uri]) return this._window;
    const result = Services.scriptloader.loadSubScript(uri, this._window);
    loadedModules[uri] = true;
    return result;
  },

  /**
   * Add UI elements to a window.
   * @param {Window} window - Zotero main window.
   */
  addToWindow(window) {
    const doc = window.document;

    // Context menu uses a plain label set via context.element.setAttribute in
    // onShowing.  Zotero 9's Fluent loader auto-discovers FTL files
    // asynchronously after startup(), which triggers "uncaught exception of
    // undefined" errors — even chrome/locale/ files loaded via insertFTLIfNeeded.

    if (doc.getElementById('zTrM-menuitem')) {
      this.log('Menu item already exists');
      return;
    }

    const toolsMenu = doc.getElementById('menu_ToolsPopup');
    if (!toolsMenu) {
      this.log('Could not find Tools menu container');
      return;
    }

    const menuitem = doc.createXULElement('menuitem');
    menuitem.id = 'zTrM-menuitem';
    menuitem.setAttribute('label', 'zTrM - Synchronize');

    // Fire-and-forget handler: do NOT wrap in Promise.resolve() or return
    // a promise. Zotero's XUL event system treats detached promises as
    // "uncaught (in promise) undefined" errors on post-startup.
    menuitem.addEventListener('command', () => {
      if (menuitem.disabled) return;
      menuitem.disabled = true;

      zTrM.synchronize()
        .catch(error => {
          const details = error?.stack || error?.message || String(error);
          zTrM._logger?.error?.(`Synchronization command failed: ${details}`);
        })
        .finally(() => {
          try { menuitem.disabled = false; } catch (_e) {}
        });
    });

    toolsMenu.appendChild(menuitem);
    this.log('Added entry to Tools menu');
  },

  /**
   * Add UI elements to all open windows.
   */
  addToAllWindows() {
    const windows = Zotero.getMainWindows();
    for (const win of windows) {
      if (!win.ZoteroPane) continue;
      this.addToWindow(win);
    }
  },

  /**
   * Remove UI elements from a window.
   * @param {Window} window - Zotero main window.
   */
  removeFromWindow(window) {
    const doc = window.document;
    doc.getElementById('zTrM-menuitem')?.remove();
  },

  /**
   * Release references when Zotero is already closing a main window.
   * Closing-window DOM must not be mutated from onMainWindowUnload.
   * @param {Window} window - Closing Zotero main window.
   */
  releaseWindow(window) {
    if (this._window === window) {
      this._window = null;
    }
  },

  /**
   * Remove UI elements from all windows.
   */
  removeFromAllWindows() {
    const windows = Zotero.getMainWindows();
    for (const win of windows) {
      if (!win.ZoteroPane) continue;
      this.removeFromWindow(win);
    }
  },

  /**
   * Run a complete bidirectional synchronization from the Tools menu.
   * @returns {Promise<Object>} Synchronization result.
   */
  async synchronize() {
    if (!this._syncService?.sync) {
      throw new Error("zTrM synchronization service is not ready");
    }
    return this._syncService.sync();
  },

  /**
   * Main initialization function.
   */
  async main() {
    this.log(`Extension loaded: ${this.id} v${this.version}`);

    try {
      await this._initializeServices();

      // Expose to Zotero global for UI access
      if (!Zotero.zTrM) {
        Zotero.zTrM = {};
      }
      Zotero.zTrM.pluginController = this._pluginController;
      Zotero.zTrM.syncService = this._syncService;
      Zotero.zTrM.auth = this._rmAuth;

      // Expose only aggregate readiness data for troubleshooting.
      Zotero.zTrMDebug = Object.freeze({
        readiness: () => this._getReadinessReport(),
      });

      this.log('All services initialized');
    } catch (e) {
      this.log(`FATAL: Failed to initialize: ${e.message}`);
      this.log(`FATAL: Stack trace:\n${e.stack}`);
      // Re-throw so we see it in the console
      throw e;
    }
  },

  /**
   * Initialize all plugin services.
   */
  async _initializeServices() {
    this.log('_initializeServices: loading core modules...');

    // Load core modules first (they create global factory functions)
    const g = this._window.zTrMModules ??= Object.create(null);
    this._loadModule('src/core/logger.js');
    this.log('_initializeServices: logger loaded');
    Object.assign(g, { createLogger: this._window.createLogger });

    // errors.js exports classes (ZTrMError, AuthError, etc.) — no factory
    this._loadModule('src/core/errors.js');

    // result.js exports class (Result) — no factory
    this._loadModule('src/core/result.js');

    this._loadModule('src/core/json-store.js');
    Object.assign(g, { createJsonStore: this._window.createJsonStore });

    this._loadModule('src/core/transaction-log.js');
    Object.assign(g, { createTransactionLog: this._window.createTransactionLog });

    // Load model modules
    this._loadModule('src/core/models/document.js');
    Object.assign(g, { createDocument: this._window.createDocument });

    this._loadModule('src/core/models/annotation.js');
    Object.assign(g, { createAnnotation: this._window.createAnnotation });

    this._loadModule('src/core/models/sync-record.js');
    Object.assign(g, { createSyncRecord: this._window.createSyncRecord });

    this._loadModule('src/core/models/conflict.js');
    Object.assign(g, { createConflict: this._window.createConflict });

    this._loadModule('src/core/models/operation.js');

    // Load constants FIRST (defines RM_API_BASE, RM_REGISTRATION_URL, DEFAULT_RETRY)
    this._loadModule('src/core/constants.js');
    this._loadModule('src/core/color-mapping.js');
    this.log('_initializeServices: constants loaded');

    // Load remarkable modules
    this._loadModule('src/remarkable/rm-paths.js');

    this._loadModule('src/remarkable/rm-geometry.js');
    Object.assign(g, { createRmGeometry: this._window.createRmGeometry });

    this._loadModule('src/remarkable/rm-auth.js');
    Object.assign(g, { createRmAuth: this._window.createRmAuth });

    this._loadModule('src/remarkable/rm-client.js');
    Object.assign(g, { createRmClient: this._window.createRmClient });

    this._loadModule('src/remarkable/rm-index-codec.js');
    Object.assign(g, { createRmIndexCodec: this._window.createRmIndexCodec });

    this._loadModule('src/remarkable/rm-metadata.js');
    Object.assign(g, { createRmMetadataParser: this._window.createRmMetadataParser });

    this._loadModule('src/remarkable/rm-package-mutator.js');
    Object.assign(g, { createRmPackageMutator: this._window.createRmPackageMutator });

    this._loadModule('src/remarkable/rm-schema-validator.js');
    Object.assign(g, { createRmSchemaValidator: this._window.createRmSchemaValidator });

    this._loadModule('src/remarkable/rm-annotation-parser.js');
    Object.assign(g, { createRmAnnotationParser: this._window.createRmAnnotationParser });

    this._loadModule('src/remarkable/rm-native-writer.js');
    Object.assign(g, { createRmNativeWriter: this._window.createRmNativeWriter });

    this._loadModule('src/remarkable/rm-v6-decoder.js');
    Object.assign(g, { createRmV6Decoder: this._window.createRmV6Decoder });

    // Load collection reconciliation service (before sync engine)
    this._loadModule('src/sync/collection-reconciliation-service.js');
    Object.assign(g, { createCollectionReconciliationService: this._window.createCollectionReconciliationService });

    // Load sync modules
    this._loadModule('src/sync/annotation-fingerprint.js');
    Object.assign(g, { createAnnotationFingerprint: this._window.createAnnotationFingerprint });

    this._loadModule('src/sync/annotation-sync-service.js');
    Object.assign(g, { createAnnotationSyncService: this._window.createAnnotationSyncService });

    this._loadModule('src/sync/conflict-detector.js');
    Object.assign(g, { createConflictDetector: this._window.createConflictDetector });

    this._loadModule('src/sync/conflict-resolution-service.js');
    Object.assign(g, { createConflictResolutionService: this._window.createConflictResolutionService });

    this._loadModule('src/sync/conflict-store.js');
    Object.assign(g, { createConflictStore: this._window.createConflictStore });

    this._loadModule('src/sync/document-sync-service.js');
    Object.assign(g, { createDocumentSyncService: this._window.createDocumentSyncService });

    this._loadModule('src/sync/sync-engine.js');
    Object.assign(g, { createSyncEngine: this._window.createSyncEngine });

    this._loadModule('src/sync/sync-executor.js');
    Object.assign(g, { createSyncExecutor: this._window.createSyncExecutor });

    this._loadModule('src/sync/sync-planner.js');
    Object.assign(g, { createSyncPlanner: this._window.createSyncPlanner });

    this._loadModule('src/sync/sync-store.js');
    Object.assign(g, { createSyncStore: this._window.createSyncStore });

    // Load zotero modules
    this._loadModule('src/zotero/credential-store.js');
    Object.assign(g, { createCredentialStore: this._window.createCredentialStore });

    // Load attachment utils (shared PDF detection + content-type helper)
    this._loadModule('src/zotero/attachment-utils.js');

    // Load collection registry (per-library reMarkable collection management)
    this._loadModule('src/zotero/collection-registry.js');
    Object.assign(g, { createCollectionRegistry: this._window.createCollectionRegistry });

    this._loadModule('src/zotero/zotero-annotations.js');
    Object.assign(g, { createZoteroAnnotations: this._window.createZoteroAnnotations });

    this._loadModule('src/zotero/pdf-reader.js');
    Object.assign(g, { createPdfReader: this._window.createPdfReader });

    this._loadModule('src/zotero/collection-mapper.js');
    Object.assign(g, { createCollectionMapper: this._window.createCollectionMapper });

    this._loadModule('src/zotero/document-tracker.js');
    Object.assign(g, { createDocumentTracker: this._window.createDocumentTracker });

    this._loadModule('src/zotero/pdf-export.js');
    Object.assign(g, { createPdfExport: this._window.createPdfExport });

    // Load UI modules
    this._loadModule('src/ui/conflict-dialog.js');
    Object.assign(g, { createConflictDialog: this._window.createConflictDialog });

    this._loadModule('src/ui/notification-manager.js');
    Object.assign(g, { createNotificationManager: this._window.createNotificationManager });

    this._loadModule('src/ui/prefs-panel.js');
    Object.assign(g, { createPrefsPanel: this._window.createPrefsPanel });

    // Load context-menu module (uses Zotero.MenuManager API)
    this._loadModule('src/ui/context-menu.js');
    Object.assign(g, { createContextMenu: this._window.createContextMenu });

    // Load application modules
    this._loadModule('src/application/plugin-controller.js');
    Object.assign(g, { createPluginController: this._window.createPluginController });

    this._loadModule('src/application/preference-service.js');
    Object.assign(g, { createPreferenceService: this._window.createPreferenceService });

    this._loadModule('src/application/sync-service.js');
    Object.assign(g, { createSyncService: this._window.createSyncService });

    this.log('_initializeServices: creating services...');

    // Create logger first (needed by all other modules)
    this._logger = g.createLogger();
    this._watchDebugLogging();
    this.log('_initializeServices: logger created');

    // Create preference service
    this._preferenceService = g.createPreferenceService(this._logger);
    this._preferenceService.init();

    // Create credential store
    this._credentialStore = g.createCredentialStore(this._logger);

    // Create sync store
    this._syncStore = g.createSyncStore(this._logger);

    // Create conflict store
    this._conflictStore = g.createConflictStore(this._syncStore, this._logger);

    // Create conflict detector
    this._conflictDetector = g.createConflictDetector(this._logger);

    // Create conflict resolution service
    this._conflictResolutionService = g.createConflictResolutionService(this._logger);

    this._transactionLog = g.createTransactionLog(this._logger, {
      stateStore: this._syncStore,
    });

    this._pdfReader = g.createPdfReader(this._logger);
    this._collectionMapper = g.createCollectionMapper(this._logger);
    this._documentTracker = g.createDocumentTracker(this._logger);
    this._pdfExport = g.createPdfExport(this._logger);
    this._rmGeometry = g.createRmGeometry(this._logger, {
      // Explicit calibration measured against native Paper Pro annotations:
      // effective viewport 1875x2652 over SceneInfo.paper_size 1620x2160.
      portraitAnnotationScale: { x: 1875 / 1620, y: 2652 / 2160 },
      // Single affine landscape fit from the centers of three independently
      // matched Zotero/RM highlights. SceneInfo [1404, 1872] is calibrated
      // before its axes are exchanged into the landscape viewport.
      landscapeAnnotationScale: {
        x: 1876.771672196906 / 1404,
        y: 2654.2945713496797 / 1872,
      },
      landscapeOffset: { x: -1.3432686275114065, y: -5.386692006780322 },
    });
    this._zoteroAnnotations = g.createZoteroAnnotations(this._logger, {
      geometry: this._rmGeometry,
    });
    this._conflictDialog = g.createConflictDialog(this._logger);
    this._rmAnnotationParser = g.createRmAnnotationParser(this._logger);
    this._rmNativeWriter = g.createRmNativeWriter(this._logger, {
      geometry: this._rmGeometry,
    });
    this._rmV6Decoder = g.createRmV6Decoder();
    this._annotationFingerprint = g.createAnnotationFingerprint(this._logger);
    this._annotationSyncService = g.createAnnotationSyncService({
      logger: this._logger,
      syncStore: this._syncStore,
      rmClient: this._rmClient,
      rmAnnotationParser: this._rmAnnotationParser,
      rmV6Decoder: this._rmV6Decoder,
      rmNativeWriter: this._rmNativeWriter,
      zoteroAnnotations: this._zoteroAnnotations,
      annotationFingerprint: this._annotationFingerprint,
      preferenceService: this._preferenceService,
    });

    // Create sync planner
    this._syncPlanner = g.createSyncPlanner(this._logger, this._conflictDetector);

    // Create document sync service
    this._documentSyncService = g.createDocumentSyncService(
      this._logger,
      null,
      this._pdfReader,
      this._collectionMapper,
      {
        // Explicit Paper Pro v6 scene frame for first-upload annotation
        // layers; never derived from customZoom metadata.
        bootstrapSceneInfo: {
          paperSize: [1620, 2160],
          source: "configured-paper-pro-v6",
        },
      }
    );

    // Create rm-auth — initialized with credentialStore by plugin-controller.js below
    this._rmAuth = g.createRmAuth(this._logger);

    // Create rm-client (rmAuth is set via init(), not constructor)
    this._rmClient = g.createRmClient(this._logger);

    // Initialize rm-client with rmAuth reference
    this._rmClient.init({ logger: this._logger, rmAuth: this._rmAuth });
    this._annotationSyncService.init({
      rmClient: this._rmClient,
      rmV6Decoder: this._rmV6Decoder,
      preferenceService: this._preferenceService,
    });

    this._documentSyncService.init({
      logger: this._logger,
      rmClient: this._rmClient,
      pdfReader: this._pdfReader,
      collectionMapper: this._collectionMapper,
      conflictDetector: this._conflictDetector,
      annotationSyncService: this._annotationSyncService,
    });
    this._syncExecutor = g.createSyncExecutor(
      this._logger,
      this._documentSyncService,
      this._conflictStore,
      this._syncStore
    );

    // Initialize collection registry (per-library reMarkable collections)
    this._collectionRegistry = g.createCollectionRegistry(this._logger);
    this._collectionRegistry.init();

    // Resolve attachment utils from the loaded module.
    // attachment-utils.js exports to this.zTrMModules.attachmentUtils (where `this` IS the window),
    // and g = this._window.zTrMModules, so we access g.attachmentUtils directly.
    const attachmentUtils = g.attachmentUtils || {
      getAttachmentContentType: () => "",
      isPdfAttachment: () => false,
      getPdfAttachments: () => [],
    };

    // Create collection reconciliation service
    this._collectionReconciliationService = g.createCollectionReconciliationService({
      logger: this._logger,
      syncStore: this._syncStore,
      attachmentUtils,
      collectionRegistry: this._collectionRegistry,
      collectionMapper: this._collectionMapper,
      rmClient: this._rmClient,
    });

    // Create sync engine
    this._syncEngine = g.createSyncEngine({
      logger: this._logger,
      rmAuth: this._rmAuth,
      rmClient: this._rmClient,
      syncStore: this._syncStore,
      conflictDetector: this._conflictDetector,
      conflictResolutionService: this._conflictResolutionService,
      conflictStore: this._conflictStore,
      documentSyncService: this._documentSyncService,
      syncPlanner: this._syncPlanner,
      syncExecutor: this._syncExecutor,
      transactionLog: this._transactionLog,
      annotationSyncService: this._annotationSyncService,
      collectionReconciliationService: this._collectionReconciliationService,
      preferenceService: this._preferenceService,
    });

    // Create notification manager
    this._notificationManager = g.createNotificationManager(this._logger);

    // Create sync service (high-level)
    this._syncService = g.createSyncService({
      logger: this._logger,
      syncEngine: this._syncEngine,
      syncExecutor: this._syncExecutor,
      conflictStore: this._conflictStore,
      conflictResolutionService: this._conflictResolutionService,
      conflictDialog: this._conflictDialog,
      preferenceService: this._preferenceService,
      notificationManager: this._notificationManager,
      pdfReader: this._pdfReader,
      collectionMapper: this._collectionMapper,
      documentTracker: this._documentTracker,
      pdfExport: this._pdfExport,
      ztrmAnnotations: this._zoteroAnnotations,
      transactionLog: this._transactionLog,
      version: this.version,
    });

    // Create context menu manager (uses Zotero.MenuManager API)
    this._contextMenu = g.createContextMenu({
      pluginID: this.id,
      logger: this._logger,
      sendItems: (items) => this._sendItemsToRm(items),
    });

    // Create plugin controller
    this._pluginController = g.createPluginController({
      logger: this._logger,
      rmAuth: this._rmAuth,
      rmClient: this._rmClient,
      credentialStore: this._credentialStore,
      syncStore: this._syncStore,
      conflictDetector: this._conflictDetector,
      conflictResolutionService: this._conflictResolutionService,
      conflictStore: this._conflictStore,
      documentSyncService: this._documentSyncService,
      syncPlanner: this._syncPlanner,
      syncExecutor: this._syncExecutor,
      syncEngine: this._syncEngine,
      prefsPanel: null, // Will be initialized when preferences pane is registered
      notificationManager: this._notificationManager,
      pdfReader: this._pdfReader,
      collectionMapper: this._collectionMapper,
      documentTracker: this._documentTracker,
      pdfExport: this._pdfExport,
      ztrmAnnotations: this._zoteroAnnotations,
      transactionLog: this._transactionLog,
      version: this.version,
    });

    this.log('_initializeServices: creating plugin controller...');

    // Initialize plugin controller
    await this._pluginController.init();
    this.log('_initializeServices: plugin controller initialized');
    this._pluginController.exposeToZotero();

    await this._registerPrefsPane();
    this.log('_initializeServices: prefs pane registered');

    this._contextMenu.init();

    // NOTE: Zotero notifier observer is registered by the plugin controller
    // (_registerObservers in plugin-controller.js). Do not duplicate here.

  },

  /**
   * Register Zotero notifier observer for item changes.
   * DEPRECATED: The plugin controller handles this internally.
   * Kept as a no-op to prevent duplicate registrations if called externally.
   */
  _registerObservers() {
    // No-op: plugin-controller.js registers observers at line 128
    this.log('Notifier observer registration delegated to plugin controller');
  },

  async _getPluginDataDirectory() {
    const directoryService = Components.classes["@mozilla.org/file/directory_service;1"]
      .getService(Components.interfaces.nsIProperties);
    const profileDir = directoryService.get("ProfD", Components.interfaces.nsIFile);
    const dataDir = profileDir.clone();
    dataDir.append("zTrM");
    if (!dataDir.exists()) dataDir.create(Components.interfaces.nsIFile.DIRECTORY_TYPE, 0o755);
    return dataDir.path;
  },

  _watchDebugLogging() {
    const key = "extensions.ztrm.debugLogging";
    const apply = () => {
      const enabled = Zotero.Prefs.get(key, true);
      this._logger.setLevel(enabled ? "debug" : "info");
      if (enabled) this._logger.debug("Debug logging enabled");
    };
    this._stopWatchingDebugLogging();
    apply();
    this._debugObserver = Zotero.Prefs.registerObserver?.(key, apply, true);
  },

  _stopWatchingDebugLogging() {
    if (this._debugObserver != null) {
      Zotero.Prefs.unregisterObserver(this._debugObserver);
      this._debugObserver = null;
    }
  },

  async destroy(options = {}) {
    this._stopWatchingDebugLogging();
    const { appShutdown = false, uninstall = false } = options;
    let shutdownError = null;

    // During APP_SHUTDOWN, Zotero's DOM and file I/O services are being torn
    // down.  Any attempt to create, update, or close a native window (e.g.,
    // ProgressWindow via nsIWindowWatcher) while Gecko's window watcher is
    // already shutting down can cause a segmentation fault.  We pass an
    // explicit flag so each subsystem can skip window-touching cleanup while
    // still performing safe in-memory teardown.
    try {
      try {
        await this._pluginController?.shutdown?.({ appShutdown });
      } catch (error) {
        shutdownError = error;
      }
      try {
        this._syncService?.destroy?.({ appShutdown });
      } catch (error) {
        shutdownError ||= error;
      }
      try {
        this._contextMenu?.shutdown?.({ appShutdown });
      } catch (error) {
        shutdownError ||= error;
      }
      // Disabling preserves credentials for later re-enablement. Uninstalling
      // removes every plugin-owned login-manager entry before teardown.
      if (uninstall) {
        try {
          await this._credentialStore?.clearAll?.();
          this.log("Credentials cleared for uninstall");
        } catch (error) {
          shutdownError ||= error;
        }
      }
      // Note: removeFromAllWindows() is called by bootstrap.js shutdown() for
      // non-APP_SHUTDOWN reasons.  During APP_SHUTDOWN the DOM is already torn
      // down so we skip it here too — accessing window.document blocks.
      if (typeof Zotero !== "undefined" && !Zotero.isShuttingDown) {
        try { this.removeFromAllWindows(); } catch (e) { /* ignore */ }
      }
      if (typeof Zotero !== "undefined") {
        if (Zotero.zTrM) delete Zotero.zTrM;
        if (Zotero.zTrMDebug) delete Zotero.zTrMDebug;
      }
    } finally {
      this.initialized = false;
      this._pluginController = null;
      this._syncService = null;
      this._syncEngine = null;
      this._syncExecutor = null;
      this._credentialStore = null;
      this._rmAuth = null;
      this._rmClient = null;
    }
    if (shutdownError) throw shutdownError;
  },

  /**
   * Add selected items to the Zotero "reMarkable" collection.
   *
   * This operation is purely about collection membership — it does NOT perform
   * PDF discovery, sync-store mapping creation, or any synchronization work.
   * PDF enrollment happens during the next full synchronization cycle via
   * collection reconciliation.
   *
   * @param {Object[]} items - Selected Zotero items.
   * @returns {Promise<Object>} Collection membership result.
   */
  async _sendItemsToRm(items) {
    try {
      if (!items || items.length === 0) {
        throw new Error('No items selected');
      }

      // Normalize and deduplicate by item ID
      const normalized = new Map();
      for (const obj of items) {
        const topLevel = this._normalizeItemForCollection(obj);
        if (topLevel?.id && !normalized.has(topLevel.id)) {
          normalized.set(topLevel.id, topLevel);
        }
      }

      if (normalized.size === 0) {
        throw new Error('None of the selected items can be added to a collection');
      }

      // Library consistency check — all items must belong to the same library
      const libraryIDs = new Set(Array.from(normalized.values()).map(item => item.libraryID));
      if (libraryIDs.size > 1) {
        throw new Error('Selected items must belong to the same Zotero library');
      }

      const libraryID = normalized.values().next().value.libraryID;

      // Get or create the reMarkable collection for this library
      const collection = await this._collectionRegistry.getOrCreateCollection(libraryID);

      // Determine which items are not already in the collection
      const existingIDs = new Set(collection.getChildItems(true));
      const newItemIDs = Array.from(normalized.values())
        .map(item => item.id)
        .filter(id => !existingIDs.has(id));

      // Add new items to the collection
      if (newItemIDs.length > 0) {
        await Zotero.DB.executeTransaction(async () => {
          await collection.addItems(newItemIDs);
        });
      }

      const alreadyPresent = normalized.size - newItemIDs.length;
      const summary = newItemIDs.length > 0
        ? `Added ${newItemIDs.length} item(s) to the reMarkable collection`
        : 'Selected items are already in the reMarkable collection';

      this._logger.info(
        `${summary}${alreadyPresent > 0 && newItemIDs.length > 0 ? ` (${alreadyPresent} already present)` : ''}`
      );

      this._notificationManager?.showSuccess?.(summary + '. Run Sync Now to sync PDFs.');
      return {
        added: newItemIDs.length,
        alreadyPresent,
        collectionKey: collection.key,
      };
    } catch (error) {
      const message = error?.message || String(error);
      this._logger.error(`Unable to add items to reMarkable collection: ${message}`);
      this._notificationManager?.showError?.('Could not queue items: ' + message);
      throw error;
    }
  },

  /**
   * Normalize any selected Zotero object to a top-level item suitable for collection membership.
   *
   * Resolution rules:
   * - Regular item → itself
   * - Standalone note → itself
   * - Standalone attachment → itself (if no parent) or top-level parent
   * - Child note → top-level parent
   * - Child attachment → top-level parent
   * - Annotation → owning attachment's top-level parent
   * - Deleted, unavailable, or invalid object → null (skip)
   *
   * @param {Object} obj - A Zotero item or annotation.
   * @returns {Object|null} Normalized top-level item, or null if not addable.
   */
  _normalizeItemForCollection(obj) {
    if (!obj) return null;

    // Deleted or unavailable → skip
    if (obj.deleted) return null;
    try { Zotero.Items.get(obj.id); } catch (_e) { return null; }

    // Regular item → itself
    if (obj.isRegularItem?.()) return obj;

    // Note → itself
    if (obj.isNote?.()) return obj;

    // Attachment → itself (standalone) or parent
    if (obj.isAttachment?.()) {
      const parent = obj.parentItem;
      return parent && !parent.deleted ? this._normalizeItemForCollection(parent) : obj;
    }

    // Annotation → owning attachment's top-level parent
    if (obj.isAnnotation) {
      try {
        const attachment = Zotero.Annotations.getAttachment(obj);
        if (attachment) return this._normalizeItemForCollection(attachment);
      } catch (_e) { /* Annotations API may not exist in all environments */ }
      return null;
    }

    // Unknown type → skip
    return null;
  },

  /**
   * DEPRECATED: Find or create the Zotero collection used as the reMarkable sync queue.
   * Now delegated to _collectionRegistry.getOrCreateCollection().
   * Kept for backward compatibility with legacy callers.
   * @param {number} libraryID - Zotero library ID.
   * @returns {Promise<Object>} Zotero collection.
   */
  async _getOrCreateQueueCollection(libraryID) {
    return this._collectionRegistry.getOrCreateCollection(libraryID);
  },

  async _getReadinessReport() {
    const credentialSummary = await this._credentialStore?.getSummary?.()
      .catch(() => null);
    return Object.freeze({
      pluginId: this.id,
      version: this.version,
      initialized: Boolean(this._pluginController?.isInitialized?.()),
      runtimeFactories: Object.keys(this._window?.zTrMModules || {}).length,
      syncStore: {
        initialized: Boolean(this._syncStore?.isInitialized?.()),
        schemaVersion: this._syncStore?.getSchemaVersion?.() || null,
        mappedDocuments: Object.keys(this._syncStore?.getAllDocuments?.() || {}).length,
      },
      conflicts: {
        pending: this._conflictStore?.getPendingCount?.() ??
          this._syncStore?.getPendingConflictCount?.() ??
          null,
      },
      recovery: this._transactionLog?.getRecoverySummary?.() || null,
      credentials: credentialSummary || null,
      generatedAt: new Date().toISOString(),
    });
  },

  /**
   * Register the preferences pane using Zotero PreferencePanes API.
   */
  async _registerPrefsPane() {
    const paneSrc = "chrome/content/ztrm-prefs.xhtml";

    this.log(`Registering preferences pane with src: ${paneSrc}`);

    try {
      this._prefsPaneId = await Zotero.PreferencePanes.register({
        id: "ztrm",
        pluginID: this.id,
        label: "zTrM",
        src: paneSrc,
        scripts: ["src/ui/prefs-panel.js"],
        stylesheets: ["chrome/content/prefs.css"],
      });
      this.log(`Preferences pane registered successfully (${this._prefsPaneId})`);
    } catch (e) {
      this.log(`ERROR: Failed to register preferences pane: ${e.message}\n${e.stack}`);
      throw e;
    }
  },
};
