/**
 * src/core/transaction-log.js — Persistent transaction log for zTrM sync operations.
 *
 * Tracks the lifecycle of each sync operation with explicit stages, enabling
 * recovery from interruptions and providing auditability. Persists to disk via
 * json-store for crash recovery.
 */

/**
 * Transaction stage constants.
 */
const STAGES = Object.freeze({
  PLANNED: "planned",
  STARTED: "started",
  LOCAL_MUTATION_STARTED: "local_mutation_started",
  REMOTE_MUTATION_STARTED: "remote_mutation_started",
  POSTCONDITION_VERIFIED: "postcondition_verified",
  STATE_COMMITTED: "state_committed",
  FAILED: "failed",
  RECOVERY_REQUIRED: "recovery_required",
  RECOVERED: "recovered",
});

/**
 * Create a transaction log instance.
 * @param {Object} logger - Logger instance.
 * @param {Object} [options] - Log options.
 * @param {string} [options.filePath] - Path to persist transactions (optional, in-memory if omitted).
 * @param {Object} [options.jsonStoreFactory] - Factory function to create json-store instances.
 * @param {Function} [options.fileExists] - Async file-existence adapter.
 * @param {Object} [options.stateStore] - Initialized sync-state store.
 * @param {string} [options.stateKey="transactionLog.transactions"] - State-store key path.
 * @returns {Object} Transaction log instance.
 */
