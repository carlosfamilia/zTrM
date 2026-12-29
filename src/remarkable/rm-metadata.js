/**
 * src/remarkable/rm-metadata.js — reMarkable document metadata parser.
 *
 * Parses the metadata.json file from reMarkable document packages.
 */

/**
 * Create an RM metadata parser.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Metadata parser instance.
 */
function createRmMetadataParser(logger) {
  /**
   * Parse metadata from a reMarkable document package.
   * @param {Object} jsonData - Raw JSON data from metadata.json.
   * @returns {Object} Parsed metadata object.
   */
  function parseMetadata(jsonData) {
    if (!jsonData || typeof jsonData !== "object") {
      return { valid: false, error: "Invalid metadata format", data: null };
    }

    try {
      const metadata = {
        id: jsonData.id || null,
        visibleName: jsonData.visibleName || "",
        type: jsonData.Type || jsonData.type || "",
        parent: jsonData.Parent || jsonData.parent || null,
        modifiedClient: jsonData.ModifiedClient || jsonData.modifiedClient || null,
        deleted: jsonData.Deleted || jsonData.deleted || false,
        version: jsonData.Version || jsonData.version || 0,
        rootEntryHash: jsonData.rootEntryHash || null,
        contentHash: jsonData.contentHash || jsonData.ContentHash || null,
      };

      return { valid: true, error: null, data: metadata };
    } catch (e) {
      logger.error(`Failed to parse metadata: ${e.message}`);
      return { valid: false, error: e.message, data: null };
    }
  }

  /**
   * Serialize metadata for upload to reMarkable.
   * @param {Object} metadata - Metadata object.
   * @returns {Object} Serialized metadata for API.
   */
  function serializeMetadata(metadata) {
    if (!metadata || typeof metadata !== "object") return {};

    const serialized = {};

    // Preserve the exact field names reMarkable expects
    if (metadata.visibleName) serialized.visibleName = metadata.visibleName;
    if (metadata.type) serialized.Type = metadata.type;
    if (metadata.parent) serialized.Parent = metadata.parent;
    if (metadata.modifiedClient) serialized.ModifiedClient = metadata.modifiedClient;
    if (metadata.version) serialized.Version = metadata.version;

    return serialized;
  }

  /**
   * Extract document name from metadata.
   * @param {Object} metadata - Parsed metadata object.
   * @returns {string} Document name.
   */
  function getDocumentName(metadata) {
    if (!metadata) return "Untitled";

    // Try various name fields (reMarkable uses inconsistent casing)
    return metadata.visibleName || metadata.name || metadata.VisibleName || "Untitled";
  }

  /**
   * Check if a document is deleted.
   * @param {Object} metadata - Parsed metadata object.
   * @returns {boolean}
   */
  function isDeleted(metadata) {
    if (!metadata) return false;
    return !!(metadata.Deleted || metadata.deleted);
  }

  /**
   * Get the document type.
   * @param {Object} metadata - Parsed metadata object.
   * @returns {string} Document type (documenttype, collectiontype, etc.)
   */
  function getDocumentType(metadata) {
    if (!metadata) return "";
    return metadata.Type || metadata.type || "";
  }

  /**
   * Get the parent folder ID.
   * @param {Object} metadata - Parsed metadata object.
   * @returns {string|null} Parent folder ID or null.
   */
  function getParentId(metadata) {
    if (!metadata) return null;
    return metadata.Parent || metadata.parent || null;
  }

  /**
   * Get the modification timestamp.
   * @param {Object} metadata - Parsed metadata object.
   * @returns {string|null} ISO timestamp or null.
   */
  function getModifiedTime(metadata) {
    if (!metadata) return null;
    return metadata.ModifiedClient || metadata.modifiedClient || null;
  }

  /**
   * Get the entry hash for change detection.
   * @param {Object} metadata - Parsed metadata object.
   * @returns {string|null} Hash or null.
   */
  function getEntryHash(metadata) {
    if (!metadata) return null;
    return metadata.rootEntryHash || metadata.hash || null;
  }

  /**
   * Create a layer signature from package entries.
   * @param {Object[]} entries - Item entries array.
   * @returns {string} Layer signature string.
   */
  function createLayerSignature(entries) {
    if (!entries || !Array.isArray(entries)) return "";

    const signatures = entries
      .filter((e) => e && e.id)
      .map((e) => `${e.id}:${e.hash || ""}`)
      .sort()
      .join("|");

    return signatures;
  }

  /**
   * Compare two metadata objects for equality.
   * @param {Object} meta1 - First metadata object.
   * @param {Object} meta2 - Second metadata object.
   * @returns {boolean}
   */
  function isMetadataEqual(meta1, meta2) {
    if (!meta1 || !meta2) return false;

    return (
      getDocumentName(meta1) === getDocumentName(meta2) &&
      getParentId(meta1) === getParentId(meta2) &&
      getDocumentType(meta1) === getDocumentType(meta2) &&
      isDeleted(meta1) === isDeleted(meta2)
    );
  }

  return {
    parseMetadata,
    serializeMetadata,
    getDocumentName,
    isDeleted,
    getDocumentType,
    getParentId,
    getModifiedTime,
    getEntryHash,
    createLayerSignature,
    isMetadataEqual,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createRmMetadataParser;
}