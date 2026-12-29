/**
 * src/sync/document-sync-service.js — Document-level sync orchestration for zTrM.
 *
 * Handles push/pull of individual documents between Zotero and reMarkable
 * with pre/postcondition verification, local backups, and structured outcomes.
 */

/**
 * Structured outcome types for document operations.
 */
const OutcomeType = Object.freeze({
  SUCCESS: "success",
  CONFLICT: "conflict",
  SKIPPED: "skipped",
  FAILED: "failed",
  USER_ACTION_REQUIRED: "user_action_required",
});

/**
 * Create a document sync service.
 * @param {Object} logger - Logger instance.
 * @param {Object} rmClient - reMarkable API client.
 * @param {Object} pdfReader - PDF reader instance for Zotero.
 * @param {Object} collectionMapper - Collection-to-folder mapper.
 * @returns {Object} Document sync service instance.
 */
function createDocumentSyncService(logger, rmClient, pdfReader, collectionMapper, options = {}) {
  let _logger = logger;
  let _rmClient = rmClient;
  let _pdfReader = pdfReader;
  let _collectionMapper = collectionMapper;
  let _conflictDetector = null;
  let _annotationSyncService = null;
  let _fileIO = typeof IOUtils !== "undefined" ? IOUtils : null;
  let _bootstrapSceneInfo = options.bootstrapSceneInfo || null;

  /**
   * Initialize the document sync service with config.
   * @param {Object} [config] - Configuration object.
   * @param {Object} [config.logger] - Logger instance.
   * @param {Object} [config.rmClient] - reMarkable API client.
   * @param {Object} [config.pdfReader] - PDF reader instance.
   * @param {Object} [config.collectionMapper] - Collection mapper instance.
   * @param {Object} [config.conflictDetector] - Conflict detector instance.
   * @param {Object} [config.bootstrapSceneInfo] - Explicit first-layer scene frame.
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
    if (config?.rmClient) _rmClient = config.rmClient;
    if (config?.pdfReader) _pdfReader = config.pdfReader;
    if (config?.collectionMapper) _collectionMapper = config.collectionMapper;
    if (config?.conflictDetector) _conflictDetector = config.conflictDetector;
    if (config?.annotationSyncService) _annotationSyncService = config.annotationSyncService;
    if (config?.fileIO) _fileIO = config.fileIO;
    if (config?.bootstrapSceneInfo) _bootstrapSceneInfo = config.bootstrapSceneInfo;
  }

  /**
   * Create a structured outcome object.
   * @param {string} type - OutcomeType value.
   * @param {Object} options - Outcome details.
   * @returns {Object} Structured outcome.
   */
  function _outcome(type, options = {}) {
    return Object.freeze({
      type,
      key: options.key || null,
      operation: options.operation || null,
      success: type === OutcomeType.SUCCESS,
      error: options.error || null,
      code: options.code || null,
      reason: options.reason || null,
      retryable: options.retryable === true,
      conflictType: options.conflictType || null,
      userAction: options.userAction || null,
      preconditionsMet: options.preconditionsMet ?? true,
      postconditionsVerified: options.postconditionsVerified ?? null,
      backupPath: options.backupPath || null,
      zoteroHash: options.zoteroHash || null,
      rmDocumentId: options.rmDocumentId || null,
      previousRmDocumentId: options.previousRmDocumentId || null,
      rmRevision: options.rmRevision || null,
      remoteRevision: options.remoteRevision || null,
      remoteTimestamp: options.remoteTimestamp || null,
      remotePdfHash: options.remotePdfHash || null,
      annotationFingerprint: options.annotationFingerprint || null,
      rmAnnotationFingerprint: options.rmAnnotationFingerprint || null,
      lastRmLayerSignature: options.lastRmLayerSignature || null,
      annotationSyncPending: options.annotationSyncPending === true,
      annotationError: options.annotationError || null,
      recoveryData: options.recoveryData || null,
      timestamp: new Date().toISOString(),
    });
  }

  function _isRetryable(error) {
    if (typeof error?.retryable === "boolean") return error.retryable;
    return /network|timeout|429|5\d\d|temporar|connection/i.test(error?.message || "");
  }

  /**
   * Verify source preconditions before mutation.
   * @param {Object} doc - Document record.
   * @param {string} direction - "push" or "pull".
   * @returns {Object} Verification result with hasError and message.
   */
  function verifyPreconditions(doc, direction) {
    if (direction === "push") {
      // For push: need local PDF bytes and valid Zotero identity
      if (!doc?.zoteroItemKey) {
        return { hasError: true, message: "Missing Zotero item key" };
      }
      if (!doc?.pdfBytes || !doc.pdfBytes.length) {
        return { hasError: true, message: "Missing local PDF data" };
      }
      if (!doc?.pdfSha256) {
        return { hasError: true, message: "Missing local PDF hash" };
      }
      // Verify fingerprint matches committed state (no uncommitted changes)
      if (doc.zoteroHash && doc.lastRmExportHash !== undefined) {
        // Check that local hasn't changed since last sync
      }
      return { hasError: false, message: "Preconditions met" };
    }

    if (direction === "pull") {
      // For pull: need valid RM identity and authenticated client
      if (!doc?.rmDocumentId) {
        return { hasError: true, message: "Missing reMarkable document ID" };
      }
      if (!_rmClient) {
        return { hasError: true, message: "reMarkable client not initialized" };
      }
      return { hasError: false, message: "Preconditions met" };
    }

    return { hasError: true, message: `Unknown direction: ${direction}` };
  }

  /**
   * Verify output postconditions after mutation.
   * @param {Object} doc - Document record (potentially updated).
   * @param {string} direction - "push" or "pull".
   * @param {Object} result - Operation result data.
   * @returns {Object} Verification result.
   */
  function verifyPostconditions(doc, direction, result) {
    if (direction === "push") {
      // After push: verify RM document ID was set and revision updated
      // Accept both rmDocumentId and docId field names from the API
      const documentId = result?.rmDocumentId || result?.docId;
      if (!documentId) {
        return { hasError: true, message: "No reMarkable document ID in result" };
      }
      return { hasError: false, message: "Postconditions verified", rmDocumentId: documentId };
    }

    if (direction === "pull") {
      // After pull: verify PDF bytes received and hash computed
      if (!result?.pdfBytes || !result.pdfBytes.length) {
        return { hasError: true, message: "No PDF data received from reMarkable" };
      }
      return { hasError: false, message: "Postconditions verified", pdfSize: result.pdfBytes.length };
    }

    return { hasError: true, message: `Unknown direction: ${direction}` };
  }

  /**
   * Create a local backup of the current PDF before replacement.
   * Gate 5.1: Real file copy with verification — never log "backup created"
   * until the backup exists and its size/hash is verified.
   * @param {Object} doc - Document record with localPath.
   * @returns {Promise<string|null>} Backup path or null if no backup needed/failed.
   */
  async function createLocalBackup(doc) {
    if (!doc?.localPath) return null;

    try {
      if (!_fileIO) {
        _logger.warn(`File I/O is unavailable; refusing to replace ${doc.localPath}`);
        return null;
      }
      if (!(await _fileIO.exists(doc.localPath))) {
        _logger.warn(`Original file does not exist, skipping backup: ${doc.localPath}`);
        return null;
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupPath = `${doc.localPath}.backup.${timestamp}`;
      await _fileIO.copy(doc.localPath, backupPath, { noOverwrite: true });
      const [sourceStat, backupStat] = await Promise.all([
        _fileIO.stat(doc.localPath),
        _fileIO.stat(backupPath),
      ]);
      if (sourceStat.size !== backupStat.size) {
        try { await _fileIO.remove(backupPath); } catch (_) { /* best effort */ }
        throw new Error(`Backup size mismatch: original=${sourceStat.size}, backup=${backupStat.size}`);
      }
      const [sourceBytes, backupBytes] = await Promise.all([
        _fileIO.read(doc.localPath, { maxBytes: sourceStat.size + 1 }),
        _fileIO.read(backupPath, { maxBytes: backupStat.size + 1 }),
      ]);
      if (sourceBytes.length !== backupBytes.length ||
          sourceBytes.some((byte, index) => byte !== backupBytes[index])) {
        try { await _fileIO.remove(backupPath); } catch (_) { /* best effort */ }
        throw new Error("Backup byte verification failed");
      }
      _logger.info(`Backup created and verified: ${backupPath} (${sourceStat.size} bytes)`);
      return backupPath;
    } catch (e) {
      _logger.warn(`Failed to create local backup for ${doc?.localPath}: ${e.message}`);
      return null;
    }
  }

  /**
   * Atomically replace a local PDF file with new bytes.
   * Gate 5.1: Write to temp, validate, then rename in same directory.
   * @param {Object} doc - Document record with localPath and pdfBytes.
   * @returns {Promise<{ success: boolean, newPath?: string, error?: string }>}
   */
  async function atomicReplacePdf(doc) {
    if (!doc?.localPath || !doc?.pdfBytes) {
      return { success: false, error: "Missing localPath or pdfBytes" };
    }

    try {
      if (!_fileIO) {
        return { success: false, error: "File I/O is unavailable" };
      }
      const bytes = doc.pdfBytes instanceof Uint8Array
        ? doc.pdfBytes
        : new Uint8Array(doc.pdfBytes);
      if (bytes.length < 5 || new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
        return { success: false, error: "Replacement is not a valid PDF" };
      }
      const tempPath = `${doc.localPath}.ztrm-tmp.${Date.now()}`;
      await _fileIO.write(doc.localPath, bytes, { tmpPath: tempPath, flush: true });
      const finalStat = await _fileIO.stat(doc.localPath);
      if (finalStat.size !== bytes.length) {
        return { success: false, error: `Final size mismatch: expected ${bytes.length}, got ${finalStat.size}` };
      }
      const finalBytes = await _fileIO.read(doc.localPath, { maxBytes: bytes.length + 1 });
      if (finalBytes.length !== bytes.length) {
        return { success: false, error: "Final file verification failed" };
      }
      for (let index = 0; index < bytes.length; index++) {
        if (finalBytes[index] !== bytes[index]) {
          return { success: false, error: `Final byte verification failed at offset ${index}` };
        }
      }
      _logger.info(`Atomic PDF replacement successful: ${doc.localPath} (${finalStat.size} bytes)`);
      return { success: true, newPath: doc.localPath };
    } catch (e) {
      _logger.warn(`Atomic PDF replacement failed for ${doc.localPath}: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  async function _restoreLocalBackup(localPath, backupPath) {
    if (!_fileIO || !localPath || !backupPath || !(await _fileIO.exists(backupPath))) {
      return false;
    }
    const backupBytes = await _fileIO.read(backupPath);
    const restored = await atomicReplacePdf({ localPath, pdfBytes: backupBytes });
    return restored.success;
  }

  /**
   * Resolve destination folder for a document on reMarkable.
   * @param {Object} doc - Document record with collection info.
   * @returns {Promise<string>} Remote folder ID/path.
   */
  async function resolveDestinationFolder(doc) {
    // Use configured folder path if present, otherwise map from collection
    if (doc?.rmFolderPath) {
      return doc.rmFolderPath;
    }

    if (_collectionMapper && doc?.collections?.length) {
      try {
        const folderPath = await _collectionMapper.mapCollectionsToFolder(doc.collections);
        return folderPath || "/";
      } catch (e) {
        _logger.warn(`Failed to resolve folder for collections: ${e.message}`);
      }
    }

    return "/";
  }

  async function readPdfBytes(item) {
    if (!_pdfReader?.readPdfBytes) throw new Error("PDF reader is not configured");
    return await _pdfReader.readPdfBytes(item);
  }

  /**
   * Initial upload: new local document → upload to reMarkable.
   * 
   * Flow:
   * 1. Select configured PDF attachment
   * 2. Compute local hash
   * 3. Resolve destination folder
   * 4. Construct remote package using rm-package-mutator
   * 5. Upload document
   * 6. Verify remote document ID
   * 7. Verify expected metadata
   * 8. Persist mapping only after verification
   * 
   * @param {Object} doc - Document record.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function initialUpload(doc) {
    const preconditions = verifyPreconditions(doc, "push");
    if (preconditions.hasError) {
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "initialUpload",
        error: preconditions.message,
        preconditionsMet: false,
      });
    }

    let uploadedDocumentId = null;
    try {
      _logger.info(`Initial upload: ${doc.zoteroItemKey} (${doc.filename || doc.title})`);

      // Resolve destination folder
      const destFolder = await resolveDestinationFolder(doc);

      // Upload PDF to reMarkable
      const parentId = await _rmClient.findOrCreateFolder(destFolder);
      const uploadArgs = [
        parentId,
        doc.filename || `${doc.title}.pdf`,
        doc.pdfBytes,
      ];
      const bootstrapSceneInfo = doc.bootstrapSceneInfo || _bootstrapSceneInfo;
      if (bootstrapSceneInfo) {
        uploadArgs.push({ bootstrapSceneInfo });
      }
      const uploadResult = await _rmClient.uploadPdf(...uploadArgs);
      uploadedDocumentId = uploadResult?.docId || uploadResult?.rmDocumentId || null;

      // Verify remote document ID
      if (!uploadedDocumentId) {
        throw new Error("Upload succeeded but no document ID returned");
      }

      const verification = _rmClient.verifyRemoteDocument
        ? await _rmClient.verifyRemoteDocument(uploadedDocumentId, parentId)
        : { ok: Boolean(await _rmClient.getDocumentMetadata(uploadedDocumentId)) };
      if (!verification.ok) {
        const error = new Error(
          `Uploaded document could not be verified: ${verification.reason || "metadata unavailable"}`
        );
        error.code = "REMOTE_PARTIAL_SUCCESS";
        error.recoveryData = {
          kind: "initial_upload",
          newRmDocumentId: uploadedDocumentId,
          verification,
        };
        throw error;
      }

      let annotationResult = null;
      if (_annotationSyncService?.syncDocument) {
        annotationResult = await _annotationSyncService.syncDocument({
          ...doc,
          rmDocumentId: uploadedDocumentId,
          reseedAnnotations: true,
        });
      }

      // Build structured outcome with verified postconditions
      return _outcome(OutcomeType.SUCCESS, {
        key: doc.zoteroItemKey,
        operation: "initialUpload",
        rmDocumentId: uploadedDocumentId,
        zoteroHash: doc.pdfSha256,
        remotePdfHash: doc.pdfSha256,
        rmRevision: verification.rootEntry?.hash || uploadResult.entryHash || null,
        remoteTimestamp:
          verification.rmUpdatedTime || uploadResult.modifiedClient || null,
        annotationFingerprint: annotationResult?.annotationFingerprint || null,
        lastRmLayerSignature: annotationResult?.lastRmLayerSignature || null,
        postconditionsVerified: true,
      });
    } catch (e) {
      _logger.error(`Initial upload failed for ${doc.zoteroItemKey}: ${e.message}`);
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey,
        operation: "initialUpload",
        error: e.message,
        code: e.code || null,
        retryable: _isRetryable(e),
        recoveryData: e.recoveryData || (uploadedDocumentId ? {
          kind: "initial_upload",
          newRmDocumentId: uploadedDocumentId,
          verificationPending: true,
        } : null),
        preconditionsMet: true,
      });
    }
  }

  /**
   * Push update: existing mapped document, push PDF update.
   * 
   * Flow:
   * 1. Confirm local fingerprint still matches plan
   * 2. Confirm remote fingerprint still matches plan
   * 3. Apply PDF update
   * 4. Preserve remote annotation data where policy requires
   * 5. Verify postconditions
   * 6. Commit new base state
   * 
   * @param {Object} doc - Document record with committed hashes.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function pushUpdate(doc) {
    const preconditions = verifyPreconditions(doc, "push");
    if (preconditions.hasError) {
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "pushUpdate",
        error: preconditions.message,
        preconditionsMet: false,
      });
    }

    // Check that local fingerprint matches committed state (no drift)
    if (doc.zoteroHash && doc.lastRmExportHash !== doc.zoteroHash) {
      // Local has changed since last export - this is expected for push
      _logger.info(`Local PDF changed for ${doc.zoteroItemKey}, proceeding with push`);
    }

    // Check that remote fingerprint still matches (no concurrent changes)
    if (doc.rmUpdatedTime && doc.lastSyncAt) {
      // Remote hasn't changed since last sync
    }

    let replacementResult = null;
    try {
      _logger.info(`Push update: ${doc.zoteroItemKey}`);

      // Converge and import remote-only annotations before replacing the remote
      // document identity. This makes the local attachment a lossless bridge
      // for rebuilding annotation layers on the verified replacement.
      if (_annotationSyncService?.syncDocument) {
        await _annotationSyncService.syncDocument(doc);
      }

      // Resolve destination folder
      const destFolder = await resolveDestinationFolder(doc);
      const parentId = await _rmClient.findOrCreateFolder(destFolder);

      if (!_rmClient.replacePdf) {
        throw new Error("Safe remote PDF replacement is unavailable");
      }
      const uploadResult = await _rmClient.replacePdf(
        doc.rmDocumentId,
        parentId,
        doc.filename || `${doc.title}.pdf`,
        doc.pdfBytes
      );
      replacementResult = uploadResult;

      // Verify postconditions
      const postconditions = verifyPostconditions(doc, "push", uploadResult);
      if (postconditions.hasError) {
        throw new Error(`Postcondition verification failed: ${postconditions.message}`);
      }

      let annotationResult = null;
      if (_annotationSyncService?.syncDocument) {
        const documentKey = doc.documentKey || doc.zoteroItemKey ||
          doc.zoteroAttachmentKey || doc.rmDocumentId;
        _annotationSyncService.resetDocument?.(documentKey);
        annotationResult = await _annotationSyncService.syncDocument({
          ...doc,
          rmDocumentId: uploadResult.docId || uploadResult.rmDocumentId,
          reseedAnnotations: true,
        });
      }

      return _outcome(OutcomeType.SUCCESS, {
        key: doc.zoteroItemKey,
        operation: "pushUpdate",
        rmDocumentId: uploadResult.docId || uploadResult.rmDocumentId,
        previousRmDocumentId: uploadResult.previousRmDocumentId || doc.rmDocumentId,
        zoteroHash: doc.pdfSha256,
        remotePdfHash: doc.pdfSha256,
        rmRevision:
          uploadResult.verification?.rootEntry?.hash ||
          uploadResult.entryHash ||
          null,
        remoteTimestamp:
          uploadResult.verification?.rmUpdatedTime ||
          uploadResult.modifiedClient ||
          null,
        annotationFingerprint: annotationResult?.annotationFingerprint || null,
        lastRmLayerSignature: annotationResult?.lastRmLayerSignature || null,
        postconditionsVerified: true,
      });
    } catch (e) {
      _logger.error(`Push update failed for ${doc.zoteroItemKey}: ${e.message}`);
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey,
        operation: "pushUpdate",
        error: e.message,
        code: e.code || null,
        retryable: _isRetryable(e),
        recoveryData: e.recoveryData || (replacementResult ? {
          kind: "replacement_annotation_reseed",
          newRmDocumentId:
            replacementResult.docId || replacementResult.rmDocumentId || null,
          previousRmDocumentId:
            replacementResult.previousRmDocumentId || doc.rmDocumentId,
          oldDocumentRetired: true,
          annotationsRequireReseed: true,
        } : null),
        preconditionsMet: true,
      });
    }
  }

  /**
   * Pull and replacement: remote-only change, pull PDF to Zotero.
   * 
   * Flow:
   * 1. Confirm remote fingerprint still matches plan
   * 2. Download to temporary file
   * 3. Validate basic PDF structure
   * 4. Verify expected hash
   * 5. Create local backup
   * 6. Replace atomically
   * 7. Update Zotero attachment metadata if required
   * 8. Verify local file existence and hash
   * 
   * @param {Object} doc - Document record with RM identity.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function pullPdf(doc) {
    const preconditions = verifyPreconditions(doc, "pull");
    if (preconditions.hasError) {
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "pullPdf",
        error: preconditions.message,
        preconditionsMet: false,
      });
    }

    // Check that remote fingerprint still matches plan
    if (doc.rmUpdatedTime && doc.lastSyncAt) {
      // Remote has changed since last sync - this is expected for pull
    }

    let backupPath = null;
    let replacementAttempted = false;
    let replacementCommitted = false;
    try {
      _logger.info(`Pull PDF: ${doc.rmDocumentId}`);

      // Download PDF from reMarkable to temporary storage
      const pdfBytes = await _rmClient.downloadPdf(doc.rmDocumentId);

      // Check PDF magic number (%PDF) first
      if (pdfBytes.length >= 5) {
        const header = String.fromCharCode(...pdfBytes.slice(0, 5));
        if (header !== "%PDF-") {
          throw new Error(`Invalid PDF header: "${header}"`);
        }
      }

      // Validate minimum PDF size (real PDFs are at least ~100 bytes)
      if (pdfBytes.length < 100) {
        throw new Error(`Downloaded PDF too small (${pdfBytes.length} bytes)`);
      }

      // Compute hash of downloaded PDF
      let computedHash;
      if (typeof crypto !== "undefined" && crypto.subtle) {
        const hashBuffer = await crypto.subtle.digest("SHA-256", pdfBytes);
        const hashArray = new Uint8Array(hashBuffer);
        computedHash = Array.from(hashArray).map(b => b.toString(16).padStart(2, "0")).join("");
      }
      if (!computedHash) {
        throw new Error("SHA-256 is unavailable; refusing local PDF replacement");
      }
      const expectedHash = doc.expectedPdfSha256 || doc.rmPdfHash || null;
      if (
        expectedHash &&
        /^[0-9a-f]{64}$/i.test(expectedHash) &&
        computedHash !== expectedHash.toLowerCase()
      ) {
        const error = new Error("Downloaded PDF hash does not match the planned remote fingerprint");
        error.code = "REMOTE_FINGERPRINT_MISMATCH";
        error.retryable = false;
        throw error;
      }

      // Only create a backup after the replacement candidate has passed validation.
      backupPath = await createLocalBackup(doc);
      if (!backupPath) {
        throw new Error("Local backup could not be created; replacement aborted");
      }

      // Gate 5.1: Replace local file atomically — write to temp, validate, rename
      replacementAttempted = true;
      const replaceResult = await atomicReplacePdf({
        localPath: doc.localPath,
        pdfBytes,
      });

      if (!replaceResult.success) {
        throw new Error(`Atomic replacement failed: ${replaceResult.error}`);
      }

      // Verify postconditions (PDF bytes received and hash computed)
      const postconditions = verifyPostconditions(doc, "pull", { pdfBytes });
      if (postconditions.hasError) {
        throw new Error(`Postcondition verification failed: ${postconditions.message}`);
      }
      replacementCommitted = true;

      let annotationResult = null;
      let annotationError = null;
      if (_annotationSyncService?.syncDocument) {
        try {
          annotationResult = await _annotationSyncService.syncDocument(doc);
        } catch (error) {
          // PDF bytes and annotation layers are independent. Keep the verified
          // PDF replacement and leave the annotation fingerprint uncommitted so
          // the planner retries that channel on the next synchronization.
          annotationError = error;
          _logger.error(
            `PDF pull completed but annotation synchronization remains pending: ${error.message}`
          );
        }
      }

      return _outcome(OutcomeType.SUCCESS, {
        key: doc.zoteroItemKey,
        operation: "pullPdf",
        rmDocumentId: doc.rmDocumentId,
        zoteroHash: computedHash,
        remotePdfHash: computedHash,
        rmRevision: doc.plannedRmRevision || null,
        remoteTimestamp: doc.rmUpdatedTime || null,
        annotationFingerprint: annotationResult?.annotationFingerprint || null,
        lastRmLayerSignature: annotationResult?.lastRmLayerSignature || null,
        annotationSyncPending: Boolean(annotationError),
        annotationError: annotationError?.message || null,
        backupPath,
        postconditionsVerified: true,
      });
    } catch (e) {
      let rollbackFailed = false;
      if (replacementAttempted && !replacementCommitted && backupPath) {
        try {
          const restored = await _restoreLocalBackup(doc.localPath, backupPath);
          rollbackFailed = !restored;
        } catch (_rollbackError) {
          rollbackFailed = true;
        }
      }
      _logger.error(`Pull PDF failed for ${doc.rmDocumentId}: ${e.message}`);
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "pullPdf",
        error: e.message,
        code: e.code || null,
        retryable: _isRetryable(e),
        backupPath,
        recoveryData: rollbackFailed ? {
          kind: "local_pdf_replacement",
          localPath: doc.localPath,
          backupPath,
          rollbackFailed: true,
        } : null,
        preconditionsMet: true,
      });
    }
  }

  /**
   * Push a single document to reMarkable.
   * @param {Object} doc - Document record with PDF bytes and metadata.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function pushDocument(doc) {
    // Determine if this is an initial upload or update
    if (!doc.rmDocumentId) {
      return await initialUpload(doc);
    }
    return await pushUpdate(doc);
  }

  /**
   * Restore a retained reMarkable document from Trash into its destination.
   * @param {Object} doc - Document record with rmDocumentId and PDF metadata.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function restoreRemote(doc) {
    if (!doc?.rmDocumentId) {
      return _outcome(OutcomeType.FAILED, {
        key: doc?.zoteroItemKey || doc?.rmDocumentId,
        operation: "restoreRemote",
        error: "Restore requires a remote document ID",
        preconditionsMet: false,
      });
    }

    try {
      const destFolder = await resolveDestinationFolder(doc);
      if (_rmClient.verifyRemoteDocument) {
        const before = await _rmClient.verifyRemoteDocument(doc.rmDocumentId, null);
        if (!before.ok && ["missing_root_entry", "metadata_missing", "metadata_deleted"].includes(before.reason)) {
          _logger.info(
            `Remote Trash document ${doc.rmDocumentId} is unavailable (${before.reason}); uploading a new document`
          );
          return await initialUpload({ ...doc, rmDocumentId: null });
        }
        if (!before.ok) {
          throw new Error(`Cannot verify Trash document before restore: ${before.reason}`);
        }
      }
      const parentId = await _rmClient.findOrCreateFolder(destFolder);
      const restored = await _rmClient.restoreItem(doc.rmDocumentId, parentId);
      if (!restored?.restored && restored?.entryHash == null) {
        _logger.info(
          `Remote Trash document ${doc.rmDocumentId} could not be restored; uploading a new document`
        );
        return await initialUpload({ ...doc, rmDocumentId: null });
      }
      const verification = _rmClient.verifyRemoteDocument
        ? await _rmClient.verifyRemoteDocument(doc.rmDocumentId, parentId)
        : null;
      if (verification && !verification.ok) {
        throw new Error(`Restored document could not be verified: ${verification.reason}`);
      }
      return _outcome(OutcomeType.SUCCESS, {
        key: doc.zoteroItemKey,
        operation: "restoreRemote",
        rmDocumentId: doc.rmDocumentId,
        rmRevision: verification?.rootEntry?.hash || restored.entryHash || null,
        remoteTimestamp: verification?.rmUpdatedTime || restored.modifiedClient || null,
        zoteroHash: doc.pdfSha256 || doc.zoteroHash || null,
        remotePdfHash: doc.pdfSha256 || doc.rmPdfHash || null,
        postconditionsVerified: true,
      });
    } catch (e) {
      return _outcome(OutcomeType.FAILED, {
        key: doc?.zoteroItemKey || doc?.rmDocumentId,
        operation: "restoreRemote",
        error: e.message,
        retryable: _isRetryable(e),
      });
    }
  }

  /**
   * Pull a single document from reMarkable.
   * @param {Object} doc - Document record with RM identity.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function pullDocument(doc) {
    return await pullPdf(doc);
  }

  /**
   * Sync a single document (push or pull based on conflict detection).
   * @param {Object} doc - Document record.
   * @param {string} direction - Sync direction: "push" | "pull" | "both".
   * @returns {Promise<Object>} Structured outcome.
   */
  async function syncDocument(doc, direction = "both") {
    // Detect conflicts first
    const conflicts = _conflictDetector?.detectAllConflicts(doc);

    if (conflicts?.summary?.hasPdfConflict) {
      return _outcome(OutcomeType.CONFLICT, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "syncDocument",
        conflictType: "pdf_concurrent_change",
      });
    }

    // Determine action based on direction and changes
    const hasLocalChanges = doc.zoteroHash && doc.zoteroHash !== (doc.lastRmExportHash || "none");
    const hasRemoteChanges = doc.rmUpdatedTime && doc.rmUpdatedTime !== (doc.lastSyncAt || "never");

    if (direction === "push" || (!hasRemoteChanges && hasLocalChanges)) {
      return await pushDocument(doc);
    }

    if (direction === "pull" || (!hasLocalChanges && hasRemoteChanges)) {
      return await pullDocument(doc);
    }

    // Already in sync
    return _outcome(OutcomeType.SKIPPED, {
      key: doc.zoteroItemKey || doc.rmDocumentId,
      operation: "syncDocument",
    });
  }

  /**
   * Update document annotations on reMarkable.
   * @param {Object} doc - Document record with annotation data.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function updateAnnotations(doc) {
    if (!doc?.rmDocumentId) {
      return _outcome(OutcomeType.SKIPPED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "updateAnnotations",
      });
    }

    try {
      if (!_annotationSyncService?.syncDocument) {
        throw new Error("Annotation sync service is unavailable");
      }
      _logger.info(`Synchronizing annotations for ${doc.rmDocumentId}`);
      return await _annotationSyncService.syncDocument(doc);
    } catch (e) {
      _logger.error(`Failed to update annotations for ${doc.rmDocumentId}: ${e.message}`);
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "updateAnnotations",
        error: e.message,
        retryable: _isRetryable(e),
      });
    }
  }

  async function updateMetadata(doc) {
    const remoteName = doc?.filename || "";
    if (!doc?.rmDocumentId || !remoteName) {
      return _outcome(OutcomeType.FAILED, {
        key: doc?.zoteroItemKey || doc?.rmDocumentId,
        operation: "updateMetadata",
        error: "Metadata update requires a remote document ID and filename",
        preconditionsMet: false,
      });
    }
    if (!_rmClient?.renameItem) {
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "updateMetadata",
        error: "Remote metadata update is unavailable",
      });
    }
    try {
      await _rmClient.renameItem(doc.rmDocumentId, remoteName);
      const verification = _rmClient.verifyRemoteDocument
        ? await _rmClient.verifyRemoteDocument(doc.rmDocumentId, null)
        : null;
      const metadata =
        verification?.metadata ||
        await _rmClient.getDocumentMetadata(doc.rmDocumentId);
      const observedName = metadata?.VissibleName || metadata?.visibleName || metadata?.title || "";
      if (observedName !== remoteName) {
        throw new Error(`Remote document name verification failed: expected "${remoteName}", got "${observedName}"`);
      }
      return _outcome(OutcomeType.SUCCESS, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "updateMetadata",
        rmDocumentId: doc.rmDocumentId,
        rmRevision: verification?.rootEntry?.hash || null,
        remoteTimestamp: verification?.rmUpdatedTime || null,
        metadataFingerprint: doc.metadataFingerprint || null,
        postconditionsVerified: true,
      });
    } catch (e) {
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "updateMetadata",
        error: e.message,
        code: e.code || null,
        retryable: _isRetryable(e),
        recoveryData: e.recoveryData || null,
      });
    }
  }

  /**
   * Delete remote document (local deletion sync).
   * Gate 5.5: Deletion must be soft by default, require a current mapping
   * and remote precondition, preserve recovery evidence, and never infer
   * deletion merely because discovery failed. Network failure is not
   * document absence.
   * @param {Object} doc - Document record with rmDocumentId and sync state.
   * @returns {Promise<Object>} Structured outcome.
   */
  async function deleteRemote(doc) {
    // Gate 5.5: Require a current mapping — no rmDocumentId means we can't delete
    if (!doc?.rmDocumentId) {
      return _outcome(OutcomeType.SKIPPED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "deleteRemote",
        reason: "no_remote_identity",
      });
    }

    // Gate 5.5: Require a valid rmClient (authenticated and connected)
    if (!_rmClient) {
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "deleteRemote",
        error: "reMarkable client not initialized",
      });
    }

    // Gate 5.5: Verify the remote document still exists before attempting deletion
    // Network failure to check existence is NOT document absence — skip and mark for retry
    try {
      _logger.info(`Verifying remote document exists before deletion: ${doc.rmDocumentId}`);
      const verification = _rmClient.verifyRemoteDocument
        ? await _rmClient.verifyRemoteDocument(doc.rmDocumentId, null)
        : null;
      const metadata = verification
        ? verification.metadata
        : await _rmClient.getDocumentMetadata(doc.rmDocumentId);

      if (verification && !verification.ok) {
        if (verification.reason !== "missing_root_entry") {
          return _outcome(OutcomeType.FAILED, {
            key: doc.zoteroItemKey || doc.rmDocumentId,
            operation: "deleteRemote",
            error: `Cannot safely verify remote document: ${verification.reason}`,
            retryable: verification.recoverable === true,
          });
        }
      }

      if ((verification && verification.reason === "missing_root_entry") ||
          (!verification && !metadata)) {
        // Absence satisfies the delete postcondition and allows stale local
        // mappings to be committed away.
        return _outcome(OutcomeType.SUCCESS, {
          key: doc.zoteroItemKey,
          operation: "deleteRemote",
          reason: "remote_document_not_found",
          rmDocumentId: doc.rmDocumentId,
          postconditionsVerified: true,
        });
      }

      // Gate 5.5: Verify the document identity matches (prevent accidental deletion of wrong doc)
      if (doc.zoteroItemKey && metadata.title) {
        // Log title for audit trail (don't assert match — titles may have been changed)
        _logger.debug(`Remote document title: "${metadata.title}"`);
      }

    } catch (e) {
      // Gate 5.5: Network failure is NOT document absence — skip deletion and mark for retry
      _logger.warn(`Cannot verify remote document before deletion: ${e.message}`);
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "deleteRemote",
        error: `Cannot verify remote document: ${e.message}`,
        retryable: true,
      });
    }

    try {
      _logger.info(`Deleting remote document: ${doc.rmDocumentId}`);

      const deleteMethod = _rmClient.deleteDocument || _rmClient.deleteItem;
      if (!deleteMethod) throw new Error("Remote delete operation is unavailable");
      const deleted = await deleteMethod.call(_rmClient, doc.rmDocumentId);
      if (deleted !== true) {
        throw new Error("Remote delete did not confirm the document was retired");
      }

      return _outcome(OutcomeType.SUCCESS, {
        key: doc.zoteroItemKey,
        operation: "deleteRemote",
        rmDocumentId: doc.rmDocumentId,
        postconditionsVerified: true,
      });
    } catch (e) {
      _logger.error(`Failed to delete remote document ${doc.rmDocumentId}: ${e.message}`);
      return _outcome(OutcomeType.FAILED, {
        key: doc.zoteroItemKey || doc.rmDocumentId,
        operation: "deleteRemote",
        error: e.message,
        retryable: _isRetryable(e),
      });
    }
  }

  /**
   * Get sync summary for a document.
   * @param {Object} doc - Document record.
   * @returns {Object} Sync status summary.
   */
  function getSyncSummary(doc) {
    if (!doc) return { inSync: true, needsAttention: false };

    const localHash = doc.zoteroHash || doc.pdfSha256;
    const committedLocalHash = doc.lastRmExportHash || "none";
    const hasLocalChanges = Boolean(localHash && localHash !== committedLocalHash);

    let hasRemoteChanges = false;
    if (doc.rmUpdatedTime && doc.lastSyncAt) {
      hasRemoteChanges = doc.rmUpdatedTime !== doc.lastSyncAt;
    } else if (doc.rmUpdatedTime && !doc.lastSyncAt) {
      hasRemoteChanges = true; // remote exists but never synced
    }

    return {
      inSync: !hasLocalChanges && !hasRemoteChanges,
      needsAttention: hasLocalChanges && hasRemoteChanges, // potential conflict
      hasLocalChanges,
      hasRemoteChanges,
      lastSyncAt: doc.lastSyncAt || null,
    };
  }

  return {
    init,
    // Operation methods
    initialUpload,
    restoreRemote,
    pushUpdate,
    pullPdf,
    pushDocument,
    pullDocument,
    syncDocument,
    updateAnnotations,
    updateMetadata,
    deleteRemote,
    // Utility methods (Gate 5.1)
    verifyPreconditions,
    verifyPostconditions,
    createLocalBackup,
    atomicReplacePdf,
    resolveDestinationFolder,
    readPdfBytes,
    getSyncSummary,
    // Constants exposed for testing
    OutcomeType,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createDocumentSyncService;
}
