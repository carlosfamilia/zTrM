/**
 * Bidirectional annotation synchronization for managed PDF documents.
 *
 * The service keeps a logical record for each annotation so edits and
 * deletions are decided against the last successfully committed version.
 */
function createAnnotationSyncService(config = {}) {
  let {
    logger,
    syncStore,
    rmClient,
    rmAnnotationParser,
    rmV6Decoder,
    rmNativeWriter,
    zoteroAnnotations,
    annotationFingerprint,
    preferenceService,
  } = config;

  function init(next = {}) {
    logger = next.logger || logger;
    syncStore = next.syncStore || syncStore;
    rmClient = next.rmClient || rmClient;
    rmAnnotationParser = next.rmAnnotationParser || rmAnnotationParser;
    rmV6Decoder = next.rmV6Decoder || rmV6Decoder;
    rmNativeWriter = next.rmNativeWriter || rmNativeWriter;
    zoteroAnnotations = next.zoteroAnnotations || zoteroAnnotations;
    annotationFingerprint = next.annotationFingerprint || annotationFingerprint;
    preferenceService = next.preferenceService || preferenceService;
  }

  function _documentKey(doc) {
    return doc.documentKey || doc.key || doc.zoteroItemKey ||
      doc.zoteroAttachmentKey || doc.rmDocumentId;
  }

  function _isRmHighlighterTool(tool) {
    // Older RM line files use 5; newer v6 exports use 18.
    return [5, 18].includes(Number(tool));
  }

  async function _attachment(doc) {
    if (doc.attachment?.isPDFAttachment?.()) return doc.attachment;
    const libraryID = doc.libraryID ?? Zotero.Libraries.userLibraryID;
    const key = doc.zoteroAttachmentKey || doc.attachmentKey || doc.zoteroItemKey;
    if (!key) throw new Error("Zotero attachment identity is unavailable");
    let item = Zotero.Items.getByLibraryAndKey?.(libraryID, key);
    if (!item && Zotero.Items.getByLibraryAndKeyAsync) {
      item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
    }
    if (!item?.isPDFAttachment?.()) throw new Error(`PDF attachment ${key} was not found`);
    return item;
  }

  async function _fingerprint(annotation) {
    return await annotationFingerprint.computeAnnotationFingerprint(annotation);
  }

  async function _withFingerprints(annotations) {
    const output = [];
    for (const annotation of annotations || []) {
      if (!annotation?.type) continue;
      output.push({ ...annotation, fingerprint: await _fingerprint(annotation) });
    }
    return output;
  }

  async function _sha256(bytes) {
    if (!globalThis.crypto?.subtle) throw new Error("SHA-256 is unavailable");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  }

  async function inspectZotero(doc) {
    const attachment = await _attachment(doc);
    const all = zoteroAnnotations.enumerateAnnotations(attachment);
    const unsupported = [...new Set(all
      .map(annotation => String(annotation?.type || "").toLowerCase())
      .filter(type => type && !["highlight", "highlights", "ink"].includes(type))
    )];
    if (unsupported.length) {
      const error = new Error(
        `Lossless synchronization is unavailable for Zotero annotation type(s): ${unsupported.join(", ")}`
      );
      error.code = "UNSUPPORTED_ANNOTATION_TYPE";
      error.retryable = false;
      throw error;
    }
    const annotations = [];
    for (const annotation of all) {
      const item = Zotero.Items.getByLibraryAndKey?.(
        annotation.libraryID ?? attachment.libraryID,
        annotation.key
      );
      const imported = item ? zoteroAnnotations.isPluginAnnotation(item) : false;
      annotations.push({
        ...annotation,
        zoteroKey: annotation.key,
        source: imported ? "remarkable" : "zotero",
        pluginImported: imported,
      });
    }
    const nativeAnnotations = annotations.filter(annotation => !annotation.pluginImported);
    return {
      attachment,
      annotations: await _withFingerprints(annotations),
      nativeAnnotations: await _withFingerprints(nativeAnnotations),
      fingerprint: await annotationFingerprint.computeBatchFingerprint(nativeAnnotations),
    };
  }

  async function inspectRemarkable(doc, attachment = null, recordsOverride = null) {
    if (!doc.rmDocumentId) throw new Error("reMarkable document identity is unavailable");
    attachment ||= await _attachment(doc);
    const pkg = await rmClient.downloadDocumentPackage(doc.rmDocumentId);
    const decode = rmV6Decoder?.decodeLayerScene
      ? options => rmV6Decoder.decodeLayerScene(options)
      : null;
    const raw = rmAnnotationParser.normalizeDocumentPackage(pkg, decode);
    if (raw.warnings?.some(warning => warning.includes("scene geometry decode unavailable"))) {
      throw new Error("reMarkable v6 annotation decoder is unavailable");
    }
    // A document may contain an empty/scaffold layer without any coordinate-
    // bearing scene items. Such a layer does not establish geometry and must
    // not make discovery fail. Conversion is required only when annotations
    // actually contain RM coordinates.
    const hasCoordinateAnnotations = (raw.highlights?.length || 0) > 0 ||
      (raw.inkStrokes?.length || 0) > 0;
    if (hasCoordinateAnnotations) {
      const missingFrames = (raw.pages || [])
        .filter(page => (raw.highlights || []).some(item => item.pageIndex === page.pageIndex) ||
          (raw.inkStrokes || []).some(item => item.pageIndex === page.pageIndex))
        .filter(page => !page.rmLayer?.sceneInfo?.paperSize?.length)
        .map(page => `${page.pageIndex}:${page.pageId}`);
      if (missingFrames.length) {
        throw new Error(`RM annotation page SceneInfo.paper_size unavailable (${missingFrames.join(", ")})`);
      }
    }
    const normalized = hasCoordinateAnnotations
      ? await zoteroAnnotations.normalizeRmGeometry(attachment, raw)
      : raw;
    const annotations = [];
    for (const annotation of normalized.highlights || []) {
      if (!annotation.rects?.length) continue;
      logger?.debug?.(
        `RM text highlight color diagnostic: rmItemId=${annotation.rmItemId || "none"} ` +
        `colorId=${annotation.colorId ?? "none"} mappedColor=${annotation.color || "none"} ` +
        `rawColor=${annotation.rawColor || "none"} text=${String(annotation.text || "").slice(0, 60)}`
      );
      annotations.push({ ...annotation, type: "highlight" });
    }
    for (const annotation of normalized.inkStrokes || []) {
      if (!annotation.paths?.length) continue;
      logger?.debug?.(
        `RM drawing color diagnostic: rmItemId=${annotation.rmItemId || "none"} ` +
        `tool=${annotation.tool ?? "none"} colorId=${annotation.colorId ?? "none"} ` +
        `colorCode=${annotation.colorCode ?? "none"} mappedColor=${annotation.color || "none"} ` +
        `rawColor=${annotation.rawColor || "none"} ` +
        `width=${annotation.width ?? "none"}`
      );
      if (_isRmHighlighterTool(annotation.tool)) {
        const rmColor = annotation.color;
        annotations.push({
          ...annotation,
          type: "ink",
          highlighter: true,
          // Keep the shared semantic RM color as a native Zotero palette
          // color. Opacity preserves the visual highlighter appearance.
          color: rmColor,
          rmColor,
          // RM highlighter widths are normalized to a very small PDF-space
          // value; use a broad pen stroke to reproduce the visual marker.
          width: Math.max(0.5, Number(annotation.width) || 1) * 15.75,
          opacity: 0.4,
        });
      } else {
        annotations.push({ ...annotation, type: "ink" });
      }
    }
    // Anchored notes are intentionally unsupported: reMarkable cannot create
    // anchored notes on PDF pages and the RM/Y semantics are not validated.
    const records = recordsOverride ||
      syncStore.getAnnotationRecords(_documentKey(doc));
    const byRmId = new Map(annotations.filter(annotation => annotation.rmItemId)
      .map(annotation => [annotation.rmItemId, annotation]));
    const consumed = new Set();
    const logical = [];
    for (const record of records) {
      const targets = record.rmTargets?.length
        ? record.rmTargets
        : (record.rmItemId ? [{ rmItemId: record.rmItemId }] : []);
      const matches = targets.map(target => byRmId.get(target.rmItemId)).filter(Boolean);
      if (!matches.length) continue;
      for (const match of matches) consumed.add(match.rmItemId);
      const first = matches[0];
      logical.push({
        ...first,
        // A prior sync may have classified a highlighter stroke as ink. Let
        // the current RM tool classification correct that stale record type.
        type: first.type === "highlight" ? "highlight" : (record.type || first.type),
        rmItemId: record.rmItemId || first.rmItemId,
        rmTargets: targets,
        paths: record.type === "ink"
          ? matches.flatMap(match => match.paths || [])
          : first.paths,
      });
    }
    for (const annotation of annotations) {
      if (!annotation.rmItemId || !consumed.has(annotation.rmItemId)) logical.push(annotation);
    }
    // Anchored notes are not part of the sync model. Keep this invariant here
    // as well as at the adapters so stale records or future callers cannot
    // reintroduce them into planning.
    const identified = (await _withFingerprints(logical))
      .filter(annotation => annotation.type !== "note");
    return {
      pkg,
      normalized,
      annotations: identified,
      fingerprint: await annotationFingerprint.computeBatchFingerprint(identified),
      pdfHash: await _sha256(pkg.pdfBytes),
    };
  }

  function _recordId(zotero, remarkable) {
    if (zotero?.zoteroKey) return `zotero:${zotero.zoteroKey}`;
    if (remarkable?.rmItemId) return `remarkable:${remarkable.rmItemId}`;
    return `annotation:${zotero?.fingerprint || remarkable?.fingerprint}`;
  }

  function _newRecord(zotero, remarkable) {
    const annotation = zotero || remarkable;
    return {
      logicalAnnotationId: _recordId(zotero, remarkable),
      zoteroKey: zotero?.zoteroKey || null,
      rmItemId: remarkable?.rmItemId || null,
      rmPageId: remarkable?.pageId || null,
      rmTargets: remarkable?.rmTargets || (remarkable?.rmItemId ? [{
        rmItemId: remarkable.rmItemId,
        pageId: remarkable.pageId || null,
      }] : []),
      type: annotation?.type || null,
      pageIndex: annotation?.pageIndex ?? 0,
      baseFingerprint: annotation?.fingerprint || "",
      rmColor: remarkable?.rmColor || remarkable?.color || null,
      lastSyncedAt: new Date().toISOString(),
    };
  }

  function _rmExportColor(action) {
    const localColor = action.local?.color;
    const originalRmColor = action.record?.rmColor;

    // The local Zotero color is authoritative. The stored RM color is a
    // fallback for legacy records that do not contain a local color.
    return localColor || originalRmColor || action.replace?.color || null;
  }

  function plan(records, zotero, remarkable, resolutionStrategy = "prefer_zotero") {
    // Callers historically used null/legacy preference names. Normalize them
    // at the policy boundary so a missing setting cannot silently become the
    // unresolved-conflict branch.
    resolutionStrategy = resolutionStrategy == null ? resolutionStrategy : ({
      prefer_zotero: "prefer_zotero",
      prefer_remarkable: "prefer_remarkable",
      keep_local: "prefer_zotero",
      keep_zotero: "prefer_zotero",
      keep_remote: "prefer_remarkable",
      keep_rm: "prefer_remarkable",
      merge_annotations: "merge_annotations",
    }[resolutionStrategy] || "prefer_zotero");
    records = (records || []).filter(record => record.type !== "note");
    zotero = (zotero || []).filter(annotation => annotation.type !== "note");
    remarkable = (remarkable || []).filter(annotation => annotation.type !== "note");
    const actions = [];
    const conflicts = [];
    const nextRecords = [];
    const zoteroByKey = new Map(zotero.map(item => [item.zoteroKey, item]));
    const rmById = new Map(remarkable.filter(item => item.rmItemId)
      .map(item => [item.rmItemId, item]));
    const trackedZotero = new Set();
    const trackedRm = new Set();

    for (const record of records || []) {
      const local = record.zoteroKey ? zoteroByKey.get(record.zoteroKey) : null;
      const remote = record.rmItemId ? rmById.get(record.rmItemId) : null;
      if (local) trackedZotero.add(local.zoteroKey);
      if (remote) trackedRm.add(remote.rmItemId);
      const localChanged = !!local && local.fingerprint !== record.baseFingerprint;
      const remoteChanged = !!remote && remote.fingerprint !== record.baseFingerprint;

      if (!local && !remote) continue;
      if (!local && !remoteChanged) {
        actions.push({ type: "delete_rm", record, remote });
      } else if (!remote && local) {
        // A missing RM identity is an explicit deletion, even when the local
        // fingerprint differs from the stored base. Fingerprint differences
        // can be caused by canonicalization/mapping fixes (for example a
        // corrected RM color), and must not resurrect an annotation that the
        // user removed on reMarkable. The explicit unresolved policy still
        // reports this as an edit/delete conflict below when requested.
        if (localChanged && resolutionStrategy == null) {
          conflicts.push({ type: "annotation_edit_conflict", record, local, remote });
          nextRecords.push(record);
        } else {
          actions.push({ type: "delete_zotero", record, local });
        }
      } else if (!local || !remote || (localChanged && remoteChanged &&
          local.fingerprint !== remote.fingerprint)) {
        if (resolutionStrategy === "prefer_zotero") {
          if (local) {
            actions.push({ type: "export_to_rm", record, local, replace: remote });
          } else if (remote) {
            actions.push({ type: "delete_rm", record, remote });
          }
        } else if (resolutionStrategy === "prefer_remarkable") {
          if (remote) {
            actions.push({ type: "import_to_zotero", record, remote, replace: local });
          } else if (local) {
            actions.push({ type: "delete_zotero", record, local });
          }
        } else if (resolutionStrategy === "merge_annotations") {
          if (local && remote) {
            actions.push({
              type: "export_to_rm",
              record: _newRecord(local, null),
              local,
            });
            actions.push({
              type: "import_to_zotero",
              record: _newRecord(null, remote),
              remote,
            });
          } else if (local) {
            actions.push({ type: "export_to_rm", record, local });
          } else if (remote) {
            actions.push({ type: "import_to_zotero", record, remote });
          }
        } else {
          conflicts.push({ type: "annotation_edit_conflict", record, local, remote });
          nextRecords.push(record);
        }
      } else if (localChanged) {
        actions.push({ type: "export_to_rm", record, local, replace: remote });
      } else if (remoteChanged) {
        // A one-sided RM change is still resolved by the selected authority.
        // In particular, Zotero authority must never manufacture a tagged
        // Zotero annotation merely because the RM representation round-trips
        // with a slightly different fingerprint.
        const classificationRepair = local?.type === "ink" && remote?.type === "highlight";
        if (classificationRepair) {
          // Repair annotations imported before highlighter strokes were
          // classified correctly. This is normalization, not a user edit.
          actions.push({ type: "import_to_zotero", record, remote, replace: local });
        } else if (resolutionStrategy === "prefer_zotero" && local) {
          actions.push({ type: "export_to_rm", record, local, replace: remote });
        } else {
          actions.push({ type: "import_to_zotero", record, remote, replace: local });
        }
      } else {
        nextRecords.push(record);
      }
    }

    for (const local of zotero) {
      if (trackedZotero.has(local.zoteroKey)) continue;
      actions.push({ type: "export_to_rm", record: _newRecord(local, null), local });
    }
    for (const remote of remarkable) {
      if (!trackedRm.has(remote.rmItemId)) {
        // A remote-only annotation is new content, not a conflict. Even when
        // Zotero wins edits/deletions, preserve new RM annotations by importing
        // them and creating the durable pairing record.
        actions.push({ type: "import_to_zotero", record: _newRecord(null, remote), remote });
      }
    }
    return { actions, conflicts, nextRecords };
  }

  async function _importToZotero(attachment, action, index) {
    if (action.replace?.zoteroKey) {
      const prior = Zotero.Items.getByLibraryAndKey?.(attachment.libraryID, action.replace.zoteroKey);
      if (prior?.isAnnotation?.()) await prior.eraseTx({ skipSelect: true });
    }
    const json = zoteroAnnotations._normalizedToAnnotationJson(
      action.remote, index, { markImported: false }
    );
    if (!json) throw new Error(`Unsupported reMarkable annotation type: ${action.remote.type}`);
    let result;
    if (action.remote.type === "highlight") {
      result = await zoteroAnnotations.createHighlight(attachment, json);
    } else if (action.remote.type === "ink") {
      result = await zoteroAnnotations.createInk(attachment, json);
    }
    if (!result?.success || !result.key) throw new Error("Zotero annotation import failed");
    return result.key;
  }

  async function _applyRemote(doc, attachment, inspection, actions) {
    if (!actions.length) return { written: [], removed: [] };
    const pageIds = Array.isArray(inspection.normalized.content?.pages)
      ? inspection.normalized.content.pages
      : (inspection.normalized.content?.cPages?.pages || []).map(page => page?.id).filter(Boolean);
    if (!pageIds.length) throw new Error("reMarkable page identities are unavailable");
    const metrics = await zoteroAnnotations.getPdfPageMetrics(attachment);
    const exports = actions.filter(action => action.type === "export_to_rm");
    const deletes = actions.filter(action => action.type === "delete_rm");
    logger?.info?.(
      `Annotation mutation for ${doc.rmDocumentId}: ` +
      `exports=${exports.length}, deletes=${deletes.length}`
    );
    const prepared = exports.length
      ? await rmNativeWriter.prepareForRm(
        attachment, inspection.normalized, exports.map(action => ({
          ...action.local,
          rmColor: _rmExportColor(action),
          rmReplaceItemId: action.replace?.rmItemId || null,
        })), metrics
      )
      : [];
    for (const [index, annotation] of prepared.entries()) {
      logger?.debug?.(
        `Prepared RM annotation ${index + 1}/${prepared.length}: ` +
        `annotationType=${annotation.type || "unknown"} ` +
        `zoteroKey=${annotation.zoteroKey || "none"} ` +
        `page=${annotation.pageIndex ?? "unknown"} ` +
        `rects=${annotation.rmRects?.length || 0} ` +
        `points=${annotation.rmPoints?.length || 0} ` +
        `text=${annotation.text || annotation.comment ? "yes" : "no"}`
      );
    }
    const existingByEntry = new Map((inspection.pkg.rmLayers || [])
      .map(layer => [layer.entryId, layer.bytes]));
    const changes = new Map();
    for (const action of actions) {
      const annotation = action.remote || action.replace;
      const targets = annotation?.rmTargets?.length
        ? annotation.rmTargets
        : (annotation?.rmItemId ? [{
          rmItemId: annotation.rmItemId,
          pageId: annotation.pageId || annotation.rmPageId,
        }] : []);
      for (const target of targets) {
        const pageId = target.pageId ||
          pageIds[Math.max(0, Number(annotation?.pageIndex) || 0)];
        if (!pageId || !target.rmItemId) continue;
        const entryId = `${doc.rmDocumentId}/${pageId}.rm`;
        if (!changes.has(entryId)) changes.set(entryId, { add: [], remove: [] });
        changes.get(entryId).remove.push(target.rmItemId);
      }
    }
    for (let index = 0; index < prepared.length; index++) {
      const annotation = prepared[index];
      const pageId = pageIds[Math.max(0, Number(annotation.pageIndex) || 0)];
      if (!pageId) throw new Error(`Missing reMarkable page ${annotation.pageIndex}`);
      annotation.pageId = pageId;
      annotation.rmPageId = pageId;
      const entryId = `${doc.rmDocumentId}/${pageId}.rm`;
      if (!changes.has(entryId)) changes.set(entryId, { add: [], remove: [] });
      changes.get(entryId).add.push(annotation);
    }
    for (const action of exports) {
      action.prepared = prepared.filter(annotation =>
        annotation.zoteroKey === action.local.zoteroKey
      );
    }
    const writes = [];
    for (const [entryId, change] of changes) {
      let bytes = existingByEntry.get(entryId) || null;
      let rebuiltWholeLayer = false;
      if (change.remove.length && bytes) {
        const sceneIdsForEntry = inspection.annotations
          .flatMap(annotation => {
            const targets = annotation.rmTargets?.length
              ? annotation.rmTargets
              : (annotation.rmItemId ? [{
                rmItemId: annotation.rmItemId,
                pageId: annotation.pageId || annotation.rmPageId,
              }] : []);
            return targets
              .filter(target => `${doc.rmDocumentId}/${target.pageId || annotation.pageId || annotation.rmPageId}.rm` === entryId)
              .map(target => target.rmItemId)
              .filter(Boolean);
          });
        const removedIds = new Set(change.remove);
        const hasReplacements = change.add.some(annotation => annotation.rmReplaceItemId);
        const rebuildingWholeLayer = rmNativeWriter.rewriteAnnotations &&
          sceneIdsForEntry.length > 0 &&
          sceneIdsForEntry.every(id => removedIds.has(id));
        rebuiltWholeLayer = !!rebuildingWholeLayer;
        bytes = rebuiltWholeLayer
          ? rmNativeWriter.rewriteAnnotations(bytes, change.add)
          : hasReplacements && rmNativeWriter.replaceAnnotations
            ? rmNativeWriter.replaceAnnotations(bytes, change.remove, change.add)
          : rmNativeWriter.removeSceneItems(bytes, change.remove);
      }
      if (change.add.length && !rebuiltWholeLayer &&
          !(change.add.some(annotation => annotation.rmReplaceItemId) &&
            rmNativeWriter.replaceAnnotations)) {
        const sceneInfo = change.add[0]?.sceneInfo || null;
        bytes = rmNativeWriter.appendAnnotations(bytes, change.add, { sceneInfo });
      }
      if (bytes) writes.push({ entryId, bytes });
    }
    if (!writes.length) throw new Error("Annotation mutation produced no layer writes");
    logger?.info?.(
      `Annotation layer writes for ${doc.rmDocumentId}: ` +
      `${writes.map(write => `${write.entryId}=${write.bytes.length}B`).join(", ")}`
    );
    const result = await rmClient.updateDocumentRmLayers(doc.rmDocumentId, writes);
    if (!result?.entryHash) throw new Error("reMarkable annotation update was not verified");
    return {
      written: prepared,
      // Partial replacements reuse the existing scene item identity. A
      // full-layer rebuild deliberately assigns fresh identities, which have
      // already been copied into the prepared annotations above. Only true
      // delete actions should be checked as removed.
      removed: actions.filter(action => action.type === "delete_rm"),
      deleted: actions.filter(action => action.type === "delete_rm"),
      result,
    };
  }

  async function syncDocument(doc) {
    const documentKey = _documentKey(doc);
    const local = await inspectZotero(doc);
    const remote = await inspectRemarkable(doc, local.attachment);
    // A newly uploaded reMarkable document has a new identity and an empty
    // annotation layer. Never compare it against records belonging to the
    // previous remote identity: doing so can incorrectly delete Zotero
    // annotations that were imported from the old document.
    const records = doc.reseedAnnotations
      ? []
      : syncStore.getAnnotationRecords(documentKey);
    const localForPlan = doc.reseedAnnotations
      ? local.annotations.map(annotation => ({ ...annotation, pluginImported: false }))
      : local.annotations;
    const configuredResolution = doc.annotationResolution || doc.resolutionStrategy ||
      preferenceService?.getDefaultResolutionPolicy?.() || null;
    const syncPlan = doc.rewriteAnnotations
      ? {
          actions: [
            ...localForPlan
              .filter(annotation => !annotation.pluginImported)
              .map(localAnnotation => ({
                type: "export_to_rm",
                record: _newRecord(localAnnotation, null),
                local: localAnnotation,
              })),
            ...remote.annotations
              .filter(annotation => annotation.rmItemId)
              .map(remoteAnnotation => ({
                type: "delete_rm",
                record: _newRecord(null, remoteAnnotation),
                remote: remoteAnnotation,
              })),
          ],
          conflicts: [],
          nextRecords: [],
        }
      : plan(
          records,
          localForPlan,
          remote.annotations,
          configuredResolution
        );
    if (syncPlan.conflicts.length) {
      const error = new Error(`${syncPlan.conflicts.length} annotation conflict(s) require resolution`);
      error.code = "CONFLICT";
      error.retryable = false;
      error.conflicts = syncPlan.conflicts;
      throw error;
    }

    const remoteActions = syncPlan.actions.filter(action =>
      action.type === "export_to_rm" || action.type === "delete_rm"
    );
    logger?.info?.(
      `Annotation plan for ${documentKey}: ` +
      `local=${local.nativeAnnotations.length}, remote=${remote.annotations.length}, ` +
      `records=${records.length}, policy=${configuredResolution}, ` +
      `actions=${syncPlan.actions.map(action => action.type).join(",") || "none"}`
    );
    for (const [index, action] of syncPlan.actions.entries()) {
      const annotation = action.local || action.remote || action.replace || {};
      logger?.debug?.(
        `Annotation action ${index + 1}/${syncPlan.actions.length}: ` +
        `type=${action.type} annotationType=${annotation.type || "unknown"} ` +
        `zoteroKey=${annotation.zoteroKey || action.record?.zoteroKey || "none"} ` +
        `rmItemId=${annotation.rmItemId || action.record?.rmItemId || "none"} ` +
        `page=${annotation.pageIndex ?? action.record?.pageIndex ?? "unknown"} ` +
        `replaceRmItemId=${action.replace?.rmItemId || "none"}`
      );
    }
    let remoteResult = { written: [], removed: [], deleted: [], result: null };
    const nextRecords = [...syncPlan.nextRecords];
    let imported = 0;
    let mutationAttempted = false;
    try {
      mutationAttempted = remoteActions.length > 0;
      remoteResult = await _applyRemote(
        doc, local.attachment, remote, remoteActions
      );
      for (let index = 0; index < syncPlan.actions.length; index++) {
        const action = syncPlan.actions[index];
        if (action.type === "import_to_zotero") {
          mutationAttempted = true;
          const key = await _importToZotero(local.attachment, action, index);
          nextRecords.push({
            ...action.record,
            zoteroKey: key,
            rmItemId: action.remote.rmItemId,
            baseFingerprint: action.remote.fingerprint,
            lastSyncedAt: new Date().toISOString(),
          });
          imported++;
        } else if (action.type === "delete_zotero") {
          mutationAttempted = true;
          const item = Zotero.Items.getByLibraryAndKey?.(
            local.attachment.libraryID, action.record.zoteroKey
          );
          if (item?.isAnnotation?.()) await item.eraseTx({ skipSelect: true });
        } else if (action.type === "export_to_rm") {
          const prepared = action.prepared || [];
          if (!prepared.length || prepared.some(item => !item.rmWrittenItemId)) {
            throw new Error("Written reMarkable annotation identity is unavailable");
          }
          const targets = prepared.map(item => ({
            rmItemId: item.rmWrittenItemId,
            pageId: item.rmPageId,
            type: item.type,
          }));
          nextRecords.push({
            ...action.record,
            zoteroKey: action.local.zoteroKey,
            rmItemId: targets[0].rmItemId,
            rmPageId: targets[0].pageId,
            rmTargets: targets,
            baseFingerprint: action.local.fingerprint,
            lastSyncedAt: new Date().toISOString(),
          });
        }
      }
    } catch (error) {
      if (mutationAttempted) {
        error.code ||= "ANNOTATION_SYNC_PARTIAL";
        error.retryable = false;
        error.recoveryData ||= {
          kind: "annotation_sync",
          documentKey,
          rmDocumentId: doc.rmDocumentId,
          plannedActions: syncPlan.actions.map(action => action.type),
          requiresPostconditionAudit: true,
        };
      }
      throw error;
    }

    let verifiedLocal;
    let verifiedRemote;
    try {
      verifiedLocal = await inspectZotero(doc);
      verifiedRemote = await inspectRemarkable(
        doc, local.attachment, nextRecords
      );
      const verifiedRemoteIds = new Set(verifiedRemote.annotations.flatMap(annotation =>
        annotation.rmTargets?.length
          ? annotation.rmTargets.map(target => target.rmItemId)
          : [annotation.rmItemId]
      ).filter(Boolean));
      const expectedWrittenIds = remoteResult.written
        .map(annotation => annotation.rmWrittenItemId)
        .filter(Boolean);
      const expectedRemovedIds = remoteResult.removed.flatMap(action => {
        const annotation = action.remote || action.replace || {};
        return annotation.rmTargets?.length
          ? annotation.rmTargets.map(target => target.rmItemId)
          : [annotation.rmItemId];
      }).filter(Boolean);
      logger?.debug?.(
        `Annotation postcondition identity: ` +
        `expectedWritten=[${expectedWrittenIds.join(",")}] ` +
        `observed=[${[...verifiedRemoteIds].join(",")}] ` +
        `decoded=${verifiedRemote.annotations.length} ` +
        `layers=${verifiedRemote.pkg?.rmLayers?.length || 0}`
      );
      if (expectedWrittenIds.some(id => !verifiedRemoteIds.has(id))) {
        throw new Error("Written reMarkable annotations failed identity verification");
      }
      if (expectedRemovedIds.some(id => verifiedRemoteIds.has(id))) {
        throw new Error("Deleted reMarkable annotations remain in the remote layer");
      }
      const verifiedLocalKeys = new Set(verifiedLocal.annotations
        .map(annotation => annotation.zoteroKey).filter(Boolean));
      if (nextRecords.some(record =>
        record.zoteroKey && !verifiedLocalKeys.has(record.zoteroKey)
      )) {
        throw new Error("Zotero annotation postcondition verification failed");
      }
      syncStore.setAnnotationRecords(documentKey, nextRecords);
      await syncStore.save();
    } catch (error) {
      if (mutationAttempted) {
        error.code ||= "ANNOTATION_POSTCONDITION_FAILED";
        error.retryable = false;
        error.recoveryData ||= {
          kind: "annotation_sync",
          documentKey,
          rmDocumentId: doc.rmDocumentId,
          plannedActions: syncPlan.actions.map(action => action.type),
          requiresPostconditionAudit: true,
        };
      }
      throw error;
    }
    return {
      type: "success",
      operation: "updateAnnotations",
      key: documentKey,
      rmDocumentId: doc.rmDocumentId,
      annotationFingerprint: verifiedLocal.fingerprint,
      rmAnnotationFingerprint: verifiedRemote.fingerprint,
      lastRmLayerSignature: verifiedRemote.fingerprint,
      rmRevision: remoteResult.result?.entryHash || doc.plannedRmRevision || null,
      remoteTimestamp: remoteResult.result?.modifiedClient || doc.rmUpdatedTime || null,
      imported,
      exported: remoteResult.written.length,
      deletedRemote: remoteResult.deleted?.length || 0,
      postconditionsVerified: true,
    };
  }

  function resetDocument(documentKey) {
    syncStore.setAnnotationRecords(documentKey, []);
  }

  return {
    init,
    inspectZotero,
    inspectRemarkable,
    plan,
    syncDocument,
    resetDocument,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = createAnnotationSyncService;
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createAnnotationSyncService = createAnnotationSyncService;
}
