/**
 * src/core/json-store.js — Schema-versioned JSON file persistence layer.
 *
 * Provides atomic read/write with backup, schema validation, corruption detection,
 * and migration support.
 */

// Cc, Ci, and Services are provided as globals by Zotero's bootstrap context.

/**
 * Default schema version for stores that don't specify one.
 */
const DEFAULT_SCHEMA_VERSION = 1;

/**
 * Create a new JSON store instance.
 * @param {string} filePath - Path to the JSON file.
 * @param {Object} [options] - Store options.
 * @param {number} [options.schemaVersion=1] - Schema version for this store.
 * @param {Function} [options.validateSchema] - Schema validation function(data, version).
 * @param {Object.<string, Function>} [options.migrations] - Migration functions keyed by version.
 * @param {number} [options.maxBackups=3] - Maximum backup files to keep.
 * @param {string} [options.backupSuffix=".bak"] - Backup file suffix.
 * @param {Object} [options.ioUtils] - IOUtils-compatible adapter (primarily for tests).
 * @param {Object} [options.initialData] - Seed data that bypasses the initial disk read.
 * @returns {Object} JSON store instance.
 */
function createJsonStore(filePath, options = {}) {
  const schemaVersion = options.schemaVersion ?? DEFAULT_SCHEMA_VERSION;
  const validateSchema = options.validateSchema || null;
  const migrations = options.migrations || {};
  const maxBackups = options.maxBackups || 3;
  const backupSuffix = options.backupSuffix || ".bak";
  const ioUtils = options.ioUtils ||
    (typeof IOUtils !== "undefined" ? IOUtils : null);
  const hasInitialData = Object.prototype.hasOwnProperty.call(
    options,
    "initialData"
  );

  let _initialized = false;
  let _data = null;
  let _dirty = false;
  let _corruptionDetected = false;
  let _currentSchemaVersion = schemaVersion;

  // Per-store write serialization queue (same pattern as transaction-log.js).
  // All save()/forceSave() calls are chained through _pendingWrite so that
  // concurrent requests from different callers (e.g. sync-store, transaction-log,
  // item notifier handlers) never race on the same temp file.
  let _pendingWrite = Promise.resolve();
  let _writeError = null;

  /**
   * Initialize the store (read from disk, validate schema, migrate if needed).
   * @returns {Promise<Object>} The loaded data.
   */
  async function init() {
    _data = hasInitialData
      ? { ...(options.initialData || {}) }
      : await read(filePath);

    // Handle missing or empty file
    if (_data === null || _data === undefined) {
      _data = {};
      _dirty = true; // Mark dirty so save() writes initial state
    } else if (hasInitialData) {
      _dirty = true;
    }

    // Extract schema version from stored data (if using envelope format)
    if (_data._schemaVersion !== undefined) {
      _currentSchemaVersion = _data._schemaVersion;
    }
    if (
      !Number.isInteger(_currentSchemaVersion) ||
      _currentSchemaVersion < 0 ||
      _currentSchemaVersion > schemaVersion
    ) {
      throw new Error(
        `Unsupported stored schema version ${_currentSchemaVersion}; maximum supported is ${schemaVersion}`
      );
    }

    // Validate schema if validator provided
    if (validateSchema && !_corruptionDetected) {
      const validation = validateSchema(_data, _currentSchemaVersion);
      if (!validation.valid) {
        _corruptionDetected = true;
        // Attempt migration if available
        if (Object.keys(migrations).length > 0) {
          try {
            _data = await migrate(_data, _currentSchemaVersion);
            _corruptionDetected = false;
          } catch (migrateError) {
            Zotero?.debug?.(`[zTrM] JSON store migration failed for ${filePath}: ${migrateError.message}`);
            // Keep corruption flag set — caller must handle
          }
        }
      }
    }

    _initialized = true;
    return _data;
  }

  /**
   * Migrate data through schema versions.
   * @param {Object} data - Data to migrate.
   * @param {number} fromVersion - Current schema version.
   * @returns {Promise<Object>} Migrated data.
   */
  async function migrate(data, fromVersion) {
    let current = { ...data, _schemaVersion: fromVersion };

    for (let v = fromVersion + 1; v <= schemaVersion; v++) {
      const migrateFn = migrations[v];
      if (!migrateFn) {
        throw new Error(`Missing migration for schema version ${v}`);
      }
      current = await migrateFn(current);
      current._schemaVersion = v;
    }

    return current;
  }

  /**
   * Read JSON from disk.
   * @param {string} path - File path to read.
   * @returns {Promise<Object|null>} Parsed JSON data or null on error.
   */
   async function read(path) {
     if (!ioUtils) {
       throw new Error("IOUtils is unavailable");
     }

     try {
       if (!(await ioUtils.exists(path))) {
         return null;
       }

       const text = await ioUtils.readUTF8(path);

       // Handle empty file
       if (!text.trim()) {
         return null;
       }

       const parsed = JSON.parse(text);
       return parsed;
     } catch (e) {
       // Invalid JSON — start empty but retain the corruption signal.
       if (e.name === "SyntaxError") {
         _corruptionDetected = true;
         return null;
       }
       throw e;
     }
   }

  /**
   * Write JSON to disk atomically (write to temp, then rename).
   * Includes schema version envelope when schemaVersion > 1.
   * @param {string} path - File path to write.
   * @param {Object} data - Data to serialize.
   * @returns {Promise<void>}
   */
   async function write(path, data) {
     // Wrap data in schema envelope if needed
     let outputData;
     if (schemaVersion > 1) {
       outputData = {
         ...data,
         _schemaVersion: schemaVersion,
       };
     } else {
       outputData = data;
     }

     const json = JSON.stringify(outputData, null, 2);
     const tempPath = `${path}.tmp`;

     if (!ioUtils) {
       throw new Error("IOUtils is unavailable");
     }

     const writeOptions = {
       tmpPath: tempPath,
       flush: true,
     };

     if (maxBackups > 0 && await ioUtils.exists(path)) {
       try {
         await _rotateBackups(path);
         writeOptions.backupFile = `${path}${backupSuffix}.1`;
       } catch (e) {
         // Backup failure should not prevent the current state from being saved.
         Zotero?.debug?.(`[zTrM] Warning: backup rotation failed for ${path}: ${e.message}`);
       }
     }

     await ioUtils.writeUTF8(path, json, writeOptions);
     _dirty = false;
   }

  /**
   * Rotate numbered backup files before IOUtils creates the new `.1` backup.
   * @param {string} path - Primary JSON file path.
   * @returns {Promise<void>}
   */
   async function _rotateBackups(path) {
     const oldest = `${path}${backupSuffix}.${maxBackups}`;
     await ioUtils.remove(oldest, { ignoreAbsent: true });

     for (let i = maxBackups - 1; i >= 1; i--) {
       const oldPath = `${path}${backupSuffix}.${i}`;
       if (await ioUtils.exists(oldPath)) {
         await ioUtils.rename(
           oldPath,
           `${path}${backupSuffix}.${i + 1}`
         );
       }
     }
   }

   /**
    * Serialize all writes through the per-store queue.
    * If two callers invoke save() concurrently (e.g. item-modify notification lands
    * while a sync operation is also saving), this guarantees they execute sequentially
    * rather than racing on the same .tmp file.
    */
   function _scheduleWrite() {
     _pendingWrite = _pendingWrite
       .then(() => {
         if (_writeError) {
           const error = _writeError;
           _writeError = null;
           throw error;
         }
       })
       .then(async () => {
         // Only write if still dirty (intermediate saves may have been coalesced).
         if (!_dirty) return;
         await write(filePath, _data);
       })
       .catch(error => {
         _writeError = error;
       });
   }

   /**
    * Flush pending writes and return a promise that resolves when the last queued
    * write has completed.  Useful for tests and shutdown paths.
    * @returns {Promise<void>}
    */
   async function flush() {
     await _pendingWrite;
     if (_writeError) {
       const error = _writeError;
       _writeError = null;
       throw error;
     }
   }

   /**
    * Save dirty data to disk.  Writes are serialized through _scheduleWrite so that
    * concurrent callers never race on the same temp file.  Returns a promise that
    * resolves once the queued write has been flushed (useful for tests and shutdown).
    * @returns {Promise<void>}
    */
   async function save() {
     if (!_initialized) throw new Error("Store not initialized. Call init() first.");
     if (!_dirty) return;
     _scheduleWrite();
     // Return the current chain slot so await store.save() waits for completion.
     return _pendingWrite;
   }

   /**
    * Get a value by key path.
   * @param {string} keyPath - Dot-separated key path (e.g., "syncState.lastSyncAt").
   * @param {*} [defaultValue] - Default value if key not found.
   * @returns {*}
   */
  function get(keyPath, defaultValue) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    if (keyPath == null || keyPath === "") return _data;
    const keys = keyPath.split(".");
    let current = _data;
    for (const key of keys) {
      if (current == null || typeof current !== "object") return defaultValue;
      current = current[key];
    }
    return current === undefined ? defaultValue : current;
  }

  /**
   * Set a value by key path.
   * @param {string} keyPath - Dot-separated key path.
   * @param {*} value - Value to set.
   */
  function set(keyPath, value) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    if (arguments.length === 1) {
      _data = keyPath;
      _dirty = true;
      return;
    }
    const keys = keyPath.split(".");
    let current = _data;
    for (let i = 0; i < keys.length - 1; i++) {
      if (current[keys[i]] == null) {
        current[keys[i]] = {};
      }
      current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
    _dirty = true;
  }

  /**
   * Check if corruption was detected during initialization.
   * @returns {boolean}
   */
  function isCorrupt() {
    return _corruptionDetected;
  }

  /**
   * Get the current schema version.
   * @returns {number}
   */
  function getSchemaVersion() {
    return _currentSchemaVersion;
  }

   /**
    * Force a save regardless of dirty state.  Writes are serialized through the
    * per-store queue (same as save()).
    * @returns {Promise<void>}
    */
   async function forceSave() {
     if (!_initialized) throw new Error("Store not initialized. Call init() first.");
     _dirty = true; // Ensure write proceeds even if data didn't change.
     _scheduleWrite();
   }

   return { init, get, set, save, forceSave, flush, isCorrupt, getSchemaVersion };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createJsonStore;
}
