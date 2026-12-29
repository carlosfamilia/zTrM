/**
 * src/zotero/attachment-utils.js — Shared PDF attachment detection and content-type helpers.
 *
 * Provides authoritative functions for identifying PDF attachments and retrieving
 * attachment content types using Zotero 9's isPDFAttachment() API with a fallback
 * to attachmentContentType for older environments.
 *
 * Placed under src/zotero/ because it depends on Zotero.Item APIs.
 */

/**
 * Get the content-type string for an attachment item.
 * Works with Zotero 9's isPDFAttachment() API and the legacy attachmentContentType field.
 * @param {Object} item - Zotero item to inspect.
 * @returns {string} Content type (e.g., "application/pdf") or empty string.
 */
function getAttachmentContentType(item) {
  if (!item?.isAttachment?.()) return "";
  return item.attachmentContentType || "";
}

/**
 * Check if an item is a PDF attachment.
 * Uses Zotero 9's isPDFAttachment() when available, falls back to content-type check.
 * @param {Object} item - Zotero item to inspect.
 * @returns {boolean} True if the item is a PDF attachment.
 */
function isPdfAttachment(item) {
  if (!item?.isAttachment?.()) return false;

  if (typeof item.isPDFAttachment === "function") {
    return item.isPDFAttachment();
  }

  return getAttachmentContentType(item) === "application/pdf";
}

/**
 * Get ALL PDF attachments for an item.
 * Returns [item] if the item itself is a PDF, otherwise returns all child PDF attachments.
 * Does NOT select only the first — every eligible PDF is independently managed.
 * @param {Object} item - Zotero regular item or attachment to inspect.
 * @returns {Object[]} Array of PDF attachment items.
 */
function getPdfAttachments(item) {
  if (isPdfAttachment(item)) return [item];

  return (item?.getAttachments?.() || [])
    .map(id => Zotero.Items.get(id))
    .filter(isPdfAttachment);
}

// Export for classic-script factory namespace (Gate 1.1)
// NOTE: Use `this` (not `globalThis`) because _loadModule() loads scripts
// into the window scope via Services.scriptloader.loadSubScript(uri, this._window),
// which sets `this` to the target object during execution.
if (typeof this !== "undefined" && this.zTrMModules) {
  this.zTrMModules.attachmentUtils = {
    getAttachmentContentType,
    isPdfAttachment,
    getPdfAttachments,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = { getAttachmentContentType, isPdfAttachment, getPdfAttachments };
}