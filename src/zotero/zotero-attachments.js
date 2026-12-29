/**
 * src/zotero/zotero-attachments.js — Zotero attachment adapter for zTrM.
 *
 * Lists eligible PDF attachments, distinguishes stored/linked files, resolves
 * canonical paths, computes SHA-256 hashes, performs PDF sanity checks, creates
 * backups before replacement, and replaces files atomically.
 */

/**
 * Create a Zotero attachments adapter.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Attachments adapter instance.
 */
function createZoteroAttachments(logger) {
  const PDF_MIME_TYPE = "application/pdf";

  /**
   * List all eligible PDF attachments for a parent item.
   * Returns null if ambiguous (multiple PDFs → user action needed).
   * @param {Object|string} parentItem - Zotero parent item (key or object).
   * @returns {Object[]|null} Array of attachment info, null if ambiguous.
   */
  async function listEligiblePdfs(parentItem) {
    const attachments = await getChildAttachmentsByMimeType(parentItem, PDF_MIME_TYPE);

    if (attachments.length === 0) return null;
    if (attachments.length === 1) return attachments;

    // Multiple PDFs — check if we can disambiguate
    const linked = attachments.filter((a) => a.isLinkedFile);
    if (linked.length === 1 && linked[0].filePath) {
      // Single linked file — prefer it
      return [linked[0]];
    }

    if (attachments.length > 1) {
      // Ambiguous — return null to signal user action needed
      logger.warn(
        `Multiple PDFs found for item ${_getKey(parentItem)}: ${attachments.length} files`
      );
      return null;
    }

    return attachments;
  }

  /**
   * Find the primary PDF attachment for a parent item.
   * Heuristic: prefer linked files, then most recently modified, then largest.
   * @param {Object|string} parentItem - Zotero parent item (key or object).
   * @returns {Object|null} Primary attachment info or null.
   */
  async function getPrimaryPdf(parentItem) {
    const allPdfs = await listEligiblePdfsRaw(parentItem);

    if (!allPdfs || allPdfs.length === 0) return null;
    if (allPdfs.length === 1) return allPdfs[0];

    // Sort by priority: linked > most recently modified > largest
    allPdfs.sort((a, b) => {
      // Prefer linked files
      if (a.isLinkedFile && !b.isLinkedFile) return -1;
      if (!a.isLinkedFile && b.isLinkedFile) return 1;

      // Most recently modified
      const aMod = a.dateModified || "";
      const bMod = b.dateModified || "";
      if (aMod > bMod) return -1;
      if (aMod < bMod) return 1;

      // Largest file
      const aSize = a.fileSize || 0;
      const bSize = b.fileSize || 0;
      return bSize - aSize;
    });

    return allPdfs[0];
  }

  /**
   * Get child attachments filtered by MIME type.
   * @param {Object|string} parentItem - Zotero parent item (key or object).
   * @param {string} mimeType - MIME type filter.
   * @returns {Object[]} Array of normalized attachment info.
   */
  async function getChildAttachmentsByMimeType(parentItem, mimeType) {
    const attachments = [];

    try {
      const item = _resolveItem(parentItem);
      if (!item) return [];

      const attachmentIDs = item.getAttachments();
      for (const attId of attachmentIDs) {
        const att = Zotero.Items.get(attId);
        if (!att || !att.isAttachment()) continue;

        // Use Zotero 9 isPDFAttachment() API with attachmentContentType fallback
        const isPdf = typeof att.isPDFAttachment === "function"
          ? att.isPDFAttachment()
          : att.attachmentContentType === mimeType;
        if (!isPdf) continue;

        const info = await _buildAttachmentInfo(att);
        if (!info) continue;

        // Check file exists
        if (!info.filePath || !(await _fileExists(info.filePath))) continue;

        attachments.push(info);
      }
    } catch (e) {
      logger.error(`Failed to get child attachments by MIME type: ${e.message}`);
    }

    return attachments;
  }

  /**
   * Get all PDF child attachments (raw, no disambiguation).
   * @param {Object|string} parentItem - Zotero parent item.
   * @returns {Object[]} Array of attachment info objects.
   */
  async function listEligiblePdfsRaw(parentItem) {
    return await getChildAttachmentsByMimeType(parentItem, PDF_MIME_TYPE);
  }

  /**
   * Build attachment info object for a Zotero item.
   * @param {Object} att - Zotero attachment item.
   * @returns {Object|null} Attachment info or null on error.
   */
  async function _buildAttachmentInfo(att) {
    if (!att || !att.key) return null;

    try {
      const filePath = att.getFilePath();
      let fileSize = 0;
      if (filePath && (await _fileExists(filePath))) {
        try {
          const stats = await IOUtils.stat(filePath);
          fileSize = Number(stats.size) || 0;
        } catch (e) {
          // Ignore stat errors
        }
      }

      return {
        key: att.key,
        libraryID: att.libraryID,
        parentKey: att.parentItem?.key || null,
        title: att.getTitle() || "",
        mimeType: att.attachmentContentType || "",
        fileName: att.attachmentFilename || null,
        isLinkedFile: att.attachmentLinkMode === Zotero.Attachments.LINK_MODE_LINKED_FILE,
        isStoredFile: att.attachmentLinkMode === Zotero.Attachments.LINK_MODE_IMPORTED_FILE,
        contentType: att.attachmentContentType || null,
        filePath: filePath || null,
        fileSize,
        dateAdded: att.dateAdded?.toISOString() || null,
        dateModified: att.dateModified?.toISOString() || null,
      };
    } catch (e) {
      logger.error(`Failed to build attachment info for ${att.key}: ${e.message}`);
      return null;
    }
  }

  /**
   * Compute SHA-256 hash of a file.
   * @param {string} filePath - Absolute file path.
   * @returns {Promise<string>} Hex-encoded SHA-256 hash.
   */
  async function computeSha256(filePath) {
    if (!filePath || !(await _fileExists(filePath))) return null;

    try {
      const bytes = await IOUtils.read(filePath);
      return _hashBytes(bytes);
    } catch (e) {
      logger.error(`Failed to compute SHA-256 of ${filePath}: ${e.message}`);
      return null;
    }
  }

  /**
   * Compute SHA-256 hash of a Uint8Array.
   * @param {Uint8Array} data - Data bytes.
   * @returns {Promise<string>} Hex-encoded SHA-256 hash.
   */
  async function computeSha256Bytes(data) {
    if (!data || !(data instanceof Uint8Array)) return null;
    return _hashBytes(data);
  }

  /**
   * Internal: hash bytes using Web Crypto API.
   * @param {Uint8Array} data - Data bytes.
   * @returns {Promise<string>} Hex hash.
   */
  async function _hashBytes(data) {
    try {
      const hashBuffer = await crypto.subtle.digest("SHA-256", data);
      const hashArray = new Uint8Array(hashBuffer);
      return Array.from(hashArray)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch (e) {
      logger.error(`Hash computation failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Perform PDF sanity check on a file.
   * Checks %PDF header and basic structure — NOT full hostile-PDF validation.
   * @param {string} filePath - PDF file path.
   * @returns {Object} Result with valid flag, pageCount, and optional error.
   */
  async function validatePdfSanity(filePath) {
    const result = { valid: false, pageCount: 0, error: null };

    if (!filePath) {
      result.error = "No file path provided";
      return result;
    }

    if (!(await _fileExists(filePath))) {
      result.error = `File does not exist: ${filePath}`;
      return result;
    }

    try {
      const bytes = await IOUtils.read(filePath);

      // Check PDF header
      if (bytes.length < 5) {
        result.error = "File too small to be a PDF";
        return result;
      }

      const header = new TextDecoder().decode(bytes.slice(0, 5));
      if (!header.startsWith("%PDF-")) {
        result.error = "File does not have a PDF header";
        return result;
      }

      // Basic structure check: look for %%EOF or endstream/endobj markers
      const textSlice = new TextDecoder().decode(bytes.slice(0, Math.min(bytes.length, 65536)));
      const hasStructure = /%%EOF|endstream|endobj/.test(textSlice);

      if (!hasStructure) {
        result.error = "File lacks basic PDF structure markers";
        return result;
      }

      // Estimate page count from /Type /Page entries (rough heuristic)
      const pageMatches = textSlice.match(/\/Type\s*\/Page[^s]/g);
      result.pageCount = pageMatches ? pageMatches.length : 1;

      // Check for encrypted PDFs
      if (/\/Encrypt\s+\d+/.test(textSlice)) {
        result.error = "Encrypted PDF — not supported";
        return result;
      }

      result.valid = true;
      return result;
    } catch (e) {
      result.error = e.message || "Unknown error";
      return result;
    }
  }

  /**
   * Create a backup of a PDF file before replacement.
   * @param {string} dataDir - Plugin data directory.
   * @param {string} itemKey - Zotero item key.
   * @param {string} attachmentKey - Attachment key.
   * @param {string} filePath - Current file to back up.
   * @returns {Promise<string>} Path to the backup file.
   */
  async function createBackup(dataDir, itemKey, attachmentKey, filePath) {
    try {
      const profileDir = Components.classes["@mozilla.org/file/directory_service;1"]
        .getService(Components.interfaces.nsIProperties)
        .get("ProfD", Components.interfaces.nsIFile);

      const backupDir = IOUtils.joinPath(
        profileDir.path,
        "ztrm", "backups", itemKey, attachmentKey
      );

      // Create directory structure
      await IOUtils.makeDirectory(backupDir, {
        ignoreExisting: true,
        createAncestors: true,
      });

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupPath = IOUtils.joinPath(backupDir, `${timestamp}.pdf`);

      await IOUtils.copy(filePath, backupPath);
      logger.info(`Backed up ${filePath} → ${backupPath}`);
      return backupPath;
    } catch (e) {
      logger.error(`Failed to create backup of ${filePath}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Replace a PDF file atomically where supported.
   * @param {string} filePath - Target file path.
   * @param {Uint8Array} newData - New PDF data.
   * @returns {Promise<boolean>} True if replacement succeeded.
   */
  async function replaceFileAtomic(filePath, newData) {
    if (!filePath || !newData || !(newData instanceof Uint8Array)) return false;

    try {
      // Write to temp file first
      const tempPath = filePath + ".tmp.ztrm";
      await IOUtils.write(tempPath, newData);

      // Atomically move temp to target
      await IOUtils.rename(tempPath, filePath);

      logger.info(`Replaced ${filePath} atomically`);
      return true;
    } catch (e) {
      logger.error(`Failed to replace file ${filePath}: ${e.message}`);

      // Clean up temp file if it exists
      try {
        const tempPath = filePath + ".tmp.ztrm";
        if (await IOUtils.exists(tempPath)) {
          await IOUtils.remove(tempPath, { recursive: true, ignoreAbsent: true });
        }
      } catch (cleanupError) {
        logger.warn(`Failed to clean up temp file: ${cleanupError.message}`);
      }

      return false;
    }
  }

  /**
   * Update attachment metadata in Zotero.
   * @param {Object|string} attachment - Attachment item (key or object).
   * @param {Object} metadata - Metadata to update.
   */
  function updateAttachmentMetadata(attachment, metadata) {
    try {
      const item = _resolveItem(attachment);
      if (!item) return;

      if (metadata.title) {
        item.title = metadata.title;
      }
      if (metadata.tags) {
        // Clear existing tags and add new ones
        item.getTags = () => [];
        for (const tag of metadata.tags) {
          if (typeof tag === "string") {
            item.addTag(tag);
          } else if (tag && tag.tag) {
            item.addTag(tag.tag, tag.persons);
          }
        }
      }

      item.saveTx().catch((e) => {
        logger.error(`Failed to save attachment metadata: ${e.message}`);
      });
    } catch (e) {
      logger.error(`Failed to update attachment metadata: ${e.message}`);
    }
  }

  /**
   * Read PDF file bytes from an attachment.
   * @param {Object|string} attachment - Attachment item (key or object).
   * @returns {Promise<Uint8Array|null>} PDF bytes or null.
   */
  async function readPdfBytes(attachment) {
    try {
      const info = await _buildAttachmentInfo(_resolveItem(attachment));
      if (!info?.filePath) return null;

      return await IOUtils.read(info.filePath);
    } catch (e) {
      logger.error(`Failed to read PDF bytes: ${e.message}`);
      return null;
    }
  }

  /**
   * Get file modification time (ms since epoch).
   * @param {string} filePath - File path.
   * @returns {Promise<number|null>} Mtime or null.
   */
  async function getFileMtime(filePath) {
    if (!filePath || !(await _fileExists(filePath))) return null;

    try {
      const stats = await IOUtils.stat(filePath);
      return Number(stats.lastModified) || 0;
    } catch (e) {
      logger.error(`Failed to get file mtime: ${e.message}`);
      return null;
    }
  }

  /**
   * Check if a file exists.
   * @param {string} filePath - File path.
   * @returns {boolean} True if file exists.
   */
  async function _fileExists(filePath) {
    if (!filePath) return false;
    try {
      return await IOUtils.exists(filePath);
    } catch (e) {
      // Fallback for older environments
      try {
        const file = Components.classes["@mozilla.org/file/local;1"]
          .createInstance(Components.interfaces.nsILocalFile);
        file.initWithPath(filePath);
        return file.exists();
      } catch (e2) {
        return false;
      }
    }
  }

  /**
   * Resolve a parent item reference to a Zotero.Item object.
   * @param {Object|string} parentItem - Item key string or item-like object.
   * @returns {Object|null} Zotero.Item or null.
   */
  function _resolveItem(parentItem) {
    if (!parentItem) return null;

    try {
      if (typeof parentItem === "string") {
        return Zotero.Items.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          parentItem
        );
      }

      if (parentItem.key) {
        return Zotero.Items.getByLibraryAndKey(
          parentItem.libraryID ?? Zotero.Libraries.userLibraryID,
          parentItem.key
        );
      }

      if (parentItem.id) {
        return Zotero.Items.get(parentItem.id);
      }

      if (parentItem.isRegularItem || parentItem.isAttachment) {
        return parentItem;
      }

      return null;
    } catch (e) {
      logger.error(`Failed to resolve item: ${e.message}`);
      return null;
    }
  }

  /**
   * Get the item key from a reference.
   * @param {Object|string} ref - Item reference.
   * @returns {string|null} Key or null.
   */
  function _getKey(ref) {
    if (!ref) return null;
    if (typeof ref === "string") return ref;
    return ref.key || null;
  }

  /**
   * Get the MIME type for a file extension.
   * @param {string} fileName - File name or path.
   * @returns {string} MIME type.
   */
  function getMimeTypeFromName(fileName) {
    if (!fileName || typeof fileName !== "string") return "";

    const ext = fileName.toLowerCase().slice(fileName.lastIndexOf("."));
    switch (ext) {
      case ".pdf":
        return "application/pdf";
      case ".txt":
        return "text/plain";
      case ".html":
      case ".htm":
        return "text/html";
      case ".rtf":
        return "application/rtf";
      default:
        return "";
    }
  }

  return {
    listEligiblePdfs,
    getPrimaryPdf,
    getChildAttachmentsByMimeType,
    listEligiblePdfsRaw,
    computeSha256,
    computeSha256Bytes,
    validatePdfSanity,
    createBackup,
    replaceFileAtomic,
    updateAttachmentMetadata,
    readPdfBytes,
    getFileMtime,
    getMimeTypeFromName,
  };
}

// Export for classic-script factory namespace (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createZoteroAttachments = createZoteroAttachments;
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createZoteroAttachments;
}
