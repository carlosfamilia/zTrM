/**
 * src/remarkable/rm-client.js — reMarkable Cloud Sync API client.
 *
 * Handles all HTTP communication with the reMarkable Cloud Sync v3/v4 API.
 * Migrated from old/src/rm-client.js (1808-line proven implementation).
 *
 * Key features:
 * - Sync v3/v4 endpoints (not the legacy JSON API)
 * - Automatic token refresh on 401
 * - Request timeout support
 * - Bounded redirects (max 5) and bounded response size (100 MB)
 * - Transient-failure classification for retry logic
 * - CRC32C checksums on blob uploads
 * - Root index caching with TTL
 * - Document upload (PDF + metadata + content + pagedata)
 * - Folder operations (create, rename, move, delete/restore)
 * - Remote metadata parsing and caching
 */

// Cc, Ci are provided as globals by Zotero's bootstrap context.
// RM_API_BASE, RM_SYNC_BASE_URL, and other constants are defined in src/core/constants.js.

/**
 * Maximum number of HTTP redirects to follow (prevents redirect loops).
 */
const MAX_REDIRECTS = 5;

/**
 * Maximum response body size in bytes (100 MB).
 */
const MAX_RESPONSE_SIZE = 100 * 1024 * 1024;

/**
  * Request timeout in milliseconds (60 seconds).
  */
 const REQUEST_TIMEOUT_MS = 60 * 1000;

 // ===== Gate 2.4: Redirect policy constants =====
 // Hosts that must never receive authorization headers (object storage, user-facing URLs).
 const _FORBID_AUTH_REDIRECT_HOSTS =
   typeof RM_OBJECT_STORAGE_HOSTS !== "undefined"
     ? RM_OBJECT_STORAGE_HOSTS
     : [
         "storage.cloud.remarkable.com",
         "storage.googleapis.com",
         "d2j974gkg62yop.cloudfront.net",
       ];

 // Hosts explicitly trusted for authorization header passthrough on redirect.
 const _TRUSTED_API_HOSTS = typeof RM_TRUSTED_API_HOSTS !== 'undefined'
   ? RM_TRUSTED_API_HOSTS
   : [
       "webapp-prod.cloud.remarkable.engineering",
       "webapp-production-dot-remarkable-production.appspot.com",
       "my.remarkable.com",
       "remarkable.com",
       "api.remarkable.com",
       "internal.cloud.remarkable.com",
     ];

 /**
  * Parse a URL and return its protocol and host, or null if invalid.
  * @param {string} url
  * @returns {{protocol: string, host: string}|null}
  */
 function _parseUrlProtocolHost(url) {
   try {
     const u = new URL(url);
     return { protocol: u.protocol, host: u.host.toLowerCase() };
   } catch (e) {
     return null;
   }
 }

 /**
  * Gate 2.4 redirect policy: decide whether to follow a redirect and whether
  * to keep the Authorization header on the new request.
  *
  * Returns an object with:
  *  - allowed: boolean — whether the redirect may be followed
  *  - keepAuth: boolean — whether to carry the Authorization header
  *  - reason: string — rejection reason (when allowed is false)
  *
  * Rules:
  * 1. Reject HTTP downgrade (anything other than https://).
  * 2. Reject unknown hosts (not in trusted list or object-storage list).
  * 3. Allow trusted API hosts with Authorization header preserved.
  * 4. Allow object-storage hosts WITHOUT Authorization header (signed URLs).
  * 5. Reject user-info URLs (my.remarkable.com/user/...) without auth.
  * 6. Reject relative locations (must be absolute HTTPS URLs).
  */
 function _evaluateRedirectPolicy(locationUrl, originalUrl) {
   const parsed = _parseUrlProtocolHost(locationUrl);
   if (!parsed) {
     return { allowed: false, keepAuth: false, reason: "Invalid redirect URL" };
   }

   const { protocol, host } = parsed;

   // Rule 1: Reject HTTP downgrade
   if (protocol !== "https:") {
     return { allowed: false, keepAuth: false, reason: `HTTP downgrade rejected: ${protocol}//${host}` };
   }

   // Rule 2 & 3: Check trusted API hosts
   const isTrustedApiHost = _TRUSTED_API_HOSTS.some((trusted) => host === trusted);

   if (isTrustedApiHost) {
     return { allowed: true, keepAuth: true, reason: null };
   }

   // Rule 4: Object-storage hosts — allow but strip auth
   const isStorageHost = _FORBID_AUTH_REDIRECT_HOSTS.some((storage) => host === storage);

   if (isStorageHost) {
     return { allowed: true, keepAuth: false, reason: null };
   }

   // Rule 5 & 6: Unknown hosts are rejected
   return { allowed: false, keepAuth: false, reason: `Unknown redirect host rejected: ${host}` };
 }

/**
 * Root index cache TTL in milliseconds (5 seconds).
 */
const ROOT_INDEX_CACHE_TTL_MS = 5000;

/**
 * Blob wait-retry attempts before giving up.
 */
const BLOB_WAIT_ATTEMPTS = 8;

/**
 * Blob wait-retry initial delay in milliseconds.
 */
const BLOB_WAIT_DELAY_MS = 120;

/**
 * Create a reMarkable Cloud Sync API client.
 * @param {Object} logger - Logger instance.
 * @returns {Object} RM client instance.
 */
