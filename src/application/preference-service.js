/**
 * src/application/preference-service.js — Preference management for zTrM.
 *
 * Provides a unified interface to Zotero preferences with validation and defaults.
 * Uses XPCOM nsIPrefBranch directly (Zotero 7+ compatible — Zotero.Prefs removed).
 */

// XPCOM-based preference helpers (Zotero 7+ compatible)
const _PREF_PREFIX = "extensions.ztrm.";

function _prefsGet(key, fallback) {
  try {
    const branch = Components.classes["@mozilla.org/preferences-service;1"]
      .getService(Components.interfaces.nsIPrefService)
      .getBranch(_PREF_PREFIX);
    const prefTypes = Components.interfaces.nsIPrefBranch;
    const relativeKey = _relativePreferenceKey(key);
    if (branch.prefHasUserValue(relativeKey)) {
      const type = branch.getPrefType(relativeKey);
      if (type === prefTypes.PREF_STRING) {
        const value = branch.getCharPref(relativeKey);
        if (!value.startsWith("json:")) return value;
        try { return JSON.parse(value.slice(5)); } catch (_) { return fallback; }
      }
      if (type === prefTypes.PREF_INT) return branch.getIntPref(relativeKey);
      if (type === prefTypes.PREF_BOOL) return branch.getBoolPref(relativeKey);
    }
    return fallback;
  } catch (_error) {
    return fallback;
  }
}

function _prefsSet(key, value) {
  const branch = Components.classes["@mozilla.org/preferences-service;1"]
    .getService(Components.interfaces.nsIPrefService)
    .getBranch(_PREF_PREFIX);
  const relativeKey = _relativePreferenceKey(key);
  if (typeof value === "boolean") branch.setBoolPref(relativeKey, value);
  else if (typeof value === "number") branch.setIntPref(relativeKey, value);
  else if (typeof value === "string") branch.setCharPref(relativeKey, value);
  else if (value == null) {
    if (branch.prefHasUserValue(relativeKey)) branch.clearUserPref(relativeKey);
  } else branch.setCharPref(relativeKey, `json:${JSON.stringify(value)}`);
}

function _prefsClear(key) {
  const branch = Components.classes["@mozilla.org/preferences-service;1"]
    .getService(Components.interfaces.nsIPrefService)
    .getBranch(_PREF_PREFIX);
  const relativeKey = _relativePreferenceKey(key);
  if (branch.prefHasUserValue(relativeKey)) branch.clearUserPref(relativeKey);
}

function _relativePreferenceKey(key) {
  const value = String(key || "");
  return value.startsWith(_PREF_PREFIX) ? value.slice(_PREF_PREFIX.length) : value;
}

/**
 * Preference keys used by zTrM.
 */
const PREFERENCE_KEYS = Object.freeze({
  // Authentication
  DEVICE_ID: "deviceId",
  ACCOUNT_ID: "accountId",
  REGISTERED_AT: "registeredAt",

  // Sync settings
  AUTO_SYNC: "autoSync",
  SYNC_INTERVAL: "syncInterval",
  DEFAULT_RESOLUTION_POLICY: "defaultResolutionPolicy",

  // Collection/Folder mapping
  SYNC_COLLECTIONS: "syncCollections",
  ROOT_FOLDER_ID: "rootFolderId",

  // Annotation settings
  IMPORT_ANNOTATIONS: "importAnnotations",
  EXPORT_ANNOTATIONS: "exportAnnotations",

  // Logging
  LOG_LEVEL: "logLevel",

  // Advanced
  ENABLE_DEBUG_LOGGING: "enableDebugLogging",
  FORCE_SYNC_ON_STARTUP: "forceSyncOnStartup",
});

/**
 * Default preference values.
 */
const PREFERENCE_DEFAULTS = Object.freeze({
  [PREFERENCE_KEYS.AUTO_SYNC]: false,
  [PREFERENCE_KEYS.SYNC_INTERVAL]: 300, // 5 minutes in seconds
  [PREFERENCE_KEYS.DEFAULT_RESOLUTION_POLICY]: "merge_annotations",
  [PREFERENCE_KEYS.SYNC_COLLECTIONS]: [],
  [PREFERENCE_KEYS.ROOT_FOLDER_ID]: null,
  [PREFERENCE_KEYS.IMPORT_ANNOTATIONS]: true,
  [PREFERENCE_KEYS.EXPORT_ANNOTATIONS]: true,
  [PREFERENCE_KEYS.LOG_LEVEL]: "info",
  [PREFERENCE_KEYS.ENABLE_DEBUG_LOGGING]: false,
  [PREFERENCE_KEYS.FORCE_SYNC_ON_STARTUP]: false,
});

