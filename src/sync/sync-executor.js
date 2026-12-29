/**
 * src/sync/sync-executor.js — Sync operation executor for zTrM.
 *
 * Executes the operations produced by the sync planner with retry logic,
 * exponential backoff, idempotency tracking, transaction-log integration,
 * precondition validation, cancellation support, and structured progress callbacks.
 */

// Cc, Ci are provided as globals by Zotero's bootstrap context.

/**
 * Retry strategy types for different operation categories.
 */
const RetryStrategy = Object.freeze({
  NONE: "none",
  FIXED: "fixed",
  EXPONENTIAL: "exponential",
});

/**
 * Operation outcome categories for retry decisions.
 */
const OutcomeCategory = Object.freeze({
  SUCCESS: "success",
  RETRYABLE: "retryable",
  NON_RETRYABLE: "non_retryable",
  CONFLICT: "conflict",
});

/**
 * Progress event types.
 */
const ProgressType = Object.freeze({
  SYNC_START: "sync_start",
  SYNC_COMPLETE: "sync_complete",
  OPERATION_START: "operation_start",
  OPERATION_END: "operation_end",
  CANCELLED: "cancelled",
});

/**
 * Create a sync executor.
 * @param {Object} logger - Logger instance.
 * @param {Object} documentSyncService - Document sync service instance.
 * @param {Object} conflictStore - Conflict store instance.
 * @returns {Object} Sync executor instance.
 */
