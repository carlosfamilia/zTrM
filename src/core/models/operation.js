/**
 * src/core/models/operation.js — Canonical sync operation and result models.
 *
 * Defines shared operation types, operation DTOs, and operation results used
 * consistently by the planner and executor.
 */

// ===== Operation Types (shared enum) =====
const OperationType = Object.freeze({
  INITIAL_UPLOAD: "initialUpload",
  UPDATE_PDF: "updatePdf",
  PULL_PDF: "pullPdf",
  UPDATE_METADATA: "updateMetadata",
  UPDATE_ANNOTATIONS: "updateAnnotations",
  DELETE_REMOTE: "deleteRemote",
  RESTORE_REMOTE: "restoreRemote",
});

// ===== Operation Result Status =====
const OperationResultStatus = Object.freeze({
  SUCCESS: "success",
  FAILURE: "failure",
  SKIPPED: "skipped",
  CONFLICT: "conflict",
});

/**
 * Create a canonical sync operation DTO.
 * @param {Object} options - Operation parameters.
 * @param {string} options.id - Unique operation ID.
 * @param {string} options.type - Operation type from OperationType enum.
 * @param {string} options.documentKey - Document identifier.
 * @param {Object} [options.localSnapshot] - LocalDocumentSnapshot.
 * @param {Object} [options.remoteSnapshot] - RemoteDocumentSnapshot.
 * @param {Object} [options.committedState] - CommittedDocumentState.
 * @param {Object} [options.expectedPreconditions] - Expected preconditions.
 * @param {Object} [options.payload] - Additional payload data.
 * @returns {Object} Frozen operation DTO.
 */
function createOperation({ id, type, documentKey, localSnapshot, remoteSnapshot, committedState, expectedPreconditions, payload, doc, snapshot } = {}) {
  if (!id || !type || !documentKey) {
    throw new Error("Operation requires id, type, and documentKey");
  }

  if (!Object.values(OperationType).includes(type)) {
    throw new Error(`Unknown operation type: ${type}`);
  }

  const effectiveSnapshot = snapshot || {
    zotero: localSnapshot || {},
    remarkable: remoteSnapshot || {},
    committedState: committedState || {},
  };
  const effectiveDoc = doc || {
    ...(committedState || {}),
    ...(localSnapshot || {}),
    rmDocumentId: committedState?.rmDocumentId || remoteSnapshot?.rmDocumentId || null,
  };
  return Object.freeze({
    id,
    type,
    key: documentKey,
    documentKey,
    doc: Object.freeze({ ...effectiveDoc }),
    snapshot: Object.freeze({ ...effectiveSnapshot }),
    localSnapshot: localSnapshot ? Object.freeze({ ...localSnapshot }) : null,
    remoteSnapshot: remoteSnapshot ? Object.freeze({ ...remoteSnapshot }) : null,
    committedState: committedState ? Object.freeze({ ...committedState }) : null,
    expectedPreconditions: expectedPreconditions ? Object.freeze({ ...expectedPreconditions }) : null,
    payload: payload ? Object.freeze({ ...payload }) : Object.freeze({}),
  });
}

/**
 * Create an operation result record.
 * @param {Object} options - Result parameters.
 * @param {string} options.operationId - ID of the operation this result is for.
 * @param {string} options.status - Result status (success, failure, skipped, conflict).
 * @param {string} [options.documentKey] - Document key.
 * @param {Error} [options.error] - Error if failed.
 * @param {Object} [options.metadata] - Additional result metadata.
 * @returns {Object} Frozen operation result.
 */
function createOperationResult({ operationId, status, documentKey, error, metadata } = {}) {
  if (!operationId || !status) {
    throw new Error("OperationResult requires operationId and status");
  }

  if (!Object.values(OperationResultStatus).includes(status)) {
    throw new Error(`Unknown result status: ${status}`);
  }

  return Object.freeze({
    operationId,
    status,
    documentKey: documentKey || null,
    error: error ? { name: error.name, code: error.code, message: error.message, diagnostic: error.diagnostic } : null,
    metadata: metadata ? Object.freeze({ ...metadata }) : Object.freeze({}),
  });
}

/**
 * Get the priority for an operation type (lower = higher priority).
 * @param {string} operationType - Operation type string.
 * @returns {number} Priority value (0 = highest).
 */
function operationPriority(operationType) {
  const priority = Object.freeze({
    [OperationType.INITIAL_UPLOAD]: 0,
    [OperationType.UPDATE_PDF]: 1,
    [OperationType.PULL_PDF]: 2,
    [OperationType.UPDATE_METADATA]: 3,
    [OperationType.UPDATE_ANNOTATIONS]: 4,
    [OperationType.RESTORE_REMOTE]: 5,
    [OperationType.DELETE_REMOTE]: 6,
  });

  return priority[operationType] ?? Number.MAX_SAFE_INTEGER;
}

/**
 * Sort operations by priority (in-place).
 * @param {Object[]} operations - Array of operation DTOs.
 * @returns {Object[]} Sorted array (same reference).
 */
function sortOperationsByPriority(operations) {
  operations.sort((a, b) =>
    operationPriority(a.type) - operationPriority(b.type)
  );
  return operations;
}

/**
 * Check if an operation result indicates success.
 * @param {Object} result - Operation result.
 * @returns {boolean}
 */
function isOperationSuccess(result) {
  return result?.status === OperationResultStatus.SUCCESS;
}

/**
 * Check if an operation result indicates a conflict.
 * @param {Object} result - Operation result.
 * @returns {boolean}
 */
function isOperationConflict(result) {
  return result?.status === OperationResultStatus.CONFLICT;
}

/**
 * Check if an operation result indicates failure.
 * @param {Object} result - Operation result.
 * @returns {boolean}
 */
function isOperationFailure(result) {
  return result?.status === OperationResultStatus.FAILURE;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    OperationType,
    OperationResultStatus,
    createOperation,
    createOperationResult,
    operationPriority,
    sortOperationsByPriority,
    isOperationSuccess,
    isOperationConflict,
    isOperationFailure,
  };
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  Object.assign(globalThis.zTrMModules, {
    OperationType,
    OperationResultStatus,
    createOperation,
    createOperationResult,
    operationPriority,
    sortOperationsByPriority,
  });
}