/**
 * Create a preference service instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Preference service instance.
 */
function createPreferenceService(logger) {
  let _initialized = false;

  /**
   * Initialize the preference service.
   */
  function init() {
    if (_initialized) return;

    try {
      // The preferences pane used the shorter `conflictPolicy` key before
      // conflict resolution was centralized in this service. Migrate that
      // value once so the UI and sync engine read the same preference.
      const legacyPolicy = _prefsGet("conflictPolicy");
      const currentPolicy = _prefsGet(PREFERENCE_KEYS.DEFAULT_RESOLUTION_POLICY);
      if ((currentPolicy === undefined || currentPolicy === "" || currentPolicy === null) &&
          ["merge_annotations", "keep_local", "keep_remote", "ask"].includes(legacyPolicy)) {
        _prefsSet(PREFERENCE_KEYS.DEFAULT_RESOLUTION_POLICY, legacyPolicy);
      }

      // Set all defaults in Zotero preferences (using XPCOM nsIPrefBranch)
      for (const [key, defaultValue] of Object.entries(PREFERENCE_DEFAULTS)) {
        const current = _prefsGet(key);
        if (current === undefined || current === "" || current === null) {
          _prefsSet(key, defaultValue);
        }
      }

      _initialized = true;
      logger.info("Preference service initialized");
    } catch (e) {
      logger.error(`Failed to initialize preference service: ${e.message}`);
      throw e;
    }
  }

  /**
   * Get a preference value.
   * @param {string} key - Preference key.
   * @param {*} [fallback] - Fallback value if not set.
   * @returns {*} Preference value.
   */
  function get(key, fallback = undefined) {
    try {
      const value = _prefsGet(key);
      return value === undefined || value === "" || value === null ? fallback : value;
    } catch (e) {
      logger.error(`Failed to get preference ${key}: ${e.message}`);
      return fallback !== undefined ? fallback : PREFERENCE_DEFAULTS[key];
    }
  }

  /**
   * Set a preference value.
   * @param {string} key - Preference key.
   * @param {*} value - Value to set.
   */
  function set(key, value) {
    try {
      _prefsSet(key, value);
      logger.debug(`Preference set: ${key} = ${typeof value === "string" ? value : JSON.stringify(value)}`);
    } catch (e) {
      logger.error(`Failed to set preference ${key}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Clear a preference to its default value.
   * @param {string} key - Preference key.
   */
  function clear(key) {
    try {
      const defaultValue = PREFERENCE_DEFAULTS[key];
      if (defaultValue !== undefined) {
        _prefsSet(key, defaultValue);
      } else {
        _prefsClear(key);
      }
      logger.debug(`Preference cleared: ${key}`);
    } catch (e) {
      logger.error(`Failed to clear preference ${key}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Get all preferences as an object.
   * @returns {Object} Preferences object.
   */
  function getAll() {
    const prefs = {};

    for (const key of Object.keys(PREFERENCE_DEFAULTS)) {
      prefs[key] = get(key);
    }

    return prefs;
  }

  /**
   * Set multiple preferences at once.
   * @param {Object} prefs - Preferences object to apply.
   */
  function setAll(prefs) {
    for (const [key, value] of Object.entries(prefs)) {
      const resolvedKey = PREFERENCE_KEYS[key] || key;
      if (Object.values(PREFERENCE_KEYS).includes(resolvedKey)) set(resolvedKey, value);
    }
  }

  /**
   * Get the current log level.
   * @returns {string} Log level string.
   */
  function getLogLevel() {
    return get(PREFERENCE_KEYS.LOG_LEVEL, "info");
  }

  /**
   * Check if debug logging is enabled.
   * @returns {boolean}
   */
  function isDebugEnabled() {
    return get(PREFERENCE_KEYS.ENABLE_DEBUG_LOGGING, false);
  }

  /**
   * Check if auto-sync is enabled.
   * @returns {boolean}
   */
  function isAutoSyncEnabled() {
    return get(PREFERENCE_KEYS.AUTO_SYNC, false);
  }

  /**
   * Get the sync interval in seconds.
   * @returns {number} Sync interval.
   */
  function getSyncInterval() {
    const interval = get(PREFERENCE_KEYS.SYNC_INTERVAL, 300);
    return Math.max(60, Math.min(interval, 3600)); // Clamp between 1 min and 1 hour
  }

  /**
   * Get the default conflict resolution policy.
   * @returns {string} Policy string.
   */
  function getDefaultResolutionPolicy() {
    const policy = get(PREFERENCE_KEYS.DEFAULT_RESOLUTION_POLICY, "merge_annotations");
    if (["merge_annotations", "keep_local", "keep_remote", "ask"].includes(policy)) {
      return policy;
    }
    return "merge_annotations";
  }

  /**
   * Get the list of collections to sync.
   * @returns {string[]} Collection keys.
   */
  function getSyncCollections() {
    const collections = get(PREFERENCE_KEYS.SYNC_COLLECTIONS, []);
    return Array.isArray(collections) ? collections : [];
  }

  /**
   * Set the list of collections to sync.
   * @param {string[]} collectionKeys - Collection keys.
   */
  function setSyncCollections(collectionKeys) {
    set(PREFERENCE_KEYS.SYNC_COLLECTIONS, Array.isArray(collectionKeys) ? collectionKeys : []);
  }

  /**
   * Get the root folder ID for reMarkable uploads.
   * @returns {string|null} Folder ID or null.
   */
  function getRootFolderId() {
    return get(PREFERENCE_KEYS.ROOT_FOLDER_ID, null);
  }

  /**
   * Set the root folder ID for reMarkable uploads.
   * @param {string|null} folderId - Folder ID or null.
   */
  function setRootFolderId(folderId) {
    set(PREFERENCE_KEYS.ROOT_FOLDER_ID, folderId);
  }

  /**
   * Check if annotations should be imported from reMarkable.
   * @returns {boolean}
   */
  function shouldImportAnnotations() {
    return get(PREFERENCE_KEYS.IMPORT_ANNOTATIONS, true);
  }

  /**
   * Check if annotations should be exported to reMarkable.
   * @returns {boolean}
   */
  function shouldExportAnnotations() {
    return get(PREFERENCE_KEYS.EXPORT_ANNOTATIONS, true);
  }

  /**
   * Check if force sync on startup is enabled.
   * @returns {boolean}
   */
  function shouldForceSyncOnStartup() {
    return get(PREFERENCE_KEYS.FORCE_SYNC_ON_STARTUP, false);
  }

  /**
   * Get the authentication status from preferences.
   * @returns {Object} Auth status object.
   */
  function getAuthStatus() {
    return {
      deviceId: get(PREFERENCE_KEYS.DEVICE_ID, null),
      accountId: get(PREFERENCE_KEYS.ACCOUNT_ID, null),
      registeredAt: get(PREFERENCE_KEYS.REGISTERED_AT, null),
    };
  }

  /**
   * Reset all preferences to defaults.
   */
  function resetAll() {
    for (const key of Object.keys(PREFERENCE_DEFAULTS)) {
      clear(key);
    }
    logger.info("All preferences reset to defaults");
  }

  return {
    init,
    get,
    set,
    clear,
    getAll,
    setAll,
    getLogLevel,
    isDebugEnabled,
    isAutoSyncEnabled,
    getSyncInterval,
    getDefaultResolutionPolicy,
    getSyncCollections,
    setSyncCollections,
    getRootFolderId,
    setRootFolderId,
    shouldImportAnnotations,
    shouldExportAnnotations,
    shouldForceSyncOnStartup,
    getAuthStatus,
    resetAll,
  };
}

// Export preference keys and defaults for use by other modules
createPreferenceService.PREFERENCE_KEYS = PREFERENCE_KEYS;
createPreferenceService.PREFERENCE_DEFAULTS = PREFERENCE_DEFAULTS;

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createPreferenceService;
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createPreferenceService = createPreferenceService;
}
