/**
 * src/core/errors.js — Typed error classes for zTrM.
 *
 * Each error carries:
 * - a stable error code;
 * - a user-safe message;
 * - a diagnostic message;
 * - optional cause;
 * - retry classification;
 * - affected document identity where applicable;
 * - secret-safe serialization.
 */

/**
 * Base error class for all zTrM errors.
 */
class ZTrMError extends Error {
  /**
   * @param {string} code - Stable error code.
   * @param {string} message - User-safe message.
   * @param {Object} [options] - Additional options.
   * @param {string} [options.diagnostic] - Diagnostic message for logs.
   * @param {Error} [options.cause] - Original error that caused this.
   * @param {Object} [options.details] - Extra structured details.
   */
  constructor(code, message, { diagnostic, cause, details } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.diagnostic = diagnostic || message;
    this.cause = cause;
    this.details = details || {};

    // Retry classification
    this.retryable = this._classifyRetry();

    // Document identity where applicable
    if (details?.documentId) {
      this.documentId = details.documentId;
    }
  }

  /**
   * Classify whether this error is retryable.
   * @returns {boolean}
   * @private
   */
  _classifyRetry() {
    // Transient errors are retryable by default
    if (this.details?.transient) return true;
    // Explicit non-retryable
    if (this.details?.skipRetry) return false;
    // Default: not retryable unless subclass overrides
    return false;
  }

  /**
   * Serialize without secrets.
   * @returns {Object}
   */
  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      diagnostic: this.diagnostic,
      details: this.details,
      retryable: this.retryable,
      documentId: this.documentId || null,
    };
  }
}

/**
 * Authentication/authorization failure.
 */
class AuthError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("AUTH_ERROR", message, { diagnostic, cause, details });
  }

  _classifyRetry() {
    // Auth errors are not retryable until credentials are refreshed
    return false;
  }
}

/**
 * Device registration failure.
 */
class RegistrationError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("REGISTRATION_ERROR", message, { diagnostic, cause, details });
  }
}

/**
 * reMarkable API error (4xx/5xx response).
 */
class ApiError extends ZTrMError {
  constructor(message, { diagnostic, cause, details = {} } = {}) {
    super("API_ERROR", message, { diagnostic, cause, details });
  }

  _classifyRetry() {
    const status = this.details?.status;
    // Retry on 429 (rate limit) and 5xx (server errors)
    if (status === 429 || (status >= 500 && status < 600)) return true;
    return false;
  }
}

/**
 * reMarkable Cloud API has changed incompatibly.
 */
class ApiChangedError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("API_CHANGED_ERROR", message, { diagnostic, cause, details });
  }

  _classifyRetry() {
    return false; // Requires plugin update or re-auth
  }
}

/**
  * Network connectivity failure.
  */
 class NetworkError extends ZTrMError {
   constructor(message, { diagnostic, cause, details } = {}) {
     super("NETWORK_ERROR", message, { diagnostic, cause, details });
   }

   _classifyRetry() {
     return true; // Transient network issues are retryable
   }
 }

 /**
  * reMarkable HTTP error — non-2xx response received.
  * Carries the HTTP status code and raw body for error handling.
  */
 class RmHttpError extends ZTrMError {
   constructor(statusCode, body, { diagnostic, cause } = {}) {
     const message = `reMarkable HTTP error: ${statusCode}`;
     super("RM_HTTP_ERROR", message, { diagnostic: diagnostic || message });
     this.statusCode = statusCode;
     this.body = body;
   }

   _classifyRetry() {
     // Retry on 429 (rate limit) and 5xx (server errors)
     if (this.statusCode === 429 || (this.statusCode >= 500 && this.statusCode < 600)) return true;
     // Retry on 401 (auth refresh may help)
     if (this.statusCode === 401) return true;
     return false;
   }

   toJSON() {
     const base = super.toJSON();
     base.statusCode = this.statusCode;
     // Body is stored as string or truncated for safety
     if (this.body instanceof Uint8Array) {
       base.bodyPreview = new TextDecoder().decode(this.body.slice(0, 256));
     } else if (typeof this.body === "string") {
       base.bodyPreview = this.body.length > 256 ? this.body.substring(0, 256) + "..." : this.body;
     } else {
       base.bodyPreview = String(this.body ?? "");
     }
     return base;
   }
 }

/**
 * Input validation failure.
 */
class ValidationError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("VALIDATION_ERROR", message, { diagnostic, cause, details });
  }

  _classifyRetry() {
    return false; // Invalid input won't become valid on retry
  }
}

/**
 * Annotation/PDF conversion failure.
 */
class ConversionError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("CONVERSION_ERROR", message, { diagnostic, cause, details });
  }

  _classifyRetry() {
    return false;
  }
}

/**
 * Storage (JSON store, file system) failure.
 */
class StorageError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("STORAGE_ERROR", message, { diagnostic, cause, details });
  }
}

/**
 * Conflict detection/resolution failure.
 */
class ConflictError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("CONFLICT_ERROR", message, { diagnostic, cause, details });
  }
}

/**
 * Transaction log failure.
 */
class TransactionError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("TRANSACTION_ERROR", message, { diagnostic, cause, details });
  }
}

/**
 * Operation was cancelled by user or timeout.
 */
class CancellationError extends ZTrMError {
  constructor(message, { diagnostic, cause, details } = {}) {
    super("CANCELLATION_ERROR", message, { diagnostic, cause, details });
  }

  _classifyRetry() {
    return false;
  }
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    ZTrMError,
    AuthError,
    RegistrationError,
    ApiError,
    ApiChangedError,
    NetworkError,
    RmHttpError,
    ValidationError,
    ConversionError,
    StorageError,
    ConflictError,
    TransactionError,
    CancellationError,
  };
}
