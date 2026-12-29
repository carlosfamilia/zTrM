/**
 * src/remarkable/rm-paths.js — reMarkable path utilities.
 *
 * Handles root folder configuration, path normalization, and collection-to-folder mapping.
 */

/**
 * Normalize a reMarkable folder path.
 * - Ensures leading `/`
 * - Removes trailing `/` (except root)
 * - Collapses double slashes
 * @param {string} path - Raw folder path.
 * @returns {string} Normalized path.
 */
function normalizeRmPath(path) {
  if (!path || typeof path !== "string") return "/";

  // Trim and collapse double slashes
  let normalized = path.trim().replace(/\/+/g, "/");

  // Ensure leading slash
  if (!normalized.startsWith("/")) {
    normalized = `/${normalized}`;
  }

  // Remove trailing slash (except for root)
  if (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }

  return normalized;
}

/**
 * Build a full reMarkable path for a document.
 * @param {string} rootFolder - Root folder path (e.g., "/Zotero").
 * @param {string} collectionKey - Zotero collection key (optional).
 * @param {string} filename - Document filename.
 * @returns {string} Full path (e.g., "/Zotero/CollectionName/doc.pdf").
 */
function buildRmPath(rootFolder, collectionKey, filename) {
  const normalizedRoot = normalizeRmPath(rootFolder);

  if (!collectionKey) {
    return `${normalizedRoot}/${filename}`;
  }

  // Collection key to folder name (capitalize first letter, remove hyphens)
  const folderName = collectionKey.charAt(0).toUpperCase() + collectionKey.slice(1).replace(/-/g, " ");
  return `${normalizedRoot}/${folderName}/${filename}`;
}

/**
 * Parse a reMarkable path into components.
 * @param {string} fullPath - Full path (e.g., "/Zotero/Collection/doc.pdf").
 * @param {string} rootFolder - Expected root folder.
 * @returns {{ collectionKey: string|null, filename: string }} Parsed components.
 */
function parseRmPath(fullPath, rootFolder) {
  const normalizedRoot = normalizeRmPath(rootFolder);

  if (!fullPath || !fullPath.startsWith(normalizedRoot)) {
    return { collectionKey: null, filename: fullPath || "" };
  }

  // Remove root prefix
  let relative = fullPath.slice(normalizedRoot.length);
  if (relative.startsWith("/")) {
    relative = relative.slice(1);
  }

  if (!relative) {
    return { collectionKey: null, filename: "" };
  }

  // Split into folder + filename
  const parts = relative.split("/");
  const filename = parts.pop() || "";
  const collectionKey = parts.length > 0 ? parts[0] : null;

  return { collectionKey, filename };
}

/**
 * Check if a path is under the root folder.
 * @param {string} fullPath - Path to check.
 * @param {string} rootFolder - Root folder path.
 * @returns {boolean}
 */
function isUnderRoot(fullPath, rootFolder) {
  const normalizedRoot = normalizeRmPath(rootFolder);
  return fullPath && (fullPath === normalizedRoot || fullPath.startsWith(normalizedRoot + "/"));
}

/**
 * Get the parent folder of a reMarkable path.
 * @param {string} fullPath - Full path.
 * @returns {string} Parent folder path.
 */
function getParentFolder(fullPath) {
  if (!fullPath || fullPath === "/") return "/";

  const dir = fullPath.replace(/\/$/, ""); // Remove trailing slash
  const lastSlash = dir.lastIndexOf("/");

  if (lastSlash <= 0) return "/";
  return dir.slice(0, lastSlash);
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    normalizeRmPath,
    buildRmPath,
    parseRmPath,
    isUnderRoot,
    getParentFolder,
  };
}