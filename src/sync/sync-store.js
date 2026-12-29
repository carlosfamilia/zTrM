/**
 * src/sync/sync-store.js — Durable sync state persistence for zTrM.
 *
 * Stores document mappings, annotation import tracking, collection/folder
 * mappings, and sync metadata with full fingerprint support.
 */

/**
 * Default schema version for the sync store.
 */
const SCHEMA_VERSION = 2;

// IOUtils and PathUtils are provided by Zotero's privileged runtime.

/**
 * Create a sync store instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Sync store instance.
 */
function createSyncStore(logger) {
  let _data = null;
  let _initialized = false;
  let _dirty = false;
  let _dataDir = null;

  /**
   * Initialize the store (read from disk).
   * @param {string} dataDir - Plugin data directory path.
   * @returns {Promise<Object>} The loaded data.
   */
  async function init(dataDir) {
    _dataDir = dataDir;
    try {
      _data = await readStore(dataDir);
    } catch (e) {
      // Only create a fresh store if the file doesn't exist.
      // Corrupted/invalid state should be preserved for debugging.
      if (e.message.includes("does not exist") || e.message.includes("not found")) {
        logger.debug(`Sync store file missing, creating fresh: ${dataDir}`);
        _data = _createDefaultData();
      } else {
        // Re-throw: corrupted state must not be silently discarded
        logger.error(`Failed to read sync store from ${dataDir}: ${e.message}`);
        throw e;
      }
    }

    if (!_data) {
      _data = _createDefaultData();
    }

    const loadedVersion = Number(_data._schemaVersion ?? 0);
    if (!Number.isInteger(loadedVersion) || loadedVersion < 0) {
      throw new Error(`Invalid sync-store schema version: ${_data._schemaVersion}`);
    }
    if (loadedVersion > SCHEMA_VERSION) {
      throw new Error(
        `Sync store schema ${loadedVersion} is newer than supported schema ${SCHEMA_VERSION}`
      );
    }

    // Ensure schema version field exists
    if (_data._schemaVersion === undefined) {
      _data._schemaVersion = SCHEMA_VERSION;
      _dirty = true;
    }

    // Ensure all top-level sections exist
    if (!_data.documents) { _data.documents = {}; _dirty = true; }
    if (!_data.annotationImportState) { _data.annotationImportState = {}; _dirty = true; }
    if (!_data.annotationsByDocument) { _data.annotationsByDocument = {}; _dirty = true; }
    if (!_data.annotationTombstones) { _data.annotationTombstones = []; _dirty = true; }
    if (!_data.collectionFolderMappings) { _data.collectionFolderMappings = {}; _dirty = true; }
    if (!_data.conflicts) { _data.conflicts = {}; _dirty = true; }
    if (!_data.transactionLog) {
      _data.transactionLog = { transactions: {} };
      _dirty = true;
    }

    _initialized = true;
    return _data;
  }

  /**
   * Create default data structure.
   * @returns {Object} Default data object.
   */
  function _createDefaultData() {
    return {
      _schemaVersion: SCHEMA_VERSION,
      documents: {},
      annotationImportState: {},
      annotationsByDocument: {},
      annotationTombstones: [],
      collectionFolderMappings: {},
      conflicts: {},
      transactionLog: { transactions: {} },
    };
  }

  /**
   * Read the sync state from disk using XPCOM file I/O.
   * @param {string} dataDir - Plugin data directory path.
   * @returns {Promise<Object|null>} Parsed JSON data or null on error.
   */
  async function readStore(dataDir) {
    const path = PathUtils.join(dataDir, "sync-state.json");

    if (!(await IOUtils.exists(path))) {
      const msg = `Sync state file does not exist: ${path}`;
      logger.debug(`[sync-store] ${msg}`);
      throw new Error(msg);
    }

    const content = await IOUtils.readUTF8(path);

    if (!content.trim()) {
      throw new Error("Sync state file is empty");
    }

    try {
      const result = JSON.parse(content);
      logger.debug(`[sync-store] readStore: parsed ${Object.keys(result).length} top-level keys`);
      return result;
    } catch (error) {
      throw new Error(`Sync state contains invalid JSON: ${error.message}`);
    }
  }

  /**
   * Write the sync state to disk atomically using IOUtils.
   * @returns {Promise<void>}
   */
  async function save() {
    if (!_initialized || !_dirty || !_dataDir) {
      return;
    }

    const path = PathUtils.join(_dataDir, "sync-state.json");

    _data._schemaVersion = SCHEMA_VERSION;

    try {
      await IOUtils.writeUTF8(
        path,
        JSON.stringify(_data, null, 2),
        {
          tmpPath: `${path}.tmp`,
          backupFile: `${path}.bak`,
          flush: true,
        }
      );

      _dirty = false;
    } catch (error) {
      logger.error(`Failed to save sync store: ${error.message}`);
      throw error;
    }
  }

  /**
   * Get the entire data object.
   * @returns {Object}
   */
  function getData() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    return _data;
  }

  /**
   * Replace the entire data object and mark as dirty.
   * @param {Object} data - New data.
   */
  function replaceData(data) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    _data = data;
    _dirty = true;
  }

  /**
   * Get a value by key path.
   * @param {string} keyPath - Dot-separated key path (e.g., "documents.doc1.zoteroHash").
   * @param {*} [defaultValue] - Default value if key not found.
   * @returns {*}
   */
  function get(keyPath, defaultValue) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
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

    // Initialize data if null
    if (!_data) {
      _data = {};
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
   * Get or create a document record.
   * @param {string} zoteroKey - Zotero item key.
   * @returns {Object} Document record with full schema.
   */
  function getOrCreateDocument(zoteroKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const docs = _data.documents || {};
    if (!docs[zoteroKey]) {
      docs[zoteroKey] = {
        zoteroItemKey: zoteroKey,
        rmDocumentId: null,
        zoteroHash: null,            // PDF SHA-256 hash (local)
        rmPdfHash: null,             // PDF SHA-256 hash (remote)
        metadataFingerprint: null,   // Metadata fingerprint for change detection
        annotationFingerprint: null, // Annotation fingerprint for change detection
        rmUpdatedTime: null,
        lastSyncAt: null,
        syncState: "inactive",       // inactive | pushing | pulling
        localRevision: 0,            // Monotonic revision counter (local)
        remoteRevision: 0,           // Monotonic revision counter (remote)
      };
      _data.documents = docs;
      _dirty = true;
    }
    return docs[zoteroKey];
  }

  /**
   * Save a document mapping.
   * @param {string} zoteroKey - Zotero item key.
   * @param {Object} mapping - Mapping data (rmDocumentId, hashes, fingerprints, etc.).
   */
  function saveDocumentMapping(zoteroKey, mapping) {
    const doc = getOrCreateDocument(zoteroKey);
    Object.assign(doc, mapping);

    // Increment local revision on any mapping change
    doc.localRevision = (doc.localRevision || 0) + 1;

    _dirty = true;
  }

  /**
   * Update the committed PDF hash for a document.
   * @param {string} zoteroKey - Zotero item key.
   * @param {string} hash - SHA-256 hex digest of the committed PDF.
   */
  function setCommittedZoteroHash(zoteroKey, hash) {
    const doc = getOrCreateDocument(zoteroKey);
    doc.zoteroHash = hash;
    _dirty = true;
  }

  /**
   * Update the committed remote PDF hash for a document.
   * @param {string} zoteroKey - Zotero item key.
   * @param {string} hash - SHA-256 hex digest of the remote PDF.
   */
  function setCommittedRmPdfHash(zoteroKey, hash) {
    const doc = getOrCreateDocument(zoteroKey);
    doc.rmPdfHash = hash;
    _dirty = true;
  }

  /**
   * Update the committed metadata fingerprint for a document.
   * @param {string} zoteroKey - Zotero item key.
   * @param {string} fingerprint - Normalized metadata fingerprint.
   */
  function setCommittedMetadataFingerprint(zoteroKey, fingerprint) {
    const doc = getOrCreateDocument(zoteroKey);
    doc.metadataFingerprint = fingerprint;
    _dirty = true;
  }

  /**
   * Update the committed annotation fingerprint for a document.
   * @param {string} zoteroKey - Zotero item key.
   * @param {string} fingerprint - Normalized annotation fingerprint.
   */
  function setCommittedAnnotationFingerprint(zoteroKey, fingerprint) {
    const doc = getOrCreateDocument(zoteroKey);
    doc.annotationFingerprint = fingerprint;
    _dirty = true;
  }

  /**
   * Mark a sync operation as successful.
   * @param {string} zoteroKey - Zotero item key.
   * @param {Object} syncMetadata - Sync metadata (remoteRevision, lastSyncAt, etc.).
   */
  function markSyncSuccessful(zoteroKey, syncMetadata = {}) {
    const doc = getOrCreateDocument(zoteroKey);
    doc.lastSyncAt = syncMetadata.timestamp || new Date().toISOString();
    doc.syncState = "inactive";

    if (syncMetadata.remoteRevision !== undefined) {
      doc.remoteRevision = syncMetadata.remoteRevision;
    }
    if (syncMetadata.rmUpdatedTime) {
      doc.rmUpdatedTime = syncMetadata.rmUpdatedTime;
    }

    // Update committed hashes to reflect the new base state
    if (syncMetadata.zoteroHash) {
      doc.zoteroHash = syncMetadata.zoteroHash;
    }
    if (syncMetadata.rmPdfHash) {
      doc.rmPdfHash = syncMetadata.rmPdfHash;
    }

    _dirty = true;
  }

  /**
   * Get annotation import state for an attachment.
   * @param {string} attachmentKey - Zotero attachment key.
   * @returns {Object} Import state with importedItemKeys array.
   */
  function getAnnotationImportState(attachmentKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const states = _data.annotationImportState || {};
    if (!states[attachmentKey]) {
      states[attachmentKey] = { importedItemKeys: [] };
      _data.annotationImportState = states;
      _dirty = true;
    }
    return states[attachmentKey];
  }

  /**
   * Mark an annotation as imported.
   * @param {string} attachmentKey - Zotero attachment key.
   * @param {string} annotationKey - Zotero annotation key to mark as imported.
   */
  function markAnnotationImported(attachmentKey, annotationKey) {
    const state = getAnnotationImportState(attachmentKey);

    if (!state.importedItemKeys.includes(annotationKey)) {
      state.importedItemKeys.push(annotationKey);
      _dirty = true;
    }
  }

  /**
   * Check if an annotation has been imported.
   * @param {string} attachmentKey - Zotero attachment key.
   * @param {string} annotationKey - Zotero annotation key to check.
   * @returns {boolean}
   */
  function isAnnotationImported(attachmentKey, annotationKey) {
    const state = getAnnotationImportState(attachmentKey);
    return state.importedItemKeys.includes(annotationKey);
  }

  function _annotationDocumentKey(documentOrKey) {
    if (typeof documentOrKey === "string" && documentOrKey) return documentOrKey;
    if (!documentOrKey) throw new Error("Annotation document identity is required");
    const key = documentOrKey.documentKey ||
      documentOrKey.zoteroItemKey ||
      documentOrKey.zoteroAttachmentKey ||
      documentOrKey.rmDocumentId;
    if (!key) throw new Error("Annotation document identity is incomplete");
    return key;
  }

  function getAnnotationRecords(documentOrKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const key = _annotationDocumentKey(documentOrKey);
    return (_data.annotationsByDocument?.[key] || []).map(record => ({ ...record }));
  }

  function setAnnotationRecords(documentOrKey, records) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const key = _annotationDocumentKey(documentOrKey);
    _data.annotationsByDocument[key] = Array.isArray(records)
      ? records.map(record => ({ ...record }))
      : [];
    _dirty = true;
  }

  function getAnnotationTombstones(documentOrKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const key = _annotationDocumentKey(documentOrKey);
    return (_data.annotationTombstones || [])
      .filter(tombstone => tombstone.documentKey === key)
      .map(tombstone => ({ ...tombstone }));
  }

  function upsertAnnotationTombstone(documentOrKey, tombstone) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const documentKey = _annotationDocumentKey(documentOrKey);
    const entry = { ...tombstone, documentKey };
    const index = _data.annotationTombstones.findIndex(candidate =>
      candidate.documentKey === documentKey &&
      candidate.logicalAnnotationId === entry.logicalAnnotationId
    );
    if (index >= 0) _data.annotationTombstones[index] = entry;
    else _data.annotationTombstones.push(entry);
    _dirty = true;
    return { ...entry };
  }

  function removeAnnotationTombstone(documentOrKey, logicalAnnotationId) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const documentKey = _annotationDocumentKey(documentOrKey);
    const before = _data.annotationTombstones.length;
    _data.annotationTombstones = _data.annotationTombstones.filter(candidate =>
      candidate.documentKey !== documentKey ||
      candidate.logicalAnnotationId !== logicalAnnotationId
    );
    if (_data.annotationTombstones.length !== before) _dirty = true;
  }

  /**
   * Get all document mappings.
   * @returns {Object} Document mappings object.
   */
  function getAllDocuments() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    return _data.documents || {};
  }

  /**
   * Remove a document mapping.
   * @param {string} zoteroKey - Zotero item key to remove.
   */
  function removeDocument(zoteroKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const docs = _data.documents || {};
    delete docs[zoteroKey];
    delete _data.annotationsByDocument?.[zoteroKey];
    _data.annotationTombstones = (_data.annotationTombstones || [])
      .filter(tombstone => tombstone.documentKey !== zoteroKey);
    _data.documents = docs;
    _dirty = true;
  }

  // ===== Collection/Folder Mapping Methods =====

  /**
   * Map a Zotero collection key to a reMarkable folder ID.
   * @param {string} collectionKey - Zotero collection key.
   * @param {string} rmFolderId - reMarkable folder ID.
   */
  function setCollectionFolderMapping(collectionKey, rmFolderId) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const mappings = _data.collectionFolderMappings || {};
    mappings[collectionKey] = {
      collectionKey,
      rmFolderId,
      mappedAt: new Date().toISOString(),
    };
    _data.collectionFolderMappings = mappings;
    _dirty = true;
  }

  /**
   * Get the reMarkable folder ID for a Zotero collection.
   * @param {string} collectionKey - Zotero collection key.
   * @returns {string|null} reMarkable folder ID or null.
   */
  function getCollectionFolderId(collectionKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const mappings = _data.collectionFolderMappings || {};
    const mapping = mappings[collectionKey];
    return mapping ? mapping.rmFolderId : null;
  }

  /**
   * Get all collection/folder mappings.
   * @returns {Object} Collection/folder mappings object.
   */
  function getAllCollectionFolderMappings() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    return _data.collectionFolderMappings || {};
  }

  /**
   * Remove a collection/folder mapping.
   * @param {string} collectionKey - Zotero collection key to remove.
   */
  function removeCollectionFolderMapping(collectionKey) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const mappings = _data.collectionFolderMappings || {};
    delete mappings[collectionKey];
    _data.collectionFolderMappings = mappings;
    _dirty = true;
  }

  // ===== Conflict Methods (duplicated from conflict-store for single-file durability) =====

  /**
   * Save a conflict record.
   * @param {Object} conflict - Conflict record with documentId, type, status fields.
   */
  function saveConflict(conflict) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const conflicts = _data.conflicts || {};
    const key = conflict.documentId || `temp_${Date.now()}`;

    // Preserve existing record's creation time if updating
    const existing = conflicts[key] || {};
    conflicts[key] = {
      ...existing,
      ...conflict,
      documentId: key,
      status: conflict.status || "pending",
      updatedAt: new Date().toISOString(),
      createdAt: existing.createdAt || new Date().toISOString(),
    };
    _data.conflicts = conflicts;
    _dirty = true;
  }

  /**
   * Resolve a conflict record.
   * @param {string} documentId - Document identifier.
   * @param {Object} resolution - Resolution details.
   */
  function resolveConflict(documentId, resolution) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const conflicts = _data.conflicts || {};
    if (conflicts[documentId]) {
      conflicts[documentId] = {
        ...conflicts[documentId],
        status: "resolved",
        resolution,
        resolvedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      _data.conflicts = conflicts;
      _dirty = true;
    }
  }

  /**
   * Get all conflict records.
   * @returns {Object[]} Conflict records array.
   */
  function getAllConflicts() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const conflicts = _data.conflicts || {};
    return Object.values(conflicts);
  }

  /**
   * Get conflict records for a specific document.
   * @param {string} documentId - Document identifier.
   * @returns {Object[]} Conflict records array.
   */
  function getConflictsForDocument(documentId) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const conflicts = _data.conflicts || {};
    return Object.values(conflicts).filter((c) => c.documentId === documentId);
  }

  /**
   * Delete a conflict record.
   * @param {string} documentId - Document identifier.
   */
  function deleteConflict(documentId) {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    const conflicts = _data.conflicts || {};
    delete conflicts[documentId];
    _data.conflicts = conflicts;
    _dirty = true;
  }

  /**
   * Clear all conflict records.
   */
  function clearAllConflicts() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    _data.conflicts = {};
    _dirty = true;
  }

  /**
   * Get pending conflict count.
   * @returns {number}
   */
  function getPendingConflictCount() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");
    const conflicts = _data.conflicts || {};
    return Object.values(conflicts).filter((c) => c.status === "pending").length;
  }

  /**
   * Clear all sync state.
   */
  function clearAll() {
    if (!_initialized) throw new Error("Store not initialized. Call init() first.");

    _data = _createDefaultData();
    _dirty = true;
  }

  /**
   * Get the schema version.
   * @returns {number}
   */
  function getSchemaVersion() {
    return SCHEMA_VERSION;
  }

  /**
   * Check if the store has been initialized.
   * @returns {boolean}
   */
  function isInitialized() {
    return _initialized;
  }

  /**
   * Get the data directory path.
   * @returns {string|null}
   */
  function getDataDir() {
    return _dataDir;
  }

  /**
   * Migrate the store to a target schema version.
   * Sequential migration with backup of pre-migration state.
   * @param {number} targetVersion - Target schema version.
   * @returns {Promise<void>}
   */
  async function migrateTo(targetVersion) {
    if (!_initialized) throw new Error("Store not initialized");
    if (!Number.isInteger(targetVersion) || targetVersion < 1 || targetVersion > SCHEMA_VERSION) {
      throw new Error(`Unsupported target schema version: ${targetVersion}`);
    }

    const currentVersion = _data._schemaVersion || 0;
    if (targetVersion <= currentVersion) {
      logger.debug(`[sync-store] No migration needed: ${currentVersion} >= ${targetVersion}`);
      return;
    }

    // Backup current state before migration
    const backupPath = _dataDir ? PathUtils.join(_dataDir, "sync-state.json.bak") : null;
    if (backupPath) {
      try {
        await IOUtils.writeUTF8(backupPath, JSON.stringify(_data, null, 2));
        logger.debug(`[sync-store] Pre-migration backup written`);
      } catch (e) {
        throw new Error(`Pre-migration backup failed: ${e.message}`);
      }
    }

    // Apply sequential migrations (each version builds on the previous)
    for (let v = currentVersion + 1; v <= targetVersion; v++) {
      logger.debug(`[sync-store] Applying migration to version ${v}`);
      await _applyMigration(v);
    }

    _data._schemaVersion = targetVersion;
    _dirty = true;
    await save();
    logger.info(`[sync-store] Migrated from ${currentVersion} to ${targetVersion}`);
  }

  /**
   * Apply a single schema migration.
   * @param {number} version - Target version to migrate to.
   * @returns {Promise<void>}
   */
  async function _applyMigration(version) {
    switch (version) {
      case 1:
        // Initial schema — no migration needed
        break;
      case 2:
        _data.annotationsByDocument ||= {};
        _data.annotationTombstones ||= [];
        break;

      default:
        throw new Error(`No migration exists for schema version ${version}`);
    }
  }

  return { init, getData, replaceData, save, getOrCreateDocument, saveDocumentMapping,
    setCommittedZoteroHash, setCommittedRmPdfHash, setCommittedMetadataFingerprint,
    setCommittedAnnotationFingerprint, markSyncSuccessful, get, set,
    getAnnotationImportState, markAnnotationImported, isAnnotationImported,
    getAnnotationRecords, setAnnotationRecords,
    getAnnotationTombstones, upsertAnnotationTombstone,
    removeAnnotationTombstone,
    getAllDocuments, removeDocument, clearAll, getSchemaVersion,
    // Store readiness and migrations (Gate 3.2)
    isInitialized, getDataDir, migrateTo,
    // Collection/folder mappings
    setCollectionFolderMapping, getCollectionFolderId, getAllCollectionFolderMappings,
    removeCollectionFolderMapping,
    // Conflict methods (also available via conflict-store wrapper)
    saveConflict, resolveConflict, getAllConflicts, getConflictsForDocument,
    deleteConflict, clearAllConflicts, getPendingConflictCount };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createSyncStore;
}
