/**
 * src/core/logger.js — Structured logging for zTrM.
 *
 * Wraps Zotero.debug with:
 * - debug, info, warning, and error levels;
 * - operation and sync-run context;
 * - document identity context;
 * - API key, device token, user token, and authorization header redaction.
 */

// Redaction patterns — secrets matching these are replaced with "[REDACTED]".
// Applied at the final output boundary to message, context values, strings,
// serialized objects, Error.message/stack, authorization headers, and tokens.
const _REDACTION_PATTERNS = [
  // Bearer tokens (must come before generic token patterns)
  { regex: /Bearer\s+[0-9a-zA-Z_\-./+=]+/gi, replacement: "Bearer [REDACTED]" },
  // X-RM-Token headers
  { regex: /X-RM-Token\s+[0-9a-zA-Z_\-./+=]+/gi, replacement: "X-RM-Token [REDACTED]" },
  // Authorization header values (key: "value" format)
  { regex: /["'](authorization|Authorization)["']\s*:\s*["'][^"']{16,}["']/gi, replacement: '"Authorization": "[REDACTED]"' },
  // API keys in JSON-like format
  { regex: /["'](api[_-]?key)["']\s*:\s*["'][0-9a-fA-F]{16,}["']/gi, replacement: '"api_key": "[REDACTED]"' },
  // Device tokens in JSON-like format
  { regex: /["'](device[_-]?token|devicetoken)["']\s*:\s*["'][^"'\s]{16,}["']/gi, replacement: '"deviceToken": "[REDACTED]"' },
  // User tokens in JSON-like format
  { regex: /["'](user[_-]?token|usertoken)["']\s*:\s*["'][^"'\s]{16,}["']/gi, replacement: '"userToken": "[REDACTED]"' },
  // Device ID values (UUIDs stored as device identifiers)
  { regex: /["'](device[_-]?id)["']\s*:\s*["'][0-9a-fA-F-]{32,36}["']/gi, replacement: '"deviceId": "[REDACTED]"' },
  // OTP codes (8-character codes in context)
  { regex: /["'](otp|code)["']\s*:\s*["'][A-Za-z0-9]{8}["']/gi, replacement: '"code": "[REDACTED]"' },
  // Standalone API key assignment (key = "value" or key: value)
  { regex: /api[_-]?key["']?\s*[:=]\s*[0-9a-fA-F]{16,}/gi, replacement: "api_key: [REDACTED]" },
  // Generic token/credential assignment patterns
  { regex: /["'](token|credential)["']\s*:\s*["'][^"'\s]{32,}["']/gi, replacement: '"token": "[REDACTED]"' },
];

/**
 * Redact sensitive data from a string.
 * @param {string} text - The text to redact.
 * @returns {string}
 */
function redact(text) {
  if (typeof text !== "string") return text;
  let result = text;
  for (const pattern of _REDACTION_PATTERNS) {
    result = result.replace(pattern.regex, pattern.replacement);
  }
  return result;
}

function _serializeLogValue(value) {
  if (value instanceof Error) {
    return JSON.stringify({
      name: value.name,
      code: value.code,
      message: value.message,
      stack: value.stack,
    });
  }
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    try {
      return JSON.stringify(value, null, 2);
    } catch (_error) {
      return String(value);
    }
  }
  return String(value);
}

/**
 * Logger instance.
 */
const zTrMLogger = {
  _initialized: false,
  _dataDir: null,
  _level: "info", // debug | info | warning | error
  _syncRunId: null,
  _operationId: null,
  _documentId: null,

  /**
   * Initialize the logger.
   * @param {string} dataDir - Plugin data directory path.
   */
  async init(dataDir) {
    this._dataDir = dataDir;
    this._initialized = true;
    return this;
  },

  /**
   * Set the minimum log level.
   * @param {string} level - One of "debug", "info", "warning", "error".
   */
  setLevel(level) {
    const levels = ["debug", "info", "warning", "error"];
    if (!levels.includes(level)) {
      throw new Error(`Invalid log level: ${level}`);
    }
    this._level = level;
  },

  /**
   * Set the current sync run context.
   * @param {string} runId - Unique sync run identifier.
   */
  setSyncRunContext(runId) {
    this._syncRunId = runId;
  },

  /**
   * Set the current operation context.
   * @param {string} operationId - Unique operation identifier.
   */
  setOperationContext(operationId) {
    this._operationId = operationId;
  },

  /**
   * Set the current document identity context.
   * @param {string} documentId - reMarkable or Zotero document identifier.
   */
  setDocumentContext(documentId) {
    this._documentId = documentId;
  },

  /**
   * Clear all context.
   */
  clearContext() {
    this._syncRunId = null;
    this._operationId = null;
    this._documentId = null;
  },

  /**
   * Build a context prefix for log messages.
   * @returns {string}
   * @private
   */
  _contextPrefix() {
    const parts = ["[zTrM]"];
    if (this._syncRunId) parts.push(`run=${this._syncRunId}`);
    if (this._operationId) parts.push(`op=${this._operationId}`);
    if (this._documentId) parts.push(`doc=${this._documentId}`);
    return parts.join(" ");
  },

  /**
   * Log a message at the given level.
   * @param {string} level - "debug", "info", "warning", or "error".
   * @param {string} message - The message to log.
   * @param {...*} args - Additional arguments to pass through (will be redacted).
   */
  _log(level, message, ...args) {
    const levelOrder = ["debug", "info", "warning", "error"];
    if (levelOrder.indexOf(level) < levelOrder.indexOf(this._level)) return;

    const values = [message, ...(args || [])].map(_serializeLogValue);
    const combined = `${this._contextPrefix()} [${level.toUpperCase()}] ${values.join(" ")}`;
    // Redact exactly once at the final output boundary so the primary message,
    // structured arguments, Error.message/stack, and context cannot bypass it.
    const output = redact(combined);

    // Debug Output and the Error Console are independent Zotero destinations.
    if (this._level === "debug") {
      try {
        Services.console.logStringMessage(output);
      } catch (_error) {
        // The console service may be unavailable during teardown.
      }
    }
    try {
      Zotero.debug(output);
    } catch (e) {
      // Fallback if Zotero.debug is unavailable
      if (typeof console !== "undefined") {
        const consoleMethod = level === "error" ? "error" : level === "warning" ? "warn" : "log";
        console[consoleMethod]?.(output);
      }
    }
  },

  /**
   * Debug-level log.
   * @param {string} message
   * @param {...*} args
   */
  debug(message, ...args) {
    this._log("debug", message, ...args);
  },

  /**
   * Info-level log.
   * @param {string} message
   * @param {...*} args
   */
  info(message, ...args) {
    this._log("info", message, ...args);
  },

  /**
   * Warning-level log.
   * @param {string} message
   * @param {...*} args
   */
  warn(message, ...args) {
    this._log("warning", message, ...args);
  },

  /**
   * Error-level log.
   * @param {string} message
   * @param {...*} args
   */
  error(message, ...args) {
    this._log("error", message, ...args);
  },

  /**
   * Log with document context for a single operation.
   * @param {string} documentId
   * @param {string} level
   * @param {string} message
   * @param {...*} args
   */
  withDocument(documentId, level, message, ...args) {
    const prev = this._documentId;
    this._documentId = documentId;
    try {
      this._log(level, message, ...args);
    } finally {
      this._documentId = prev;
    }
  },

  /**
   * Log with operation context for a single call.
   * @param {string} operationId
   * @param {Function} fn - Async function to execute.
   * @returns {*} Result of fn.
   */
  async withOperation(operationId, fn) {
    const prev = this._operationId;
    this._operationId = operationId;
    try {
      return await fn();
    } finally {
      this._operationId = prev;
    }
  },

  /**
   * Log with sync run context for a single call.
   * @param {string} runId
   * @param {Function} fn - Async function to execute.
   * @returns {*} Result of fn.
   */
  async withSyncRun(runId, fn) {
    const prev = this._syncRunId;
    this._syncRunId = runId;
    try {
      return await fn();
    } finally {
      this._syncRunId = prev;
    }
  },
};

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = zTrMLogger;
}

/**
 * Factory function to get the logger instance.
 * @returns {Object} Logger singleton.
 */
function createLogger() {
  return zTrMLogger;
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createLogger = createLogger;
}