function createRmClient(logger) {
  let _logger = logger;
  let _rmAuth = null;

  // --- State (migrated from old rm-client.js) ---
  let _rootInfoCache = null;       // { hash, generation, ... }
  let _rootInfoCacheAt = 0;
  let _rootIndexCache = null;      // { hash, entryById: Map }
  let _metadataCache = new Map();  // docId -> Metadata object
  let _folderPathCache = new Map(); // normalized path -> folder ID
  let _indexSchemaVersion = "3";

  // --- Index entry helpers (from old rm-client.js) ---

  /**
   * Normalize parent ID for write operations.
   * @param {string|null} parentId
   * @returns {string}
   */
  function _normalizeParentForWrite(parentId) {
    const p = (parentId || "").trim();
    return p || "";
  }

  /**
   * Generate a UUID v4.
   * @returns {string}
   */
  function _generateUUID() {
    try {
      return Cc["@mozilla.org/uuid-generator;1"]
        .getService(Ci.nsIUUIDGenerator)
        .generateUUID()
        .toString()
        .replace(/[{}]/g, "");
    } catch (e) {
      return crypto.randomUUID();
    }
  }

  /**
   * Compute SHA-256 hash of data. Returns hex string.
   * @param {Uint8Array|ArrayBuffer} data
   * @returns {Promise<string>} Hex hash.
   */
  async function _sha256(data) {
    const buffer = data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer;
    const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Convert various data types to Uint8Array.
   * @param {*} data
   * @returns {Uint8Array}
   */
  function _toUint8Array(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
    }
    if (data && Object.prototype.toString.call(data) === "[object ArrayBuffer]") {
      return new Uint8Array(data);
    }
    return new TextEncoder().encode(String(data));
  }

  /**
   * Compute CRC32C checksum, return base64-encoded string.
   * @param {Uint8Array} data
   * @returns {string} Base64 CRC32C.
   */
  function _crc32cBase64(data) {
    const bytes = _toUint8Array(data);
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let k = 0; k < 8; k++) {
        crc = (crc & 1) ? ((crc >>> 1) ^ 0x82F63B78) : (crc >>> 1);
      }
    }
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    const out = [
      (crc >>> 24) & 0xFF,
      (crc >>> 16) & 0xFF,
      (crc >>> 8) & 0xFF,
      crc & 0xFF,
    ];
    return _base64Bytes(out);
  }

  /**
   * Convert byte array to base64.
   * @param {number[]} bytes
   * @returns {string}
   */
  function _base64Bytes(bytes) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      const n = (b0 << 16) | (b1 << 8) | b2;
      out += alphabet[(n >>> 18) & 63];
      out += alphabet[(n >>> 12) & 63];
      out += i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : "=";
      out += i + 2 < bytes.length ? alphabet[n & 63] : "=";
    }
    return out;
  }

  /**
   * Estimate PDF page count by scanning for /Type /Page patterns.
   * @param {Uint8Array} pdfBytes
   * @returns {number}
   */
  function _estimatePdfPageCount(pdfBytes) {
    try {
      const text = new TextDecoder("latin1").decode(pdfBytes);
      const matches = text.match(/\/Type\s*\/Page\b/g);
      return matches ? (matches.length > 0 ? matches.length : 1) : 1;
    } catch (e) {
      return 1;
    }
  }

  /**
   * Create index content lines from entries.
   * @param {Array<Object>} entries
   * @param {string} [schemaOverride]
   * @param {Object} [options]
   * @returns {string}
   */
  function _entriesToContent(entries, schemaOverride, options) {
    const schema = schemaOverride || _indexSchemaVersion || "3";
    const includeV4Header = options?.includeV4Header !== false;
    let lines = [schema];

    if (schema === "4" && includeV4Header) {
      let totalSize = 0;
      for (const e of entries) {
        totalSize += Number(e.size) || 0;
      }
      const v4HeaderId = options?.v4HeaderId || ".";
      lines.push(`0:${v4HeaderId}:${entries.length}:${totalSize}`);
    }

    const orderedEntries = entries.slice().sort((a, b) => {
      const left = String(a.id);
      const right = String(b.id);
      return left < right ? -1 : (left > right ? 1 : 0);
    });

    for (const e of orderedEntries) {
      let typeField = e.type;
      if (schema === "4") {
        if (typeof typeField === "number") {
          typeField = String(typeField);
        } else if (typeof typeField === "string" && /^\d+$/.test(typeField)) {
          // preserve numeric v4 type codes
        } else {
          typeField = "0";
        }
      } else if (schema === "3" && (typeField === "document" || typeField === "collection")) {
        typeField = "80000000";
      } else if (schema === "3" && typeField === "blob") {
        typeField = "0";
      }
      lines.push(`${e.hash}:${typeField}:${e.id}:${e.subfiles}:${e.size}`);
    }
    return lines.join("\n") + "\n";
  }

  /**
   * Parse a colon-separated index file.
   * @param {string} content
   * @returns {Array<{hash: string, type: string, id: string, subfiles: number, size: number}>}
   */
  function _parseIndex(content) {
    if (!content) return [];
    const lines = content.trim().split("\n");
    if (!lines.length) return [];

    let start = 0;
    if (/^\d+$/.test(lines[0])) {
      if (_indexSchemaVersion !== lines[0]) {
        _logger.debug(`Detected index schema version: ${lines[0]}`);
      }
      _indexSchemaVersion = lines[0];
      start = 1;
    }
    if (_indexSchemaVersion === "4" && lines.length > 1 && lines[1].split(":").length === 4) {
      start = 2;
    }

    const entries = [];
    for (let i = start; i < lines.length; i++) {
      const parts = lines[i].split(":");
      if (parts.length >= 5) {
        entries.push({
          hash: parts[0],
          type: parts[1],
          id: parts[2],
          subfiles: parseInt(parts[3], 10),
          size: parseInt(parts[4], 10),
        });
      }
    }
    return entries;
  }

  // --- Caching helpers ---

  function _invalidateRootCaches() {
    _rootInfoCache = null;
    _rootInfoCacheAt = 0;
    _rootIndexCache = null;
  }

  // --- HTTP helpers (native fetch, with timeout and bounds) ---

  function _responseSizeError(url) {
    const error = new Error(`Response exceeds ${MAX_RESPONSE_SIZE} bytes for ${url}`);
    error.code = "RESPONSE_TOO_LARGE";
    return error;
  }

  async function _readResponseBytes(response, url) {
    const declaredLength = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_SIZE) {
      throw _responseSizeError(url);
    }

    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let totalLength = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = value instanceof Uint8Array
          ? value
          : new Uint8Array(value || []);
        totalLength += chunk.byteLength;
        if (totalLength > MAX_RESPONSE_SIZE) {
          try {
            await reader.cancel();
          } catch (_) {
            // The response is already being rejected; cancellation is best effort.
          }
          throw _responseSizeError(url);
        }
        chunks.push(chunk);
      }

      const bodyBytes = new Uint8Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        bodyBytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bodyBytes;
    }

    // Older fetch implementations may not expose a readable body stream. The
    // content-length check above still prevents known oversized responses from
    // being buffered; this fallback validates the final size after reading.
    const arrayBuffer = await response.arrayBuffer();
    const normalized = arrayBuffer instanceof ArrayBuffer
      ? arrayBuffer
      : new ArrayBuffer(0);
    const bodyBytes = new Uint8Array(normalized);
    if (bodyBytes.length > MAX_RESPONSE_SIZE) {
      throw _responseSizeError(url);
    }
    return bodyBytes;
  }

  /**
   * Make an authenticated HTTP request using native fetch.
   * Supports automatic token refresh on 401, request timeout, bounded redirects, and bounded response size.
   * @param {string} method - HTTP method (GET, POST, PUT).
   * @param {string} url - Request URL.
   * @param {Object} [options] - Options: { headers, body, responseType, _isRetry }
   * @returns {Promise<Object|Uint8Array>} JSON object or raw bytes.
   */
  async function _httpRequest(method, url, options = {}) {
    // Log the request for debugging (especially 400 errors)
    _logger.debug(`[HTTP] ${method} ${url}`);
    const userToken = options.skipAuth
      ? null
      : await (_rmAuth ? _rmAuth.ensureAuth() : null);

    let redirectCount = 0;
    const headers = { ...(options.headers || {}) };

    // Set Authorization header if not already present
    if (!headers.Authorization && userToken) {
      headers.Authorization = `Bearer ${userToken}`;
    }

    while (true) {
      let resp = await _httpRequestOnce(method, url, headers, options.body, redirectCount);

      // Handle redirects with bound AND policy check (Gate 2.4)
      if ((resp.status === 301 || resp.status === 302 || resp.status === 303 || resp.status === 307 || resp.status === 308) && resp.location) {
        redirectCount++;
        if (redirectCount > MAX_REDIRECTS) {
          throw new Error(`Too many redirects (${MAX_REDIRECTS}) for ${url}`);
        }

        // Evaluate redirect policy
        const policy = _evaluateRedirectPolicy(resp.location, url);
        if (!policy.allowed) {
          throw new Error(`Redirect rejected by policy: ${policy.reason} (${resp.location})`);
        }

        // Update URL for redirect
        url = resp.location;

        // Strip Authorization header if object-storage host (signed URL)
        if (!policy.keepAuth) {
          delete headers.Authorization;
          _logger.debug(`Redirect to storage host — stripped Authorization: ${url}`);
        }

        // Also strip rm-filename on redirects to storage hosts
        // Signed object storage rejects rm-filename; it is only for sync API calls.
        const rmFilenameHeader = Object.keys(headers).find(
          key => key.toLowerCase() === "rm-filename"
        );
        if (!policy.keepAuth && rmFilenameHeader) {
          delete headers[rmFilenameHeader];
          _logger.debug(`Redirect to storage host — stripped rm-filename: ${url}`);
        }

        continue;
      }

      // Handle 401 — auto-refresh token and retry once
      if (resp.status === 401 && !options._isRetry && !options.skipAuthRefresh) {
        _logger.info("Token expired, refreshing...");
        const refreshedToken = await (_rmAuth?.refreshUserToken
          ? _rmAuth.refreshUserToken()
          : null);
        if (!refreshedToken) throw new Error("Authentication refresh is unavailable");
        headers.Authorization = `Bearer ${refreshedToken}`;
        options._isRetry = true;
        continue;
      }

      // Check response size limit
      if (resp.body && resp.body.length > MAX_RESPONSE_SIZE) {
        throw new Error(`Response exceeds ${MAX_RESPONSE_SIZE} bytes for ${url}`);
      }

      if (options.returnResponse) {
        return {
          status: resp.status,
          body: new Uint8Array(resp.body || []),
        };
      }

      if (resp.status < 200 || resp.status >= 300) {
        const errText = new TextDecoder().decode(resp.body || []);
        // Log full error body for 400 errors to help diagnose reMarkable API issues
        if (resp.status === 400) {
          _logger.error(`[HTTP] ${method} ${url} returned 400`);
          _logger.error(`[HTTP] Response body: ${errText}`);
        }
        const error = typeof RmHttpError !== "undefined"
          ? new RmHttpError(resp.status, errText)
          : new Error(`reMarkable HTTP error: ${resp.status}`);
        error.statusCode ??= resp.status;
        throw error;
      }

      if (options.returnStatus) {
        return {
          status: resp.status,
          body: new Uint8Array(resp.body || []),
        };
      }

      if (options.responseType === "arraybuffer" || options.raw) {
        return new Uint8Array(resp.body || []);
      }

      const text = new TextDecoder().decode(resp.body || []);
      if (!text.trim()) return {};
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error(`Failed to parse response (${resp.status}) from ${url}: ${text.substring(0, 200)}`);
      }
    }
  }

  /**
   * Execute a single HTTP request using native fetch.
   * @param {string} method
   * @param {string} url
   * @param {Object} headers
   * @param {*} bodyData
   * @param {number} redirectCount
   * @returns {Promise<{status: number, body: Uint8Array, location?: string}>}
   */
  function _httpRequestOnce(method, url, headers, bodyData, redirectCount) {
    const methodUpper = (method || "GET").toUpperCase();

    // Ensure url is a plain string
    const urlString = typeof url === "string" ? url : String(url);

    // Build headers object — native fetch expects a plain key-value object
    const normalizedHeaders = {};
    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        if (value !== null && value !== undefined) {
          normalizedHeaders[key] = String(value);
        }
      }
    }

    // Build body — native fetch accepts string, ArrayBuffer, Uint8Array, Blob, etc.
    let body = null;
    if (bodyData) {
      if (typeof bodyData === "string") {
        body = bodyData;
      } else if (bodyData instanceof Uint8Array) {
        body = bodyData;
      } else if (bodyData instanceof ArrayBuffer) {
        body = bodyData;
      } else if (ArrayBuffer.isView(bodyData)) {
        body = new Uint8Array(bodyData.buffer, bodyData.byteOffset, bodyData.byteLength);
      } else {
        body = JSON.stringify(bodyData);
      }
    }

    // Log request details for debugging 400 errors
    _logger.debug(`[HTTP-ONCE] ${methodUpper} ${urlString}`);
    if (bodyData && typeof bodyData === "string") {
      _logger.debug(`[HTTP-ONCE] Body: ${bodyData.substring(0, 200)}`);
    }

    // Create AbortController for request timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    // Use native fetch with redirect: "manual" to handle redirects ourselves
    return fetch(urlString, {
      method: methodUpper,
      headers: normalizedHeaders,
      body,
      redirect: "manual",
      signal: controller.signal,
    }).then(response => {
      clearTimeout(timeoutId);

      const status = response.status;

      return _readResponseBytes(response, urlString).then(bodyBytes => {
        // Get Location header if present (for 3xx responses) using native Headers API
        const location = response.headers.get("Location") || undefined;

        return { status, body: bodyBytes, location };
      });
    }).catch(error => {
      clearTimeout(timeoutId);

      if (error?.code === "RESPONSE_TOO_LARGE") throw error;

      // Handle fetch errors
      if (error.name === "AbortError") {
        // Request timed out
        const networkError = typeof NetworkError !== "undefined"
          ? new NetworkError(`Request timed out after ${REQUEST_TIMEOUT_MS}ms`)
          : new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms`);
        networkError.retryable = true;
        throw networkError;
      } else if (error instanceof TypeError) {
        // Network/fetch error — typically a TypeError
        const networkError = typeof NetworkError !== "undefined"
          ? new NetworkError(`Network failure: ${error.message}`)
          : new Error(`Network failure: ${error.message}`);
        networkError.retryable = true;
        throw networkError;
      } else {
        // Unknown error
        const networkError = typeof NetworkError !== "undefined"
          ? new NetworkError(`HTTP request failed: ${error ? error.message || String(error) : "unknown"}`)
          : new Error(`HTTP request failed: ${error ? error.message || String(error) : "unknown"}`);
        networkError.retryable = true;
        throw networkError;
      }
    });
  }

  /**
   * Download a Sync v3 blob using the logical filename required by the API.
   * The filename is kept on authentication retries and removed only when a
   * signed object-storage redirect is followed.
   * @param {string} hash - SHA-256 blob hash.
   * @param {string} logicalFilename - Blob filename from its parent index.
   * @returns {Promise<Uint8Array>} Blob bytes.
   */
  async function _getSyncBlob(hash, logicalFilename) {
    if (!logicalFilename) {
      throw new Error(`Missing logical filename for Sync v3 blob ${hash}`);
    }
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== "undefined"
      ? RM_SYNC_BASE_URL
      : "https://internal.cloud.remarkable.com";
    return await _httpRequest(
      "GET",
      `${syncBaseUrl}${RM_SYNC_V3_FILES}/${hash}`,
      {
        headers: { "rm-filename": logicalFilename },
        raw: true,
        responseType: "arraybuffer",
      }
    );
  }

  /**
   * PUT a blob to the sync endpoint with rm-filename header and CRC32C checksum.
   * Uses the centralized native-fetch request boundary so redirects, timeout,
   * response bounds, authorization handling, and 401 refresh are consistent
   * with all other Sync API requests.
   *
   * @param {string} url - Full URL including hash.
   * @param {Uint8Array} data - Blob bytes.
   * @param {string} filenameHint - Filename hint (e.g., "docId.pdf").
   * @param {Object} [extraHeaders] - Additional headers.
   * @returns {Promise<number>} HTTP status code (200, 201, or 202 on success).
   */
  async function _putSyncBlob(url, data, filenameHint, extraHeaders) {
    const bodyBytes = _toUint8Array(data);

    // The central request helper supplies Authorization from rmAuth and removes
    // it, along with rm-filename, when following a storage redirect.
    const headers = {};
    headers["rm-filename"] = filenameHint || "blob";
    headers["x-goog-hash"] = "crc32c=" + _crc32cBase64(bodyBytes);
    headers["content-type"] = "application/octet-stream";

    // Apply extra headers (e.g., content-type: application/pdf for .pdf files)
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        headers[k] = v;
      }
    }

    _logger.debug(`[NET] PUT ${url}`);
    _logger.debug(`[NET] Blob PUT headers: ${JSON.stringify(Object.keys(headers))}`);
    _logger.debug(`[NET] Blob size: ${bodyBytes.length} bytes`);

    const response = await _httpRequest("PUT", url, {
      headers,
      body: bodyBytes,
      raw: true,
      returnStatus: true,
    });

    _logger.debug(`[NET] Blob PUT response: status=${response.status}`);
    return response.status;
  }

  /**
   * Request adapter for authentication flows. It uses the same native-fetch
   * boundary as Sync API traffic, but does not inject or refresh a user token.
   */
  async function requestAuth(method, url, options = {}) {
    const response = await _httpRequest(method, url, {
      ...options,
      skipAuth: true,
      skipAuthRefresh: true,
      returnResponse: true,
    });
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      text: async () => new TextDecoder().decode(response.body || []),
    };
  }

  // --- Root index caching (from old rm-client.js) ---

  /**
   * Fetch root hash and generation (Sync v4).
   * @returns {Promise<Object>} Root info.
   */
  async function _getRootInfo() {
    if (
      _rootInfoCache &&
      (Date.now() - _rootInfoCacheAt) < ROOT_INDEX_CACHE_TTL_MS
    ) {
      return _rootInfoCache;
    }

    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const url = syncBaseUrl + RM_SYNC_V4_ROOT;
    _logger.debug(`GET ${url}`);

    const data = await _httpRequest("GET", url);
    _rootInfoCache = data;
    _rootInfoCacheAt = Date.now();
    return data;
  }

  /**
   * Commit a new root hash (Sync v3).
   * @param {string} newHash - New root index hash.
   * @param {number} generation - Root generation number.
   * @returns {Promise<Object>} Response.
   */
  async function _commitRoot(newHash, generation) {
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const url = syncBaseUrl + RM_SYNC_V3_ROOT_PUT;

    const body = JSON.stringify({
      hash: newHash,
      generation: generation,
      broadcast: true,
    });

    _logger.info(`Committing root: hash=${newHash.substring(0, 16)}... generation=${generation}`);
    const data = await _httpRequest("PUT", url, { body });

    // Root changed; force fresh reads on next lookup.
    _invalidateRootCaches();
    return data;
  }

  /**
   * Ensure root index cache is populated for the current root hash.
   * @param {string} rootHash
   * @returns {Promise<{hash: string, entryById: Map}>}
   */
  async function _ensureRootIndexCache(rootHash) {
    if (_rootIndexCache && _rootIndexCache.hash === rootHash) {
      return _rootIndexCache;
    }

    _logger.debug(`Fetching root index blob: ${rootHash}`);
    const blob = await _getSyncBlob(rootHash, "root.docSchema");

    // Ensure we got actual data
    if (!blob || blob.length === 0) {
      throw new Error(`Empty root index response for ${rootHash}`);
    }

    const text = new TextDecoder().decode(blob);
    const entries = _parseIndex(text);

    _rootIndexCache = {
      hash: rootHash,
      entryById: new Map(entries.map(e => [e.id, e])),
    };

    return _rootIndexCache;
  }

  /**
   * Fetch metadata for a specific item given its entry hash.
   * @param {string} docId - Document ID.
   * @param {string} hash - Item index entry hash.
   * @returns {Promise<Object|null>} Metadata object or null.
   */
  async function _fetchItemMetadata(docId, hash) {
    const cached = _metadataCache.get(docId);
    if (cached && cached._hash === hash) return cached;

    try {
      // Fetch the item's index blob to find the .metadata entry
      const itemBlob = await _getSyncBlob(hash, docId + ".docSchema");
      const itemContent = new TextDecoder().decode(itemBlob);
      const itemEntries = _parseIndex(itemContent);

      const metaEntry = itemEntries.find(e => e.id.endsWith(".metadata"));
      if (!metaEntry) return null;

      const metaBlob = await _getSyncBlob(metaEntry.hash, metaEntry.id);
      const metaJson = JSON.parse(new TextDecoder().decode(metaBlob));

      const metadata = {
        ID: docId,
        Version: metaJson.version || 1,
        ModifiedClient: metaJson.lastModified || "",
        Type: metaJson.type || (metaJson.visibleName ? "DocumentType" : "CollectionType"),
        VissibleName: metaJson.visibleName,
        Parent: metaJson.parent === "root" ? "" : (metaJson.parent || ""),
        Deleted: metaJson.deleted === true,
        _hash: hash,
      };

      _metadataCache.set(docId, metadata);
      return metadata;
    } catch (e) {
      _logger.warn(`Failed to fetch metadata for ${docId}: ${e.message}`);
      return null;
    }
  }

  /**
   * Wait until a just-uploaded blob is readable from the sync endpoint.
   * @param {string} hash - Blob hash.
   * @param {string} [filenameHint] - Filename hint.
   * @param {number} [attempts] - Max retry attempts.
   * @param {number} [delayMs] - Initial delay ms.
   * @returns {Promise<boolean>} True when blob is readable.
   */
  async function _waitForBlobAvailable(hash, filenameHint, attempts, delayMs) {
    const maxAttempts = attempts ?? BLOB_WAIT_ATTEMPTS;
    const initialDelay = delayMs ?? BLOB_WAIT_DELAY_MS;

    let lastErr = null;
    for (let i = 0; i < maxAttempts; i++) {
      try {
        await _getSyncBlob(hash, filenameHint);
        return true;
      } catch (e) {
        lastErr = e;
        // Use Zotero.Promise.delay if available, otherwise use a simple timeout
        const delay = initialDelay * (i + 1);
        if (typeof Zotero !== 'undefined' && Zotero.Promise) {
          await Zotero.Promise.delay(delay);
        } else {
          await new Promise(r => setTimeout(r, delay));
        }
      }
    }
    throw lastErr || new Error(`Blob did not become readable: ${hash}`);
  }

  /**
   * Upload a raw binary blob. Returns the SHA-256 hash.
   * @param {Uint8Array} data - Blob bytes.
   * @param {string} [filenameHint] - Filename hint.
   * @returns {Promise<string>} SHA-256 hash hex string.
   */
  async function _uploadBlob(data, filenameHint) {
    const hash = await _sha256(data);
    await _uploadBlobAtHash(data, hash, filenameHint);
    return hash;
  }

  /**
   * Upload a raw binary blob at a known hash.
   * @param {Uint8Array} data - Blob bytes.
   * @param {string} hash - Expected SHA-256 hash.
   * @param {string} [filenameHint] - Filename hint.
   */
   async function _uploadBlobAtHash(data, hash, filenameHint) {
     const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
     const url = syncBaseUrl + RM_SYNC_V3_FILES + "/" + hash;

     const bodyBytes = _toUint8Array(data);
     _logger.info(`Uploading blob ${hash} (Hint: ${filenameHint}, Size: ${bodyBytes.length} bytes)`);

     // Debug: confirm PDF magic bytes
     if (String(filenameHint || "").endsWith(".pdf") && bodyBytes.length >= 8) {
       const magic = Array.from(bodyBytes.slice(0, 8)).map(b => b.toString(16).padStart(2, "0")).join(" ");
       _logger.debug(`PDF blob magic: [${magic}] (expected: 25 50 44 46 2d)`);
     }

     let headers = {};
     if (String(filenameHint || "").endsWith(".docSchema")) {
       headers["content-type"] = "text/plain; charset=UTF-8";
     } else if (String(filenameHint || "").endsWith(".pdf")) {
       headers["content-type"] = "application/pdf";
     }

     const status = await _putSyncBlob(url, bodyBytes, filenameHint || "blob", headers);
     _logger.debug(`Blob upload response for ${hash}: HTTP ${status}`);
     return status;
   }

  // --- Public API ---

  /**
   * Initialize the client with config.
   * @param {Object} config - Configuration object.
   * @param {Object} [config.logger] - Logger instance.
   * @param {Object} [config.rmAuth] - rmAuth instance.
   */
  function init(config) {
    if (config?.logger) _logger = config.logger;
    if (config?.rmAuth) {
      _rmAuth = config.rmAuth;
      _rmAuth.init?.({ request: requestAuth });
    }
  }

  /**
   * Get the root entry map (document/folder listing from Sync v4 root + parsed indexes).
   * @returns {Promise<Object>} Root info with entryById map.
   */
  async function getRootEntryMap() {
    try {
      const rootInfo = await _getRootInfo();
      await _ensureRootIndexCache(rootInfo.hash);
      return { ...rootInfo, entryById: _rootIndexCache.entryById };
    } catch (e) {
      _logger.error(`Failed to get root entry map: ${e.message}`);
      throw e;
    }
  }

  /**
   * List all remote documents from the current root index.
   * Metadata is required for every root entry so an incomplete cloud read can
   * never be mistaken for a remote deletion by the sync planner.
   * @returns {Promise<Object[]>} Remote document snapshots.
   */
  async function listDocuments() {
    const root = await getRootEntryMap();
    const entries = Array.from(root.entryById?.values?.() || []);
    const documents = [];
    const batchSize = 8;

    for (let offset = 0; offset < entries.length; offset += batchSize) {
      const batch = entries.slice(offset, offset + batchSize);
      const metadataBatch = await Promise.all(
        batch.map(entry => _fetchItemMetadata(entry.id, entry.hash))
      );

      for (let index = 0; index < batch.length; index++) {
        const entry = batch[index];
        const metadata = metadataBatch[index];
        if (!metadata) {
          throw new Error(
            `Remote inventory is incomplete: metadata unavailable for ${entry.id}`
          );
        }
        if (!(metadata.Type || "").toLowerCase().includes("document")) continue;

        documents.push({
          id: entry.id,
          documentId: entry.id,
          visibleName: metadata.VissibleName || "",
          title: metadata.VissibleName || "",
          parentId: metadata.Parent || "",
          deleted: metadata.Deleted === true,
          revision: entry.hash || null,
          updatedTime: metadata.ModifiedClient || null,
          updatedAt: metadata.ModifiedClient || null,
        });
      }
    }

    return documents;
  }

  /**
   * Find one un-deleted document in reMarkable Trash by exact visible name.
   * Ambiguous names are deliberately not matched.
   * @param {string} visibleName - Exact document filename/name.
   * @returns {Promise<Object|null>} Matching document, or null.
   */
  async function findTrashedDocument(visibleName) {
    const name = String(visibleName || "").trim();
    if (!name) return null;
    const matches = (await listDocuments()).filter(document =>
      document.parentId === "trash" &&
      document.deleted !== true &&
      document.visibleName === name
    );
    return matches.length === 1 ? matches[0] : null;
  }

  /**
   * Get a document entry by ID from the cached root map.
   * @param {string} docId - Document ID.
   * @returns {Object|null} Entry or null.
   */
  function getDocumentEntry(docId) {
    if (!_rootIndexCache || !_rootIndexCache.entryById) return null;
    return _rootIndexCache.entryById.get(docId) || null;
  }

  /**
   * Fetch metadata for a document by its ID.
   * @param {string} docId - Document ID.
   * @returns {Promise<Object|null>} Metadata or null.
   */
  async function fetchDoc(docId) {
    const rootInfo = await _getRootInfo();
    await _ensureRootIndexCache(rootInfo.hash);
    const entry = _rootIndexCache.entryById.get(docId);
    if (!entry) return null;
    return await _fetchItemMetadata(entry.id, entry.hash);
  }

  /**
   * Fetch document metadata by ID using the global root index.
   * @param {string} docId - Document ID.
   * @returns {Promise<Object|null>} Metadata or null.
   */
  async function fetchDocByRootIndexId(docId) {
    const rootInfo = await _getRootInfo();
    await _ensureRootIndexCache(rootInfo.hash);
    const entry = _rootIndexCache.entryById.get(docId) || null;
    if (!entry) return null;
    return await _fetchItemMetadata(entry.id, entry.hash);
  }

  /**
   * Verify that a reMarkable document is present, usable, and in the expected folder.
   * Returns a structured result; never throws for expected remote states.
   * @param {string} rmDocumentId - Document ID to verify.
   * @param {string|null} expectedFolderId - If non-null, Parent must match exactly.
   * @returns {Promise<Object>} Verification result.
   */
  async function verifyRemoteDocument(rmDocumentId, expectedFolderId) {
    if (!rmDocumentId) {
      return { ok: false, rmDocumentId: null, reason: "metadata_missing", metadata: null, rootEntry: null, recoverable: false };
    }

    try {
      const rootInfo = await _getRootInfo();
      const cache = await _ensureRootIndexCache(rootInfo.hash);
      const rootEntry = cache.entryById.get(rmDocumentId) || null;

      if (!rootEntry) {
        return {
          ok: false, rmDocumentId, reason: "missing_root_entry",
          metadata: _metadataCache.get(rmDocumentId) || null,
          rootEntry: null, recoverable: true,
        };
      }

      // Fetch fresh metadata
      _metadataCache.delete(rmDocumentId);
      let metadata = null;
      try {
        metadata = await _fetchItemMetadata(rmDocumentId, rootEntry.hash);
      } catch (e) {
        return {
          ok: false, rmDocumentId, reason: "package_unavailable",
          metadata: null, rootEntry, recoverable: true,
        };
      }

      if (!metadata) {
        return { ok: false, rmDocumentId, reason: "metadata_missing", metadata: null, rootEntry, recoverable: true };
      }
      if (metadata.Deleted === true) {
        return { ok: false, rmDocumentId, reason: "metadata_deleted", metadata, rootEntry, recoverable: true };
      }
      if (!(metadata.Type || "").toLowerCase().includes("document")) {
        return { ok: false, rmDocumentId, reason: "metadata_not_document", metadata, rootEntry, recoverable: false };
      }
      if (expectedFolderId !== null && (metadata.Parent || "") !== expectedFolderId) {
        return { ok: false, rmDocumentId, reason: "wrong_folder", metadata, rootEntry, recoverable: true };
      }

      return {
        ok: true,
        rmDocumentId,
        rmUpdatedTime: metadata.ModifiedClient || null,
        rmEntryHash: rootEntry.hash,
        parentId: metadata.Parent || "",
        deleted: false,
        documentName: metadata.VissibleName || "",
        metadata,
        rootEntry,
      };
    } catch (e) {
      _logger.error(`verifyRemoteDocument failed for ${rmDocumentId}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Upload a PDF to reMarkable.
   * @param {string} parentId - Parent folder UUID (empty string for root).
   * @param {string} name - Display name.
   * @param {Uint8Array} pdfBytes - Raw PDF bytes.
   * @param {Object} [options] - Explicit upload metadata.
   * @param {Object} [options.bootstrapSceneInfo] - Scene frame used before
   * a remote page layer exists; must contain integer paperSize [width,height].
   * @returns {Promise<Object>} Result with docId, entryHash, version, modifiedClient.
   */
  async function uploadPdf(parentId, name, pdfBytes, options = {}) {
    const docId = _generateUUID();
    _logger.info(`Uploading "${name}" to reMarkable (Sync v3)...`);

    const nowMs = String(Date.now());
    const pageCount = _estimatePdfPageCount(pdfBytes);
    const pageIds = Array.from({ length: pageCount }, () => _generateUUID());
    const bootstrapPaperSize = options.bootstrapSceneInfo?.paperSize;
    if (bootstrapPaperSize !== undefined &&
        (!Array.isArray(bootstrapPaperSize) || bootstrapPaperSize.length !== 2 ||
          !Number.isInteger(Number(bootstrapPaperSize[0])) || Number(bootstrapPaperSize[0]) <= 0 ||
          !Number.isInteger(Number(bootstrapPaperSize[1])) || Number(bootstrapPaperSize[1]) <= 0)) {
      throw new Error("Invalid bootstrap SceneInfo.paper_size");
    }

    // Build metadata
    const metaData = {
      createdTime: nowMs,
      lastModified: nowMs,
      lastOpened: "",
      lastOpenedPage: 0,
      new: false,
      parent: _normalizeParentForWrite(parentId),
      pinned: false,
      source: "",
      type: "DocumentType",
      visibleName: name,
    };

    const metaBlob = new TextEncoder().encode(JSON.stringify(metaData));
    const metaHash = await _uploadBlob(metaBlob, docId + ".metadata");
    const pdfHash = await _uploadBlob(pdfBytes, docId + ".pdf");

    // Build content. customZoom* remains reMarkable view metadata; the
    // optional bootstrap frame is kept in a separate field until a page
    // layer can establish authoritative SceneInfo.
    const contentData = {
      coverPageNumber: 0,
      customZoomCenterX: 0,
      customZoomCenterY: 936,
      customZoomOrientation: "portrait",
      customZoomPageHeight: 1872,
      customZoomPageWidth: 1404,
      customZoomScale: 1,
      documentMetadata: { authors: [], title: name },
      extraMetadata: {},
      fileType: "pdf",
      fontName: "",
      formatVersion: 1,
      lineHeight: -1,
      margins: 125,
      orientation: "portrait",
      originalPageCount: pageCount,
      pageCount: pageCount,
      pageTags: [],
      pages: pageIds,
      redirectionPageMap: Array.from({ length: pageCount }, (_, i) => i),
      sizeInBytes: String(pdfBytes.length),
      tags: [],
      textAlignment: "justify",
      textScale: 1,
      zoomMode: "bestFit",
    };
    if (bootstrapPaperSize) {
      contentData.bootstrapSceneInfo = {
        paperSize: [Number(bootstrapPaperSize[0]), Number(bootstrapPaperSize[1])],
        source: "explicit-upload-profile",
      };
    }
    const contentBlob = new TextEncoder().encode(JSON.stringify(contentData));
    const contentHash = await _uploadBlob(contentBlob, docId + ".content");

    // Build pagedata
    const pagedataText = Array.from({ length: pageCount }, () => "").join("\n");
    const pagedataBlob = new TextEncoder().encode(pagedataText);
    const pagedataHash = await _uploadBlob(pagedataBlob, docId + ".pagedata");

    // Wait for blobs to be available
    await _waitForBlobAvailable(metaHash, docId + ".metadata");
    await _waitForBlobAvailable(pdfHash, docId + ".pdf");
    await _waitForBlobAvailable(contentHash, docId + ".content");
    await _waitForBlobAvailable(pagedataHash, docId + ".pagedata");

    // Build item index
    const rootInfo = await _getRootInfo();
    const rootBlob = await _getSyncBlob(rootInfo.hash, "root.docSchema");
    const rootEntries = _parseIndex(new TextDecoder().decode(rootBlob));
    const rootSchema = _indexSchemaVersion || "3";

    const itemEntries = rootSchema === "4"
      ? [
          { hash: contentHash, type: "blob", id: docId + ".content", subfiles: 0, size: contentBlob.length },
          { hash: metaHash, type: "blob", id: docId + ".metadata", subfiles: 0, size: metaBlob.length },
          { hash: pagedataHash, type: "blob", id: docId + ".pagedata", subfiles: 0, size: pagedataBlob.length },
          { hash: pdfHash, type: "blob", id: docId + ".pdf", subfiles: 0, size: pdfBytes.length },
        ]
      : [
          { hash: metaHash, type: "blob", id: docId + ".metadata", subfiles: 0, size: metaBlob.length },
          { hash: pdfHash, type: "blob", id: docId + ".pdf", subfiles: 0, size: pdfBytes.length },
          { hash: contentHash, type: "blob", id: docId + ".content", subfiles: 0, size: contentBlob.length },
          { hash: pagedataHash, type: "blob", id: docId + ".pagedata", subfiles: 0, size: pagedataBlob.length },
        ];

    const itemIndexContent = _entriesToContent(itemEntries, rootSchema, {
      includeV4Header: rootSchema === "4",
      v4HeaderId: docId,
    });
    const itemIndexBlob = new TextEncoder().encode(itemIndexContent);
    const itemIndexHash = await _sha256(itemIndexBlob);

    // Upload item index at known hash
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const itemUrl = syncBaseUrl + RM_SYNC_V3_FILES + "/" + itemIndexHash;

    _logger.info(`Uploading item index for ${docId} (hash: ${itemIndexHash.substring(0, 16)}..., size: ${itemIndexBlob.length} bytes)`);
    const itemIndexStatus = await _putSyncBlob(itemUrl, itemIndexBlob, docId + ".docSchema", {
      "content-type": "text/plain; charset=UTF-8",
    });
    _logger.info(`Item index uploaded for ${docId}: HTTP ${itemIndexStatus}`);

    // Update root index
    const totalSize = itemEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0);
    rootEntries.push({
      hash: itemIndexHash,
      type: "document",
      id: docId,
      subfiles: itemEntries.length,
      size: totalSize,
    });

    _logger.info(`Updating root index: ${rootEntries.length} entries, new doc ${docId}`);
    const newRootContent = _entriesToContent(rootEntries, rootSchema);
    _logger.debug(`New root content length: ${newRootContent.length} chars`);

    const newRootHash = await _uploadBlob(new TextEncoder().encode(newRootContent), "root.docSchema");
    _logger.info(`New root hash: ${newRootHash.substring(0, 16)}...`);

    // Commit root
    try {
      await _commitRoot(newRootHash, rootInfo.generation);
    } catch (cause) {
      const error = new Error(
        `Root commit result is uncertain for uploaded document ${docId}: ${cause.message}`
      );
      error.code = "REMOTE_COMMIT_UNCERTAIN";
      error.retryable = false;
      error.cause = cause;
      error.recoveryData = {
        kind: "initial_upload",
        newRmDocumentId: docId,
        proposedRootHash: newRootHash,
        priorGeneration: rootInfo.generation,
        commitUncertain: true,
      };
      throw error;
    }

    _logger.info(`Successfully pushed "${name}" as ${docId}`);
    return {
      docId,
      entryHash: itemIndexHash,
      version: 1,
      modifiedClient: nowMs,
    };
  }

  /**
   * Download a full document package (PDF + metadata + content + pagedata + rm layers).
   * @param {string} docId - Document ID.
   * @returns {Promise<Object>} Document package.
   */
  async function downloadDocumentPackage(docId) {
    const rootInfo = await _getRootInfo();
    await _ensureRootIndexCache(rootInfo.hash);
    const entry = _rootIndexCache.entryById.get(docId) || null;
    if (!entry) throw new Error(`Document ${docId} not found in root index`);

    const itemIndexBlob = await _getSyncBlob(entry.hash, docId + ".docSchema");
    const itemEntries = _parseIndex(new TextDecoder().decode(itemIndexBlob));

    const metadataEntry = itemEntries.find(e => e.id.endsWith(".metadata")) || null;
    const contentEntry = itemEntries.find(e => e.id.endsWith(".content")) || null;
    const pagedataEntry = itemEntries.find(e => e.id.endsWith(".pagedata")) || null;
    const pdfEntry = itemEntries.find(e => e.id.endsWith(".pdf")) || null;
    const rmEntries = itemEntries.filter(e => e.id.endsWith(".rm"));

    if (!pdfEntry) {
      _logger.warn(`No PDF entry found for ${docId}, items were: ${itemEntries.map(e => e.id).join(", ")}`);
      throw new Error(`No PDF found for document ${docId}`);
    }

    const metadataBytes = metadataEntry ? await _getSyncBlob(metadataEntry.hash, metadataEntry.id) : null;
    const contentBytes = contentEntry ? await _getSyncBlob(contentEntry.hash, contentEntry.id) : null;
    const pagedataBytes = pagedataEntry ? await _getSyncBlob(pagedataEntry.hash, pagedataEntry.id) : null;
    const pdfBytes = await _getSyncBlob(pdfEntry.hash, pdfEntry.id);

    const rmLayers = [];
    for (const rmEntry of rmEntries) {
      try {
        const bytes = await _getSyncBlob(rmEntry.hash, rmEntry.id);
        rmLayers.push({
          entryId: rmEntry.id,
          hash: rmEntry.hash,
          size: rmEntry.size,
          bytes,
        });
      } catch (e) {
        const layerError = new Error(`Failed fetching RM layer ${rmEntry.id}: ${e.message}`);
        layerError.cause = e;
        if (e?.retryable) layerError.retryable = true;
        _logger.error(layerError.message);
        throw layerError;
      }
    }

    return {
      docId,
      rootEntryHash: entry.hash,
      itemEntries,
      metadataBytes,
      contentBytes,
      pagedataBytes,
      pdfBytes,
      rmLayers,
    };
  }

  /**
   * Update native annotation layers on a document.
   * @param {string} docId - Document ID.
   * @param {Array<{entryId: string, bytes: Uint8Array}>} layerWrites - Layer writes.
   * @returns {Promise<Object>} Result with entryHash and modifiedClient.
   */
  async function updateDocumentRmLayers(docId, layerWrites, attempt = 0) {
    if (!docId) throw new Error("Missing document id");
    if (!Array.isArray(layerWrites) || !layerWrites.length) return null;

    const nowMs = String(Date.now());
    const rootInfo = await _getRootInfo();
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const rootBlob = await _getSyncBlob(rootInfo.hash, "root.docSchema");
    const rootEntries = _parseIndex(new TextDecoder().decode(rootBlob));
    const rootSchema = _indexSchemaVersion || "3";

    const rootEntry = rootEntries.find(e => e.id === docId);
    if (!rootEntry) throw new Error(`Document ${docId} not found in root index`);

    const itemIndexBlob = await _getSyncBlob(rootEntry.hash, docId + ".docSchema");
    const itemEntries = _parseIndex(new TextDecoder().decode(itemIndexBlob));

    const entriesById = new Map(itemEntries.map(e => [e.id, { ...e }]));

    // Update metadata timestamp
    const metadataEntry = itemEntries.find(e => e.id.endsWith(".metadata"));
    if (metadataEntry) {
      try {
        const metaBlob = await _getSyncBlob(metadataEntry.hash, metadataEntry.id);
        const meta = JSON.parse(new TextDecoder().decode(metaBlob));
        meta.lastModified = nowMs;
        const newMetaBlob = new TextEncoder().encode(JSON.stringify(meta));
        const newMetaHash = await _uploadBlob(newMetaBlob, metadataEntry.id);
        entriesById.set(metadataEntry.id, {
          ...metadataEntry,
          hash: newMetaHash,
          size: newMetaBlob.length,
        });
      } catch (e) {
        _logger.warn(`Could not update metadata timestamp for ${docId}: ${e.message}`);
      }
    }

    // Upload layer writes
    for (const layer of layerWrites) {
      if (!layer?.entryId || !layer?.bytes) continue;
      const bytes = _toUint8Array(layer.bytes);
      const hash = await _uploadBlob(bytes, layer.entryId);
      const prior = entriesById.get(layer.entryId) || { type: "blob", id: layer.entryId, subfiles: 0 };
      entriesById.set(layer.entryId, {
        ...prior,
        type: prior.type || "blob",
        id: layer.entryId,
        hash,
        subfiles: 0,
        size: bytes.length,
      });
    }

    // Build new item index
    const newItemEntries = Array.from(entriesById.values());
    const itemIndexContent = _entriesToContent(newItemEntries, rootSchema, {
      includeV4Header: rootSchema === "4",
      v4HeaderId: docId,
    });
    const newItemIndexBlob = new TextEncoder().encode(itemIndexContent);
    const newItemIndexHash = await _sha256(newItemIndexBlob);

    // Upload item index at known hash
    const itemUrl = syncBaseUrl + RM_SYNC_V3_FILES + "/" + newItemIndexHash;
    await _putSyncBlob(itemUrl, newItemIndexBlob, docId + ".docSchema", {
      "content-type": "text/plain; charset=UTF-8",
    });

    // Update root index
    const totalSize = newItemEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0);
    const updatedRootEntries = rootEntries.map(e => e.id === docId ? { ...rootEntry, hash: newItemIndexHash, subfiles: newItemEntries.length, size: totalSize } : e);

    const newRootContent = _entriesToContent(updatedRootEntries, rootSchema);
    const newRootHash = await _uploadBlob(new TextEncoder().encode(newRootContent), "root.docSchema");
    try {
      await _commitRoot(newRootHash, rootInfo.generation);
    } catch (error) {
      // A 412 means the root generation changed after we read it. The layer
      // blob is already durable, but the stale item/root indexes are not
      // reachable yet. Re-read the root and rebuild both indexes once so the
      // annotation write can complete without leaving an orphaned layer.
      const isPreconditionFailure = error?.statusCode === 412 || /\b412\b/.test(String(error?.message || error));
      if (isPreconditionFailure && attempt < 1) {
        _logger.warn(`Root changed while updating native layers for ${docId}; retrying with fresh root`);
        _invalidateRootCaches();
        return updateDocumentRmLayers(docId, layerWrites, attempt + 1);
      }
      throw error;
    }

    _logger.info(`Updated native annotation layer(s) for ${docId}`);
    return {
      entryHash: newItemIndexHash,
      modifiedClient: nowMs,
    };
  }

  /**
   * Create a folder on reMarkable.
   * @param {string} parentId - Parent folder ID (empty for root).
   * @param {string} name - Folder name.
   * @returns {Promise<string>} New folder ID.
   */
  async function createFolder(parentId, name) {
    const folderId = _generateUUID();
    const parent = _normalizeParentForWrite(parentId);
    const nowMs = String(Date.now());

    const metaData = {
      visibleName: name,
      type: "CollectionType",
      parent: parent,
      lastModified: nowMs,
      lastOpened: "",
      lastOpenedPage: 0,
      version: 0,
      pinned: false,
      synced: true,
      modified: false,
      deleted: false,
      metadatamodified: false,
    };

    const metaBlob = new TextEncoder().encode(JSON.stringify(metaData));
    const metaHash = await _uploadBlob(metaBlob, folderId + ".metadata");
    const contentBlob = new TextEncoder().encode("{}");
    const contentHash = await _uploadBlob(contentBlob, folderId + ".content");

    const rootInfo = await _getRootInfo();
    const rootBlob = await _getSyncBlob(rootInfo.hash, "root.docSchema");
    const rootEntries = _parseIndex(new TextDecoder().decode(rootBlob));
    const rootSchema = _indexSchemaVersion || "3";

    const itemEntries = [
      { hash: metaHash, type: "blob", id: folderId + ".metadata", subfiles: 0, size: metaBlob.length },
      { hash: contentHash, type: "blob", id: folderId + ".content", subfiles: 0, size: contentBlob.length },
    ];
    const itemIndexContent = _entriesToContent(itemEntries, rootSchema, {
      includeV4Header: rootSchema === "4",
      v4HeaderId: folderId,
    });
    const itemIndexBlob = new TextEncoder().encode(itemIndexContent);
    const itemHash = await _sha256(itemIndexBlob);

    // A document index is content-addressed. Its URL must match the exact
    // serialized bytes uploaded below, and its schema must match its root.
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const itemUrl = syncBaseUrl + RM_SYNC_V3_FILES + "/" + itemHash;
    await _putSyncBlob(itemUrl, itemIndexBlob, folderId + ".docSchema", {
      "content-type": "text/plain; charset=UTF-8",
    });

    // Update root index

    const filteredRoot = rootEntries.filter(e => e.id !== folderId);
    filteredRoot.push({
      hash: itemHash,
      type: "collection",
      id: folderId,
      subfiles: itemEntries.length,
      size: itemEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0),
    });

    const newRootContent = _entriesToContent(filteredRoot, rootSchema);
    const newRootHash = await _uploadBlob(new TextEncoder().encode(newRootContent), "root.docSchema");
    await _commitRoot(newRootHash, rootInfo.generation);

    _logger.info(`Created folder "${name}" via Sync v3/v4 (${folderId})`);
    _invalidateRootCaches();
    return folderId;
  }

  /**
   * Move an item to Trash through the active Sync v3/v4 document protocol.
   * @param {string} itemId - Item ID.
   * @returns {Promise<boolean>} True if updated, false if not found.
   */
  async function softDeleteItem(itemId) {
    if (!itemId) return false;

    const rootInfo = await _getRootInfo();
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== "undefined"
      ? RM_SYNC_BASE_URL
      : "https://internal.cloud.remarkable.com";
    const rootBlob = await _getSyncBlob(rootInfo.hash, "root.docSchema");
    const rootEntries = _parseIndex(new TextDecoder().decode(rootBlob));
    const rootSchema = _indexSchemaVersion || "3";
    const rootEntry = rootEntries.find(e => e.id === itemId);
    if (!rootEntry) return false;

    const itemIndexBlob = await _getSyncBlob(rootEntry.hash, itemId + ".docSchema");
    const itemEntries = _parseIndex(new TextDecoder().decode(itemIndexBlob));
    const metaEntry = itemEntries.find(e => e.id.endsWith(".metadata"));
    if (!metaEntry) return false;

    const metaBlob = await _getSyncBlob(metaEntry.hash, metaEntry.id);
    const metaJson = JSON.parse(new TextDecoder().decode(metaBlob));
    if (metaJson.parent === "trash") return true;

    metaJson.parent = "trash";
    metaJson.deleted = false;
    metaJson.modified = true;
    metaJson.synced = true;
    metaJson.lastModified = String(Date.now());
    metaJson.version = (parseInt(metaJson.version, 10) || 1) + 1;

    const newMetaBlob = new TextEncoder().encode(JSON.stringify(metaJson));
    const newMetaHash = await _uploadBlob(newMetaBlob, itemId + ".metadata");
    const newItemEntries = itemEntries.map(e =>
      e.id === metaEntry.id ? { ...e, hash: newMetaHash, size: newMetaBlob.length } : e
    );
    const itemIndexContent = _entriesToContent(newItemEntries, rootSchema, {
      includeV4Header: rootSchema === "4",
      v4HeaderId: itemId,
    });
    const newItemIndexBlob = new TextEncoder().encode(itemIndexContent);
    const newItemIndexHash = await _sha256(newItemIndexBlob);
    const itemUrl = `${syncBaseUrl}${RM_SYNC_V3_FILES}/${newItemIndexHash}`;
    await _putSyncBlob(itemUrl, newItemIndexBlob, itemId + ".docSchema", {
      "content-type": "text/plain; charset=UTF-8",
    });

    const updatedRootEntries = rootEntries.map(e => e.id === itemId
      ? { ...rootEntry, hash: newItemIndexHash, subfiles: newItemEntries.length,
        size: newItemEntries.reduce((acc, x) => acc + (Number(x.size) || 0), 0) }
      : e);
    const newRootContent = _entriesToContent(updatedRootEntries, rootSchema);
    const newRootHash = await _uploadBlob(new TextEncoder().encode(newRootContent), "root.docSchema");
    await _commitRoot(newRootHash, rootInfo.generation);
    _metadataCache.delete(itemId);
    _invalidateRootCaches();
    return true;
  }

  /**
   * Move multiple items to reMarkable Trash.
   * @param {Iterable<string>} itemIds - Item IDs to delete.
   * @returns {Promise<number>} Number of items accepted for deletion.
   */
  async function softDeleteItems(itemIds) {
    const ids = [...new Set(Array.from(itemIds || []).filter(Boolean))];
    if (!ids.length) return 0;
    let updatedCount = 0;
    for (const itemId of ids) {
      if (await softDeleteItem(itemId)) updatedCount++;
    }
    return updatedCount;
  }

  /**
   * Restore an item from reMarkable trash.
   * @param {string} itemId - Item ID.
   * @param {string} parentId - Parent folder ID (empty for root).
   * @returns {Promise<{restored: boolean, entryHash: string|null, modifiedClient: string|null}>}
   */
  async function restoreItem(itemId, parentId) {
    const rootInfo = await _getRootInfo();
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const rootBlob = await _getSyncBlob(rootInfo.hash, "root.docSchema");
    const rootEntries = _parseIndex(new TextDecoder().decode(rootBlob));
    const rootSchema = _indexSchemaVersion || "3";

    const rootEntry = rootEntries.find(e => e.id === itemId);
    if (!rootEntry) return { restored: false, entryHash: null, modifiedClient: null };

    const itemIndexBlob = await _getSyncBlob(rootEntry.hash, itemId + ".docSchema");
    const itemEntries = _parseIndex(new TextDecoder().decode(itemIndexBlob));
    const metaEntry = itemEntries.find(e => e.id.endsWith(".metadata"));
    if (!metaEntry) return { restored: false, entryHash: null, modifiedClient: null };

    const metaBlob = await _getSyncBlob(metaEntry.hash, metaEntry.id);
    const metaJson = JSON.parse(new TextDecoder().decode(metaBlob));

    const targetParent = _normalizeParentForWrite(parentId);
    const currentParent = _normalizeParentForWrite(metaJson.parent || "");

    if (metaJson.deleted !== true && currentParent === targetParent) {
      return { restored: false, entryHash: rootEntry.hash, modifiedClient: metaJson.lastModified || null };
    }

    const nowMs = String(Date.now());
    metaJson.deleted = false;
    metaJson.parent = targetParent;
    metaJson.modified = true;
    metaJson.synced = true;
    metaJson.lastModified = nowMs;
    metaJson.version = (parseInt(metaJson.version, 10) || 1) + 1;

    const newMetaBlob = new TextEncoder().encode(JSON.stringify(metaJson));
    const newMetaHash = await _uploadBlob(newMetaBlob, itemId + ".metadata");

    const newItemEntries = itemEntries.map(e =>
      e.id === metaEntry.id ? { ...e, hash: newMetaHash, size: newMetaBlob.length } : e
    );
    const itemIndexContent = _entriesToContent(newItemEntries, rootSchema, {
      includeV4Header: rootSchema === "4",
      v4HeaderId: itemId,
    });
    const encoded = new TextEncoder().encode(itemIndexContent);
    const newItemIndexHash = await _sha256(encoded);

    // A restored item index remains content-addressed and schema-compatible
    // with the root from which it was read.
    const itemUrl = syncBaseUrl + RM_SYNC_V3_FILES + "/" + newItemIndexHash;
    await _putSyncBlob(itemUrl, encoded, itemId + ".docSchema", {
      "content-type": "text/plain; charset=UTF-8",
    });

    const updatedRootEntries = rootEntries.map(e =>
      e.id === itemId ? { ...rootEntry, hash: newItemIndexHash, subfiles: newItemEntries.length, size: newItemEntries.reduce((acc, x) => acc + (Number(x.size) || 0), 0) } : e
    );
    const newRootContent = _entriesToContent(updatedRootEntries, rootSchema);
    const newRootHash = await _uploadBlob(new TextEncoder().encode(newRootContent), "root.docSchema");
    await _commitRoot(newRootHash, rootInfo.generation);

    _metadataCache.delete(itemId);
    _invalidateRootCaches();
    return { restored: true, entryHash: newItemIndexHash, modifiedClient: nowMs };
  }

  /**
   * Rename a document/folder by updating metadata.visibleName.
   * @param {string} itemId - Item ID.
   * @param {string} newName - New name.
   * @returns {Promise<boolean>} True if renamed, false if not found or no-op.
   */
  async function renameItem(itemId, newName) {
    const name = (newName || "").trim();
    if (!name) return false;

    const rootInfo = await _getRootInfo();
    const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
    const rootBlob = await _getSyncBlob(rootInfo.hash, "root.docSchema");
    const rootEntries = _parseIndex(new TextDecoder().decode(rootBlob));
    const rootSchema = _indexSchemaVersion || "3";

    const rootEntry = rootEntries.find(e => e.id === itemId);
    if (!rootEntry) return false;

    const itemIndexBlob = await _getSyncBlob(rootEntry.hash, itemId + ".docSchema");
    const itemEntries = _parseIndex(new TextDecoder().decode(itemIndexBlob));
    const metaEntry = itemEntries.find(e => e.id.endsWith(".metadata"));
    if (!metaEntry) return false;

    const metaBlob = await _getSyncBlob(metaEntry.hash, metaEntry.id);
    const metaJson = JSON.parse(new TextDecoder().decode(metaBlob));

    const currentName = (metaJson.visibleName || "").trim();
    if (currentName === name) return false;

    metaJson.visibleName = name;
    metaJson.version = (parseInt(metaJson.version, 10) || 1) + 1;
    metaJson.lastModified = String(Date.now());
    metaJson.modified = true;
    metaJson.synced = true;

    const newMetaBlob = new TextEncoder().encode(JSON.stringify(metaJson));
    const newMetaHash = await _uploadBlob(newMetaBlob, itemId + ".metadata");

    const newItemEntries = itemEntries.map(e =>
      e.id === metaEntry.id ? { ...e, hash: newMetaHash, size: newMetaBlob.length } : e
    );

    const itemIndexContent = _entriesToContent(newItemEntries, rootSchema, {
      includeV4Header: rootSchema === "4",
      v4HeaderId: itemId,
    });
    const encoded = new TextEncoder().encode(itemIndexContent);
    const newItemIndexHash = await _sha256(encoded);

    // A renamed item index remains content-addressed and schema-compatible
    // with the root from which it was read.
    const itemUrl = syncBaseUrl + RM_SYNC_V3_FILES + "/" + newItemIndexHash;
    await _putSyncBlob(itemUrl, encoded, itemId + ".docSchema", {
      "content-type": "text/plain; charset=UTF-8",
    });

    const updatedRootEntries = rootEntries.filter(e => e.id !== itemId);
    updatedRootEntries.push({
      hash: newItemIndexHash,
      type: rootEntry.type,
      id: rootEntry.id,
      subfiles: newItemEntries.length,
      size: newItemEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0),
    });

    const newRootContent = _entriesToContent(updatedRootEntries, rootSchema);
    const newRootHash = await _uploadBlob(new TextEncoder().encode(newRootContent), "root.docSchema");
    await _commitRoot(newRootHash, rootInfo.generation);

    _metadataCache.delete(itemId);
    return true;
  }

  /**
   * Get metadata for a document (alias for fetchDoc).
   * @param {string} docId - Document ID.
   * @returns {Promise<Object|null>} Metadata or null.
   */
  async function getMetadata(docId) {
    return await fetchDoc(docId);
  }

  /**
   * Get the API base URL (for testing).
   * @returns {string}
   */
  function getApiBase() {
    return RM_SYNC_BASE_URL || "https://internal.cloud.remarkable.com";
  }

  /**
   * Get the root index cache (for testing/debugging).
   * @returns {Object|null}
   */
  function _getRootIndexCache() {
    return _rootIndexCache;
  }

  /**
   * Invalidate all caches (for testing/debugging).
   */
  function _invalidateCaches() {
    _invalidateRootCaches();
    _metadataCache.clear();
  }

  // ===== Backward-compatibility wrappers (for callers using old method names) =====

  /**
   * Find or create a folder by full path.
   * Compatibility wrapper: splits the path, traverses/creates as needed, returns folder ID.
   * @param {string} fullPath - Full folder path (e.g., "/Zotero/Collection").
   * @returns {Promise<string>} Folder ID.
   */
  async function findOrCreateFolder(fullPath) {
    const normalized = (fullPath || "").replace(/^\/+/, "").replace(/\/+$/, "");
    if (!normalized) {
      // Root folder — return empty string (root parent in new schema)
      return "";
    }

    const parts = normalized.split("/");
    let currentId = ""; // empty string = root in new schema
    let currentPath = "";

    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      currentPath += `/${part}`;
      let existingId = await _getPersistedFolderId(currentPath);

      if (existingId && !(await _isUsableFolder(existingId, part, currentId))) {
        _forgetPersistedFolderId(currentPath);
        existingId = null;
      }

      if (!existingId) {
        existingId = await _findFolderInParent(currentId, part);

        // A root-folder preference rename should preserve the existing RM
        // folder identity and its documents. The old root ID is retained in
        // rootFolderId when the preference path changes; if the new path does
        // not already exist, rename that folder in place before creating a
        // second root. This applies only to the first path component, where
        // the configured root folder is expected to be directly under RM root.
        if (!existingId && partIndex === 0 && currentId === "") {
          let configuredRootId = null;
          try {
            configuredRootId = Zotero?.Prefs?.get("extensions.ztrm.rootFolderId", true) || null;
          } catch (_) { /* preference service may be unavailable in tests */ }

          if (configuredRootId) {
            try {
              const rootMetadata = await fetchDoc(configuredRootId);
              const parent = String(rootMetadata?.Parent || rootMetadata?.parent || "").trim();
              const type = String(rootMetadata?.Type || "CollectionType");
              const currentName = String(
                rootMetadata?.VissibleName || rootMetadata?.visibleName || rootMetadata?.title || ""
              ).trim();
              if (rootMetadata && type === "CollectionType" && !parent && currentName !== part) {
                const renamed = await renameItem(configuredRootId, part);
                if (renamed) {
                  _logger.info(`Renamed configured reMarkable root folder "${currentName}" to "${part}"`);
                  existingId = configuredRootId;
                }
              }
            } catch (error) {
              _logger.warn(`Could not rename configured reMarkable root folder to "${part}": ${error.message}`);
            }
          }
        }

        if (existingId) _persistFolderId(currentPath, existingId);
      }

      if (existingId) {
        currentId = existingId;
      } else {
        // Create the folder under currentId
        currentId = await createFolder(currentId, part);
        _persistFolderId(currentPath, currentId);
      }
    }

    return currentId;
  }

  function _normalizeFolderPath(path) {
    const value = String(path || "").replace(/^\/+/, "").replace(/\/+$/, "");
    return value ? `/${value}` : "/";
  }

  function _readPersistedFolderMappings() {
    try {
      const raw = Zotero?.Prefs?.get("extensions.ztrm.rmFolderMappings", true);
      if (!raw) return {};
      if (typeof raw === "object") return raw;
      return JSON.parse(raw);
    } catch (_) {
      return {};
    }
  }

  function _writePersistedFolderMappings(mappings) {
    try {
      Zotero?.Prefs?.set(
        "extensions.ztrm.rmFolderMappings",
        JSON.stringify(mappings),
        true
      );
    } catch (_) {
      // Persistence is an optimization; lookup remains correct without it.
    }
  }

  async function _getPersistedFolderId(path) {
    const normalized = _normalizeFolderPath(path);
    if (_folderPathCache.has(normalized)) return _folderPathCache.get(normalized);

    const mappings = _readPersistedFolderMappings();
    let id = mappings[normalized] || null;

    // Backward-compatible single root-folder preference.
    try {
      const configuredRoot = Zotero?.Prefs?.get("extensions.ztrm.rmRootFolder", true) || "/Zotero";
      if (!id && normalized === _normalizeFolderPath(configuredRoot)) {
        id = Zotero?.Prefs?.get("extensions.ztrm.rootFolderId", true) || null;
      }
    } catch (_) { /* use mappings only */ }

    if (id) _folderPathCache.set(normalized, id);
    return id;
  }

  function _persistFolderId(path, folderId) {
    const normalized = _normalizeFolderPath(path);
    if (!folderId) return;
    _folderPathCache.set(normalized, folderId);
    const mappings = _readPersistedFolderMappings();
    mappings[normalized] = folderId;
    _writePersistedFolderMappings(mappings);

    try {
      const configuredRoot = Zotero?.Prefs?.get("extensions.ztrm.rmRootFolder", true) || "/Zotero";
      if (normalized === _normalizeFolderPath(configuredRoot)) {
        Zotero?.Prefs?.set("extensions.ztrm.rootFolderId", folderId, true);
      }
    } catch (_) { /* best effort */ }
  }

  function _forgetPersistedFolderId(path) {
    const normalized = _normalizeFolderPath(path);
    _folderPathCache.delete(normalized);
    const mappings = _readPersistedFolderMappings();
    if (mappings[normalized]) {
      delete mappings[normalized];
      _writePersistedFolderMappings(mappings);
    }
  }

  async function _isUsableFolder(folderId, name, parentId) {
    try {
      const metadata = await fetchDoc(folderId);
      if (!metadata || (metadata.Type && metadata.Type !== "CollectionType")) return false;
      const actualName = String(metadata.VissibleName || metadata.visibleName || "").trim().toLocaleLowerCase();
      const actualParent = String(metadata.Parent || metadata.parent || "").trim();
      return actualName === String(name || "").trim().toLocaleLowerCase() &&
        actualParent === String(parentId || "").trim();
    } catch (_) {
      return false;
    }
  }

  /**
   * Find an existing collection directly below a parent folder.
   * @param {string} parentId - Empty string for the RM root.
   * @param {string} name - Folder name.
   * @returns {Promise<string|null>} Existing folder ID, if found.
   */
  async function _findFolderInParent(parentId, name) {
    const rootInfo = await _getRootInfo();
    await _ensureRootIndexCache(rootInfo.hash);
    const wanted = String(name || "").trim().toLocaleLowerCase();
    if (!wanted || !_rootIndexCache?.entryById) return null;

    for (const [id, entry] of _rootIndexCache.entryById) {
      // Schema v4 root indexes may encode collections as numeric type 0;
      // identify the actual kind from metadata before accepting the entry.
      if (entry.type !== "collection" && entry.type !== "80000000" && entry.type !== "0") continue;

      const metadata = await fetchDoc(id);
      if (!metadata) continue;
      if (metadata.Type && metadata.Type !== "CollectionType") continue;

      const actualName = String(
        metadata.VissibleName || metadata.visibleName || metadata.title || ""
      ).trim().toLocaleLowerCase();
      if (actualName !== wanted) continue;

      const actualParent = String(metadata.Parent || metadata.parent || "").trim();
      if (actualParent !== String(parentId || "").trim()) continue;

      _logger.debug(`Reusing existing reMarkable folder "${name}" (${id}) under "${parentId || "root"}"`);
      return id;
    }

    return null;
  }

  /**
   * Check if a folder has the given name by fetching its metadata.
   * @param {string} folderId - Folder ID to check.
   * @param {string} name - Expected name.
   * @returns {Promise<boolean>} True if the folder has the given name.
   */
  async function _checkFolderName(folderId, name) {
    try {
      const meta = await fetchDoc(folderId);
      return meta && (meta.VissibleName || "") === name;
    } catch (e) {
      return false;
    }
  }

  /**
   * Download a PDF file from reMarkable.
   * Compatibility wrapper: downloads the full package and extracts PDF bytes.
   * @param {string} docId - Document ID.
   * @returns {Promise<Uint8Array>} PDF bytes.
   */
  async function downloadPdf(docId) {
    const pkg = await downloadDocumentPackage(docId);
    return pkg.pdfBytes;
  }

  /**
   * Update annotation layers on a document.
   * Compatibility wrapper: maps old layerWrites format to new format.
   * @param {string} docId - Document ID.
   * @param {Array<Object>} layerWrites - Array of layer write operations.
   * @returns {Promise<Object>} Response with entryHash and modifiedClient.
   */
  async function updateDocumentLayers(docId, layerWrites) {
    // Normalize: if layerWrites is already in the new format (entryId + bytes), pass through
    const normalized = layerWrites.map(l => ({
      entryId: l.entryId || (l.id && l.id.endsWith(".rm") ? l.id : docId + "." + (l.layerIndex || 0) + ".rm"),
      bytes: l.bytes || l.data || new Uint8Array(),
    }));
    return await updateDocumentRmLayers(docId, normalized);
  }

  /**
   * Delete an item (soft delete).
   * Compatibility wrapper.
   * @param {string} id - Item ID.
   * @returns {Promise<boolean>} True if deleted.
   */
  async function deleteItem(id) {
    return await softDeleteItem(id);
  }

  /**
   * Safely replace a PDF by uploading and verifying a new document before
   * soft-deleting the prior identity. The caller must commit the returned new
   * identity; `previousRmDocumentId` is retained for recovery/audit.
   */
  async function replacePdf(existingDocId, parentId, name, pdfBytes) {
    const uploaded = await uploadPdf(parentId, name, pdfBytes);
    const newId = uploaded.docId || uploaded.rmDocumentId;
    if (!newId) throw new Error("Replacement upload returned no document ID");
    const verification = await verifyRemoteDocument(newId, _normalizeParentForWrite(parentId));
    if (!verification.ok) {
      const error = new Error(`Replacement upload verification failed: ${verification.reason}`);
      error.code = "REMOTE_PARTIAL_SUCCESS";
      error.retryable = false;
      error.recoveryData = {
        kind: "replacement_upload",
        newRmDocumentId: newId,
        previousRmDocumentId: existingDocId,
        verification,
        oldDocumentRetired: false,
      };
      throw error;
    }
    try {
      const retired = await softDeleteItem(existingDocId);
      if (!retired) throw new Error("prior document was not found or could not be updated");
    } catch (cause) {
      const error = new Error(
        `Replacement uploaded as ${newId}, but prior document ${existingDocId} could not be retired: ${cause.message}`
      );
      error.code = "REMOTE_PARTIAL_SUCCESS";
      error.retryable = false;
      error.cause = cause;
      error.recoveryData = {
        kind: "replacement_upload",
        newRmDocumentId: newId,
        previousRmDocumentId: existingDocId,
        verification,
        oldDocumentRetired: false,
      };
      throw error;
    }
    return {
      ...uploaded,
      docId: newId,
      rmDocumentId: newId,
      previousRmDocumentId: existingDocId,
      verification,
    };
  }

  /**
   * Get metadata for a document.
   * Compatibility alias for fetchDoc.
   * @param {string} docId - Document ID.
   * @returns {Promise<Object|null>} Metadata or null.
   */
  async function getDocumentMetadata(docId) {
    return await fetchDoc(docId);
  }

  /**
   * Get metadata for a folder.
   * Compatibility alias for fetchDoc.
   * @param {string} folderId - Folder ID.
   * @returns {Promise<Object|null>} Metadata or null.
   */
  async function getFolderMetadata(folderId) {
    return await fetchDoc(folderId);
  }

  return {
    init,
    getRootEntryMap,
    listDocuments,
    findTrashedDocument,
    getDocumentEntry,
    fetchDoc,
    fetchDocByRootIndexId,
    verifyRemoteDocument,
    uploadPdf,
    downloadDocumentPackage,
    updateDocumentRmLayers,
    createFolder,
    softDeleteItem,
    softDeleteItems,
    restoreItem,
    renameItem,
    getMetadata,
    getApiBase,
    requestAuth,
    _invalidateCaches,
    _getRootIndexCache,
    // Backward-compatibility wrappers
    findOrCreateFolder,
    downloadPdf,
    updateDocumentLayers,
    deleteItem,
    deleteDocument: deleteItem,
    replacePdf,
    getDocumentMetadata,
    getFolderMetadata,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createRmClient;
}
