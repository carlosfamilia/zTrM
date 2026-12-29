/**
 * src/remarkable/rm-annotation-parser.js — reMarkable Annotation Package Parser.
 *
 * Normalizes Sync v3 document package data needed to convert reMarkable
 * annotation layers into Zotero annotations.
 *
 * Notes:
 * - JSON/text sidecars provide document/page metadata.
 * - v6 .rm scene layers are decoded through an injected decoder function.
 */

/**
 * Create a reMarkable annotation parser.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Annotation parser instance.
 */
function createRmAnnotationParser(logger) {

  // ---- Internal helpers --------------------------------------------------

  /**
   * Safely decode JSON bytes.
   * @param {Uint8Array|null} bytes - Raw bytes.
   * @returns {Object|null} Parsed object or null.
   */
  function _safeJson(bytes) {
    if (!bytes) return null;
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      logger.debug(`_safeJson: decode failed — ${e.message}`);
      return null;
    }
  }

  /**
   * Safely decode text bytes.
   * @param {Uint8Array|null} bytes - Raw bytes.
   * @returns {string} Decoded text or empty string.
   */
  function _safeText(bytes) {
    if (!bytes) return "";
    try {
      return new TextDecoder().decode(bytes);
    } catch (e) {
      logger.debug(`_safeText: decode failed — ${e.message}`);
      return "";
    }
  }

  /**
   * Parse pagedata text into an array of trimmed lines.
   * @param {Uint8Array|null} bytes - Raw pagedata bytes.
   * @returns {string[]} Array of trimmed lines.
   */
  function _parsePagedata(bytes) {
    let text = _safeText(bytes);
    if (!text) return [];
    return text.split("\n").map((l) => l.trim());
  }

  /**
   * Extract a page ID from an RM .rm entry ID.
   * @param {string} entryId - Entry ID like "abc123.rm".
   * @returns {string|null} Page ID or null.
   */
  function _pageIdFromRmEntryId(entryId) {
    if (!entryId || !entryId.endsWith(".rm")) return null;
    let slash = entryId.lastIndexOf("/");
    if (slash < 0) return null;
    return entryId.slice(slash + 1, -3);
  }

  /**
   * Parse the RM v6 header version from layer bytes.
   * @param {Uint8Array} bytes - Layer bytes.
   * @returns {number|null} Version number or null.
   */
  function _parseRmHeaderVersion(bytes) {
    let text = _safeText(bytes.slice(0, 96));
    let m = text.match(/version=(\d+)/);
    if (!m) return null;
    return Number(m[1]);
  }

  /**
   * Heuristic check whether a text string looks like a natural-language sentence.
   * @param {string} text - Text to check.
   * @returns {boolean} True if likely a sentence.
   */
  function _isLikelySentence(text) {
    if (!text || text.length < 8) return false;
    let alpha = (text.match(/[A-Za-z]/g) || []).length;
    let spaces = (text.match(/ /g) || []).length;
    if (alpha < 6) return false;
    if (spaces < 1 && text.length < 14) return false;
    let ratio = alpha / Math.max(1, text.length);
    if (ratio < 0.45) return false;
    if (!/[a-z]{3}/i.test(text)) return false;
    return true;
  }

  /**
   * Extract text runs from layer bytes (simple mode — no color).
   * @param {Uint8Array} bytes - Layer bytes.
   * @returns {string[]} Extracted text runs.
   */
  function _extractTextRuns(bytes) {
    let runs = [];
    if (!bytes || !bytes.length) return runs;

    let start = -1;
    for (let i = 0; i <= bytes.length; i++) {
      let c = i < bytes.length ? bytes[i] : 0;
      let printable = c >= 0x20 && c <= 0x7e;
      if (printable) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        let len = i - start;
        if (len >= 18) {
          let raw = new TextDecoder().decode(bytes.slice(start, i));
          let cleaned = raw
            .replace(/\s+/g, " ")
            .replace(/\bLayer 1\b/g, "")
            .replace(/^reMarkable \.lines file, version=\d+\s*/i, "")
            .replace(/l!$/g, "")
            .trim();
          if (_isLikelySentence(cleaned)) {
            runs.push(cleaned);
          }
        }
        start = -1;
      }
    }

    // De-dup while preserving order
    let out = [];
    let seen = new Set();
    for (let t of runs) {
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
    return out;
  }

  /**
   * Extract text runs with color codes from v6 layer bytes.
   * @param {Uint8Array} bytes - Layer bytes.
   * @returns {Object[]} Array of {text, colorCode, color, anchorX, anchorY, offset}.
   */
  function _extractTextRunsWithColor(bytes) {
    let out = [];
    if (!bytes || !bytes.length) return out;
    let dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const textRegex = /[ -~]{8,}l!/g;
    let text = _safeText(bytes);
    if (!text) return out;

    for (let m of text.matchAll(textRegex)) {
      if (!m || !m[0]) continue;
      let raw = m[0];
      let start = m.index || 0;
      let end = start + raw.length;
      let cleaned = raw
        .replace(/\s+/g, " ")
        .replace(/l!$/g, "")
        .trim();
      if (!_isLikelySentence(cleaned)) continue;

      let colorCode = null;
      let markerOffset = null;
      let anchorRawX = null;
      let anchorRawY = null;
      let markerFrom = end;
      let markerTo = Math.min(bytes.length - 6, end + 512);
      for (let i = markerFrom; i <= markerTo; i++) {
        if (bytes[i] === 0xa4 && bytes[i + 1] === 0x01) {
          markerOffset = i;
          colorCode =
            (bytes[i + 2]) |
            (bytes[i + 3] << 8) |
            (bytes[i + 4] << 16) |
            ((bytes[i + 5] << 24) >>> 0);
          if (i - 20 >= 0) {
            let x = dv.getFloat32(i - 20, true);
            if (Number.isFinite(x) && x > 0 && x < 100) anchorRawX = x;
          }
          if (i - 12 >= 0) {
            let y = dv.getFloat32(i - 12, true);
            if (Number.isFinite(y) && y > 0 && y < 100) anchorRawY = y;
          }
          break;
        }
      }

      out.push({
        text: cleaned,
        colorCode: colorCode == null ? null : (colorCode >>> 0),
        color: _rmColorNameToHex("", colorCode == null ? null : colorCode),
        markerOffset,
        anchorRawX,
        anchorRawY,
        anchorX: Number.isFinite(anchorRawX) ? anchorRawX * 72 : null,
        anchorY: Number.isFinite(anchorRawY) ? anchorRawY * 72 : null,
        offset: start,
      });
    }

    // De-dup by text while preserving first occurrence
    let dedup = [];
    let seen = new Set();
    for (let r of out) {
      let key = r.text;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      dedup.push(r);
    }
    return dedup;
  }

  /**
   * Map a reMarkable color code to the nearest Zotero highlight color.
   * @param {string} name - RM color name (fallback).
   * @param {number|null} code - RM color code.
   * @returns {string} Zotero hex color.
   */
  function _rmColorNameToHex(name, code) {
    if (code && Number.isFinite(Number(code))) {
      let n = Number(code) >>> 0;
      let hex = "#" + (n & 0xffffff).toString(16).padStart(6, "0");
      return _nearestZoteroColor(hex);
    }
    let key = String(name || "").toLowerCase();
    let map = {
      black: "#000000",
      blue: "#2ea8e5",
      cyan: "#2ea8e5",
      highlighterblue: "#2ea8e5",
      red: "#ff6666",
      green: "#5fb236",
      highlightergreen: "#5fb236",
      gray: "#aaaaaa",
      grey: "#aaaaaa",
      highlightergray: "#aaaaaa",
      magenta: "#e56eee",
      pink: "#e56eee",
      yellow: "#ffd400",
      highlighteryellow: "#ffd400",
      orange: "#f19837",
      highlighterorange: "#f19837",
      white: "#aaaaaa",
    };
    return map[key] || "#000000";
  }

  /**
   * Find the nearest Zotero palette color to a given hex.
   * @param {string} hex - Input hex color.
   * @returns {string} Nearest Zotero palette color.
   */
  function _nearestZoteroColor(hex) {
    let m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
    if (!m) return null;
    let n = parseInt(m[1], 16);
    let rgb = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
    let palette = [
      "#ffd400",
      "#ff6666",
      "#5fb236",
      "#2ea8e5",
      "#a28ae5",
      "#e56eee",
      "#f19837",
      "#aaaaaa",
    ];

    let best = palette[0];
    let bestDistance = Infinity;
    for (let color of palette) {
      let p = parseInt(color.slice(1), 16);
      let prgb = [(p >> 16) & 0xff, (p >> 8) & 0xff, p & 0xff];
      let d = Math.hypot(rgb[0] - prgb[0], rgb[1] - prgb[1], rgb[2] - prgb[2]);
      if (d < bestDistance) {
        best = color;
        bestDistance = d;
      }
    }
    return best;
  }

  /**
   * Heuristically extract ink stroke paths from layer bytes.
   * @param {Uint8Array} bytes - Layer bytes.
   * @param {number} pageIndex - Page index.
   * @param {string} pageId - Page ID.
   * @param {string} inkColor - Ink color hex.
   * @returns {Object[]} Ink stroke objects.
   */
  function _extractHeuristicInkPaths(bytes, pageIndex, pageId, inkColor) {
    if (!bytes || !bytes.length) return [];
    let dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let points = [];

    for (let i = 0; i + 8 <= bytes.length; i += 4) {
      let x = dv.getFloat32(i, true);
      let y = dv.getFloat32(i + 4, true);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < 20 || x > 1600) continue;
      if (y < 20 || y > 2500) continue;
      points.push({ off: i, x, y });
    }

    let paths = [];
    let current = [];
    for (let p of points) {
      if (!current.length) {
        current.push(p);
        continue;
      }
      let prev = current[current.length - 1];
      let offGap = p.off - prev.off;
      let dx = p.x - prev.x;
      let dy = p.y - prev.y;
      let dist = Math.hypot(dx, dy);

      if (offGap <= 40 && dist <= 120) {
        if (dist >= 0.5) current.push(p);
      } else {
        if (current.length >= 4) paths.push(current);
        current = [p];
      }
    }
    if (current.length >= 4) paths.push(current);

    return paths.map((path) => ({
      pageIndex,
      pageId,
      width: 2,
      color: inkColor,
      paths: [path.flatMap((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000])],
    }));
  }

  // ---- Public API --------------------------------------------------------

  /**
   * Build a normalized annotation package model from an rm-client package payload.
   * @param {Object} pkg - Package object with docId, contentBytes, metadataBytes, pagedataBytes, rmLayers.
   * @param {Function} [decodeLayerScene] - Optional v6 scene decoder function.
   * @returns {Object} Normalized annotation package.
   */
  function normalizeDocumentPackage(pkg, decodeLayerScene) {
    let content = _safeJson(pkg.contentBytes);
    let metadata = _safeJson(pkg.metadataBytes);
    let pagedata = _parsePagedata(pkg.pagedataBytes);
    let pageIds = Array.isArray(content?.pages) ? content.pages : [];
    if (!pageIds.length && Array.isArray(content?.cPages?.pages)) {
      pageIds = content.cPages.pages
        .map((page) => page?.id)
        .filter((id) => typeof id === "string" && id);
    }
    let warnings = [];

    let highlightColor = _rmColorNameToHex(
      content?.extraMetadata?.SecondaryHighlighterv2Color ||
        content?.extraMetadata?.LastHighlighterv2Color ||
        "yellow",
      content?.extraMetadata?.SecondaryHighlighterv2ColorCode ||
        content?.extraMetadata?.LastHighlighterv2ColorCode ||
        null
    );
    let inkColor = _rmColorNameToHex(
      content?.extraMetadata?.LastBallpointv2Color || "",
      null
    );

    let rmLayersByPage = {};
    let noteCandidates = [];
    let highlights = [];
    let inkStrokes = [];

    for (let layer of pkg.rmLayers || []) {
      let pageId = _pageIdFromRmEntryId(layer.entryId);
      if (!pageId) continue;
      let pageIndex = pageIds.indexOf(pageId);
      if (pageIndex < 0) pageIndex = 0;
      let rmVersion = layer.bytes ? _parseRmHeaderVersion(layer.bytes) : null;
      rmLayersByPage[pageId] = {
        entryId: layer.entryId,
        hash: layer.hash,
        size: layer.size,
        bytesLength: layer.bytes ? layer.bytes.length : 0,
        rmVersion,
      };

      let isV6 = rmVersion && rmVersion >= 6;
      let usedV6Scene = false;

      if (isV6 && decodeLayerScene) {
        try {
          let scene = decodeLayerScene({
            bytes: layer.bytes || new Uint8Array(),
            pageIndex,
            pageId,
            mapColorCodeToHex: (code) => _rmColorNameToHex("", code),
          });
          if (scene?.highlights?.length) highlights.push(...scene.highlights);
          if (scene?.inkStrokes?.length) inkStrokes.push(...scene.inkStrokes);
          if (scene?.sceneInfo) {
            rmLayersByPage[pageId].sceneInfo = scene.sceneInfo;
          }
          if (scene?.notes?.length) {
            for (let run of scene.notes) {
              noteCandidates.push({
                pageIndex,
                pageId,
                color: run.color || highlightColor,
                colorCode: run.colorCode == null ? null : (run.colorCode >>> 0),
                anchorX: Number.isFinite(run.anchorX) ? run.anchorX : null,
                anchorY: Number.isFinite(run.anchorY) ? run.anchorY : null,
                offset: Number.isFinite(run.offset)
                  ? run.offset
                  : (Number.isFinite(run.textOffset) ? run.textOffset : null),
                markerOffset: Number.isFinite(run.markerOffset) ? run.markerOffset : null,
                text: run.text || "",
              });
            }
          }
          usedV6Scene = true;
        } catch (e) {
          warnings.push(`v6 scene decode failed for ${layer.entryId}: ${e.message}`);
        }
      }

      if (isV6 && !usedV6Scene) {
        warnings.push(
          `RM layer ${layer.entryId} is lines v${rmVersion}; scene geometry decode unavailable.`
        );
      }

      if (!usedV6Scene) {
        let extractedWithColor = _extractTextRunsWithColor(layer.bytes || new Uint8Array());
        let extracted = extractedWithColor.length
          ? extractedWithColor
          : _extractTextRuns(layer.bytes || new Uint8Array()).map((t) => ({
            text: t,
            colorCode: null,
            color: highlightColor,
          }));
        if (extracted.length) {
          for (let run of extracted) {
            noteCandidates.push({
              pageIndex,
              pageId,
              color: run.color || highlightColor,
              colorCode: run.colorCode == null ? null : (run.colorCode >>> 0),
              anchorX: Number.isFinite(run.anchorX) ? run.anchorX : null,
              anchorY: Number.isFinite(run.anchorY) ? run.anchorY : null,
              offset: Number.isFinite(run.offset)
                ? run.offset
                : (Number.isFinite(run.textOffset) ? run.textOffset : null),
              markerOffset: Number.isFinite(run.markerOffset) ? run.markerOffset : null,
              text: run.text || "",
            });
          }
        }

        let layerInk = _extractHeuristicInkPaths(layer.bytes || new Uint8Array(), pageIndex, pageId, inkColor);
        if (layerInk.length) {
          inkStrokes.push(...layerInk);
        }
      }
    }

    let pages = pageIds.map((pageId, idx) => ({
      pageIndex: idx,
      pageId: pageId,
      rmLayer: rmLayersByPage[pageId] || null,
      pagedata: pagedata[idx] || "",
    }));

    return {
      docId: pkg.docId,
      visibleName: metadata?.visibleName || metadata?.VissibleName || "",
      pageCount: pageIds.length,
      pages: pages,
      hasAnyRmLayers: pages.some((p) => !!p.rmLayer),
      content: content || null,
      metadata: metadata || null,
      highlights: highlights,
      inkStrokes: inkStrokes,
      notes: noteCandidates,
      warnings: warnings,
    };
  }

  return {
    normalizeDocumentPackage,
    // Exposed helpers for testing
    _safeJson,
    _safeText,
    _parsePagedata,
    _pageIdFromRmEntryId,
    _rmColorNameToHex,
    _nearestZoteroColor,
    _extractTextRuns,
    _extractTextRunsWithColor,
  };
}

// CommonJS export for the Node/Vitest transform. The guard is inert in Zotero.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { createRmAnnotationParser };
}

// Register in classic-script factory namespace for zTrM (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createRmAnnotationParser = createRmAnnotationParser;
}
