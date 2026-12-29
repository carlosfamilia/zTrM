/**
 * src/sync/annotation-fingerprint.js — Annotation fingerprinting for zTrM.
 *
 * Computes deterministic fingerprints for annotations to detect changes,
 * duplicates, and concurrent modifications between Zotero and reMarkable sides.
 */

const crypto = typeof globalThis !== "undefined" && globalThis.crypto
  ? globalThis.crypto
  : null;

/**
 * Create an annotation fingerprinting utility.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Fingerprinting utility.
 */
function createAnnotationFingerprint(logger) {
  let _logger = logger;

  /**
   * Initialize with config.
   * @param {Object} [config] - Configuration object.
   * @param {Object} [config.logger] - Logger instance.
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
  }

  /**
   * Compute SHA-256 hash of a string.
   * @param {string} data - Data to hash.
   * @returns {Promise<string>} Hex-encoded SHA-256 hash.
   */
  async function _sha256(data) {
    if (crypto?.subtle) {
      const encoder = new TextEncoder();
      const hashBuffer = await crypto.subtle.digest("SHA-256", encoder.encode(data));
      const hashArray = new Uint8Array(hashBuffer);
      return Array.from(hashArray).map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    // Fallback for Node.js environments
    if (typeof require !== "undefined") {
      const cryptoModule = require("crypto");
      return cryptoModule.createHash("sha256").update(data).digest("hex");
    }
    throw new Error("No cryptographic primitive available for fingerprinting");
  }

  /**
   * Normalize a string for fingerprinting.
   * - Trim whitespace
   * - Collapse internal whitespace to single spaces
   * - Lowercase for comparison tolerance
   * @param {string} str - Input string.
   * @returns {string} Normalized string.
   */
  function _normalizeString(str) {
    if (str == null) return "";
    return String(str).trim().replace(/\s+/g, " ").toLowerCase();
  }

  function _normalizeComment(str) {
    const value = String(str == null ? "" : str)
      .trim()
      .toLowerCase()
      .replace(/^\[ztrm-rm\][^\n]*(?:\n|$)/, "");
    // Imported Zotero annotations carry a plugin bookkeeping line. It is not
    // annotation content and must not make an imported note differ from its
    // reMarkable source.
    return value.replace(/\s+/g, " ").trim();
  }

  /**
   * Normalize a coordinate value for tolerance-based comparison.
   * Rounds to 2 decimal places to tolerate insignificant floating-point differences.
   * @param {number} value - Coordinate value.
   * @returns {number} Rounded value.
   */
  function _normalizeCoordinate(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.round(Number(value) * 100) / 100;
  }

  /**
   * Normalize geometry for fingerprinting.
   * Sorts rectangles by position (top-to-bottom, left-to-right) for stability.
   * @param {Object[]} rects - Array of {x, y, w, h} rectangles.
   * @returns {string[]} Sorted and normalized rectangle strings.
   */
  function _normalizeGeometry(rects) {
    if (!Array.isArray(rects) || rects.length === 0) return [];
    return rects
      .map((r) => {
        // Zotero uses [x1, y1, x2, y2], while reMarkable uses
        // { x, y, w, h }. Convert both representations to the same form.
        if (Array.isArray(r) && r.length >= 4) {
          const values = r.slice(0, 4).map(Number);
          if (!values.every(Number.isFinite)) return null;
          const [x1, y1, x2, y2] = values;
          return [
            _normalizeCoordinate(Math.min(x1, x2)),
            _normalizeCoordinate(Math.min(y1, y2)),
            _normalizeCoordinate(Math.abs(x2 - x1)),
            _normalizeCoordinate(Math.abs(y2 - y1)),
          ].join(",");
        }
        if (!r || r.x == null || r.y == null ||
            !Number.isFinite(Number(r.x)) || !Number.isFinite(Number(r.y))) {
          return null;
        }
        const x = _normalizeCoordinate(Number(r.x));
        const y = _normalizeCoordinate(Number(r.y));
        const w = _normalizeCoordinate(Number(r.w) || 0);
        const h = _normalizeCoordinate(Number(r.h) || 0);
        return `${x},${y},${w},${h}`;
      })
      .filter(Boolean)
      .sort((a, b) => {
        const [ay, ax] = a.split(",").map(Number);
        const [by, bx] = b.split(",").map(Number);
        return ay !== by ? ay - by : ax - bx;
      });
  }

  /**
   * Normalize points for fingerprinting.
   * Rounds coordinates to tolerance threshold.
   * @param {Object[]} points - Array of {x, y} points.
   * @returns {string[]} Normalized point strings.
   */
  function _normalizePoints(points) {
    if (!Array.isArray(points) || points.length === 0) return [];
    // Ink paths are normally flat [x, y, x, y, ...] arrays. Accept object
    // points as well so decoded scene data has the same canonical form.
    if (typeof points[0] === "number") {
      const normalized = [];
      for (let i = 0; i + 1 < points.length; i += 2) {
        const x = Number(points[i]);
        const y = Number(points[i + 1]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          normalized.push(`${_normalizeCoordinate(x)},${_normalizeCoordinate(y)}`);
        }
      }
      return normalized;
    }
    return points
      .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map((p) => `${_normalizeCoordinate(Number(p.x))},${_normalizeCoordinate(Number(p.y))}`);
  }

  /**
   * Normalize color for fingerprinting.
   * Converts various color formats to a canonical lowercase hex form.
   * @param {string} color - Color string (hex, rgb, etc.).
   * @returns {string} Normalized color.
   */
  function _normalizeColor(color) {
    if (color == null) return "";
    const c = String(color).trim().toLowerCase();
    // Match #RRGGBB format
    const match = c.match(/^#?([0-9a-f]{6})$/);
    if (match) return `#${match[1].substring(0, 2)}${match[1].substring(2, 4)}${match[1].substring(4)}`;
    // Return as-is for non-hex colors (unknown formats preserved for detection)
    return c;
  }

  /**
   * Compute a fingerprint for a single annotation.
   * 
   * Fingerprint components (normalized):
   * - document identity
   * - page index
   * - annotation type
   * - geometry (normalized coordinates)
   * - color
   * - text content
   * - comment content
   * - source identity where stable
   * 
   * @param {Object} annotation - Canonical annotation object.
   * @returns {Promise<string>} Hex-encoded SHA-256 fingerprint.
   */
  async function computeAnnotationFingerprint(annotation) {
    if (!annotation || !annotation.type) {
      throw new Error("Invalid annotation: must have a type field");
    }

    const type = _normalizeString(annotation.type);
    const isNote = type === "note" || type === "notes";
    const comment = isNote
      ? (annotation.comment || annotation.note || annotation.text || "")
      : (annotation.comment || annotation.note || "");
    const parts = [
      // Document identity (stable)
      _normalizeString(annotation.documentId || annotation.rmDocumentId || ""),
      // Page index (integer)
      String(Math.max(0, Math.floor(Number(annotation.pageIndex) || Number(annotation.page) || 0))),
      // Annotation type (normalized to lowercase)
      type,
      // Geometry (sorted, normalized coordinates)
      ..._normalizeGeometry(
        annotation.rects || annotation.boundingRectangles || annotation.rmRects || []
      ),
      // Ink paths are part of the annotation's content and must participate
      // in change detection just like highlight rectangles.
      ..._normalizePoints(
        Array.isArray(annotation.paths) && Array.isArray(annotation.paths[0])
          ? annotation.paths.flat()
          : (annotation.paths || annotation.points || [])
      ),
      // Notes have no rectangle in the canonical RM representation, so retain
      // their anchor as identity-bearing geometry.
      _normalizeCoordinate(Number(annotation.anchorX) || 0),
      _normalizeCoordinate(Number(annotation.anchorY) || 0),
      // Color (normalized hex)
      _normalizeColor(annotation.color),
      // Text content (normalized whitespace, lowercase)
      // RM note decoding may expose visible note text as both text and
      // comment, while Zotero stores it as comment. Count it once.
      isNote ? "" : _normalizeString(annotation.text || ""),
      // Comment content (normalized whitespace, lowercase)
      _normalizeComment(comment),
      // Do not include Zotero/RM item identities here. They are assigned by
      // different systems and necessarily differ after export/import. Stable
      // pairing is maintained by the sync record; this hash represents only
      // annotation content and geometry.
    ];

    const fingerprintInput = parts.join("|");
    return await _sha256(fingerprintInput);
  }

  /**
   * Compute a fingerprint for an array of annotations (batch fingerprint).
   * Each annotation is individually fingerprinted, then all fingerprints are
   * sorted and concatenated for a stable batch hash.
   * 
   * @param {Object[]} annotations - Array of canonical annotation objects.
   * @returns {Promise<string>} Hex-encoded SHA-256 batch fingerprint.
   */
  async function computeBatchFingerprint(annotations) {
    if (!Array.isArray(annotations)) {
      throw new Error("Annotations must be an array");
    }

    if (annotations.length === 0) {
      return await _sha256("empty");
    }

    const individualFingerprints = [];
    for (const annotation of annotations) {
      try {
        const fp = await computeAnnotationFingerprint(annotation);
        individualFingerprints.push(fp);
      } catch (e) {
        _logger?.warn(`Skipping annotation during batch fingerprint: ${e.message}`);
      }
    }

    if (individualFingerprints.length === 0) {
      return await _sha256("empty");
    }

    // Sort for deterministic ordering
    individualFingerprints.sort();
    const batchInput = `batch:${individualFingerprints.join(",")}`;
    return await _sha256(batchInput);
  }

  /**
   * Compare two annotation fingerprints to determine if they represent the same content.
   * Returns true if fingerprints match exactly (same annotation).
   * 
   * @param {string} fp1 - First fingerprint.
   * @param {string} fp2 - Second fingerprint.
   * @returns {boolean} True if fingerprints match.
   */
  function fingerprintsMatch(fp1, fp2) {
    return fp1 === fp2;
  }

  /**
   * Check if an annotation has changed relative to a committed fingerprint.
   * 
   * @param {Object} annotation - Current annotation object.
   * @param {string} committedFingerprint - Previously committed fingerprint to compare against.
   * @returns {Promise<{changed: boolean, currentFingerprint: string}>} Change status.
   */
  async function checkAnnotationChange(annotation, committedFingerprint) {
    const currentFingerprint = await computeAnnotationFingerprint(annotation);
    return {
      changed: !fingerprintsMatch(currentFingerprint, committedFingerprint),
      currentFingerprint,
    };
  }

  /**
   * Check if annotation batches have changed relative to committed batch fingerprint.
   * 
   * @param {Object[]} currentAnnotations - Current annotation array.
   * @param {string} committedBatchFingerprint - Previously committed batch fingerprint.
   * @returns {Promise<{changed: boolean, currentBatchFingerprint: string}>} Change status.
   */
  async function checkBatchChange(currentAnnotations, committedBatchFingerprint) {
    const currentBatchFingerprint = await computeBatchFingerprint(currentAnnotations);
    return {
      changed: !fingerprintsMatch(currentBatchFingerprint, committedBatchFingerprint),
      currentBatchFingerprint,
    };
  }

  /**
   * Extract fingerprint-relevant fields from an annotation for display/debugging.
   * 
   * @param {Object} annotation - Annotation object.
   * @returns {Object} Fingerprint context.
   */
  function getFingerprintContext(annotation) {
    if (!annotation) return {};
    return {
      documentId: annotation.documentId || annotation.rmDocumentId || null,
      pageIndex: Number(annotation.pageIndex) || Number(annotation.page) || 0,
      type: annotation.type || null,
      color: annotation.color || null,
      textLength: (annotation.text || "").length,
      commentLength: (annotation.comment || annotation.note || "").length,
      rectCount: (annotation.rects || annotation.boundingRectangles || annotation.rmRects || []).length,
      pointCount: (annotation.points || annotation.rmPoints || []).length,
    };
  }

  return {
    init,
    computeAnnotationFingerprint,
    computeBatchFingerprint,
    fingerprintsMatch,
    checkAnnotationChange,
    checkBatchChange,
    getFingerprintContext,
    // Exposed helpers for testing
    _normalizeString,
    _normalizeCoordinate,
    _normalizeGeometry,
    _normalizePoints,
    _normalizeColor,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createAnnotationFingerprint;
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createAnnotationFingerprint = createAnnotationFingerprint;
}