function createTransactionLog(logger, options = {}) {
  const filePath = options.filePath || null;
  const jsonStoreFactory = options.jsonStoreFactory || null;
  const fileExists = options.fileExists ||
    (typeof IOUtils !== "undefined"
      ? path => IOUtils.exists(path)
      : null);
  const stateStore = options.stateStore || null;
  const stateKey = options.stateKey || "transactionLog.transactions";

  let _transactions = new Map();
  let _persistentStore = null;
  let _initialized = false;
  let _pendingPersist = Promise.resolve();
  let _persistError = null;

  /**
   * Initialize the log (load from disk if persistent).
   * @param {Object} [storeOptions] - Options for json-store factory.
   * @returns {Promise<void>}
   */
  async function init(storeOptions = {}) {
    if (stateStore) {
      if (
        typeof stateStore.isInitialized === "function" &&
        !stateStore.isInitialized()
      ) {
        throw new Error("Transaction state store must be initialized first");
      }

      _persistentStore = {
        get(key, defaultValue) {
          if (key !== "transactions") return defaultValue;
          return stateStore.get(stateKey, defaultValue);
        },
        set(key, value) {
          if (key === "transactions") stateStore.set(stateKey, value);
        },
        save() {
          return stateStore.save();
        },
      };

      const stored = _persistentStore.get("transactions", {});
      for (const [id, record] of Object.entries(stored)) {
        _transactions.set(id, record);
      }
      if (_transactions.size > 0) {
        logger.debug(
          `Transaction log loaded ${_transactions.size} records from sync state`
        );
      }
    } else if (filePath && jsonStoreFactory) {
      try {
        let effectiveStoreOptions = storeOptions;
        if (fileExists && !(await fileExists(filePath))) {
          // Zotero's generic JSON boundary can emit an anonymous line-0
          // exception when probing this absent first-run file from its
          // sandbox. Reuse the proven outer existence check and seed a fully
          // initialized empty store without a redundant read.
          effectiveStoreOptions = {
            ...storeOptions,
            initialData: { transactions: {} },
          };
        }

        _persistentStore = jsonStoreFactory(filePath, effectiveStoreOptions);
        await _persistentStore.init();
        const stored = _persistentStore.get("transactions", {});
        for (const [id, record] of Object.entries(stored)) {
          _transactions.set(id, record);
        }
        if (_transactions.size > 0) {
          logger.debug(`Transaction log loaded ${_transactions.size} records from disk`);
        }
      } catch (e) {
        logger.warn(`Failed to load transaction log from ${filePath}: ${e.message}, starting fresh`);
      }
    }

    _initialized = true;
  }

  function isInitialized() {
    return _initialized;
  }

  /**
   * Persist all transactions to disk.
   * @returns {Promise<void>}
   */
  async function _persist() {
    if (!_persistentStore) return;

    const data = {};
    for (const [id, record] of _transactions) {
      data[id] = record;
    }

    try {
      _persistentStore.set("transactions", data);
      await _persistentStore.save();
    } catch (e) {
      logger.error(`Failed to persist transaction log: ${e.message}`);
      throw e;
    }
  }

  function _schedulePersist() {
    _pendingPersist = _pendingPersist
      .then(() => _persist())
      .catch(error => {
        _persistError = error;
      });
  }

  async function flush() {
    await _pendingPersist;
    if (_persistError) {
      const error = _persistError;
      _persistError = null;
      throw error;
    }
  }

  /**
   * Create a new transaction record.
   * @param {Object} spec - Transaction specification.
   * @returns {string} Transaction ID.
   */
  function begin(spec) {
    const id = _generateId();

    const record = {
      transactionId: id,
      operationId: spec.operationId || null,
      operationType: spec.operationType || null,
      documentIdentity: spec.documentIdentity || null,
      preconditions: spec.preconditions || {},
      localBackupPath: null,
      temporaryFilePath: null,
      localOperationState: null,
      remoteOperationState: null,
      postconditionState: null,
      committedState: null,
      recoveryStatus: STAGES.PLANNED,
      failureDetails: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    _transactions.set(id, record);
    logger.debug(`Transaction ${id} created: ${spec.operationType || "unknown"}`);

    _schedulePersist();

    return id;
  }

  /**
   * Transition a transaction to the "started" stage.
   * @param {string} id - Transaction ID.
   */
  function start(id) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.STARTED;
    record.updatedAt = new Date().toISOString();

    logger.debug(`Transaction ${id} started`);
    _schedulePersist();
  }

  /**
   * Mark local mutation as started.
   * @param {string} id - Transaction ID.
   * @param {Object} options - Local mutation details.
   */
  function beginLocalMutation(id, options = {}) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.LOCAL_MUTATION_STARTED;
    record.localBackupPath = options.backupPath || null;
    record.temporaryFilePath = options.tempPath || null;
    record.localOperationState = { ...options };
    record.updatedAt = new Date().toISOString();

    logger.debug(`Transaction ${id} local mutation started`);
    _schedulePersist();
  }

  /**
   * Mark remote mutation as started.
   * @param {string} id - Transaction ID.
   * @param {Object} state - Remote operation state.
   */
  function beginRemoteMutation(id, state = {}) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.REMOTE_MUTATION_STARTED;
    record.remoteOperationState = state;
    record.updatedAt = new Date().toISOString();

    logger.debug(`Transaction ${id} remote mutation started`);
    _schedulePersist();
  }

  /**
   * Mark postconditions as verified.
   * @param {string} id - Transaction ID.
   * @param {Object} state - Verified postcondition state.
   */
  function verifyPostconditions(id, state = {}) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.POSTCONDITION_VERIFIED;
    record.postconditionState = state;
    record.updatedAt = new Date().toISOString();

    logger.debug(`Transaction ${id} postconditions verified`);
    _schedulePersist();
  }

  /**
   * Commit the transaction state.
   * @param {string} id - Transaction ID.
   * @param {Object} state - Committed state to persist.
   */
  function commit(id, state = {}) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.STATE_COMMITTED;
    record.committedState = state;
    record.updatedAt = new Date().toISOString();

    logger.debug(`Transaction ${id} committed`);
    _schedulePersist();
  }

  /**
   * Mark a transaction as failed.
   * @param {string} id - Transaction ID.
   * @param {Error|string} error - Failure reason.
   */
  function fail(id, error) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.FAILED;
    record.failureDetails = error instanceof Error ? {
      message: error.message,
      code: error.code || "UNKNOWN",
      stack: error.stack,
    } : { message: String(error), code: "UNKNOWN" };
    record.updatedAt = new Date().toISOString();

    logger.error(`Transaction ${id} failed: ${record.failureDetails.message}`);
    _schedulePersist();
  }

  /**
   * Mark a transaction as requiring recovery.
   * @param {string} id - Transaction ID.
   */
  function requireRecovery(id) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.RECOVERY_REQUIRED;
    record.updatedAt = new Date().toISOString();

    logger.warn(`Transaction ${id} requires recovery`);
    _schedulePersist();
  }

  /**
   * Mark a transaction as recovered.
   * @param {string} id - Transaction ID.
   */
  function recover(id) {
    const record = _getRecord(id);
    if (!record) throw new Error(`Transaction ${id} not found`);

    record.recoveryStatus = STAGES.RECOVERED;
    record.updatedAt = new Date().toISOString();

    logger.info(`Transaction ${id} recovered`);
    _schedulePersist();
  }

  /**
   * Get a transaction record by ID.
   * @param {string} id - Transaction ID.
   * @returns {Object|null} Record or null.
   */
  function get(id) {
    return _transactions.get(id) || null;
  }

  /**
   * Get all incomplete transactions (not committed, failed, or recovered).
   * @returns {Object[]} Incomplete transaction records.
   */
  function getIncompleteTransactions() {
    const completeStages = [STAGES.STATE_COMMITTED, STAGES.FAILED, STAGES.RECOVERED];
    const incomplete = [];

    for (const [id, record] of _transactions) {
      if (!completeStages.includes(record.recoveryStatus)) {
        incomplete.push({ ...record, transactionId: id });
      }
    }

    return incomplete;
  }

  /**
   * Get all transactions for a document.
   * @param {string} documentId - Document identity key.
   * @returns {Object[]} Transaction records.
   */
  function getForDocument(documentId) {
    const results = [];

    for (const record of _transactions.values()) {
      if (record.documentIdentity?.documentKey === documentId ||
          record.documentIdentity?.zoteroKey === documentId ||
          record.documentIdentity?.rmDocumentId === documentId) {
        results.push({ ...record });
      }
    }

    return results;
  }

  /**
   * Remove completed transactions (cleanup).
   */
  function cleanup() {
    const completeStages = [STAGES.STATE_COMMITTED, STAGES.FAILED, STAGES.RECOVERED];

    for (const [id, record] of _transactions) {
      if (completeStages.includes(record.recoveryStatus)) {
        _transactions.delete(id);
      }
    }

    logger.debug(`Transaction log cleaned up`);
    _schedulePersist();
  }

  /**
   * Clear all transactions.
   */
  function clear() {
    _transactions.clear();
    logger.debug("Transaction log cleared");
    _schedulePersist();
  }

  /**
   * Get transaction count.
   * @returns {number}
   */
  function count() {
    return _transactions.size;
  }

  /**
   * Generate a unique transaction ID.
   * @returns {string}
   */
  function _generateId() {
    return `txn_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  /**
   * Get a transaction record or throw if not found.
   * @param {string} id - Transaction ID.
   * @returns {Object} Record.
   */
  function _getRecord(id) {
    const record = _transactions.get(id);
    if (!record) return null;
    return record;
  }

  /**
    * Analyze transactions needing recovery (includes incomplete + failed).
    * Returns an array of recovery suggestions based on transaction stage and actual state.
    * @param {Object} stateInspector - Object with methods to inspect local/remote state.
    * @param {Object} [stateInspector.fileExists] - Function(path) => boolean.
    * @param {Object} [stateInspector.operationCompleted] - Function(state) => boolean.
    * @param {Object} [stateInspector.checkRemoteState] - Function(docId) => Object|null.
    * @returns {Object[]} Recovery suggestions with confidence levels and action types.
    */
   function analyzeRecovery(stateInspector = {}) {
     // Include both incomplete AND failed transactions for recovery analysis
     const completeStages = [STAGES.STATE_COMMITTED, STAGES.RECOVERED];
     const allNeedingReview = [];

     for (const [id, record] of _transactions) {
       if (!completeStages.includes(record.recoveryStatus)) {
         allNeedingReview.push({ ...record, transactionId: id });
       }
     }

     const suggestions = [];

     for (const txn of allNeedingReview) {
       const suggestion = {
         transactionId: txn.transactionId,
         operationId: txn.operationId,
         operationType: txn.operationType,
         stage: txn.recoveryStatus,
         documentIdentity: txn.documentIdentity,
         localOperationState: txn.localOperationState || null,
         localBackupPath: txn.localBackupPath || null,
         temporaryFilePath: txn.temporaryFilePath || null,
         remoteOperationState: txn.remoteOperationState || null,
         failureDetails: txn.failureDetails || null,
         createdAt: txn.createdAt,
         updatedAt: txn.updatedAt,
         actions: [],
         confidence: "unknown",
         requiresUserReview: false,
       };

       switch (txn.recoveryStatus) {
         case STAGES.PLANNED:
           // Transaction was created but never started — safe to restart from beginning
           suggestion.actions.push({
             type: "retry",
             description: "Transaction was planned but never started. Safe to restart.",
             priority: "low",
           });
           suggestion.confidence = "high";
           break;

         case STAGES.STARTED:
           // Transaction started but no mutations yet — safe to retry from beginning
           suggestion.actions.push({
             type: "retry",
             description: "Transaction started but no mutations performed. Safe to restart.",
             priority: "medium",
           });
           suggestion.confidence = "high";
           break;

         case STAGES.LOCAL_MUTATION_STARTED: {
           // Local mutation started — check if backup exists and temp file is clean
           const backupExists = txn.localBackupPath
             ? (stateInspector.fileExists?.(txn.localBackupPath) ?? true)
             : true; // Assume backup is safe if no path recorded
           const tempFile = txn.temporaryFilePath
             ? (stateInspector.fileExists?.(txn.temporaryFilePath) ?? false)
             : false;

           if (backupExists && !tempFile) {
             suggestion.actions.push({
               type: "continue",
               description: "Local mutation appears complete (backup exists, no temp file). Continue to remote phase.",
               priority: "high",
             });
           } else if (backupExists && tempFile) {
             suggestion.actions.push({
               type: "cleanup",
               description: "Temporary file still exists. Remove it and continue to remote phase.",
               priority: "high",
             });
             suggestion.actions.push({
               type: "rollback",
               description: "If data is corrupted, restore from backup at: " + txn.localBackupPath,
               priority: "medium",
             });
           } else {
             suggestion.actions.push({
               type: "rollback",
               description: "No backup found. Manual intervention required to restore local state.",
               priority: "critical",
             });
             suggestion.requiresUserReview = true;
           }
           suggestion.confidence = backupExists ? "medium" : "low";
           break;
         }

         case STAGES.REMOTE_MUTATION_STARTED: {
           // Remote mutation started — check if operation completed on remote side
           let remoteCompleted = false;
           let remoteState = null;

           if (stateInspector.operationCompleted) {
             remoteCompleted = stateInspector.operationCompleted(txn.remoteOperationState);
           }

           if (stateInspector.checkRemoteState && txn.documentIdentity) {
             remoteState = stateInspector.checkRemoteState(
               txn.documentIdentity.zoteroKey || txn.documentIdentity.rmDocumentId
             );
           }

           if (remoteCompleted || (remoteState && remoteState.synced)) {
             suggestion.actions.push({
               type: "verify",
               description: "Remote operation appears complete. Verify postconditions and commit.",
               priority: "high",
             });
           } else {
             suggestion.actions.push({
               type: "retry",
               description: "Remote operation may be incomplete. Retry the remote operation.",
               priority: "high",
             });
             suggestion.actions.push({
               type: "cancel",
               description: "If remote state is inconsistent, cancel and rollback local changes.",
               priority: "medium",
             });
           }
           suggestion.confidence = remoteCompleted ? "high" : "medium";
           break;
         }

         case STAGES.POSTCONDITION_VERIFIED:
           // Postconditions verified but not committed — safe to commit
           suggestion.actions.push({
             type: "commit",
             description: "Postconditions verified but not committed. Safe to commit.",
             priority: "high",
           });
           suggestion.confidence = "high";
           break;

         case STAGES.FAILED:
           // Already failed — check failure details for guidance
           const failMsg = txn.failureDetails?.message || "Unknown error";
           suggestion.actions.push({
             type: "review",
             description: `Transaction failed: ${failMsg}. Review and decide next steps.`,
             priority: "medium",
           });
           suggestion.requiresUserReview = true;
           suggestion.confidence = "low";
           break;

         case STAGES.RECOVERY_REQUIRED:
           // Already marked for recovery — requires user review
           suggestion.actions.push({
             type: "review",
             description: "Transaction marked for recovery. Requires manual review.",
             priority: "high",
           });
           suggestion.requiresUserReview = true;
           suggestion.confidence = "low";
           break;

         default:
           suggestion.actions.push({
             type: "review",
             description: `Unknown transaction stage: ${txn.recoveryStatus}. Requires manual review.`,
             priority: "critical",
           });
           suggestion.requiresUserReview = true;
           suggestion.confidence = "low";
       }

       suggestions.push(suggestion);
     }

     return suggestions;
   }

  /**
    * Execute a recovery action for a transaction.
    * This is a helper that performs the state transitions; actual operation execution
    * (re-sync, rollback, etc.) is handled by the caller.
    * @param {string} transactionId - Transaction ID to recover.
    * @param {string} actionType - Action type: "commit", "rollback", "retry", "cancel".
    * @returns {{success: boolean, message: string}}
    */
   function executeRecoveryAction(transactionId, actionType) {
     const record = _transactions.get(transactionId);
     if (!record) {
       return { success: false, message: `Transaction ${transactionId} not found` };
     }

     switch (actionType) {
         case "commit":
           // Commit the transaction — mark as state_committed
           record.recoveryStatus = STAGES.STATE_COMMITTED;
           record.updatedAt = new Date().toISOString();
           _schedulePersist();
           logger.info(`Transaction ${transactionId} committed via recovery`);
           return { success: true, message: "Transaction committed" };

         case "rollback":
           // Rollback — mark as failed (caller handles actual data rollback)
           record.recoveryStatus = STAGES.FAILED;
           record.failureDetails = {
             message: "Rolled back during recovery",
             code: "RECOVERY_ROLLBACK",
           };
           record.updatedAt = new Date().toISOString();
           _schedulePersist();
           logger.warn(`Transaction ${transactionId} rolled back during recovery`);
           return { success: true, message: "Transaction marked as failed (rollback)" };

         case "retry":
           // Reset to planned for retry
           record.recoveryStatus = STAGES.PLANNED;
           record.updatedAt = new Date().toISOString();
           _schedulePersist();
           logger.info(`Transaction ${transactionId} reset to planned for retry`);
           return { success: true, message: "Transaction reset to planned" };

         case "cancel":
           // Cancel — mark as failed with specific code
           record.recoveryStatus = STAGES.FAILED;
           record.failureDetails = {
             message: "Cancelled during recovery",
             code: "RECOVERY_CANCEL",
           };
           record.updatedAt = new Date().toISOString();
           _schedulePersist();
           logger.warn(`Transaction ${transactionId} cancelled during recovery`);
           return { success: true, message: "Transaction cancelled" };

         default:
           return { success: false, message: `Unknown action type: ${actionType}` };
     }
   }

  /**
    * Get summary of recovery needs (includes incomplete + failed).
    * @returns {Object} Recovery summary with counts by stage and confidence.
    */
   function getRecoverySummary() {
     // Include both incomplete AND failed transactions for recovery summary
     const completeStages = [STAGES.STATE_COMMITTED, STAGES.RECOVERED];
     const allNeedingReview = [];

     for (const [id, record] of _transactions) {
       if (!completeStages.includes(record.recoveryStatus)) {
         allNeedingReview.push({ ...record, transactionId: id });
       }
     }

     const summary = {
       totalIncomplete: allNeedingReview.length,
       byStage: {},
       byConfidence: { high: 0, medium: 0, low: 0, unknown: 0 },
       requiresUserReview: 0,
     };

     for (const txn of allNeedingReview) {
       summary.byStage[txn.recoveryStatus] = (summary.byStage[txn.recoveryStatus] || 0) + 1;
       if (txn.recoveryStatus === STAGES.RECOVERY_REQUIRED || txn.recoveryStatus === STAGES.FAILED) {
         summary.requiresUserReview++;
       }
     }

     return summary;
   }

  /**
   * Get all stage constants (for external access).
   * @returns {Object} Stage constants.
   */
  function getStages() {
    return STAGES;
  }

  return {
    begin,
    start,
    beginLocalMutation,
    beginRemoteMutation,
    verifyPostconditions,
    commit,
    fail,
    requireRecovery,
    recover,
    get,
    getIncompleteTransactions,
    getForDocument,
    cleanup,
    clear,
    count,
    init,
    isInitialized,
    flush,
    analyzeRecovery,
    executeRecoveryAction,
    getRecoverySummary,
    getStages,
  };
}

// Export stage constants for external access (fixes CJS/ESM boundary issue)
createTransactionLog.STAGES = STAGES;

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createTransactionLog;
}
