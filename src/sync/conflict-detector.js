/**
 * src/sync/conflict-detector.js — Conflict detection for zTrM sync.
 *
 * Detects concurrent changes, deletions, duplicates, ambiguous selections,
 * and other conflict scenarios between Zotero and reMarkable sides.
 */

/**
 * Conflict types:
 * - pdf_concurrent_change: Both sides modified PDF since last sync
 * - metadata_concurrent_change: Both sides modified metadata since last sync
 * - annotation_concurrent_change: Both sides modified annotations since last sync
 * - deletion_vs_modification: One side deleted, other modified
 * - attachment_replacement_vs_remote_mod: Local attachment replaced while remote changed
 * - identity_mismatch: Same local item maps to different remote documents
 * - duplicate_remote_mapping: Multiple local items map to same remote document
 * - ambiguous_multiple_pdf: Multiple PDFs found, selection unclear
 * - unsupported_annotation_merge: Incompatible annotation types on both sides
 * - incompatible_folder_collection_move: Collection/folder moved incompatibly
 */

/**
 * Create a conflict detector.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Conflict detector instance.
 */
function createConflictDetector(logger) {
  let _logger = logger;

  /**
   * Initialize the detector with config.
   * @param {Object} [config] - Configuration object (unused, stateless).
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
  }

  /**
   * Detect PDF conflicts between Zotero and reMarkable sides.
   * @param {Object} snapshot - Combined snapshot with zotero, remarkable, and committedState.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }} Conflict result.
   */
  function detectPdfConflict(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;
    const committed = snapshot.committedState;

    // No previous sync and no remote document — initial upload, no conflict
    if (!committed.rmDocumentId && !zotero.pdfSha256) {
      return { hasConflict: false, type: null, reason: null };
    }

    // Remote document was deleted locally (attachment removed from Zotero)
    if (!zotero.pdfSha256 && committed.rmDocumentId) {
      return { hasConflict: false, type: null, reason: "local_deleted" };
    }

    // Check if both sides changed since last committed state
    const zoteroChanged = _compareHashes(zotero.pdfSha256, committed.zoteroHash);
    const rmChanged = _remoteChanged(rm, committed);

    // Both sides changed — conflict
    if (zoteroChanged && rmChanged) {
      return { hasConflict: true, type: "pdf_concurrent_change", reason: "both_sides_changed" };
    }

    // Only Zotero changed — push to RM, no conflict
    if (zoteroChanged) {
      return { hasConflict: false, type: null, reason: "zotero_only" };
    }

    // Only RM changed — pull to Zotero, no conflict
    if (rmChanged) {
      return { hasConflict: false, type: null, reason: "rm_only" };
    }

    // Neither changed — in sync
    return { hasConflict: false, type: null, reason: "in_sync" };
  }

  /**
   * Detect metadata conflicts.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }}
   */
  function detectMetadataConflict(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;
    const committed = snapshot.committedState;

    // No remote document yet — no metadata conflict possible
    if (!committed.rmDocumentId) {
      return { hasConflict: false, type: null, reason: null };
    }

    // Check metadata fingerprint changes using dedicated committed fields
    // Compare zotero metadataFingerprint against committedMetadataHash (not pdfSha256)
    const zoteroMetaChanged = _compareValues(
      zotero.metadataFingerprint,
      committed.committedMetadataHash || committed.zoteroHash
    );

    // For RM, compare metadata fingerprint against lastRmExportHash only if they represent
    // the same thing. Since lastRmExportHash is typically a PDF hash, we skip RM metadata
    // comparison unless we have a dedicated committed field for it.
    const rmMetaChanged = _compareValues(
      rm.metadataFingerprint,
      committed.committedRmMetadataHash || committed.lastRmExportHash
    );

    // Only flag as conflict if BOTH sides changed AND the fields being compared are
    // actually metadata fingerprints (not PDF hashes used as fallback)
    const zoteroHasDedicatedMetaField = committed.committedMetadataHash !== undefined;
    const rmHasDedicatedMetaField = committed.committedRmMetadataHash !== undefined;

    // If we have dedicated metadata fields, use them. Otherwise skip metadata conflict
    // detection to avoid false positives from comparing different field types.
    if (zoteroHasDedicatedMetaField && rmHasDedicatedMetaField) {
      const zChanged = _compareValues(zotero.metadataFingerprint, committed.committedMetadataHash);
      const rChanged = _compareValues(rm.metadataFingerprint, committed.committedRmMetadataHash);
      if (zChanged && rChanged) {
        return { hasConflict: true, type: "metadata_concurrent_change", reason: "both_metadata_changed" };
      }
    }

    return { hasConflict: false, type: null, reason: null };
  }

  /**
   * Detect annotation conflicts.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }}
   */
  function detectAnnotationConflict(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;
    const committed = snapshot.committedState;

    // No remote document — no annotation conflict possible
    if (!committed.rmDocumentId) {
      return { hasConflict: false, type: null, reason: null };
    }

    // Check annotation fingerprint changes
    const zoteroAnnChanged = _compareValues(zotero.annotationFingerprint, committed.annotationFingerprint);

    // RM annotation changes via layer signature
    const rmLayerChanged = _compareValues(rm.annotationFingerprint, committed.lastRmLayerSignature);

    if (zoteroAnnChanged && rmLayerChanged) {
      return { hasConflict: true, type: "annotation_concurrent_change", reason: "both_annotations_changed" };
    }

    return { hasConflict: false, type: null, reason: null };
  }

  /**
   * Detect deletion vs modification conflicts.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }}
   */
  function detectDeletionConflict(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;
    const committed = snapshot.committedState;

    // Local deletion vs remote modification
    if (zotero.isDeleted && committed.rmDocumentId && _remoteChanged(rm, committed)) {
      return { hasConflict: true, type: "deletion_vs_modification", reason: "local_deleted_remote_modified" };
    }

    // Remote deletion vs local modification
    if (rm.deleted && committed.zoteroHash && zotero.pdfSha256 !== committed.zoteroHash) {
      return { hasConflict: true, type: "deletion_vs_modification", reason: "remote_deleted_local_modified" };
    }

    // Both deleted — no conflict, both gone
    if (zotero.isDeleted && rm.deleted) {
      return { hasConflict: false, type: null, reason: "both_deleted" };
    }

    return { hasConflict: false, type: null, reason: null };
  }

  /**
   * Detect attachment replacement vs remote modification.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }}
   */
  function detectAttachmentReplacementConflict(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const committed = snapshot.committedState;

    // Attachment key changed (replacement) while remote also changed
    if (zotero.zoteroAttachmentKey && committed.rmDocumentId) {
      const zoteroChanged = _compareValues(zotero.pdfSha256, committed.zoteroHash);
      const rmChanged = _compareTimestamps(snapshot.remarkable.updatedTime, committed.rmRevision || committed.lastSyncAt);

      if (zoteroChanged && rmChanged) {
        return { hasConflict: true, type: "attachment_replacement_vs_remote_mod", reason: "attachment_replaced_while_remote_changed" };
      }
    }

    return { hasConflict: false, type: null, reason: null };
  }

  /**
   * Detect identity mismatches.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }}
   */
  function detectIdentityMismatch(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;

    // Title-based identity mismatch: same Zotero item, different remote title
    if (zotero.title && rm.title) {
      const titlesMatch = zotero.title.toLowerCase().trim() === rm.title.toLowerCase().trim();
      if (!titlesMatch && snapshot.committed.rmDocumentId) {
        // Remote was renamed — not necessarily a conflict, but worth noting
        return { hasConflict: false, type: null, reason: "title_mismatch_renamed" };
      }
    }

    return { hasConflict: false, type: null, reason: null };
  }

  /**
   * Detect duplicate remote mappings.
   * @param {Object} snapshots - Array of combined snapshots.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null, details: Object[] }}
   */
  function detectDuplicateMappings(snapshots) {
    if (!Array.isArray(snapshots)) {
      return { hasConflict: false, type: null, reason: null, details: [] };
    }

    const rmDocumentIds = new Map();
    const duplicates = [];

    for (const snapshot of snapshots) {
      if (!snapshot || !snapshot.committed?.rmDocumentId) continue;

      const rmId = snapshot.committed.rmDocumentId;
      if (rmDocumentIds.has(rmId)) {
        duplicates.push({
          zoteroAttachmentKey: snapshot.zotero?.zoteroAttachmentKey,
          rmDocumentId: rmId,
        });
      } else {
        rmDocumentIds.set(rmId, snapshot);
      }
    }

    if (duplicates.length > 0) {
      return {
        hasConflict: true,
        type: "duplicate_remote_mapping",
        reason: "multiple_local_items_mapped_to_same_remote_document",
        details: duplicates,
      };
    }

    return { hasConflict: false, type: null, reason: null, details: [] };
  }

  /**
   * Detect ambiguous multiple PDF selection.
   * @param {Object} zoteroData - Zotero item data with attachments.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null, details: Object }}
   */
  function detectAmbiguousPdfSelection(zoteroData) {
    if (!zoteroData || !Array.isArray(zoteroData.attachments)) {
      return { hasConflict: false, type: null, reason: null, details: {} };
    }

    const pdfAttachments = zoteroData.attachments.filter(a => a.mimeType === "application/pdf");

    if (pdfAttachments.length > 1) {
      return {
        hasConflict: true,
        type: "ambiguous_multiple_pdf",
        reason: `multiple_pdfs_found: ${pdfAttachments.length}`,
        details: { count: pdfAttachments.length, attachments: pdfAttachments.map(a => a.key) },
      };
    }

    return { hasConflict: false, type: null, reason: null, details: {} };
  }

  /**
   * Detect incompatible folder/collection moves.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ hasConflict: boolean, type: string|null, reason: string|null }}
   */
  function detectFolderCollectionMoveConflict(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return { hasConflict: false, type: null, reason: null };
    }

    const zotero = snapshot.zotero;
    const rm = snapshot.remarkable;
    const committed = snapshot.committedState;

    // Collection changed on Zotero side
    const zoteroCollectionChanged = _compareValues(
      zotero.collections?.join(","),
      committed.collectionFolderPath
    );

    // Folder changed on reMarkable side
    const rmFolderChanged = _compareValues(rm.folderPath, committed.collectionFolderPath);

    if (zoteroCollectionChanged && rmFolderChanged) {
      return { hasConflict: true, type: "incompatible_folder_collection_move", reason: "both_collection_and_folder_moved" };
    }

    return { hasConflict: false, type: null, reason: null };
  }

  /**
   * Detect all conflicts for a document snapshot.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {{ conflicts: Array<{type: string, reason: string}>, summary: Object }}
   */
  function detectAllConflicts(snapshot) {
    if (!snapshot) {
      return { conflicts: [], summary: {} };
    }

    const detectors = [
      detectPdfConflict,
      detectMetadataConflict,
      detectAnnotationConflict,
      detectDeletionConflict,
      detectAttachmentReplacementConflict,
      detectIdentityMismatch,
      detectFolderCollectionMoveConflict,
    ];

    const conflicts = [];

    for (const detector of detectors) {
      try {
        const result = detector(snapshot);
        if (result.hasConflict) {
          conflicts.push({ type: result.type, reason: result.reason });
        }
      } catch (e) {
        _logger?.warn(`Conflict detection error (${detector.name}): ${e.message}`);
      }
    }

    return {
      conflicts,
      summary: {
        totalConflicts: conflicts.length,
        hasPdfConflict: conflicts.some(c => c.type === "pdf_concurrent_change"),
        hasAnnotationConflict: conflicts.some(c => c.type === "annotation_concurrent_change"),
        hasDeletionConflict: conflicts.some(c => c.type === "deletion_vs_modification"),
      },
    };
  }

  /**
   * Get timestamp priority for conflict resolution.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {string} Priority: "zotero", "remarkable", or "equal".
   */
  function getTimestampPriority(snapshot) {
    if (!snapshot || !snapshot.zotero || !snapshot.remarkable) {
      return "equal";
    }

    const zoteroMtime = snapshot.zotero.mtime;
    const rmUpdatedTime = snapshot.remarkable.updatedTime;

    if (!zoteroMtime || !rmUpdatedTime) {
      return "equal";
    }

    const zoteroTime = new Date(zoteroMtime).getTime();
    const rmTime = new Date(rmUpdatedTime).getTime();

    if (zoteroTime > rmTime) return "zotero";
    if (rmTime > zoteroTime) return "remarkable";
    return "equal";
  }

  /**
   * Check if a snapshot needs conflict resolution.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {boolean}
   */
  function needsResolution(snapshot) {
    if (!snapshot) return false;
    const result = detectAllConflicts(snapshot);
    return result.conflicts.length > 0;
  }

  /**
   * Get a human-readable conflict description.
   * @param {Object} snapshot - Combined snapshot.
   * @returns {string} Conflict description.
   */
  function getConflictDescription(snapshot) {
    if (!snapshot) return "Unknown conflict";

    const result = detectAllConflicts(snapshot);
    if (result.conflicts.length === 0) return "No conflicts";

    return result.conflicts.map(c => `${c.type}: ${c.reason}`).join("; ");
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
    // Handle ISO strings and epoch timestamps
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
    detectPdfConflict,
    detectMetadataConflict,
    detectAnnotationConflict,
    detectDeletionConflict,
    detectAttachmentReplacementConflict,
    detectIdentityMismatch,
    detectDuplicateMappings,
    detectAmbiguousPdfSelection,
    detectFolderCollectionMoveConflict,
    detectAllConflicts,
    getTimestampPriority,
    needsResolution,
    getConflictDescription,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createConflictDetector;
}
