/**
 * src/remarkable/rm-native-writer.js — Native reMarkable .rm v6 writer.
 *
 * Minimal writer for appending Zotero annotations to reMarkable v6 page
 * scene files. Supports only the block types needed for PDF annotations:
 * - base layer scaffold for empty pages
 * - SceneGlyphItemBlock for highlights
 * - SceneLineItemBlock for ink strokes
 */

/**
 * Create a reMarkable native annotation writer.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Native writer instance.
 */
function createRmNativeWriter(logger, config = {}) {
  const geometry = config.geometry || null;

  const HEADER = "reMarkable .lines file, version=6          ";
  let _authorId = 1;
  let _counter = 100000;

  // ---- ID helpers ------------------------------------------------------

  function _id(part1, part2) {
    return { part1, part2 };
  }

  function _idFromKey(key) {
    let m = String(key || "").match(/^(\d+):(\d+)$/);
    return m ? _id(Number(m[1]), Number(m[2])) : null;
  }

  function _idKey(id) {
    if (!id) return "";
    return `${Number(id.part1) || 0}:${Number(id.part2) || 0}`;
  }

  function _nextId() {
    _counter++;
    return _id(_authorId, _counter);
  }

  function _zeroId() {
    return _id(0, 0);
  }

  function _rootGroupId() {
    return _id(0, 1);
  }

  function _layerTreeId() {
    return _id(0, 11);
  }

  function _ensureArray(value) {
    return Array.isArray(value) ? value : [];
  }

  // ---- Color helpers ----------------------------------------------------

  function _hexToRgba(color, fallback) {
    if (fallback === undefined) fallback = [0, 0, 0, 255];
    let m = String(color || "").trim().match(/^#?([0-9a-f]{6})$/i);
    if (!m) return fallback;
    let n = parseInt(m[1], 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 255];
  }

  function _nearestPaletteColor(color, palette) {
    let rgb = _hexToRgba(color, null);
    if (!rgb) return palette[0];
    let best = palette[0];
    let bestDistance = Infinity;
    for (let p of palette) {
      let d = Math.hypot(rgb[0] - p.rgb[0], rgb[1] - p.rgb[1], rgb[2] - p.rgb[2]);
      if (d < bestDistance) {
        best = p;
        bestDistance = d;
      }
    }
    return best;
  }

  function _rmPaletteColor(color, palette) {
    let c = String(color || "").toLowerCase();
    for (let p of palette) {
      if (p.zotero.includes(c)) return p;
    }
    return _nearestPaletteColor(c, palette);
  }

  // ---- Binary writer ----------------------------------------------------

  function _makeWriter() {
    let bytes = [];
    let push = (...values) => {
      for (let v of values) bytes.push(v & 0xff);
    };
    let writeVarUint = (value) => {
      value = Number(value) >>> 0;
      while (true) {
        let b = value & 0x7f;
        value >>>= 7;
        if (value) push(b | 0x80);
        else {
          push(b);
          break;
        }
      }
    };
    let writeTag = (index, type) => writeVarUint((index << 4) | type);
    let writeU8 = (value) => push(value);
    let writeU16 = (value) => {
      value = Number(value) >>> 0;
      push(value, value >> 8);
    };
    let writeU32 = (value) => {
      value = Number(value) >>> 0;
      push(value, value >> 8, value >> 16, value >> 24);
    };
    let writeF32 = (value) => {
      let b = new Uint8Array(4);
      new DataView(b.buffer).setFloat32(0, Number(value) || 0, true);
      push(...b);
    };
    let writeF64 = (value) => {
      let b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, Number(value) || 0, true);
      push(...b);
    };
    let writeBool = (value) => writeU8(value ? 1 : 0);
    let writeBytes = (data) => push(...data);
    let writeStringRaw = (value) => {
      let encoded = new TextEncoder().encode(String(value || ""));
      writeVarUint(encoded.length);
      writeBool(true);
      writeBytes(encoded);
    };
    let writeIdRaw = (id) => {
      writeU8(Number(id?.part1) || 0);
      writeVarUint(Number(id?.part2) || 0);
    };
    let withBuffer = (fn) => {
      let prior = bytes;
      bytes = [];
      fn();
      let out = bytes;
      bytes = prior;
      return out;
    };
    let writeSubblock = (index, fn) => {
      let body = withBuffer(fn);
      writeTag(index, 0x0c);
      writeU32(body.length);
      writeBytes(body);
    };
    let writeBlock = (type, minVersion, currentVersion, fn) => {
      let body = withBuffer(fn);
      writeU32(body.length);
      writeU8(0);
      writeU8(minVersion);
      writeU8(currentVersion);
      writeU8(type);
      writeBytes(body);
    };
    let api = {
      result: () => new Uint8Array(bytes),
      writeHeader: () => writeBytes(new TextEncoder().encode(HEADER)),
      writeBlock,
      writeSubblock,
      writeU8,
      writeU16,
      writeU32,
      writeF32,
      writeF64,
      writeBool,
      writeBytes,
      writeVarUint,
      writeTag,
      writeId: (index, id) => {
        writeTag(index, 0x0f);
        writeIdRaw(id);
      },
      writeBoolField: (index, value) => {
        writeTag(index, 0x01);
        writeBool(value);
      },
      writeInt: (index, value) => {
        writeTag(index, 0x04);
        writeU32(value);
      },
      writeFloat: (index, value) => {
        writeTag(index, 0x04);
        writeF32(value);
      },
      writeDouble: (index, value) => {
        writeTag(index, 0x08);
        writeF64(value);
      },
      writeString: (index, value) => writeSubblock(index, () => writeStringRaw(value)),
      writeColor: (index, rgba) => {
        let [r, g, b, a] = rgba;
        api.writeInt(index, (b | (g << 8) | (r << 16) | (a << 24)) >>> 0);
      },
      writeIdRaw,
      writeStringRaw,
    };
    return api;
  }

  // ---- CRDT helpers -----------------------------------------------------

  function _writeLwwString(w, index, timestamp, value) {
    w.writeSubblock(index, () => {
      w.writeId(1, timestamp);
      w.writeString(2, value);
    });
  }

  function _writeLwwBool(w, index, timestamp, value) {
    w.writeSubblock(index, () => {
      w.writeId(1, timestamp);
      w.writeBoolField(2, value);
    });
  }

  function _writeBaseBlocks(w) {
    let layerTree = _layerTreeId();
    let rootGroup = _rootGroupId();

    w.writeBlock(0x09, 1, 1, () => {
      w.writeVarUint(1);
      w.writeSubblock(0, () => {
        // Stable author UUID bytes for zTrM.
        w.writeVarUint(16);
        w.writeBytes(new Uint8Array([0x7a, 0x54, 0x72, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]));
        w.writeU16(_authorId);
      });
    });

    w.writeBlock(0x00, 1, 1, () => {
      w.writeId(1, _id(_authorId, 1));
      w.writeBoolField(2, true);
      w.writeBoolField(3, false);
    });

    w.writeBlock(0x0a, 0, 1, () => {
      w.writeInt(1, 1);
      w.writeInt(2, 0);
      w.writeInt(3, 0);
      w.writeInt(4, 0);
      w.writeInt(5, 0);
    });

    w.writeBlock(0x01, 1, 2, () => {
      w.writeId(1, layerTree);
      w.writeId(2, _zeroId());
      w.writeBoolField(3, true);
      w.writeSubblock(4, () => w.writeId(1, rootGroup));
    });

    w.writeBlock(0x02, 1, 2, () => {
      w.writeId(1, rootGroup);
      _writeLwwString(w, 2, _id(0, 2), "");
      _writeLwwBool(w, 3, _id(0, 3), true);
    });

    w.writeBlock(0x02, 1, 2, () => {
      w.writeId(1, layerTree);
      _writeLwwString(w, 2, _id(0, 12), "Layer 1");
      _writeLwwBool(w, 3, _id(0, 13), true);
    });

    w.writeBlock(0x04, 1, 1, () => {
      w.writeId(1, rootGroup);
      w.writeId(2, _id(0, 13));
      w.writeId(3, _zeroId());
      w.writeId(4, _zeroId());
      w.writeInt(5, 0);
      w.writeSubblock(6, () => {
        w.writeU8(0x02);
        w.writeId(2, layerTree);
      });
    });
  }

  function _validPaperSize(value) {
    return Array.isArray(value) && value.length === 2 &&
      Number.isInteger(Number(value[0])) && Number(value[0]) > 0 &&
      Number.isInteger(Number(value[1])) && Number(value[1]) > 0;
  }

  function _writeSceneInfo(w, sceneInfo) {
    const paperSize = sceneInfo?.paperSize;
    if (!_validPaperSize(paperSize)) {
      throw new Error("Explicit SceneInfo.paper_size is required for a new v6 layer");
    }
    w.writeBlock(0x0d, 0, 1, () => {
      // SceneInfo.current_layer is an LWW CRDT id. The layer-tree id is the
      // current layer for the scaffold emitted by this writer.
      w.writeSubblock(1, () => {
        w.writeId(1, _id(0, 0));
        w.writeId(2, _layerTreeId());
      });
      w.writeSubblock(5, () => {
        w.writeU32(Number(paperSize[0]));
        w.writeU32(Number(paperSize[1]));
      });
    });
  }

  // ---- Existing layer scanning ------------------------------------------

  /**
   * Read enough of an existing v6 layer to append safely.
   */
  function _existingLayerInfo(bytes) {
    let fallback = { parentId: _layerTreeId(), maxCounter: _counter, lastItemId: _zeroId() };
    if (!bytes || bytes.length < HEADER.length) return fallback;
    let header = new TextDecoder().decode(bytes.slice(0, HEADER.length));
    if (header !== HEADER) return fallback;

    let c = {
      bytes,
      dv: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      pos: HEADER.length,
      readU8() { return this.bytes[this.pos++]; },
      readU32() { let v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; },
      readVarUint() {
        let shift = 0;
        let value = 0;
        while (this.pos < this.bytes.length) {
          let b = this.readU8();
          value |= (b & 0x7f) << shift;
          if ((b & 0x80) === 0) return value >>> 0;
          shift += 7;
        }
        return 0;
      },
      readId() {
        return { part1: this.readU8(), part2: this.readVarUint() };
      },
    };

    let layer = null;
    let maxCounter = _counter;
    let lastItemId = _zeroId();
    while (c.pos + 8 <= bytes.length) {
      let len = c.readU32();
      c.readU8();
      c.readU8();
      c.readU8();
      let type = c.readU8();
      let start = c.pos;
      let end = start + len;
      if (end > bytes.length) break;
      try {
        if (type === 0x01) {
          let treeIdTag = c.readVarUint();
          if ((treeIdTag & 0x0f) === 0x0f) {
            let treeId = c.readId();
            if (!(treeId.part1 === 0 && treeId.part2 === 0)) layer = treeId;
          }
        } else if (type === 0x03 || type === 0x05) {
          let parentTag = c.readVarUint();
          if ((parentTag & 0x0f) !== 0x0f) throw new Error("Unexpected scene parent tag");
          c.readId();
          let itemTag = c.readVarUint();
          if ((itemTag & 0x0f) !== 0x0f) throw new Error("Unexpected scene item tag");
          let itemId = c.readId();
          if (itemId.part1 === _authorId) {
            maxCounter = Math.max(maxCounter, Number(itemId.part2) || 0);
          }
          let leftTag = c.readVarUint();
          if ((leftTag & 0x0f) !== 0x0f) throw new Error("Unexpected scene left tag");
          c.readId();
          let rightTag = c.readVarUint();
          if ((rightTag & 0x0f) !== 0x0f) throw new Error("Unexpected scene right tag");
          let rightId = c.readId();
          if (rightId.part1 === 0 && rightId.part2 === 0) {
            lastItemId = itemId;
          }
        }
      } catch (e) {
        // Partial/unknown blocks are isolated by length; keep scanned data.
      }
      c.pos = end;
    }
    return { parentId: layer || _layerTreeId(), maxCounter, lastItemId };
  }

  function _writeSceneItemHeader(w, parentId, itemId, leftId, rightId) {
    w.writeId(1, parentId);
    w.writeId(2, itemId);
    w.writeId(3, leftId || _zeroId());
    w.writeId(4, rightId || _zeroId());
    w.writeInt(5, 0);
  }

  // ---- Scene item writers -----------------------------------------------

  function _writeGlyph(w, annotation, parentId, leftId) {
    let itemId = _idFromKey(annotation.rmReplaceItemId || annotation.rmItemId) || _nextId();
    let itemRightId = _idFromKey(annotation.rmRightId) || _zeroId();
    let itemParentId = _idFromKey(annotation.rmParentId) || parentId;
    let itemLeftId = _idFromKey(annotation.rmLeftId) || leftId;
    annotation.rmWrittenItemId = _idKey(itemId);
    annotation.rmWrittenParentId = _idKey(itemParentId);
    annotation.rmWrittenLeftId = _idKey(itemLeftId);
    annotation.rmWrittenRightId = _idKey(itemRightId);
    let rects = _ensureArray(annotation.rmRects);
    let text = annotation.text || annotation.comment || "";
    let rmColor = globalThis.zTrMColorMapping.toRm(annotation.color, "glyph");
    w.writeBlock(0x03, 1, 1, () => {
      _writeSceneItemHeader(w, itemParentId, itemId, itemLeftId, itemRightId);
      w.writeSubblock(6, () => {
        w.writeU8(0x01);
        w.writeInt(3, String(text).length);
        w.writeInt(
          4,
          Number.isFinite(Number(annotation.rmColorId))
            ? Number(annotation.rmColorId)
            : rmColor.id
        );
        w.writeString(5, text);
        w.writeSubblock(6, () => {
          w.writeVarUint(rects.length);
          for (let r of rects) {
            w.writeF64(r.x);
            w.writeF64(r.y);
            w.writeF64(r.w);
            w.writeF64(r.h);
          }
        });
        w.writeColor(10, [...rmColor.rgb, 255]);
      });
    });
    return itemId;
  }

  function _writeLine(w, annotation, parentId, leftId) {
    let itemId = _idFromKey(annotation.rmReplaceItemId || annotation.rmItemId) || _nextId();
    let itemRightId = _idFromKey(annotation.rmRightId) || _zeroId();
    let itemParentId = _idFromKey(annotation.rmParentId) || parentId;
    let itemLeftId = _idFromKey(annotation.rmLeftId) || leftId;
    annotation.rmWrittenItemId = _idKey(itemId);
    annotation.rmWrittenParentId = _idKey(itemParentId);
    annotation.rmWrittenLeftId = _idKey(itemLeftId);
    annotation.rmWrittenRightId = _idKey(itemRightId);
    let rmColor = globalThis.zTrMColorMapping.toRm(annotation.rmColor || annotation.color, "line");
    let width = Math.max(1, Math.round((Number(annotation.rmWidth) || 2) * 4));
    w.writeBlock(0x05, 2, 2, () => {
      _writeSceneItemHeader(w, itemParentId, itemId, itemLeftId, itemRightId);
      w.writeSubblock(6, () => {
        w.writeU8(0x03);
        w.writeInt(1, 15);
        w.writeInt(2, rmColor.id);
        w.writeDouble(3, Math.max(0.5, Number(annotation.rmWidth) || 2) / 2);
        w.writeFloat(4, 0);
        w.writeSubblock(5, () => {
          for (let p of _ensureArray(annotation.rmPoints)) {
            w.writeF32(p.x);
            w.writeF32(p.y);
            w.writeU16(0);
            w.writeU16(width);
            w.writeU8(0);
            w.writeU8(255);
          }
        });
        w.writeId(6, _id(0, 1));
        w.writeColor(8, [...rmColor.rgb, 255]);
      });
    });
    return itemId;
  }

  // ---- Public API -------------------------------------------------------

  /**
   * Remove complete v6 scene item blocks by CRDT item key.
   * @param {Uint8Array} existingBytes - Existing layer bytes.
   * @param {string[]} itemKeys - Item keys to remove.
   * @returns {Uint8Array} Filtered bytes.
   */
  function removeSceneItems(existingBytes, itemKeys) {
    let removeKeys = new Set(_ensureArray(itemKeys).filter(Boolean));
    if (!existingBytes || !existingBytes.length || !removeKeys.size) return existingBytes;
    let bytes = existingBytes instanceof Uint8Array ? existingBytes : new Uint8Array(existingBytes);
    if (bytes.length < HEADER.length) return bytes;
    let header = new TextDecoder().decode(bytes.slice(0, HEADER.length));
    if (header !== HEADER) return bytes;

    let out = Array.from(bytes.slice(0, HEADER.length));
    let c = {
      bytes,
      dv: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      pos: HEADER.length,
      readU8() { return this.bytes[this.pos++]; },
      readU32() { let v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; },
      readVarUint() {
        let shift = 0;
        let value = 0;
        while (this.pos < this.bytes.length) {
          let b = this.readU8();
          value |= (b & 0x7f) << shift;
          if ((b & 0x80) === 0) return value >>> 0;
          shift += 7;
        }
        return 0;
      },
      readId() {
        return { part1: this.readU8(), part2: this.readVarUint() };
      },
    };

    while (c.pos + 8 <= bytes.length) {
      let blockStart = c.pos;
      let len = c.readU32();
      c.readU8();
      c.readU8();
      c.readU8();
      let type = c.readU8();
      let bodyEnd = c.pos + len;
      if (bodyEnd > bytes.length) break;

      let remove = false;
      try {
        if (type === 0x03 || type === 0x05) {
          let parentTag = c.readVarUint();
          if ((parentTag & 0x0f) !== 0x0f) throw new Error("Unexpected scene parent tag");
          c.readId();
          let itemTag = c.readVarUint();
          if ((itemTag & 0x0f) !== 0x0f) throw new Error("Unexpected scene item tag");
          remove = removeKeys.has(_idKey(c.readId()));
        }
      } catch (e) {
        remove = false;
      }

      if (!remove) {
        out.push(...bytes.slice(blockStart, bodyEnd));
      }
      c.pos = bodyEnd;
    }

    if (c.pos < bytes.length) {
      out.push(...bytes.slice(c.pos));
    }
    return new Uint8Array(out);
  }

  /**
   * Remove all native annotation scene items from a layer while preserving
   * non-annotation scene/base blocks. Used only by the temporary full rewrite
   * path, where old layers may contain items with identities the decoder did
   * not expose.
   * @param {Uint8Array} existingBytes - Existing layer bytes.
   * @returns {Uint8Array} Filtered bytes.
   */
  function removeAllSceneItems(existingBytes) {
    if (!existingBytes || !existingBytes.length) return existingBytes;
    let bytes = existingBytes instanceof Uint8Array ? existingBytes : new Uint8Array(existingBytes);
    if (bytes.length < HEADER.length) return bytes;
    let header = new TextDecoder().decode(bytes.slice(0, HEADER.length));
    if (header !== HEADER) return bytes;

    let out = Array.from(bytes.slice(0, HEADER.length));
    let pos = HEADER.length;
    while (pos + 8 <= bytes.length) {
      let blockStart = pos;
      let dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let len = dv.getUint32(pos, true);
      pos += 4;
      let type = bytes[pos + 3];
      pos += 4;
      let bodyEnd = pos + len;
      if (bodyEnd > bytes.length) break;
      if (type !== 0x03 && type !== 0x05) {
        out.push(...bytes.slice(blockStart, bodyEnd));
      }
      pos = bodyEnd;
    }
    if (pos < bytes.length) out.push(...bytes.slice(pos));
    return new Uint8Array(out);
  }

  /**
   * Append prepared Zotero annotations as native reMarkable v6 scene items.
   * @param {Uint8Array} existingBytes - Existing layer bytes (or null for new).
   * @param {Object[]} annotations - Prepared annotation objects.
   * @returns {Uint8Array} Updated layer bytes.
   */
  function appendAnnotations(existingBytes, annotations, options = {}) {
    let w = _makeWriter();
    let existing = existingBytes && existingBytes.length ? existingBytes : null;
    if (existing) {
      w.writeBytes(existing);
    } else {
      if (!_validPaperSize(options.sceneInfo?.paperSize)) {
        throw new Error("Explicit SceneInfo.paper_size is required for a new v6 layer");
      }
      w.writeHeader();
      _writeBaseBlocks(w);
      _writeSceneInfo(w, options.sceneInfo);
    }

    let layerInfo = _existingLayerInfo(existing || w.result());
    _counter = Math.max(_counter, layerInfo.maxCounter);
    let parentId = layerInfo.parentId;
    let leftId = layerInfo.lastItemId || _zeroId();

    for (let annotation of _ensureArray(annotations)) {
      // Anchored notes are intentionally unsupported until their device
      // coordinate semantics are defined and validated.
      if (annotation.type === "note") continue;
      if (annotation.type === "highlight") {
        leftId = _writeGlyph(w, annotation, parentId, leftId);
      } else if (annotation.type === "ink") {
        leftId = _writeLine(w, annotation, parentId, leftId);
      }
    }
    return w.result();
  }

  /**
   * Rebuild a layer after all of its scene items have been removed.
   *
   * A replacement normally reuses the old CRDT item id. That is useful for
   * an in-place update, but it is not safe when the old scene block has first
   * been removed: Remarkable can retain the old item tombstone and ignore the
   * recreated block. Rebuilds therefore retain the layer scaffold, allocate
   * fresh ids above the previous counter, and copy the generated identities
   * back to the prepared annotations.
   *
   * @param {Uint8Array} existingBytes - Existing layer bytes.
   * @param {Object[]} annotations - Prepared annotations to write.
   * @returns {Uint8Array} Rebuilt layer bytes.
   */
  function rewriteAnnotations(existingBytes, annotations, options = {}) {
    if (!existingBytes || !existingBytes.length) {
      return appendAnnotations(existingBytes, annotations, options);
    }

    const bytes = existingBytes instanceof Uint8Array
      ? existingBytes
      : new Uint8Array(existingBytes);
    const layerInfo = _existingLayerInfo(bytes);
    const scaffold = removeAllSceneItems(bytes);

    // The scene scan must happen before stripping the old items so newly
    // allocated ids cannot collide with ids that are being deleted.
    _counter = Math.max(_counter, layerInfo.maxCounter);
    const fresh = _ensureArray(annotations).map(annotation => ({
      ...annotation,
      rmItemId: null,
      rmReplaceItemId: null,
      rmLeftId: null,
      rmRightId: null,
    }));
    const result = appendAnnotations(scaffold, fresh, options);

    for (let index = 0; index < _ensureArray(annotations).length; index++) {
      const source = annotations[index];
      const generated = fresh[index];
      if (!source || !generated) continue;
      for (const field of [
        "rmWrittenItemId", "rmWrittenParentId", "rmWrittenLeftId", "rmWrittenRightId",
      ]) {
        source[field] = generated[field];
      }
    }
    return result;
  }

  /**
   * Replace selected scene items without reusing their CRDT identities.
   * Unrelated scene items remain in the layer.
   *
   * @param {Uint8Array} existingBytes - Existing layer bytes.
   * @param {string[]} removeIds - Scene item identities to remove.
   * @param {Object[]} annotations - Prepared replacement annotations.
   * @returns {Uint8Array} Updated layer bytes.
   */
  function replaceAnnotations(existingBytes, removeIds, annotations) {
    const stripped = removeSceneItems(existingBytes, removeIds);
    const sourceAnnotations = _ensureArray(annotations);
    const fresh = sourceAnnotations.map(annotation => ({
      ...annotation,
      rmItemId: null,
      rmReplaceItemId: null,
      rmLeftId: null,
      rmRightId: null,
    }));
    const result = appendAnnotations(stripped, fresh);

    for (let index = 0; index < sourceAnnotations.length; index++) {
      const source = sourceAnnotations[index];
      const generated = fresh[index];
      if (!source || !generated) continue;
      for (const field of [
        "rmWrittenItemId", "rmWrittenParentId", "rmWrittenLeftId", "rmWrittenRightId",
      ]) {
        source[field] = generated[field];
      }
    }
    return result;
  }

  /**
   * Convert Zotero annotation coordinates to reMarkable page coordinates.
   * @param {Object} attachment - Zotero PDF attachment item (unused, kept for API compat).
   * @param {Object} normalizedRm - Normalized RM document data with an
   * explicit per-page SceneInfo frame for every page being exported.
   * @param {Object[]} annotations - Normalized annotation objects.
   * @param {Object[]} pageMetrics - Array of {width, height} per page from pdf-reader.
   * @returns {Object[]} Prepared annotations with rmRects/rmPoints/rmWidth.
   */
  async function prepareForRm(attachment, normalizedRm, annotations, pageMetrics) {
    if (!pageMetrics || !pageMetrics.length) {
      throw new Error("Page metrics required for prepareForRm");
    }
    let out = [];
    for (let annotation of _ensureArray(annotations)) {
      if (annotation.type === "note") continue;
      let pageIndex = Math.max(0, Number(annotation.pageIndex) || 0);
      let pdfMetric = pageMetrics[pageIndex];
      if (!pdfMetric) continue;

      // Existing layers are authoritative. A page without a layer must carry
      // an explicit bootstrap frame; document view metadata is not geometry.
      const page = normalizedRm?.pages?.[pageIndex] || null;
      const rmLayer = page?.rmLayer || null;
      const sceneInfo = rmLayer
        ? rmLayer.sceneInfo || null
        : page?.sceneInfo || page?.bootstrapSceneInfo || normalizedRm?.sceneInfo ||
          normalizedRm?.bootstrapSceneInfo || normalizedRm?.content?.sceneInfo ||
          normalizedRm?.content?.bootstrapSceneInfo || null;
      let content = {
        ...(normalizedRm?.content || {}),
        sceneInfo,
      };
      if (!_validPaperSize(sceneInfo?.paperSize)) {
        throw new Error(`SceneInfo.paper_size unavailable for page ${pageIndex}`);
      }
      if (!geometry?.resolve || !geometry?.pdfToRm) {
        throw new Error("v6 scene geometry provider is required");
      }
      const rmMetric = geometry.resolve(content, pdfMetric);
      geometry.log?.(rmMetric.profile, pdfMetric, rmMetric, "PDF→RM");
      logger?.debug?.(
        `[geometry] PDF→RM page=${pageIndex}` +
        ` scene=${sceneInfo.paperSize[0]}x${sceneInfo.paperSize[1]}` +
        ` rm=${rmMetric.width}x${rmMetric.height} left=${rmMetric.left}`
      );

      function _pdfPointToRm(x, y) {
        // Text highlights and pen/ink paths use reMarkable's vertically
        // mirrored scene convention. Notes remain top-origin anchored points.
        const annotationType = String(annotation.type || "").toLowerCase();
        const flipY = annotationType === "highlight" || annotationType === "ink";
        return geometry.pdfToRm(content, pdfMetric, x, y, { flipY });
      }

      if (annotation.type === "highlight") {
        let rmRects = [];
        let sourceRects = _ensureArray(annotation.rects);
        for (let rect of sourceRects) {
          let p1 = _pdfPointToRm(rect[0], rect[1]);
          let p2 = _pdfPointToRm(rect[2], rect[3]);
          let x1 = Math.min(p1.x, p2.x);
          let y1 = Math.min(p1.y, p2.y);
          let x2 = Math.max(p1.x, p2.x);
          let y2 = Math.max(p1.y, p2.y);
          if (x2 - x1 >= 1 && y2 - y1 >= 1) {
            rmRects.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
          }
        }
        if (rmRects.length) {
          let color = annotation.color;
          if (annotation.type === "highlight") {
            logger?.debug?.(
              `[geometry] Highlight Y PDF→RM text=${JSON.stringify(String(annotation.text || "").slice(0, 60))}` +
              ` zoteroX=[${sourceRects.map(rect => `${rect[0]},${rect[2]}`).join(";")}]` +
              ` rmX=[${rmRects.map(rect => `${rect.x},${rect.x + rect.w}`).join(";")}]` +
              ` zoteroY=[${sourceRects.map(rect => `${rect[1]},${rect[3]}`).join(";")}]` +
              ` rmY=[${rmRects.map(rect => `${rect.y},${rect.y + rect.h}`).join(";")}]`
            );
          }
          out.push({ ...annotation, color, rmRects, sceneInfo });
        }
      } else if (annotation.type === "ink") {
        for (let path of _ensureArray(annotation.paths)) {
          let rmPoints = [];
          for (let i = 0; i + 1 < path.length; i += 2) {
            rmPoints.push(_pdfPointToRm(path[i], path[i + 1]));
          }
          if (rmPoints.length >= 2) {
            let scale = Math.min(rmMetric.width / pdfMetric.width, rmMetric.height / pdfMetric.height);
            out.push({ ...annotation, rmPoints, rmWidth: (Number(annotation.width) || 2) * scale, sceneInfo });
          }
        }
      }
    }
    return out;
  }

  return {
    appendAnnotations,
    rewriteAnnotations,
    replaceAnnotations,
    removeSceneItems,
    removeAllSceneItems,
    prepareForRm,
    // Exposed helpers for testing
    _rmColorNameToHex: _rmPaletteColor,
    _hexToRgba,
  };
}

// CommonJS export for the Node/Vitest transform. The guard is inert in Zotero.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { createRmNativeWriter };
}

// Register in classic-script factory namespace for zTrM (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createRmNativeWriter = createRmNativeWriter;
}
