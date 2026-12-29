/**
 * src/sync/sync-planner.js — Sync planning for zTrM.
 *
 * Analyzes document snapshots and produces an ordered list of sync operations
 * with conflict detection, preconditions, and postconditions.
 */

/**
 * Operation types:
 * - noOp: No operation needed (unchanged)
 * - initialUpload: New local document → upload to RM
 * - updatePdf: Existing mapped doc, push PDF update
 * - pullPdf: Remote-only change, pull to Zotero
 * - updateMetadata: Push metadata/title changes
 * - updateAnnotations: Export/import annotations
 * - deleteRemote: Local deletion, remove from RM
 * - skip: Skip due to user action required
 */

/**
 * Create a sync planner.
 * @param {Object} logger - Logger instance.
 * @param {Object} conflictDetector - Conflict detector instance.
 * @returns {Object} Sync planner instance.
 */
function createSyncPlanner(logger, conflictDetector) {
  let _logger = logger;
  let _conflictDetector = conflictDetector;

  /**
   * Initialize the planner with config.
   * @param {Object} [config] - Configuration object.
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
    if (config?.conflictDetector) _conflictDetector = config.conflictDetector;
  }

  /**
   * Plan a full sync cycle from snapshots.
   * @param {Object} options - Planning options.
   * @param {Array} options.zoteroSnapshots - Array of Zotero document snapshots.
   * @param {Array} options.rmSnapshots - Array of reMarkable document snapshots.
   * @param {Object} options.committedState - Committed sync state map (key → state).
   * @param {Object} options.unresolvedConflicts - Existing unresolved conflicts.
   * @param {Object} options.config - Validated sync configuration.
   * @returns {{ operations: Object[], conflicts: Object[], unchanged: string[], warnings: Object[], skipped: string[], userActions: Object[] }}
   */
  function planSync(options) {
    const { zoteroSnapshots = [], rmSnapshots = [], committedState = {}, unresolvedConflicts = [], config = {} } = options;

    const operations = [];
    const conflicts = [];
    const unchanged = [];
    const warnings = [];
    const skipped = [];
    const userActions = [];

    // Build combined snapshots keyed by Zotero identity
    const combinedSnapshots = _buildCombinedSnapshots(
      zoteroSnapshots, rmSnapshots, committedState
    );

    // Check for duplicate remote mappings across all documents
    const dupResult = _conflictDetector.detectDuplicateMappings(
      Object.values(combinedSnapshots)
    );
    if (dupResult.hasConflict) {
      for (const dup of dupResult.details) {
        conflicts.push({
          type: "duplicate_remote_mapping",
          reason: dupResult.reason,
          details: dup,
        });
      }
    }

    // Process each document
    for (const [key, snapshot] of Object.entries(combinedSnapshots)) {
      const result = _planDocumentSync(
        key,
        snapshot,
        unresolvedConflicts[key],
        config.annotationResolution || null
      );

      switch (result.category) {
        case "operation":
          operations.push(_canonicalizeOperation(result.operation));
          break;
        case "conflict":
          conflicts.push(...result.conflicts.map(conflict => ({
            ...conflict,
            key: conflict.key || key,
            documentId: conflict.documentId || conflict.key || key,
            snapshot,
          })));
          break;
        case "unchanged":
          unchanged.push(key);
          break;
        case "warning":
          warnings.push(...result.warnings);
          break;
        case "skip":
          skipped.push(...result.skipped);
          break;
        case "userAction":
          userActions.push(...result.userActions);
          break;
      }
    }

    // Sort operations by priority: initialUpload → updatePdf → pullPdf → updateMetadata → updateAnnotations
    const order = { initialUpload: 0, updatePdf: 1, pullPdf: 2, updateMetadata: 3, updateAnnotations: 4, restoreRemote: 5 };
    operations.sort((a, b) => (order[a.type] ?? 99) - (order[b.type] ?? 99));

    return { operations, conflicts, unchanged, warnings, skipped, userActions };
  }

  function _canonicalizeOperation(operation) {
    const snapshot = operation.snapshot || {};
    const localSnapshot = snapshot.zotero || {};
    const remoteSnapshot = snapshot.remarkable || {};
    const committedState = snapshot.committedState || {};
    const documentKey = operation.key;
    const doc = {
      ...committedState,
      ...localSnapshot,
      documentKey,
      rmDocumentId: committedState.rmDocumentId || remoteSnapshot.rmDocumentId || remoteSnapshot.id || null,
      rmUpdatedTime: remoteSnapshot.updatedTime || remoteSnapshot.updatedAt || committedState.rmUpdatedTime || null,
      plannedRmRevision: remoteSnapshot.revision || null,
      annotationDirection: operation.annotationDirection || null,
      annotationResolution: operation.annotationResolution || null,
      rewriteAnnotations: operation.rewriteAnnotations === true,
    };
    const factory = globalThis.zTrMModules?.createOperation;
    if (factory) {
      return factory({
        id: `${operation.type}:${documentKey}`,
        type: operation.type,
        documentKey,
        localSnapshot,
        remoteSnapshot,
        committedState,
        expectedPreconditions: operation.preconditions,
        payload: { postconditions: operation.postconditions },
        doc,
        snapshot,
      });
    }
    return {
      ...operation,
      id: `${operation.type}:${documentKey}`,
      documentKey,
      doc,
    };
  }

  /**
   * Plan a push-only sync.
   * @param {Object} options - Planning options.
   * @param {Array} options.zoteroSnapshots - Zotero snapshots.
   * @param {Object} options.committedState - Committed sync state map.
   * @returns {{ operations: Object[], conflicts: Object[], warnings: Object[] }}
   */
  function planPush(options) {
    const result = planSync({ ...options, direction: "push" });
    // Filter to only push operations
    const pushOps = result.operations.filter(op =>
      ["initialUpload", "updatePdf", "updateMetadata", "restoreRemote", "deleteRemote"].includes(op.type) ||
      (op.type === "updateAnnotations" &&
        op.doc?.annotationDirection === "zotero_to_remarkable")
    );
    return { operations: pushOps, conflicts: result.conflicts, warnings: result.warnings };
  }

  /**
   * Plan a pull-only sync.
   * @param {Object} options - Planning options.
   * @param {Array} options.rmSnapshots - reMarkable snapshots.
   * @param {Object} options.committedState - Committed sync state map.
   * @returns {{ operations: Object[], conflicts: Object[], warnings: Object[] }}
   */
  function planPull(options) {
    const result = planSync({ ...options, direction: "pull" });
    // Filter to only pull operations
    const pullOps = result.operations.filter(op =>
      op.type === "pullPdf" ||
      (op.type === "updateAnnotations" &&
        op.doc?.annotationDirection === "remarkable_to_zotero")
    );
    return { operations: pullOps, conflicts: result.conflicts, warnings: result.warnings };
  }

  /**
   * Plan sync for a single document.
   * @param {string} key - Document identity key.
   * @param {Object} snapshot - Combined snapshot.
   * @param {Object} [existingConflict] - Existing unresolved conflict for this document.
   * @returns {Object} Planning result with category and relevant data.
   */
  function _planDocumentSync(key, snapshot, existingConflict, annotationResolution = null) {
    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;
    const committed = snapshot.committedState;

    // Check for existing unresolved conflict — defer to user
    if (
      existingConflict &&
      ["pending", "deferred", "unresolved", "pending_review"].includes(
        String(existingConflict.status || "").toLowerCase()
      ) &&
      // A previously recorded conflict can outlive the remote document. In
      // that case the deleted marker is authoritative: the old RM identity
      // cannot be resolved, so the local PDF must be uploaded again.
      !(committed.rmDocumentId && zotero.pdfSha256 && rm.deleted === true)
    ) {
      return {
        category: "conflict",
        conflicts: [{ type: existingConflict.type, reason: "existing_unresolved_conflict", conflictId: existingConflict.conflictId }],
      };
    }

    // Check for ambiguous multiple PDF selection first
    const ambigResult = _conflictDetector.detectAmbiguousPdfSelection(zotero);
    if (ambigResult.hasConflict) {
      return {
        category: "userAction",
        userActions: [{ key, type: ambigResult.type, reason: ambigResult.reason, details: ambigResult.details }],
      };
    }

    // Case 1: New local document (no remote mapping) — initial upload
    if (!committed.rmDocumentId && zotero.pdfSha256) {
      // Check if remote document with same identity already exists (duplicate detection)
      const rmDocWithSameHash = snapshot.remarkable.pdfHash &&
        committed.zoteroHash &&
        _compareHashes(zotero.pdfSha256, committed.zoteroHash);

      return {
        category: "operation",
        operation: {
          type: "initialUpload",
          key,
          snapshot,
          preconditions: {
            localPdfExists: !!zotero.localPath,
            localPdfHashMatches: true,
            rmAccountAuthenticated: true,
            destinationFolderResolved: !!rm.folderId || !committed.collectionFolderPath,
          },
          postconditions: {
            rmDocumentIdSet: true,
            rmRevisionUpdated: true,
            mappingPersisted: true,
          },
        },
      };
    }

    // A document re-added to the Zotero collection can reuse its retained
    // reMarkable identity by moving the existing Trash item back to the
    // configured destination folder.
    if (committed.rmDocumentId && committed.syncState === "pending_restore" && zotero.pdfSha256) {
      return {
        category: "operation",
        operation: {
          type: "restoreRemote",
          key,
          snapshot,
          preconditions: {
            localPdfExists: !!zotero.localPath,
            localPdfHashMatches: true,
            rmAccountAuthenticated: true,
          },
          postconditions: {
            rmDocumentIdSet: true,
            rmRevisionUpdated: true,
            mappingPersisted: true,
          },
        },
      };
    }

    // Case 2: Both sides have content — check for changes and conflicts
    if (committed.rmDocumentId && zotero.pdfSha256) {
      if (rm.deleted === true) {
        return {
          // The local PDF is still present and remains enrolled in the
          // reMarkable Zotero collection, so deletion on RM is equivalent to
          // losing the remote copy. Recreate it instead of waiting for a
          // manual action that can never be completed by normal sync.
          category: "operation",
          operation: {
            type: "initialUpload",
            key,
            snapshot,
            preconditions: {
              localPdfExists: !!zotero.localPath,
              localPdfHashMatches: true,
              rmAccountAuthenticated: true,
              destinationFolderResolved: true,
            },
            postconditions: {
              rmDocumentIdSet: true,
              rmRevisionUpdated: true,
              mappingPersisted: true,
            },
          },
        };
      }

      // Check all conflict types
      const allConflicts = _conflictDetector.detectAllConflicts(snapshot);

      if (allConflicts.summary?.hasPdfConflict) {
        return {
          category: "conflict",
          conflicts: allConflicts.conflicts.map(c => ({
            key, type: c.type, reason: c.reason,
          })),
        };
      }

      if (allConflicts.summary?.hasDeletionConflict) {
        return {
          category: "conflict",
          conflicts: allConflicts.conflicts.map(c => ({
            key, type: c.type, reason: c.reason,
          })),
        };
      }

      // Resolve annotation-only conflicts through the configured source of
      // truth. PDF and document deletion conflicts remain guarded above.
      if (allConflicts.summary?.hasAnnotationConflict &&
          ["prefer_zotero", "prefer_remarkable", "merge_annotations"]
            .includes(annotationResolution)) {
        return {
          category: "operation",
          operation: {
            type: "updateAnnotations",
            key,
            snapshot,
            annotationDirection: annotationResolution === "prefer_remarkable"
              ? "remarkable_to_zotero"
              : "zotero_to_remarkable",
            annotationResolution,
            preconditions: {
              localAnnotationFingerprint: zotero.annotationFingerprint || null,
              remoteAnnotationFingerprint: rm.annotationFingerprint || null,
            },
            postconditions: { annotationsConverged: true },
          },
        };
      }

      // Check for folder/collection move conflict
      const folderConflict = _conflictDetector.detectFolderCollectionMoveConflict(snapshot);
      if (folderConflict.hasConflict) {
        return {
          category: "conflict",
          conflicts: [{ key, type: folderConflict.type, reason: folderConflict.reason }],
        };
      }

      // No conflicts — determine what needs to be done
      const zoteroChanged = _compareHashes(zotero.pdfSha256, committed.zoteroHash);
      const rmChanged = _remoteChanged(rm, committed);

      // PDF content and annotations are independent channels. A reMarkable
      // document revision can change because a .rm layer changed while the PDF
      // blob remains byte-for-byte identical.
      if (!zoteroChanged && !rmChanged) {
        const annResult = _conflictDetector.detectAnnotationConflict(snapshot);
        if (annResult.hasConflict) {
          return {
            category: "conflict",
            conflicts: [{
              key,
              type: annResult.type,
              reason: annResult.reason,
            }],
          };
        }

        const zoteroAnnChanged = _compareValues(
          zotero.annotationFingerprint,
          committed.annotationFingerprint
        );
        const rmAnnChanged = _compareValues(
          rm.annotationFingerprint,
          committed.lastRmLayerSignature
        );
        if (zoteroAnnChanged || rmAnnChanged) {
          return {
            category: "operation",
            operation: {
              type: "updateAnnotations",
              key,
              snapshot,
              annotationDirection: zoteroAnnChanged
                ? "zotero_to_remarkable"
                : "remarkable_to_zotero",
              annotationResolution,
              preconditions: {
                localAnnotationFingerprint: zotero.annotationFingerprint || null,
                remoteAnnotationFingerprint: rm.annotationFingerprint || null,
              },
              postconditions: { annotationsConverged: true },
            },
          };
        }

        const zoteroMetaChanged = _compareValues(
          zotero.metadataFingerprint,
          committed.metadataFingerprint
        );
        if (zoteroMetaChanged) {
          return {
            category: "operation",
            operation: {
              type: "updateMetadata",
              key,
              snapshot,
              preconditions: { localTitleExists: !!zotero.title },
              postconditions: { remoteMetadataUpdated: true },
            },
          };
        }
        return { category: "unchanged" };
      }

      // Only Zotero changed — push PDF
      if (zoteroChanged && !rmChanged) {
        return {
          category: "operation",
          operation: {
            type: "updatePdf",
            key,
            snapshot,
            preconditions: {
              localPdfHashMatches: true,
              remoteFingerprintUnchanged: true,
              backupCreated: false, // executor responsibility
            },
            postconditions: {
              remotePdfUpdated: true,
              committedHashUpdated: true,
              lastRmExportHashSet: true,
            },
          },
        };
      }

      // Only RM changed — pull PDF
      if (!zoteroChanged && rmChanged) {
        return {
          category: "operation",
          operation: {
            type: "pullPdf",
            key,
            snapshot,
            preconditions: {
              remoteFingerprintUnchanged: true,
              localPdfHashMatchesCommitted: true,
            },
            postconditions: {
              localPdfUpdated: true,
              localHashVerified: true,
              committedHashUpdated: true,
            },
          },
        };
      }

      return { category: "unchanged" };
    }

    // Case 3: Remote-only (no local PDF but has remote mapping)
    if (!zotero.pdfSha256 && committed.rmDocumentId) {
      // Inventory-only remote documents are not managed by zTrM. Never turn
      // their absence from Zotero into a delete operation.
      if (!committed.zoteroItemKey && !committed.zoteroAttachmentKey) {
        return {
          category: "userAction",
          userActions: [{
            key,
            type: "remote_document_unmanaged",
            rmDocumentId: committed.rmDocumentId,
            reason: "Remote document is not mapped to a Zotero attachment",
          }],
        };
      }

      // A missing hash is not proof that the Zotero attachment was deleted:
      // it can also mean that discovery was incomplete or the file was
      // temporarily unavailable. Collection reconciliation explicitly marks
      // removals as pending_delete; require that confirmation before retiring
      // the remote document.
      const localDeletionConfirmed = committed.syncState === "pending_delete" ||
        zotero.localDeletionConfirmed === true || zotero.isDeleted === true;
      if (!localDeletionConfirmed) {
        return {
          category: "userAction",
          userActions: [{
            key,
            type: "local_attachment_unavailable",
            reason: "Local PDF is unavailable but deletion was not explicitly confirmed",
            rmDocumentId: committed.rmDocumentId,
          }],
        };
      }

      // Local was deleted — check if remote also changed (conflict) or not (clean deletion)
      const rmChanged = _remoteChanged(rm, committed);

      if (rmChanged) {
        return {
          category: "conflict",
          conflicts: [{ key, type: "deletion_vs_modification", reason: "local_deleted_remote_modified" }],
        };
      }

      // Clean local deletion — no operation needed, remote will be cleaned on next sync
      return {
        category: "operation",
        operation: {
          type: "deleteRemote",
          key,
          snapshot,
          preconditions: { rmDocumentIdExists: true, remoteFingerprintUnchanged: true },
          postconditions: { remoteDeleted: true },
        },
      };
    }

    // Case 4: Local deletion with remote still present (clean)
    if (!zotero.pdfSha256 && !committed.rmDocumentId) {
      return { category: "unchanged" };
    }

    // Default — skip with warning
    return {
      category: "warning",
      warnings: [{ key, reason: "unhandled_state_combination" }],
    };
  }

  /**
   * Build combined snapshots from separate Zotero and reMarkable snapshots.
   * @private
   */
  function _buildCombinedSnapshots(zoteroSnapshots, rmSnapshots, committedState) {
    const combined = {};

    // Index RM snapshots by document ID
    const rmById = new Map();
    for (const rmSnap of rmSnapshots) {
      const remoteId = rmSnap?.documentId || rmSnap?.rmDocumentId;
      if (remoteId) {
        rmById.set(remoteId, rmSnap);
      }
    }

    // Index committed state by key
    const committedByKey = new Map();
    for (const [key, state] of Object.entries(committedState)) {
      committedByKey.set(key, state);
    }

    // Build combined snapshots from Zotero side (primary)
    for (const zSnap of zoteroSnapshots) {
      if (!zSnap?.zoteroAttachmentKey && !zSnap?.zoteroItemKey) continue;

      const key = _makeDocumentKey(zSnap);
      const committed = committedByKey.get(key) || {};

      // Find matching RM snapshot via committed state
      const rmDocId = committed.rmDocumentId;
      const rmSnap = rmDocId ? rmById.get(rmDocId) : null;

      combined[key] = {
        zotero: zSnap,
        remarkable: rmSnap || {},
        committedState: { ...committed },
      };

      // Freeze all levels for immutability
      Object.freeze(combined[key].committedState);
      Object.freeze(combined[key]);
    }

    // Preserve mapped local deletions so the planner can distinguish deletion
    // from discovery failure and produce a guarded delete operation.
    for (const [key, committed] of committedByKey) {
      if (combined[key]) continue;
      combined[key] = {
        zotero: {},
        remarkable: committed.rmDocumentId ? (rmById.get(committed.rmDocumentId) || {}) : {},
        committedState: { ...committed },
      };
    }

    // Add RM-only documents (remote exists but no local mapping)
    for (const rmSnap of rmSnapshots) {
      const remoteId = rmSnap?.documentId || rmSnap?.rmDocumentId;
      if (!remoteId) continue;

      // Check if already added via Zotero side
      const matchingKey = _findMatchingKey(zoteroSnapshots, rmSnap, committedState);
      if (matchingKey) continue;

      // RM-only document — may need initial sync based on config
      const key = `rm_only:${remoteId}`;

      combined[key] = {
        zotero: {},
        remarkable: rmSnap,
        committedState: {
          zoteroHash: null,
          rmDocumentId: remoteId,
          rmRevision: rmSnap.revision || null,
          lastRmExportHash: null,
          lastSyncAt: rmSnap.updatedTime || null,
          annotationFingerprint: rmSnap.annotationFingerprint || null,
          lastRmLayerSignature: rmSnap.annotationFingerprint || null,
          collectionFolderPath: rmSnap.folderPath || null,
        },
      };

      Object.freeze(combined[key].committedState);
      Object.freeze(combined[key]);
    }

    return combined;
  }

  /**
   * Create a document key from a Zotero snapshot.
   * @private
   */
  function _makeDocumentKey(zoteroSnap) {
    const parts = [];
    if (zoteroSnap.libraryID != null) parts.push(String(zoteroSnap.libraryID));
    if (zoteroSnap.zoteroItemKey) parts.push(zoteroSnap.zoteroItemKey);
    if (zoteroSnap.zoteroAttachmentKey) parts.push(zoteroSnap.zoteroAttachmentKey);
    return parts.join(":") || null;
  }

  /**
   * Find the Zotero key that maps to a given RM snapshot.
   * @private
   */
  function _findMatchingKey(zoteroSnapshots, rmSnap, committedState) {
    for (const zSnap of zoteroSnapshots) {
      const key = _makeDocumentKey(zSnap);
      if (!key) continue;

      const committed = committedState[key];
      if (committed?.rmDocumentId === rmSnap.documentId) {
        return key;
      }
    }
    return null;
  }

  /**
   * Get sync status summary from snapshots.
   * @param {Object} options - Summary options.
   * @param {Object} options.committedState - Committed sync state map.
   * @returns {{ total: number, active: number, synced: number, conflicts: number, needsAttention: number }}
   */
  function getSyncSummary(options = {}) {
    const { committedState = {} } = options;

    let total = 0;
    let active = 0;
    let synced = 0;
    let conflictCount = 0;
    let needsAttention = 0;

    for (const [key, state] of Object.entries(committedState)) {
      total++;

      if (state.rmDocumentId || state.zoteroHash) {
        active++;

        // Quick conflict check using stored conflict state
        if (state.conflictState === "conflict") {
          conflictCount++;
        } else if (state.lastSyncAt && state.zoteroHash === state.lastRmExportHash) {
          synced++;
        } else {
          needsAttention++;
        }
      }
    }

    return { total, active, synced, conflicts: conflictCount, needsAttention };
  }

  /**
   * Compare two hash values — return true if they differ and both are non-null.
   * @private
   */
  function _compareHashes(a, b) {
    if (!a || !b) return false;
    return a !== b;
  }

  /**
   * Compare two values — return true if they differ and both are non-null.
   * @private
   */
  function _compareValues(a, b) {
    if (a === b) return false;
    if (a == null || b == null) return false;
    return String(a) !== String(b);
  }

  /**
   * Compare two timestamps — return true if they differ and both are non-null.
   * @private
   */
  function _compareTimestamps(a, b) {
    if (!a || !b) return false;
    const timeA = _timestampValue(a);
    const timeB = _timestampValue(b);
    if (!Number.isFinite(timeA) || !Number.isFinite(timeB)) return false;
    return timeA !== timeB;
  }

  function _timestampValue(value) {
    if (typeof value === "number") return value;
    if (/^\d+(?:\.\d+)?$/.test(String(value))) return Number(value);
    return new Date(value).getTime();
  }

  function _remoteChanged(remote, committed) {
    if (remote.pdfHash && committed.rmPdfHash) {
      return _compareHashes(remote.pdfHash, committed.rmPdfHash);
    }
    const committedRevision = committed.remoteRevision || committed.rmRevision;
    if (remote.revision && committedRevision) {
      return _compareValues(remote.revision, committedRevision);
    }
    return _compareTimestamps(
      remote.updatedTime || remote.updatedAt,
      committed.rmUpdatedTime || committed.lastSyncAt
    );
  }

  return {
    init,
    planSync,
    planPush,
    planPull,
    getSyncSummary,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createSyncPlanner;
}