function createSyncExecutor(logger, documentSyncService, conflictStore, syncStore) {
  let _logger = logger;
  let _documentSyncService = documentSyncService;
  let _conflictStore = conflictStore;
  let _syncStore = syncStore || null;
  let _transactionLog = null;
  let _onProgress = null;
  let _abortRequested = false;

  const _DEFAULTS = { maxRetries: 3, retryDelay: 1000 };

  /**
   * Track executed operation IDs for idempotency.
   * @type {Set<string>}
   */
  let _executedOperations = new Set();

  /**
   * Track sync run start time for elapsed/remaining calculations.
   * @type {number|null}
   */
  let _syncStartTime = null;

  /**
   * Initialize the sync executor with config.
   * @param {Object} [config] - Configuration object.
   * @param {Object} [config.logger] - Logger instance.
   * @param {Object} [config.documentSyncService] - Document sync service.
   * @param {Object} [config.conflictStore] - Conflict store.
   * @param {Object} [config.transactionLog] - Transaction log instance.
   * @param {Function} [config.onProgress] - Progress callback function.
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
    if (config?.documentSyncService) _documentSyncService = config.documentSyncService;
    if (config?.conflictStore) _conflictStore = config.conflictStore;
    if (config?.syncStore) _syncStore = config.syncStore;
    if (config?.transactionLog) _transactionLog = config.transactionLog;
    if (config?.onProgress) _onProgress = config.onProgress;
  }

  /**
   * Reset the idempotency tracker (call between sync runs).
   */
  function resetIdempotencyTracker() {
    _executedOperations = new Set();
    _syncStartTime = null;
  }

  /**
   * Emit a progress event.
   * @param {string} type - ProgressType value.
   * @param {Object} data - Event data.
   */
  function _emitProgress(type, data = {}) {
    if (!_onProgress) return;
    try {
      const elapsed = _syncStartTime ? (Date.now() - _syncStartTime) : 0;
      _onProgress({ type, ...data, elapsed });
    } catch (e) {
      _logger.warn(`Progress callback error: ${e.message}`);
    }
  }

  /**
   * Validate preconditions for an operation before execution.
   * @param {Object} op - Operation object.
   * @returns {{ valid: boolean, reason?: string }}
   */
  function _validatePreconditions(op) {
    if (!op || !op.type) {
      return { valid: false, reason: "Operation missing type field" };
    }

    if (!op.doc) {
      return { valid: false, reason: "Operation missing doc field" };
    }

    switch (op.type) {
      case "pushPdf":
      case "initialUpload":
      case "updatePdf": {
        // For push/update: verify document has at least a key or zoteroKey
        if (!op.key && !op.doc.zoteroItemKey && !op.doc.zoteroAttachmentKey) {
          return { valid: false, reason: "Push operation missing document key" };
        }
        break;
      }
      case "pullPdf": {
        // For pull: verify document has rmDocumentId or key
        if (!op.doc.rmDocumentId && !op.key) {
          return { valid: false, reason: "Pull operation missing remote document identity" };
        }
        break;
      }
      case "updateAnnotations": {
        // For annotation updates: verify document identity
        if (!op.doc.rmDocumentId && !op.key) {
          return { valid: false, reason: "Annotation update missing document identity" };
        }
        break;
      }
      case "updateMetadata":
      case "deleteRemote": {
        if (!op.key) return { valid: false, reason: `${op.type} missing document key` };
        break;
      }
      case "restoreRemote": {
        if (!op.key || !op.doc.rmDocumentId) {
          return { valid: false, reason: "restoreRemote missing document identity" };
        }
        break;
      }
      default:
        return { valid: false, reason: `Unknown operation type: ${op.type}` };
    }

    return { valid: true };
  }

  /**
   * Generate a unique operation ID for idempotency tracking.
   * @param {Object} op - Operation object.
   * @returns {string} Operation ID.
   */
  function _generateOperationId(op) {
    return `${op.type}:${op.key}:${op.doc?.rmDocumentId || "none"}`;
  }

  /**
   * Check if an operation has already been executed (idempotency).
   * @param {Object} op - Operation object.
   * @returns {boolean} True if already executed.
   */
  function _isDuplicateOperation(op) {
    const opId = _generateOperationId(op);
    return _executedOperations.has(opId);
  }

  /**
   * Mark an operation as executed.
   * @param {Object} op - Operation object.
   */
  function _markOperationExecuted(op) {
    const opId = _generateOperationId(op);
    _executedOperations.add(opId);
  }

  /**
   * Calculate retry delay with exponential backoff and jitter.
   * @param {number} attempt - Current attempt number (0-based).
   * @param {Object} [options] - Retry options.
   * @returns {number} Delay in milliseconds.
   */
  function _calculateRetryDelay(attempt, options = {}) {
    const baseDelay = options.baseDelay || _DEFAULTS.retryDelay;
    const maxDelay = options.maxDelay || 30000; // 30 seconds
    const strategy = options.strategy || RetryStrategy.EXPONENTIAL;

    let delay;
    if (strategy === RetryStrategy.FIXED) {
      delay = baseDelay;
    } else {
      // Exponential backoff: baseDelay * 2^attempt
      delay = Math.min(baseDelay * Math.pow(2, attempt), maxDelay);
    }

    // Add jitter (±10%) to prevent thundering herd
    const jitter = delay * 0.1 * (Math.random() * 2 - 1);
    return Math.max(0, Math.round(delay + jitter));
  }

  /**
   * Determine if an error is retryable.
   * @param {Error} error - The error that occurred.
   * @returns {boolean} True if the operation should be retried.
   */
  function _isRetryableError(error) {
    if (!error) return false;

    const message = error.message || "";
    const category = _categorizeError(error);

    return category === OutcomeCategory.RETRYABLE;
  }

  /**
   * Categorize an error for retry decision making.
   * @param {Error} error - The error that occurred.
   * @returns {string} OutcomeCategory value.
   */
  function _categorizeError(error) {
    if (!error) return OutcomeCategory.NON_RETRYABLE;
    if (error.retryable === true) return OutcomeCategory.RETRYABLE;
    if (error.retryable === false || error.code === "STATE_COMMIT_FAILED") {
      return OutcomeCategory.NON_RETRYABLE;
    }

    const message = error.message || "";
    const lowerMessage = message.toLowerCase();

    // Network errors - retryable
    if (lowerMessage.includes("network") ||
        lowerMessage.includes("timeout") ||
        lowerMessage.includes("econnrefused") ||
        lowerMessage.includes("eai-again") ||
        lowerMessage.includes("fetch failed")) {
      return OutcomeCategory.RETRYABLE;
    }

    // Rate limiting - retryable with backoff
    if (lowerMessage.includes("rate limit") ||
        lowerMessage.includes("too many requests") ||
        lowerMessage.includes("429")) {
      return OutcomeCategory.RETRYABLE;
    }

    // Server errors - retryable
    if (lowerMessage.includes("500") ||
        lowerMessage.includes("502") ||
        lowerMessage.includes("503") ||
        lowerMessage.includes("504") ||
        lowerMessage.includes("server error")) {
      return OutcomeCategory.RETRYABLE;
    }

    // Conflict errors - not retryable, needs user action
    if (lowerMessage.includes("conflict") ||
        lowerMessage.includes("concurrent") ||
        lowerMessage.includes("optimistic lock")) {
      return OutcomeCategory.CONFLICT;
    }

    // Authentication errors - not retryable
    if (lowerMessage.includes("unauthorized") ||
        lowerMessage.includes("401") ||
        lowerMessage.includes("forbidden") ||
        lowerMessage.includes("403") ||
        lowerMessage.includes("auth")) {
      return OutcomeCategory.NON_RETRYABLE;
    }

    // Validation errors - not retryable
    if (lowerMessage.includes("invalid") ||
        lowerMessage.includes("validation") ||
        lowerMessage.includes("bad request") ||
        lowerMessage.includes("400")) {
      return OutcomeCategory.NON_RETRYABLE;
    }

    // Default: not retryable (fail fast for unknown errors)
    return OutcomeCategory.NON_RETRYABLE;
  }

  /**
   * Execute an operation with retry logic and transaction-log integration.
   * @param {Object} op - Operation object.
   * @returns {Promise<Object>} Execution result.
   */
  async function _executeWithRetry(op) {
    const maxRetries = op.maxRetries ?? _DEFAULTS.maxRetries;
    let lastError = null;
    let transactionId = null;

    // Create transaction record if transaction log is available
    if (_transactionLog) {
      try {
        transactionId = await _transactionLog.begin({
          operationId: op.id || `${op.type}:${op.key}`,
          operationType: op.type,
          documentIdentity: {
            documentKey: op.key,
            zoteroKey: op.doc?.zoteroItemKey || op.doc?.zoteroAttachmentKey || null,
            rmDocumentId: op.doc?.rmDocumentId || null,
          },
          preconditions: { type: op.type, key: op.key },
        });
        await _transactionLog.flush?.();
      } catch (e) {
        _logger.error(`Failed to create durable transaction record: ${e.message}`);
        throw e;
      }
    }

    try {
      // Transition to started in transaction log
      if (transactionId) {
        try { await _transactionLog.start(transactionId); } catch (e) { throw e; }
        await _transactionLog.flush?.();
      }

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        // Check cancellation before each attempt
        if (_abortRequested) {
          const cancelError = new Error("Operation cancelled");
          cancelError.code = "CANCELLED";
          if (transactionId) {
            try { await _transactionLog.fail(transactionId, cancelError); } catch (e) { /* preserve cancellation */ }
          }
          throw cancelError;
        }

        try {
          if (transactionId && attempt === 0) {
            if (op.type === "pullPdf") {
              await _transactionLog.beginLocalMutation(transactionId, {
                targetPath: op.doc?.localPath || null,
              });
            } else {
              await _transactionLog.beginRemoteMutation(transactionId, {
                kind: op.type,
                rmDocumentId: op.doc?.rmDocumentId || null,
                documentKey: op.key,
              });
            }
            await _transactionLog.flush?.();
          }

          const result = await _executeOperation(op);
          if (!result || result.type === "failed" || result.success === false) {
            const outcomeError = new Error(result?.error || `${op.type} returned a failed outcome`);
            outcomeError.code = result?.code || "OPERATION_FAILED";
            outcomeError.retryable = result?.retryable === true;
            outcomeError.recoveryData = result?.recoveryData || null;
            throw outcomeError;
          }
          if (result.type === "conflict" || result.type === "user_action_required") {
            const conflictError = new Error(result.error || `${op.type} requires conflict resolution`);
            conflictError.code = "CONFLICT";
            throw conflictError;
          }
          if (result.type === "skipped") {
            const skippedError = new Error(result.reason || `${op.type} was skipped`);
            skippedError.code = "SKIPPED";
            throw skippedError;
          }

          if (transactionId && op.type === "pullPdf" && result.backupPath) {
            await _transactionLog.beginLocalMutation(transactionId, {
              backupPath: result.backupPath,
              targetPath: op.doc?.localPath || null,
            });
            await _transactionLog.flush?.();
          }

          try {
            await _commitDocumentState(op, result);
          } catch (commitError) {
            commitError.code = "STATE_COMMIT_FAILED";
            commitError.retryable = false;
            commitError.recoveryData = {
              kind: op.type === "pullPdf"
                ? "local_pdf_replacement"
                : "remote_state_commit",
              documentKey: op.key,
              rmDocumentId: result.rmDocumentId || op.doc?.rmDocumentId || null,
              previousRmDocumentId: result.previousRmDocumentId || null,
              localPath: op.doc?.localPath || null,
              backupPath: result.backupPath || null,
              result,
            };
            throw commitError;
          }

          // Mark as executed for idempotency
          _markOperationExecuted(op);

          // Verify postconditions and commit in transaction log
          if (transactionId) {
            try {
              await _transactionLog.verifyPostconditions(transactionId, { result });
              await _transactionLog.flush?.();
              await _transactionLog.commit(transactionId, { lastResult: result });
              await _transactionLog.flush?.();
            } catch (e) {
              e.code = "STATE_COMMIT_FAILED";
              e.retryable = false;
              e.recoveryData = {
                kind: op.type === "pullPdf"
                  ? "local_pdf_replacement"
                  : "remote_state_commit",
                documentKey: op.key,
                rmDocumentId: result.rmDocumentId || op.doc?.rmDocumentId || null,
                previousRmDocumentId: result.previousRmDocumentId || null,
                localPath: op.doc?.localPath || null,
                backupPath: result.backupPath || null,
                result,
              };
              throw e;
            }
          }

          if (attempt > 0) {
            _logger.info(`Operation ${op.type}:${op.key} succeeded on attempt ${attempt + 1}`);
          }

          return result;
        } catch (error) {
          lastError = error;
          if (transactionId && error.recoveryData) {
            if (error.recoveryData.kind === "local_pdf_replacement") {
              await _transactionLog.beginLocalMutation(transactionId, error.recoveryData);
            } else {
              await _transactionLog.beginRemoteMutation(transactionId, error.recoveryData);
            }
            await _transactionLog.flush?.();
            await _transactionLog.requireRecovery(transactionId);
            await _transactionLog.flush?.();
            error.transactionId = transactionId;
            throw error;
          }
          const isRetryable = _isRetryableError(error);

          if (!isRetryable || attempt >= maxRetries) {
            _logger.error(`Operation ${op.type}:${op.key} failed after ${attempt + 1} attempt(s): ${error.message}`);

            // Mark transaction as failed
            if (transactionId) {
              try { await _transactionLog.fail(transactionId, error); } catch (e) { /* retain original */ }
              await _transactionLog.flush?.();
            }

            throw error;
          }

          const delay = _calculateRetryDelay(attempt, {
            baseDelay: op.retryDelay || _DEFAULTS.retryDelay,
            strategy: op.retryStrategy || RetryStrategy.EXPONENTIAL,
          });

          _logger.warn(`Operation ${op.type}:${op.key} attempt ${attempt + 1} failed (${error.message}), retrying in ${delay}ms`);
          await _sleep(delay);
        }
      }

      // Should not reach here, but just in case
      throw lastError;
    } catch (e) {
      // Ensure transaction is marked on any unexpected error path
      if (transactionId && _getTransactionStage(transactionId) === null) {
        try { await _transactionLog.fail(transactionId, e); } catch (inner) { /* retain original */ }
        try { await _transactionLog.flush?.(); } catch (inner) { /* retain original */ }
      }
      throw e;
    }
  }

  /**
   * Get the current transaction stage (for testing/inspection).
   * @param {string} id - Transaction ID.
   * @returns {string|null} Stage or null.
   */
  function _getTransactionStage(id) {
    if (!_transactionLog) return null;
    const record = _transactionLog.get(id);
    return record?.recoveryStatus || null;
  }

  /**
   * Execute a full sync plan.
   * Gate 4: Commit each verified document independently — do not use
   * `results.failed.length === 0` as the condition for saving.
   * @param {Object[]} operations - Operations from the planner.
   * @param {string[]} [conflicts] - Conflict keys to skip.
   * @returns {Promise<Object>} Execution results.
   */
  async function execute(operations, conflicts = []) {
    resetIdempotencyTracker();

    if (!operations || !Array.isArray(operations)) {
      return { success: [], failed: [], skipped: [], conflicts: [] };
    }

    const results = {
      success: [],
      failed: [],
      skipped: [],
      conflicts,
      cancelled: false,
    };
    const conflictKeys = new Set((conflicts || []).map(conflict =>
      typeof conflict === "string"
        ? conflict
        : conflict.key || conflict.documentId || conflict.documentKey
    ).filter(Boolean));

    _syncStartTime = Date.now();
    const totalOps = operations.length;

    // Emit sync start progress
    _emitProgress(ProgressType.SYNC_START, { totalOperations: totalOps });

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];

      // Check cancellation between operations
      if (_abortRequested) {
        results.cancelled = true;
        _logger.info("Sync cancelled, stopping operation execution");
        _emitProgress(ProgressType.CANCELLED, {
          current: i, total: totalOps, processed: results.success.length + results.failed.length + results.skipped.length
        });
        break;
      }

      // Skip conflicting documents
      if (conflictKeys.has(op.key)) {
        results.skipped.push({ key: op.key, reason: "conflict" });
        _emitProgress(ProgressType.OPERATION_END, {
          current: i + 1, total: totalOps, key: op.key, operationType: op.type, status: "skipped", reason: "conflict"
        });
        continue;
      }

      // Check for duplicate operations (idempotency)
      if (_isDuplicateOperation(op)) {
        _logger.info(`Skipping duplicate operation: ${op.type}:${op.key}`);
        results.skipped.push({ key: op.key, reason: "duplicate" });
        _emitProgress(ProgressType.OPERATION_END, {
          current: i + 1, total: totalOps, key: op.key, operationType: op.type, status: "skipped", reason: "duplicate"
        });
        continue;
      }

      // Validate preconditions before execution
      const preconditionCheck = _validatePreconditions(op);
      if (!preconditionCheck.valid) {
        _logger.warn(`Precondition failed for ${op.type}:${op.key}: ${preconditionCheck.reason}`);
        results.failed.push({ key: op.key, operation: op.type, error: `Precondition failed: ${preconditionCheck.reason}` });
        _emitProgress(ProgressType.OPERATION_END, {
          current: i + 1, total: totalOps, key: op.key, operationType: op.type, status: "failed", reason: preconditionCheck.reason
        });
        continue;
      }

      // Emit operation start progress
      _emitProgress(ProgressType.OPERATION_START, {
        current: i + 1, total: totalOps, key: op.key, operationType: op.type
      });

      try {
        const result = await _executeWithRetry(op);
        results.success.push({ key: op.key, operation: op.type, result });

        _emitProgress(ProgressType.OPERATION_END, {
          current: i + 1, total: totalOps, key: op.key, operationType: op.type, status: "success"
        });
      } catch (e) {
        _logger.error(`Failed to execute ${op.type} for ${op.key}: ${e.message}`);

        // Categorize the failure
        const category = _categorizeError(e);

        if (category === OutcomeCategory.CONFLICT) {
          results.skipped.push({ key: op.key, operation: op.type, reason: "conflict", error: e.message });
          results.conflicts.push({
            documentId: op.key,
            key: op.key,
            type: op.type === "updateAnnotations" ? "annotation_edit_conflict" : "sync",
            reason: e.message,
            snapshot: op.snapshot || null,
          });
        } else {
          results.failed.push({ key: op.key, operation: op.type, error: e.message });
        }

        // Record conflict if applicable
        if (op.doc) {
          try {
            await _conflictStore?.saveConflict({
              documentId: op.key,
              type: op.type === "updateAnnotations" ? "annotation_edit_conflict" : "sync",
              operation: op.type,
              error: e.message,
              reason: e.message,
              snapshot: op.snapshot || null,
              status: "pending",
              createdAt: new Date().toISOString(),
            });
          } catch (storeError) {
            _logger.warn(`Failed to record conflict for ${op.key}: ${storeError.message}`);
          }
        }

        _emitProgress(ProgressType.OPERATION_END, {
          current: i + 1, total: totalOps, key: op.key, operationType: op.type, status: "failed", error: e.message
        });
      }

      // Small delay between operations to avoid overwhelming the API
      await _sleep(100);
    }

    // Emit sync complete progress
    const elapsed = Date.now() - _syncStartTime;
    _emitProgress(ProgressType.SYNC_COMPLETE, {
      current: totalOps, total: totalOps, elapsed,
      summary: getSummary(results)
    });

    return results;
  }

  /**
   * Commit per-document state after a successful operation.
   * Gate 4: Each verified document is committed independently.
   * @param {Object} op - Operation object.
   * @param {Object} result - Execution result.
   * @returns {Promise<void>}
   */
  async function _commitDocumentState(op, result) {
    if (!_syncStore) throw new Error("Sync store is not configured");

    try {
      const docKey = op.key;
      const docData = op.doc || {};

      if (op.type === "deleteRemote") {
        const retained = {
          ...docData,
          managed: false,
          syncState: "trashed",
          lastSyncAt: new Date().toISOString(),
          rmDocumentId: result.rmDocumentId || docData.rmDocumentId || null,
          remoteRevision: result.rmRevision || result.remoteRevision || docData.remoteRevision || 0,
        };
        _syncStore.saveDocumentMapping(docKey, retained);
        await _syncStore.save();
        _logger.debug(`[sync-executor] Retained trashed mapping for ${docKey}`);
        return;
      }

      // Build the mapping data from operation result
      const mapping = {
        documentKey: docKey,
        libraryID: docData.libraryID ?? null,
        zoteroItemKey: docData.zoteroItemKey || null,
        zoteroAttachmentKey:
          docData.zoteroAttachmentKey || docData.attachmentKey || null,
        title: docData.title || null,
        filename: docData.filename || null,
        localPath: docData.localPath || null,
        rmFolderPath: docData.rmFolderPath || null,
        managed: docData.managed !== false,
        managementSource: docData.managementSource || null,
        sourceCollectionLibraryID: docData.sourceCollectionLibraryID || null,
        sourceCollectionKey: docData.sourceCollectionKey || null,
        rmDocumentId: result.rmDocumentId || docData.rmDocumentId || null,
        previousRmDocumentId: result.previousRmDocumentId || docData.previousRmDocumentId || null,
        zoteroHash: result.zoteroHash || docData.pdfSha256 || null,
        rmPdfHash: result.remotePdfHash || docData.rmPdfHash || null,
        lastRmExportHash:
          result.remotePdfHash ||
          result.zoteroHash ||
          docData.lastRmExportHash ||
          null,
        metadataFingerprint: docData.metadataFingerprint || null,
        annotationFingerprint: result.annotationFingerprint || docData.annotationFingerprint || null,
        lastRmLayerSignature:
          result.lastRmLayerSignature ||
          result.rmAnnotationFingerprint ||
          docData.lastRmLayerSignature ||
          null,
        rmUpdatedTime: result.remoteTimestamp || docData.rmUpdatedTime || null,
        lastSyncAt: new Date().toISOString(),
        syncState: "inactive",
        remoteRevision: result.rmRevision || result.remoteRevision || docData.remoteRevision || 0,
      };

      _syncStore.saveDocumentMapping(docKey, mapping);
      await _syncStore.save();

      // A successful retry clears any stale operational failure record that
      // may have been created by an earlier attempt for this document.
      await _conflictStore?.resolveConflict?.(docKey, {
        policy: "automatic_retry",
        operation: op.type,
      });

      _logger.debug(`[sync-executor] Per-document commit successful for ${docKey}`);
    } catch (e) {
      // Non-fatal: operation already succeeded, just the persistence failed.
      // A later recovery pass will handle this via transaction log.
      throw e;
    }
  }

  /**
   * Execute a single operation.
   * @param {Object} op - Operation object.
   * @returns {Promise<Object>} Result.
   */
  async function _executeOperation(op) {
    switch (op.type) {
      case "pushPdf":
        return await _documentSyncService.pushDocument(op.doc);
      case "initialUpload":
        // An initial upload can also be planned when a previously mapped
        // remote document was deleted. Do not let pushDocument see the stale
        // rmDocumentId and turn this into a replacement upload.
        if (_documentSyncService.initialUpload) {
          return await _documentSyncService.initialUpload(op.doc);
        }
        return await _documentSyncService.pushDocument(op.doc);
      case "updatePdf":
        // For updates, we need the full package — handled by pushDocument
        return await _documentSyncService.pushDocument(op.doc);
      case "pullPdf":
        return await _documentSyncService.pullDocument(op.doc);
      case "updateAnnotations":
        return await _documentSyncService.updateAnnotations(op.doc);
      case "updateMetadata":
        return await _documentSyncService.updateMetadata(op.doc);
      case "deleteRemote":
        return await _documentSyncService.deleteRemote(op.doc);
      case "restoreRemote":
        return await _documentSyncService.restoreRemote(op.doc);
      default:
        throw new Error(`Unknown operation type: ${op.type}`);
    }
  }

  /**
   * Execute a push-only sync.
   * @param {Object[]} operations - Push operations from the planner.
   * @returns {Promise<Object>} Execution results.
   */
  async function executePush(operations) {
    resetIdempotencyTracker();

    const pushOps = operations.filter((op) =>
      ["pushPdf", "initialUpload", "updatePdf", "updateMetadata", "restoreRemote", "deleteRemote"].includes(op.type)
    );
    return await execute(pushOps);
  }

  /**
   * Execute a pull-only sync.
   * @param {Object[]} operations - Pull operations from the planner.
   * @returns {Promise<Object>} Execution results.
   */
  async function executePull(operations) {
    resetIdempotencyTracker();

    const pullOps = operations.filter((op) =>
      ["pullPdf", "updateAnnotations"].includes(op.type)
    );
    return await execute(pullOps);
  }

  /**
   * Sleep for a specified duration.
   * @param {number} ms - Milliseconds to sleep.
   * @returns {Promise<void>}
   */
  function _sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Get execution summary.
   * @param {Object} results - Execution results object.
   * @returns {string} Summary string.
   */
  function getSummary(results) {
    const total = results.success.length + results.failed.length + results.skipped.length;
    return `${results.success.length}/${total} succeeded, ${results.failed.length} failed, ${results.skipped.length} skipped`;
  }

  /**
   * Get structured execution metrics.
   * @param {Object} results - Execution results object.
   * @returns {Object} Metrics object.
   */
  function getMetrics(results) {
    return {
      totalOperations: results.success.length + results.failed.length + results.skipped.length,
      successCount: results.success.length,
      failedCount: results.failed.length,
      skippedCount: results.skipped.length,
      conflictCount: results.conflicts?.length || 0,
    };
  }

  /**
   * Check if sync was cancelled.
   * @returns {boolean}
   */
  function isAborted() {
    return _abortRequested;
  }

  /**
   * Get idempotency tracker state (for testing).
   * @returns {Set<string>} Set of executed operation IDs.
   */
  function getIdempotencyState() {
    return new Set(_executedOperations);
  }

  return {
    init,
    execute,
    executePush,
    executePull,
    getSummary,
    getMetrics,
    getIdempotencyState,
    resetIdempotencyTracker,
    isAborted,
    // Abort control (exposed for sync-engine to trigger cancellation)
    setAbortRequested(flag) { _abortRequested = !!flag; },
    get AbortRequested() { return _abortRequested; },
    // Constants exposed for testing
    RetryStrategy,
    OutcomeCategory,
    ProgressType,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createSyncExecutor;
}
