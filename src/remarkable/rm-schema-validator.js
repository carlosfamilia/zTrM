/**
 * src/remarkable/rm-schema-validator.js — reMarkable API response schema validation.
 *
 * Validates responses from the reMarkable Cloud API against expected schemas.
 */

/**
 * Create an RM schema validator.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Schema validator instance.
 */
function createRmSchemaValidator(logger) {
  /**
   * Validate a root entry response.
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateRootEntry(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Root entry must be an object"] };
    }

    if (!data.id || typeof data.id !== "string") {
      errors.push("Root entry must have a string 'id' field");
    }

    if (!data.name || typeof data.name !== "string") {
      errors.push("Root entry must have a string 'name' field");
    }

    if (data.children !== undefined && !Array.isArray(data.children)) {
      errors.push("Root entry 'children' must be an array if present");
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate a document entry response.
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateDocumentEntry(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Document entry must be an object"] };
    }

    if (!data.id || typeof data.id !== "string") {
      errors.push("Document entry must have a string 'id' field");
    }

    if (!data.name && !data.visibleName) {
      errors.push("Document entry must have 'name' or 'visibleName' field");
    }

    const type = data.Type || data.type;
    if (type && type !== "documenttype") {
      errors.push(`Document entry type must be 'documenttype', got '${type}'`);
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate a folder entry response.
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateFolderEntry(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Folder entry must be an object"] };
    }

    if (!data.id || typeof data.id !== "string") {
      errors.push("Folder entry must have a string 'id' field");
    }

    if (!data.name) {
      errors.push("Folder entry must have a 'name' field");
    }

    const type = data.Type || data.type;
    if (type && type !== "CollectionType") {
      errors.push(`Folder entry type must be 'CollectionType', got '${type}'`);
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate a document metadata response.
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateDocumentMetadata(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Document metadata must be an object"] };
    }

    if (!data.id) {
      errors.push("Document metadata must have an 'id' field");
    }

    // Version should be a number if present
    if (data.Version !== undefined && typeof data.Version !== "number") {
      errors.push("Document metadata 'Version' must be a number if present");
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate an upload response.
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateUploadResponse(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Upload response must be an object"] };
    }

    if (!data.id) {
      errors.push("Upload response must have an 'id' field");
    }

    if (!data.version && data.Version === undefined) {
      errors.push("Upload response must have a 'version' or 'Version' field");
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate a registration response.
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateRegistrationResponse(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Registration response must be an object"] };
    }

    if (!data.token || typeof data.token !== "string") {
      errors.push("Registration response must have a string 'token' field");
    }

    if (!data.apiKey || typeof data.apiKey !== "string") {
      errors.push("Registration response must have a string 'apiKey' field");
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate an annotation entry from a package.
   * @param {Object} data - Entry data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateAnnotationEntry(data) {
    const errors = [];

    if (!data || typeof data !== "object") {
      return { valid: false, errors: ["Annotation entry must be an object"] };
    }

    if (!data.id) {
      errors.push("Annotation entry must have an 'id' field");
    }

    if (!data.hash) {
      errors.push("Annotation entry must have a 'hash' field");
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate a full document package structure.
   * @param {Object} metadata - Parsed metadata.
   * @param {Object[]} entries - Item entries array.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateDocumentPackage(metadata, entries) {
    const errors = [];

    // Validate metadata
    if (metadata) {
      const metaValidation = validateDocumentMetadata(metadata);
      errors.push(...metaValidation.errors);
    }

    // Validate entries if present
    if (entries && Array.isArray(entries)) {
      for (let i = 0; i < entries.length; i++) {
        const entryValidation = validateAnnotationEntry(entries[i]);
        if (!entryValidation.valid) {
          errors.push(`Entry ${i}: ${entryValidation.errors.join(", ")}`);
        }
      }
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Run all applicable validations on a response.
   * @param {string} endpoint - API endpoint name (e.g., "root", "document", "upload").
   * @param {Object} data - Response data.
   * @returns {{ valid: boolean, errors: string[] }}
   */
  function validateEndpoint(endpoint, data) {
    const validators = {
      root: validateRootEntry,
      document: validateDocumentEntry,
      folder: validateFolderEntry,
      metadata: validateDocumentMetadata,
      upload: validateUploadResponse,
      register: validateRegistrationResponse,
    };

    const validator = validators[endpoint];
    if (!validator) {
      return { valid: true, errors: [`No validator for endpoint: ${endpoint}`] };
    }

    return validator(data);
  }

  return {
    validateRootEntry,
    validateDocumentEntry,
    validateFolderEntry,
    validateDocumentMetadata,
    validateUploadResponse,
    validateRegistrationResponse,
    validateAnnotationEntry,
    validateDocumentPackage,
    validateEndpoint,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createRmSchemaValidator;
}