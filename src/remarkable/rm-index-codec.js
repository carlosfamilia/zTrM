/**
 * src/remarkable/rm-index-codec.js — reMarkable v6 index codec decoder.
 *
 * Decodes the compressed index format used by reMarkable v6 API for document metadata.
 */

/**
 * Create an RM index codec decoder.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Index codec instance.
 */
function createRmIndexCodec(logger) {
  /**
   * Decode a v6 index entry.
   * @param {Uint8Array} data - Encoded index bytes.
   * @returns {Object[]} Decoded entries array.
   */
  function decodeIndex(data) {
    if (!data || data.length === 0) return [];

    try {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const entries = [];

      let offset = 0;
      while (offset < data.length) {
        // Read entry length (first 4 bytes as uint32)
        if (offset + 4 > data.length) break;
        const entryLength = view.getUint32(offset, true); // little-endian
        offset += 4;

        if (entryLength === 0) break;
        if (offset + entryLength > data.length) break;

        // Read entry content
        const entryBytes = data.slice(offset, offset + entryLength);
        offset += entryLength;

        // Parse entry as JSON
        const text = new TextDecoder().decode(entryBytes);
        try {
          entries.push(JSON.parse(text));
        } catch (e) {
          logger.warn(`Failed to parse index entry at offset ${offset}: ${text.slice(0, 100)}`);
        }
      }

      return entries;
    } catch (e) {
      logger.error(`Failed to decode index: ${e.message}`);
      throw e;
    }
  }

  /**
   * Encode entries to v6 index format.
   * @param {Object[]} entries - Entries to encode.
   * @returns {Uint8Array} Encoded bytes.
   */
  function encodeIndex(entries) {
    if (!entries || !Array.isArray(entries)) return new Uint8Array();

    const parts = [];

    for (const entry of entries) {
      const json = JSON.stringify(entry);
      const bytes = new TextEncoder().encode(json);

      // Prepend entry length (4 bytes, little-endian uint32)
      const header = new Uint8Array(4);
      const view = new DataView(header.buffer);
      view.setUint32(0, bytes.length, true);

      const combined = new Uint8Array(header.length + bytes.length);
      combined.set(header, 0);
      combined.set(bytes, header.length);

      parts.push(combined);
    }

    // Concatenate all parts
    const totalLength = parts.reduce((sum, p) => sum + p.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }

    return result;
  }

  /**
   * Decode a root entry hash from an index.
   * @param {Object} rootEntry - Root entry object.
   * @returns {string|null} Hash string or null.
   */
  function getRootEntryHash(rootEntry) {
    if (!rootEntry || typeof rootEntry !== "object") return null;
    return rootEntry.hash || rootEntry.Hash || null;
  }

  /**
   * Build a layer signature from index entries.
   * @param {Object[]} entries - Index entries.
   * @returns {string} Layer signature string.
   */
  function buildLayerSignature(entries) {
    if (!entries || !Array.isArray(entries)) return "";

    const signatures = entries
      .filter((e) => e && e.id)
      .map((e) => `${e.id}:${e.hash || ""}`)
      .sort()
      .join("|");

    return signatures;
  }

  /**
   * Extract document metadata from index entries.
   * @param {Object[]} entries - Index entries.
   * @returns {Object} Document metadata map.
   */
  function extractMetadata(entries) {
    const metadata = {};

    if (!entries || !Array.isArray(entries)) return metadata;

    for (const entry of entries) {
      if (!entry || !entry.id) continue;

      metadata[entry.id] = {
        id: entry.id,
        name: entry.name || entry.visibleName || "",
        type: entry.type || "",
        modifiedClient: entry.modifiedClient || null,
        deleted: entry.deleted || false,
        version: entry.version || 0,
      };
    }

    return metadata;
  }

  return {
    decodeIndex,
    encodeIndex,
    getRootEntryHash,
    buildLayerSignature,
    extractMetadata,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createRmIndexCodec;
}