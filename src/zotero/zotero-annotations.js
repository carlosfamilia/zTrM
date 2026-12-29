/**
 * src/zotero/zotero-annotations.js — Zotero annotation adapter for zTrM.
 *
 * Enumerates supported Zotero annotations (highlights and ink), normalizes
 * them into the canonical model, validates page indexes and coordinate ranges,
 * creates plugin-managed annotations idempotently, identifies plugin-created
 * annotations via [zTrM-RM] prefix, and prevents duplicate creation.
 */

/**
 * Create a Zotero annotations adapter.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Annotations adapter instance.
 */
function createZoteroAnnotations(logger, config = {}) {
  const geometry = config.geometry || null;
  const PLUGIN_COMMENT_PREFIX = "[zTrM-RM]";

  /**
   * Enumerate supported Zotero annotations from a PDF attachment.
   * Uses Zotero.Annotations API (Zotero 7+).
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @returns {Object[]} Array of normalized annotation objects.
   */
  function enumerateAnnotations(pdfAttachment) {
    const item = _resolveItem(pdfAttachment);
    if (!item || !item.isPDFAttachment()) return [];

    const annotations = [];

    try {
      // Get annotations via Zotero.Annotations API (Zotero 7+)
      const annotationItems = item.getAnnotations();

      for (const annotationRef of annotationItems) {
        const annItem = Number.isInteger(annotationRef)
          ? Zotero.Items.get(annotationRef)
          : annotationRef;
        if (!annItem || !annItem.isAnnotation()) continue;

        const normalized = normalizeAnnotation(annItem);
        if (normalized && normalized.type !== "note") {
          annotations.push(normalized);
        }
      }
    } catch (e) {
      logger.error(`Failed to enumerate annotations: ${e.message}`);
    }

    return annotations;
  }

  /**
   * Read annotation data across Zotero API versions.
   *
   * Zotero annotation items expose annotationPosition and the other
   * annotation fields directly (and through getField()). They do not expose
   * getAnnotationJSON() in current Zotero releases; that method is retained
   * here only for compatibility with older integrations and test doubles.
   * @param {Object} annItem - Zotero annotation item.
   * @returns {Object|null} Annotation JSON-like data.
   */
  function _getAnnotationJSON(annItem) {
    if (typeof annItem?.getAnnotationJSON === "function") {
      return annItem.getAnnotationJSON();
    }

    const read = (field, property) => {
      try {
        const value = annItem?.getField?.(field);
        if (value !== undefined && value !== null && value !== "") return value;
      } catch (_e) {
        // Fall back to the public annotation property below.
      }
      return annItem?.[property];
    };

    let position = read("annotationPosition", "annotationPosition") || {};
    if (typeof position === "string") {
      try {
        position = JSON.parse(position);
      } catch (_e) {
        position = {};
      }
    }

    return {
      annotationType: read("annotationType", "annotationType"),
      color: read("annotationColor", "annotationColor"),
      comment: read("annotationComment", "annotationComment"),
      text: read("annotationText", "annotationText"),
      pageLabel: read("annotationPageLabel", "annotationPageLabel"),
      sortIndex: read("annotationSortIndex", "annotationSortIndex"),
      position: position && typeof position === "object" ? position : {},
    };
  }

  function _dateToISOString(value) {
    if (!value) return null;
    if (typeof value?.toISOString === "function") return value.toISOString();
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
  }

  /**
   * Normalize a Zotero annotation item into the canonical model.
   * @param {Object} annItem - Zotero annotation item.
   * @returns {Object|null} Normalized annotation or null.
   */
  function normalizeAnnotation(annItem) {
    if (!annItem || !annItem.isAnnotation()) return null;

    try {
      const json = _getAnnotationJSON(annItem);
      if (!json) return null;

      // Determine type from annotationType field
      const rawType = json.annotationType || json.type || "highlight";
      // Zotero uses "text" for some text-box/sticky-note annotations. The
      // reMarkable layer model represents these as notes, so normalize the
      // runtime type to the supported canonical form.
      const annType = String(rawType).toLowerCase() === "text" ? "note" : rawType;

      // Validate page index
      const pageIndex = Math.max(0, Number(json.position?.pageIndex) || 0);

      // Build normalized annotation
      const normalized = {
        key: annItem.key,
        libraryID: annItem.libraryID,
        type: annType,
        pageIndex,
        pageLabel: json.pageLabel || null,
        color: json.color || _getDefaultColor(annType),
        comment: json.comment || json.text || "",
        sortIndex: json.sortIndex || _mkSortIndex(pageIndex, 0),
        createdAt: _dateToISOString(annItem.dateCreated),
        modifiedAt: _dateToISOString(annItem.dateModified),
      };

      // Type-specific fields
      if (annType === "highlight" || annType === "Highlights") {
        normalized.text = json.text || "";
        normalized.rects = _sanitizeRects(json.position?.rects);
      } else if (annType === "ink" || annType === "Ink") {
        normalized.paths = _sanitizePaths(json.position?.paths);
        normalized.width = Number(json.position?.width) || 1;
        normalized.opacity = Number(json.opacity ?? json.position?.opacity);
      } else if (annType === "note" || annType === "Notes") {
        normalized.anchorX = Number(json.position?.rects?.[0]?.[0]) || 0;
        normalized.anchorY = Number(json.position?.rects?.[0]?.[1]) || 0;
      }

      // Validate coordinate ranges for position-based annotations
      if (normalized.rects && normalized.rects.length > 0) {
        const validRects = validateCoordinateRanges(normalized.rects);
        if (!validRects) {
          logger.warn(`Annotation ${annItem.key} has invalid coordinates, including anyway`);
        }
      }

      return normalized;
    } catch (e) {
      logger.error(`Failed to normalize annotation ${annItem.key}: ${e.message}`);
      return null;
    }
  }

  /**
   * Validate page index against a PDF attachment's page count.
   * @param {number} pageIndex - Page index to validate.
   * @param {Object|string} pdfAttachment - PDF attachment item.
   * @returns {Promise<{ valid: boolean, error?: string }>}
   */
  async function validatePageIndex(pageIndex, pdfAttachment) {
    const result = { valid: false };

    try {
      const item = _resolveItem(pdfAttachment);
      if (!item) {
        result.error = "Attachment not found";
        return result;
      }

      // Get page count from PDF worker if available
      let pageCount = 0;
      try {
        const recognizer = await Zotero.PDFWorker.getRecognizerData(item.id, true);
        pageCount = Array.isArray(recognizer?.pages) ? recognizer.pages.length : 0;
      } catch (e) {
        // Fallback: try to get from PDF info
        logger.warn(`Could not get page count for annotation validation`);
      }

      if (pageCount <= 0) {
        result.error = "Could not determine page count";
        return result;
      }

      if (pageIndex < 0 || pageIndex >= pageCount) {
        result.error = `Page index ${pageIndex} out of range (0-${pageCount - 1})`;
        return result;
      }

      result.valid = true;
      return result;
    } catch (e) {
      result.error = e.message || "Validation error";
      return result;
    }
  }

  /**
   * Validate coordinate ranges for an annotation.
   * @param {number[][]} rects - Array of [x1, y1, x2, y2] rectangles.
   * @returns {boolean} True if all coordinates are valid.
   */
  function validateCoordinateRanges(rects) {
    if (!Array.isArray(rects)) return false;

    for (const rect of rects) {
      if (!Array.isArray(rect) || rect.length !== 4) return false;

      const [x1, y1, x2, y2] = rect.map(Number);
      if (![x1, y1, x2, y2].every((v) => Number.isFinite(v))) return false;

      // x1 <= x2 and y1 <= y2
      if (x2 < x1 || y2 < y1) return false;

      // Must have non-zero area
      if (x2 - x1 < 0.5 || y2 - y1 < 0.5) return false;
    }

    return true;
  }

  /**
   * Create a highlight annotation on a PDF attachment.
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @param {Object} annotationJson - Annotation JSON for Zotero.Annotations.saveFromJSON.
   * @returns {Object|null} Created annotation item data or null.
   */
  function createHighlight(pdfAttachment, annotationJson) {
    return _saveAnnotation(pdfAttachment, "highlight", annotationJson);
  }

  /**
   * Create an ink annotation on a PDF attachment.
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @param {Object} annotationJson - Annotation JSON for Zotero.Annotations.saveFromJSON.
   * @returns {Object|null} Created annotation item data or null.
   */
  function createInk(pdfAttachment, annotationJson) {
    return _saveAnnotation(pdfAttachment, "ink", annotationJson);
  }

  /**
   * Create a note annotation on a PDF attachment.
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @param {Object} annotationJson - Annotation JSON for Zotero.Annotations.saveFromJSON.
   * @returns {Object|null} Created annotation item data or null.
   */
  function createNote(pdfAttachment, annotationJson) {
    return _saveAnnotation(pdfAttachment, "note", annotationJson);
  }

  /**
   * Save an annotation to a PDF attachment using Zotero.Annotations API.
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @param {string} type - Annotation type.
   * @param {Object} annotationJson - Annotation JSON.
   * @returns {Object|null} Created item data or null.
   */
  async function _saveAnnotation(pdfAttachment, type, annotationJson) {
    try {
      const item = _resolveItem(pdfAttachment);
      if (!item || !item.isPDFAttachment()) return null;

      // Add plugin prefix to comment if not present
      if (annotationJson.comment && !_isPluginAnnotationComment(annotationJson.comment)) {
        annotationJson = { ...annotationJson };
        annotationJson.comment = _prefixedComment(annotationJson.comment, "zTrM", type);
      }

      // Ensure sortIndex is set
      if (!annotationJson.sortIndex) {
        const pageIndex = Math.max(0, Number(annotationJson.position?.pageIndex) || 0);
        annotationJson.sortIndex = _mkSortIndex(pageIndex, Date.now() % 100000);
      }

      await Zotero.Annotations.saveFromJSON(item, annotationJson, {
        skipSelect: true,
      });

      return {
        key: annotationJson.key || Zotero.DataObjectUtilities.generateKey(),
        type,
        success: true,
      };
    } catch (e) {
      logger.error(`Failed to create ${type} annotation: ${e.message}`);
      return null;
    }
  }

  /**
   * Update plugin-managed annotations idempotently.
   * Removes prior plugin annotations and creates new ones from normalized data.
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @param {Object[]} normalized - Array of normalized annotation objects.
   * @param {Object} [importState] - Import state for tracking.
   * @returns {number} Number of annotations imported.
   */
  async function updatePluginAnnotations(pdfAttachment, normalized, importState) {
    const item = _resolveItem(pdfAttachment);
    if (!item || !item.isPDFAttachment()) return 0;

    const normalizedArray = Array.isArray(normalized) ? normalized : [];
    let importedCount = 0;

    try {
      // Step 1: Remove prior plugin annotations
      const removed = await _removePriorImported(item, normalizedArray, importState);

      // Step 2: Create new annotations
      for (let i = 0; i < normalizedArray.length; i++) {
        const ann = normalizedArray[i];
        if (!ann || !ann.type) continue;

        const annotationJson = _normalizedToAnnotationJson(ann, i);
        if (!annotationJson) continue;

        const result = await _saveAnnotation(item, ann.type, annotationJson);
        if (result?.success) {
          importedCount++;

          // Track in import state
          if (importState && result.key) {
            if (!importState.importedItemKeys) importState.importedItemKeys = [];
            importState.importedItemKeys.push(result.key);
          }
        }
      }

      // Update import state
      if (importState) {
        importState.version = 1;
        importState.sourceDocId = importState.sourceDocId || "zTrM";
        importState.highlightKeys = normalizedArray
          .filter((a) => a.type === "highlight")
          .map((a) => _canonicalKey(a));
        importState.inkKeys = normalizedArray
          .filter((a) => a.type === "ink")
          .map((a) => _canonicalKey(a));
        importState.noteKeys = normalizedArray
          .filter((a) => a.type === "note")
          .map((a) => _canonicalKey(a));
        importState.updatedAt = new Date().toISOString();
      }

      logger.info(
        `Imported ${importedCount} annotations (removed ${removed}) on item ${item.key}`
      );
    } catch (e) {
      logger.error(`Failed to update plugin annotations: ${e.message}`);
    }

    return importedCount;
  }

  /**
   * Check if an annotation is managed by the plugin.
   * @param {Object} annItem - Zotero annotation item (or key).
   * @returns {boolean} True if plugin-managed.
   */
  function isPluginAnnotation(annItem) {
    try {
      let item;
      if (typeof annItem === "string") {
        item = Zotero.Items.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          annItem
        );
      } else if (annItem.key) {
        item = Zotero.Items.getByLibraryAndKey(
          annItem.libraryID ?? Zotero.Libraries.userLibraryID,
          annItem.key
        );
      } else if (annItem.isAnnotation) {
        item = annItem;
      } else {
        return false;
      }

      if (!item || !item.isAnnotation()) return false;

      return _isPluginAnnotationComment(item.annotationComment);
    } catch (e) {
      logger.error(`Failed to check plugin annotation status: ${e.message}`);
      return false;
    }
  }

  /**
   * Get all plugin-managed annotations from a PDF attachment.
   * @param {Object|string} pdfAttachment - PDF attachment item (key or object).
   * @returns {Object[]} Array of plugin annotation items.
   */
  function getPluginAnnotations(pdfAttachment) {
    const item = _resolveItem(pdfAttachment);
    if (!item || !item.isPDFAttachment()) return [];

    const pluginAnnotations = [];

    try {
      const allAnns = item.getAnnotations();
      for (const ann of allAnns) {
        if (!ann || !ann.isAnnotation()) continue;
        if (_isPluginAnnotationComment(ann.annotationComment)) {
          pluginAnnotations.push({
            key: ann.key,
            libraryID: ann.libraryID,
            type: ann.annotationType || "highlight",
            comment: ann.annotationComment || "",
          });
        }
      }
    } catch (e) {
      logger.error(`Failed to get plugin annotations: ${e.message}`);
    }

    return pluginAnnotations;
  }

  /**
   * Prevent duplicate annotation creation by checking canonical keys.
   * @param {Object[]} existingAnnotations - Existing normalized annotations.
   * @param {Object} newAnnotation - New annotation to check.
   * @returns {boolean} True if this is a duplicate.
   */
  function isDuplicate(existingAnnotations, newAnnotation) {
    if (!existingAnnotations || !newAnnotation) return false;

    const newKey = _canonicalKey(newAnnotation);
    if (!newKey) return false;

    for (const existing of existingAnnotations) {
      const existingKey = _canonicalKey(existing);
      if (existingKey === newKey) return true;
    }

    return false;
  }

  /**
   * Remove prior plugin-imported annotations before reimporting.
   * @param {Object} attachment - PDF attachment item.
   * @param {Object[]} incoming - New normalized annotations (for key matching).
   * @param {Object} [priorState] - Previous import state.
   * @returns {number} Number of annotations removed.
   */
  async function _removePriorImported(attachment, incoming, priorState) {
    let removed = 0;

    try {
      const storedItemKeys = new Set(priorState?.importedItemKeys || []);
      const storedHighlightKeys = new Set(priorState?.highlightKeys || []);
      const storedInkKeys = new Set(priorState?.inkKeys || []);
      const storedNoteKeys = new Set(priorState?.noteKeys || []);

      const annotations = attachment.getAnnotations();
      for (const ann of annotations) {
        if (!ann || !ann.isAnnotation()) continue;

        let isImported = _isPluginAnnotationComment(ann.annotationComment);

        // Also check stored item keys
        if (!isImported && ann.key && storedItemKeys.has(ann.key)) {
          isImported = true;
        }

        if (!isImported) {
          // Check canonical key matching
          const annKey = _annotationCanonicalKey(ann);
          if (storedHighlightKeys.has(annKey)) continue;
          if (storedInkKeys.has(annKey)) continue;
          if (storedNoteKeys.has(annKey)) continue;
        }

        if (!isImported) continue;

        await ann.eraseTx({ skipSelect: true });
        removed++;
      }
    } catch (e) {
      logger.error(`Failed to remove prior imported annotations: ${e.message}`);
    }

    return removed;
  }

  /**
   * Compute a canonical key for an annotation (for duplicate detection).
   * @param {Object} ann - Normalized annotation.
   * @returns {string} Canonical key or empty string.
   */
  function _canonicalKey(ann) {
    if (!ann) return "";

    const type = ann.type || "highlight";
    if (type === "highlight") {
      return _canonicalHighlightKey(ann);
    } else if (type === "ink") {
      return _canonicalInkKey(ann);
    } else if (type === "note") {
      return _canonicalNoteKey(ann);
    }

    return "";
  }

  /**
   * Compute canonical key for a highlight annotation.
   * @param {Object} ann - Highlight annotation.
   * @returns {string} Canonical key.
   */
  function _canonicalHighlightKey(ann) {
    if (!ann) return "";

    const rects = _sanitizeRects(ann.rects);
    if (!rects.length) return "";

    return JSON.stringify({
      type: ann.type || "highlight",
      color: ann.color || "",
      text: ann.text || "",
      pageIndex: Math.max(0, Number(ann.pageIndex) || 0),
      rects,
    });
  }

  /**
   * Compute canonical key for an ink annotation.
   * @param {Object} ann - Ink annotation.
   * @returns {string} Canonical key.
   */
  function _canonicalInkKey(ann) {
    if (!ann) return "";

    const paths = _sanitizePaths(ann.paths);
    if (!paths.length) return "";

    return JSON.stringify({
      type: ann.type || "ink",
      color: ann.color || "",
      pageIndex: Math.max(0, Number(ann.pageIndex) || 0),
      width: ann.width || 0,
      paths,
    });
  }

  /**
   * Compute canonical key for a note annotation.
   * @param {Object} ann - Note annotation.
   * @returns {string} Canonical key.
   */
  function _canonicalNoteKey(ann) {
    if (!ann) return "";

    const rects = _sanitizeRects(ann.rects || [[ann.anchorX, ann.anchorY, (ann.anchorX || 0) + 22, (ann.anchorY || 0) + 22]]);
    if (!rects.length) return "";

    return JSON.stringify({
      type: ann.type || "note",
      color: ann.color || "",
      comment: ann.comment || "",
      pageIndex: Math.max(0, Number(ann.pageIndex) || 0),
      rects,
    });
  }

  /**
   * Compute canonical key for a Zotero annotation item.
   * @param {Object} annItem - Zotero annotation item.
   * @returns {string} Canonical key.
   */
  function _annotationCanonicalKey(annItem) {
    if (!annItem || !annItem.isAnnotation()) return "";

    try {
      const json = _getAnnotationJSON(annItem);
      if (!json) return "";

      // Use position + type as canonical key
      const position = json.position || {};
      const rects = _sanitizeRects(position.rects);

      if (json.annotationType === "ink" || json.annotationType === "Ink") {
        const paths = _sanitizePaths(position.paths);
        if (!paths.length) return "";

        return JSON.stringify({
          type: json.annotationType,
          color: json.color || "",
          pageIndex: Math.max(0, Number(position.pageIndex) || 0),
          width: position.width || 0,
          paths,
        });
      }

      if (!rects.length) return "";

      return JSON.stringify({
        type: json.annotationType || "highlight",
        color: json.color || "",
        text: json.text || json.comment || "",
        pageIndex: Math.max(0, Number(position.pageIndex) || 0),
        rects,
      });
    } catch (e) {
      return "";
    }
  }

  /**
   * Convert a normalized annotation to Zotero annotation JSON.
   * @param {Object} ann - Normalized annotation.
   * @param {number} idx - Index for sortIndex calculation.
   * @returns {Object|null} Annotation JSON or null.
   */
  function _normalizedToAnnotationJson(ann, idx, options = {}) {
    if (!ann || !ann.type) return null;

    const comment = (text, sourceType) => options.markImported === false
      ? String(text || "")
      : _prefixedComment(text || "", ann.sourceDocId || "zTrM", sourceType, idx);

    const pageIndex = Math.max(0, Number(ann.pageIndex) || 0);
    const key = ann.key || Zotero.DataObjectUtilities.generateKey();

    if (ann.type === "highlight") {
      const rects = _sanitizeRects(ann.rects);
      if (!rects.length) return null;

      return {
        key,
        type: "highlight",
        color: ann.color || "#ffd400",
        text: ann.text || "",
        comment: comment(ann.comment, "highlight"),
        pageLabel: ann.pageLabel || String(pageIndex + 1),
        sortIndex: _mkSortIndex(pageIndex, idx),
        position: { pageIndex, rects },
      };
    }

    if (ann.type === "ink") {
      const paths = _sanitizePaths(ann.paths);
      if (!paths.length) return null;

      return {
        key,
        type: "ink",
        color: ann.color || "#000000",
        opacity: Number.isFinite(Number(ann.opacity)) ? Number(ann.opacity) : undefined,
        comment: comment(ann.comment, "ink"),
        pageLabel: ann.pageLabel || String(pageIndex + 1),
        sortIndex: _mkSortIndex(pageIndex, 500000 + idx),
        position: {
          pageIndex,
          width: ann.width || 1,
          paths,
          opacity: Number.isFinite(Number(ann.opacity)) ? Number(ann.opacity) : undefined,
        },
      };
    }

    if (ann.type === "note") {
      const anchorX = Number(ann.anchorX) || 0;
      const anchorY = Number(ann.anchorY) || 0;

      return {
        key,
        type: "note",
        color: "#f59e0b",
        comment: comment(ann.comment, "note"),
        pageLabel: ann.pageLabel || String(pageIndex + 1),
        sortIndex: _mkSortIndex(pageIndex, 800000 + idx),
        position: { pageIndex, rects: [[anchorX, anchorY, anchorX + 22, anchorY + 22]] },
      };
    }

    logger.warn(`Unsupported annotation type: ${ann.type}`);
    return null;
  }

  async function getPdfPageMetrics(pdfAttachment) {
    const item = _resolveItem(pdfAttachment);
    if (!item?.id || !Zotero.PDFWorker?.getRecognizerData) {
      throw new Error("PDF page metrics unavailable");
    }
    const recognizer = await Zotero.PDFWorker.getRecognizerData(item.id, true);
    const pages = Array.isArray(recognizer?.pages) ? recognizer.pages : [];
    if (!pages.length) throw new Error("PDF page metrics unavailable");
    return pages.map((page, pageIndex) => {
      const width = Number(Array.isArray(page) ? page[0] : page?.width);
      const height = Number(Array.isArray(page) ? page[1] : page?.height);
      if (!(width > 0) || !(height > 0)) {
        throw new Error(`Invalid PDF metrics for page ${pageIndex}`);
      }
      // Preserve PDFWorker rotation so geometry can detect visually
      // landscape pages whose stored width/height are portrait-oriented.
      const rawRotation = Array.isArray(page)
        ? 0
        : Number(page?.rotation ?? page?.rotate ?? page?.pageRotation ?? 0);
      const rotation = Number.isFinite(rawRotation)
        ? ((rawRotation % 360) + 360) % 360
        : 0;
      const explicitLandscape = Array.isArray(page) ? null : page?.landscape;
      const landscape = typeof explicitLandscape === "boolean"
        ? explicitLandscape
        : (rotation % 180 !== 0 ? width < height : width > height);
      return { width, height, rotation, landscape };
    });
  }

  async function normalizeRmGeometry(pdfAttachment, normalized) {
    const content = normalized?.content || {};
    const pageMetrics = await getPdfPageMetrics(pdfAttachment);
    const pageContent = (pageIndex) => ({
      ...content,
      // Bootstrap metadata cannot interpret an existing RM coordinate. Only
      // an explicit page/document SceneInfo is accepted for import. View
      // metadata such as customZoom* is never consulted.
      sceneInfo: normalized?.pages?.[pageIndex]?.rmLayer?.sceneInfo ||
        normalized?.pages?.[pageIndex]?.sceneInfo ||
        normalized?.sceneInfo || content.sceneInfo || null,
    });

    function transform(pageIndex, x, y, options = {}) {
      const pdf = pageMetrics[pageIndex];
      if (!pdf) throw new Error(`Missing PDF metrics for page ${pageIndex}`);
      const geometryContent = pageContent(pageIndex);
      if (!geometry?.rmToPdf || !geometry?.resolve) {
        throw new Error("v6 scene geometry provider is required");
      }
      const rmMetric = geometry.resolve(geometryContent, pdf);
      geometry.log?.(rmMetric.profile, pdf, rmMetric, "RM→PDF");
      const point = geometry.rmToPdf(geometryContent, pdf, x, y, options);
      return [point.x, point.y];
    }

    // Geometry providers may return either the historical [x, y] tuple or
    // the richer {x, y} point object used by the Paper Pro calibration.
    // Normalize at this boundary so annotation filtering does not discard
    // otherwise valid decoded scene items.
    function pointTuple(value) {
      return Array.isArray(value) ? value : [value?.x, value?.y];
    }

    const loggedPages = new Set();
    function logGeometry(pageIndex) {
      if (loggedPages.has(pageIndex)) return;
      loggedPages.add(pageIndex);
      const pdf = pageMetrics[pageIndex];
      if (!pdf) return;
      const rmMetric = geometry?.resolve(pageContent(pageIndex), pdf);
      const rmWidth = rmMetric?.width || rmMetric?.viewportWidth;
      logger?.debug?.(
        `[geometry] RM→PDF profile=${rmMetric?.profile?.id || "metadata"}` +
        ` page=${pageIndex} pdf=${pdf.width}x${pdf.height}` +
        ` rm=${rmWidth}x${rmMetric?.height}` +
        ` left=${rmMetric?.left}`
      );
    }

    function clip(value, maximum) {
      return Math.max(0, Math.min(maximum, value));
    }

    const highlights = (normalized.highlights || []).map(annotation => {
      const pageIndex = Math.max(0, Number(annotation.pageIndex) || 0);
      logGeometry(pageIndex);
      const pdf = pageMetrics[pageIndex];
      const rects = (annotation.rects || []).map(rect => {
        const rawY1 = Number(rect[1]);
        const rawY2 = Number(rect[3]);
        const first = pointTuple(transform(pageIndex, rect[0], rawY1, { flipY: true }));
        const second = pointTuple(transform(pageIndex, rect[2], rawY2, { flipY: true }));
        const x1 = clip(Math.min(first[0], second[0]), pdf.width);
        const y1 = clip(Math.min(first[1], second[1]), pdf.height);
        const x2 = clip(Math.max(first[0], second[0]), pdf.width);
        const y2 = clip(Math.max(first[1], second[1]), pdf.height);
        logger?.debug?.(
          `[geometry] Highlight Y RM→PDF text=${JSON.stringify(String(annotation.text || "").slice(0, 60))}` +
          ` rmX=[${rect[0]},${rect[2]}] zoteroX=[${x1},${x2}]` +
          ` rmY=[${rect[1]},${rect[3]}] zoteroY=[${y1},${y2}]`
        );
        return x2 - x1 >= 1 && y2 - y1 >= 1 ? [x1, y1, x2, y2] : null;
      }).filter(Boolean);
      return { ...annotation, rects };
    });

    const inkStrokes = (normalized.inkStrokes || []).map(annotation => {
      const pageIndex = Math.max(0, Number(annotation.pageIndex) || 0);
      logGeometry(pageIndex);
      const pdf = pageMetrics[pageIndex];
      const rmMetric = geometry?.resolve(pageContent(pageIndex), pdf);
      const rmWidth = Number(rmMetric?.width);
      const rmHeight = Number(rmMetric?.height);
      if (!(rmWidth > 0) || !(rmHeight > 0)) {
        throw new Error(`Scene geometry unavailable for page ${pageIndex}`);
      }
      const paths = (annotation.paths || []).map(path => {
        const converted = [];
        for (let index = 0; index + 1 < path.length; index += 2) {
          // Native reMarkable pen paths use the vertically mirrored scene
          // convention, just like text highlights. Convert them back to the
          // Zotero/PDF top-origin coordinate system on import.
          const point = pointTuple(transform(
            pageIndex,
            path[index],
            path[index + 1],
            { flipY: true }
          ));
          converted.push(clip(point[0], pdf.width), clip(point[1], pdf.height));
        }
        return converted.length >= 4 ? converted : null;
      }).filter(Boolean);
      const scale = Math.min(
        pdf.width / rmWidth,
        pdf.height / rmHeight
      );
      return { ...annotation, paths, width: Math.max(0.5, Number(annotation.width || 1) * scale) };
    });

    const notes = (normalized.notes || []).map(annotation => {
      const pageIndex = Math.max(0, Number(annotation.pageIndex) || 0);
      logGeometry(pageIndex);
      if (!Number.isFinite(Number(annotation.anchorX)) ||
          !Number.isFinite(Number(annotation.anchorY))) {
        return { ...annotation };
      }
      const anchor = pointTuple(transform(pageIndex, annotation.anchorX, annotation.anchorY));
      return { ...annotation, anchorX: anchor[0], anchorY: anchor[1] };
    });

    return {
      ...normalized,
      highlights,
      inkStrokes,
      notes: _dedupeHighlightMarkerNotes(highlights, notes),
    };
  }

  /**
   * Sanitize rectangles array.
   * @param {number[][]} rects - Raw rectangles.
   * @returns {number[][]} Sanitized rectangles.
   */
  function _sanitizeRects(rects) {
    if (!Array.isArray(rects)) return [];

    const out = [];
    for (const rect of rects) {
      if (!Array.isArray(rect) || rect.length !== 4) continue;

      const [x1, y1, x2, y2] = rect.map(Number);
      if (![x1, y1, x2, y2].every(Number.isFinite)) continue;

      // Ensure x1 <= x2 and y1 <= y2
      let fx1 = Math.min(x1, x2);
      let fy1 = Math.min(y1, y2);
      let fx2 = Math.max(x1, x2);
      let fy2 = Math.max(y1, y2);

      // Must have non-zero area
      if (fx2 - fx1 < 0.5 || fy2 - fy1 < 0.5) continue;

      out.push([fx1, fy1, fx2, fy2]);
    }

    return out;
  }

  /**
   * Sanitize paths array.
   * @param {number[]} paths - Raw path coordinates.
   * @returns {number[][]} Sanitized path segments.
   */
  function _sanitizePaths(paths) {
    if (!Array.isArray(paths)) return [];

    const out = [];
    for (const path of paths) {
      if (!Array.isArray(path) || path.length < 4) continue;
      if (path.length % 2 !== 0) continue;

      const coords = path.map(Number);
      if (!coords.every(Number.isFinite)) continue;

      out.push(coords);
    }

    return out;
  }

  /**
   * Create a prefixed comment for plugin annotations.
   * @param {string} text - Comment text.
   * @param {string} sourceDocId - Source document ID.
   * @param {string} sourceType - Source type (highlight/ink/note).
   * @param {number} idx - Source index.
   * @returns {string} Prefixed comment.
   */
  function _prefixedComment(text, sourceDocId, sourceType, idx) {
    const suffix = `${sourceType}:${idx}`;
    const base = `${PLUGIN_COMMENT_PREFIX} ${sourceDocId || "unknown"} ${suffix}`;
    if (!text) return base;
    return `${base}\n${text}`;
  }

  /**
   * Check if a comment is from the plugin.
   * @param {string} comment - Comment text.
   * @returns {boolean} True if plugin-managed.
   */
  function _isPluginAnnotationComment(comment) {
    if (!comment || typeof comment !== "string") return false;
    return comment.startsWith(PLUGIN_COMMENT_PREFIX);
  }

  /**
   * Generate a sort index string.
   * @param {number} pageIndex - Page index (0-based).
   * @param {number} order - Order within page.
   * @returns {string} Sort index string.
   */
  function _mkSortIndex(pageIndex, order) {
    const p = String(Math.max(0, Number(pageIndex) || 0)).padStart(5, "0");
    const i = String(Math.max(0, Number(order) || 0)).padStart(6, "0");
    return `${p}|${i}|00000`;
  }

  /**
   * Get default color for annotation type.
   * @param {string} type - Annotation type.
   * @returns {string} Default color hex code.
   */
  function _getDefaultColor(type) {
    switch (type) {
      case "ink":
      case "Ink":
        return "#000000";
      case "note":
      case "Notes":
        return "#f59e0b";
      default:
        return "#ffd400"; // Zotero highlight yellow
    }
  }

  /**
   * Resolve an attachment reference to a Zotero.Item object.
   * @param {Object|string} ref - Attachment key or item-like object.
   * @returns {Object|null} Zotero.Item or null.
   */
  function _resolveItem(ref) {
    if (!ref) return null;

    try {
      if (typeof ref === "string") {
        return Zotero.Items.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          ref
        );
      }

      if (ref.key) {
        return Zotero.Items.getByLibraryAndKey(
          ref.libraryID ?? Zotero.Libraries.userLibraryID,
          ref.key
        );
      }

      if (ref.id) {
        return Zotero.Items.get(ref.id);
      }

      if (ref.isPDFAttachment || ref.isAnnotation) {
        return ref;
      }

      return null;
    } catch (e) {
      logger.error(`Failed to resolve item: ${e.message}`);
      return null;
    }
  }

  /**
   * Deduplicate notes against highlight text to avoid duplicate marker annotations.
   * @param {Object[]} highlights - Highlight annotations.
   * @param {Object[]} notes - Note annotations.
   * @returns {Object[]} Filtered notes.
   */
  function _dedupeHighlightMarkerNotes(highlights, notes) {
    const highlightKeys = new Set();

    for (const h of highlights || []) {
      const text = String(h?.text || "").trim();
      if (!text) continue;

      const pageIndex = Math.max(0, Number(h?.pageIndex) || 0);
      highlightKeys.add(`${pageIndex}|${text}`);
    }

    return (notes || []).filter((note) => {
      const text = String(note?.text || note?.comment || "").trim();
      if (!text) return true;

      const pageIndex = Math.max(0, Number(note?.pageIndex) || 0);
      return !highlightKeys.has(`${pageIndex}|${text}`);
    });
  }

  return {
    // Enumeration
    enumerateAnnotations,

    // Normalization
    normalizeAnnotation,

    // Validation
    validatePageIndex,
    validateCoordinateRanges,

    // Creation
    createHighlight,
    createInk,
    createNote,

    // Idempotent updates
    updatePluginAnnotations,

    // Plugin annotation identification
    isPluginAnnotation,
    getPluginAnnotations,

    // Duplicate prevention
    isDuplicate,
    _canonicalKey,

    // Internal utilities (kept for compatibility)
    _sanitizeRects,
    _sanitizePaths,
    _prefixedComment,
    _isPluginAnnotationComment,
    _mkSortIndex,
    _dedupeHighlightMarkerNotes,
    _normalizedToAnnotationJson,
    getPdfPageMetrics,
    normalizeRmGeometry,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createZoteroAnnotations;
}
