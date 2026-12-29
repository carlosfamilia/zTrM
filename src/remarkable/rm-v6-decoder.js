/**
 * Decoder for the reMarkable v6 scene blocks used by zTrM.
 * Unknown blocks are skipped by their declared length.
 */
function createRmV6Decoder() {
  const HEADER = "reMarkable .lines file, version=6          ";
  const TAG = { byte4: 0x4, byte8: 0x8, len4: 0xc, id: 0xf };

  function cursor(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      bytes, view, position: 0,
      readU8() {
        if (this.position + 1 > bytes.length) throw new Error("Unexpected EOF");
        return bytes[this.position++];
      },
      readU16() {
        if (this.position + 2 > bytes.length) throw new Error("Unexpected EOF");
        const value = view.getUint16(this.position, true);
        this.position += 2;
        return value;
      },
      readU32() {
        if (this.position + 4 > bytes.length) throw new Error("Unexpected EOF");
        const value = view.getUint32(this.position, true);
        this.position += 4;
        return value;
      },
      readF32() {
        if (this.position + 4 > bytes.length) throw new Error("Unexpected EOF");
        const value = view.getFloat32(this.position, true);
        this.position += 4;
        return value;
      },
      readF64() {
        if (this.position + 8 > bytes.length) throw new Error("Unexpected EOF");
        const value = view.getFloat64(this.position, true);
        this.position += 8;
        return value;
      },
      readBytes(length) {
        if (this.position + length > bytes.length) throw new Error("Unexpected EOF");
        const value = bytes.slice(this.position, this.position + length);
        this.position += length;
        return value;
      },
      readVarUint() {
        let value = 0;
        let shift = 0;
        while (shift <= 63) {
          const byte = this.readU8();
          value |= (byte & 0x7f) << shift;
          if (!(byte & 0x80)) return value >>> 0;
          shift += 7;
        }
        throw new Error("Invalid variable integer");
      },
    };
  }

  function readTag(input) {
    const encoded = input.readVarUint();
    return { index: encoded >> 4, type: encoded & 0xf };
  }

  function hasTag(input, index, type) {
    const position = input.position;
    try {
      const tag = readTag(input);
      return tag.index === index && tag.type === type;
    } catch (_) {
      return false;
    } finally {
      input.position = position;
    }
  }

  function expectTag(input, index, type) {
    const tag = readTag(input);
    if (tag.index !== index || tag.type !== type) {
      throw new Error(`Unexpected tag ${tag.index}/${tag.type}`);
    }
  }

  function readId(input, index) {
    expectTag(input, index, TAG.id);
    return { part1: input.readU8(), part2: input.readVarUint() };
  }

  function idKey(id) {
    return id ? `${Number(id.part1) || 0}:${Number(id.part2) || 0}` : null;
  }

  function readU32(input, index) {
    expectTag(input, index, TAG.byte4);
    return input.readU32();
  }

  function readF32(input, index) {
    expectTag(input, index, TAG.byte4);
    return input.readF32();
  }

  function readF64(input, index) {
    expectTag(input, index, TAG.byte8);
    return input.readF64();
  }

  function subrecord(input, index, callback) {
    expectTag(input, index, TAG.len4);
    const length = input.readU32();
    const end = Math.min(input.bytes.length, input.position + length);
    try {
      return callback(end);
    } finally {
      input.position = end;
    }
  }

  function readString(input, index) {
    return subrecord(input, index, () => {
      const length = input.readVarUint();
      input.readU8();
      return new TextDecoder().decode(input.readBytes(length));
    });
  }

  function readColor(input, index) {
    if (!hasTag(input, index, TAG.byte4)) return null;
    const packed = readU32(input, index);
    return {
      r: (packed >>> 16) & 0xff,
      g: (packed >>> 8) & 0xff,
      b: packed & 0xff,
    };
  }

  function hexFromGlyphRgb(color) {
    return globalThis.zTrMColorMapping.fromRgb(color, "glyph");
  }

  function hexFromLineId(id) {
    return globalThis.zTrMColorMapping.fromId(id, "line") || "#000000";
  }

  function hexFromHighlighterLineId(id, fallback) {
    return globalThis.zTrMColorMapping.fromId(id, "highlighter") || fallback || "#ffd400";
  }

  function hexFromHighlighterRgb(color) {
    return globalThis.zTrMColorMapping.fromRgb(color, "highlighter");
  }

  function hexFromRgb(color) {
    return globalThis.zTrMColorMapping.fromRgb(color, "line");
  }

  function sequenceHeader(input) {
    const parent = readId(input, 1);
    const item = readId(input, 2);
    const left = readId(input, 3);
    const right = readId(input, 4);
    readU32(input, 5);
    return {
      rmParentId: idKey(parent),
      rmItemId: idKey(item),
      rmLeftId: idKey(left),
      rmRightId: idKey(right),
    };
  }

  function glyph(input) {
    if (hasTag(input, 2, TAG.byte4)) readU32(input, 2);
    if (hasTag(input, 3, TAG.byte4)) readU32(input, 3);
    const colorId = readU32(input, 4);
    const text = readString(input, 5);
    const rects = subrecord(input, 6, () => {
      const count = input.readVarUint();
      const output = [];
      for (let index = 0; index < count; index++) {
        const x = input.readF64();
        const y = input.readF64();
        const width = input.readF64();
        const height = input.readF64();
        output.push([x, y, x + width, y + height]);
      }
      return output;
    });
    const color = readColor(input, 10);
    const rawColor = color
      ? `#${[color.r, color.g, color.b].map(value =>
        Number(value).toString(16).padStart(2, "0")).join("")}`
      : null;
    // The embedded RGB field is authoritative when it is a meaningful color.
    // Some RM glyphs serialize black regardless of their selected palette;
    // only in that case use the glyph color ID as the fallback.
    const glyphColor = globalThis.zTrMColorMapping.fromId(colorId, "glyph");
    const mappedColor = rawColor?.toLowerCase() === "#000000"
      ? (glyphColor || "#000000")
      : (hexFromGlyphRgb(color) || hexFromRgb(color) || glyphColor || "#000000");
    return {
      text,
      rects,
      colorId,
      rawColor,
      color: mappedColor,
    };
  }

  function point(input, version) {
    const value = { x: input.readF32(), y: input.readF32() };
    if (version === 1) {
      for (let index = 0; index < 4; index++) input.readF32();
    } else {
      input.readU16();
      input.readU16();
      input.readU8();
      input.readU8();
    }
    return value;
  }

  function line(input, version) {
    const tool = readU32(input, 1);
    const colorId = readU32(input, 2);
    const thickness = readF64(input, 3);
    readF32(input, 4);
    const points = subrecord(input, 5, end => {
      const size = version === 1 ? 24 : 14;
      const output = [];
      while (input.position + size <= end) output.push(point(input, version));
      return output;
    });
    if (hasTag(input, 6, TAG.id)) readId(input, 6);
    if (hasTag(input, 7, TAG.id)) readId(input, 7);
    const color = readColor(input, 8);
    const isHighlighter = [5, 18].includes(Number(tool));
    return {
      tool,
      colorId,
      rawColor: color
        ? `#${[color.r, color.g, color.b].map(value =>
          Number(value).toString(16).padStart(2, "0")).join("")}`
        : null,
      width: Math.max(1, Math.round((Number(thickness) || 1) * 2)),
      color: isHighlighter
        ? (hexFromHighlighterRgb(color) || hexFromHighlighterLineId(colorId))
        : (hexFromRgb(color) || hexFromLineId(colorId)),
      paths: [points.flatMap(value => [value.x, value.y])],
    };
  }

  // SceneInfo is a top-level v6 block (type 0x0d).  The only field that
  // affects annotation geometry is paper_size, a tagged pair of uint32 values.
  // Keep the parser deliberately narrow: unknown/optional fields are skipped
  // by their declared sub-block length, just as rmscene does.
  function sceneInfo(input, end = input.bytes.length) {
    let paperSize = null;
    while (input.position < end) {
      const tag = readTag(input);
      if (tag.type !== TAG.len4 || input.position + 4 > end) {
        // SceneInfo fields are length-delimited in v6. An unfamiliar scalar
        // cannot be skipped safely, so leave the block without guessing.
        break;
      }
      const length = input.readU32();
      const payloadEnd = input.position + length;
      if (payloadEnd > end) break;
      if (tag.index === 5 && length >= 8) {
        const width = input.readU32();
        const height = input.readU32();
        if (width > 0 && height > 0) paperSize = [width, height];
      }
      input.position = payloadEnd;
    }
    return { paperSize };
  }

  function embeddedNotes(bytes, pageIndex, pageId, mapColorCodeToHex) {
    const notes = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let start = -1;
    for (let index = 0; index <= bytes.length; index++) {
      const value = index < bytes.length ? bytes[index] : 0;
      const printable = value >= 0x20 && value <= 0x7e;
      if (printable) {
        if (start < 0) start = index;
        continue;
      }
      if (start < 0) continue;
      const raw = new TextDecoder().decode(bytes.slice(start, index));
      const text = raw.replace(/\s+/g, " ").replace(/l!$/, "").trim();
      if (raw.endsWith("l!") && text.length >= 8 && /[a-z]{3}/i.test(text)) {
        const center = index;
        let marker = null;
        for (let offset = Math.max(0, center - 64);
          offset <= Math.min(bytes.length - 6, center + 1024);
          offset++) {
          if (bytes[offset] !== 0xa4 || bytes[offset + 1] !== 0x01) continue;
          const colorCode = view.getUint32(offset + 2, true);
          const quality = ((colorCode >>> 24) & 0xff) >= 0x80 ? 1 : 0;
          const candidate = {
            offset,
            colorCode,
            quality,
            distance: Math.abs(offset - center),
          };
          if (!marker || candidate.quality > marker.quality ||
              (candidate.quality === marker.quality &&
                candidate.distance < marker.distance)) {
            marker = candidate;
          }
        }
        const rawX = marker?.offset >= 20
          ? view.getFloat32(marker.offset - 20, true)
          : NaN;
        const rawY = marker?.offset >= 12
          ? view.getFloat32(marker.offset - 12, true)
          : NaN;
        notes.push({
          pageIndex,
          pageId,
          text,
          colorCode: marker?.colorCode ?? null,
          color: mapColorCodeToHex?.(marker?.colorCode) || "#ffd400",
          anchorX: Number.isFinite(rawX) && rawX > 0 && rawX < 100
            ? rawX * 72
            : null,
          anchorY: Number.isFinite(rawY) && rawY > 0 && rawY < 100
            ? rawY * 72
            : null,
        });
      }
      start = -1;
    }
    const seen = new Set();
    return notes.filter(note => {
      const key = `${note.pageIndex}|${note.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function decodeLayerScene({ bytes, pageIndex, pageId, mapColorCodeToHex }) {
    if (!bytes?.length) return { highlights: [], notes: [], inkStrokes: [] };
    const input = cursor(bytes);
    const header = new TextDecoder().decode(input.readBytes(HEADER.length));
    if (header !== HEADER) throw new Error("Not a reMarkable v6 scene file");
    const highlights = [];
    const inkStrokes = [];
    let sceneInfoData = null;
    while (input.position + 8 <= bytes.length) {
      const blockLength = input.readU32();
      input.readU8();
      input.readU8();
      const version = input.readU8();
      const type = input.readU8();
      const end = input.position + blockLength;
      if (end > bytes.length) break;
      try {
        if (type === 0x0d) {
          sceneInfoData = sceneInfo(input, end);
          continue;
        }
        if (type !== 0x03 && type !== 0x05) continue;
        const identity = sequenceHeader(input);
        if (!hasTag(input, 6, TAG.len4)) continue;
        const payload = subrecord(input, 6, () => {
          const payloadType = input.readU8();
          if (type === 0x03 && payloadType === 0x01) return glyph(input);
          if (type === 0x05 && payloadType === 0x03) return line(input, version);
          return null;
        });
        if (!payload) continue;
        const annotation = { ...identity, ...payload, pageIndex, pageId };
        if (type === 0x03 && payload.rects?.length) highlights.push(annotation);
        if (type === 0x05 && payload.paths?.[0]?.length >= 4) inkStrokes.push(annotation);
      } catch (_) {
        // A malformed or unsupported block is isolated by its declared length.
      } finally {
        input.position = end;
      }
    }
    const result = {
      highlights,
      notes: embeddedNotes(bytes, pageIndex, pageId, mapColorCodeToHex),
      inkStrokes,
    };
    if (sceneInfoData) result.sceneInfo = sceneInfoData;
    return result;
  }

  return { decodeLayerScene };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createRmV6Decoder };
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createRmV6Decoder = createRmV6Decoder;
}
