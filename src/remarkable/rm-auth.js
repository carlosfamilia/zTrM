/**
 * src/remarkable/rm-auth.js — reMarkable Cloud authentication manager.
 *
 * Handles device registration, token exchange, and token refresh flow.
 * Based on the working implementation in old/src/rm-client.js.
 *
 * Authentication flow:
 * 1. User provides 8-character OTP code from my.remarkable.com/device/desktop/connect
 * 2. POST /token/json/2/device/new with OTP → device token
 * 3. POST /token/json/2/user/new with device token Bearer → user token (23h expiry)
 * 4. User token auto-refreshed on 401
 */

// RM_API_BASE and RM_REGISTRATION_URL are defined in src/core/constants.js

/**
 * Create an authentication manager.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Auth manager instance.
 */
function createRmAuth(logger) {
  let _logger = logger;
  let _credentialStore = null;
  let _request = null;

  // Use constants from src/core/constants.js (loaded before rm-auth)
  const DEVICE_TOKEN_URLS = RM_DEVICE_TOKEN_URLS || [
    "https://webapp-prod.cloud.remarkable.engineering/token/json/2/device/new",
    "https://webapp-production-dot-remarkable-production.appspot.com/token/json/2/device/new",
    "https://my.remarkable.com/token/json/2/device/new",
  ];
  const USER_TOKEN_URLS = RM_USER_TOKEN_URLS || [
    "https://webapp-prod.cloud.remarkable.engineering/token/json/2/user/new",
    "https://webapp-production-dot-remarkable-production.appspot.com/token/json/2/user/new",
  ];

  /**
   * Initialize the auth manager with config.
   * @param {Object} config - Configuration object.
   * @param {Object} [config.logger] - Logger instance (overrides default).
   * @param {Object} [config.credentialStore] - Credential store instance.
   */
  function init(config) {
    if (config?.logger) {
      _logger = config.logger;
    }
    if (config?.credentialStore) {
      _credentialStore = config.credentialStore;
    }
    if (config?.request) {
      _request = config.request;
    }
  }

  /**
   * Check if device token is configured.
   * @returns {Promise<boolean>}
   */
  async function isAuthenticated() {
    return _credentialStore ? _credentialStore.isAuthenticated() : false;
  }

  /**
   * Check if registration is required (no valid credentials).
   * @returns {Promise<boolean>} True if user needs to register.
   */
  async function requiresRegistration() {
    if (!_credentialStore) return true;
    return !(await _credentialStore.hasDeviceCredentials());
  }

  /**
   * Get the registration URL for a new device.
   * @returns {string} Registration URL with pairing code.
   */
  function getRegistrationUrl() {
    // Use RM_DEVICE_CONNECT_URL if available (new constants), fallback to RM_REGISTRATION_URL
    return typeof RM_DEVICE_CONNECT_URL !== 'undefined' ? RM_DEVICE_CONNECT_URL : RM_REGISTRATION_URL;
  }

  /**
   * Register a new device with an OTP code.
   * Based on old/src/rm-client.js registerDevice() implementation.
   * @param {string} otpCode - 8-character one-time pairing code.
   * @returns {Promise<Object>} Device token and API key.
   */
  async function registerDevice(otpCode) {
    if (!otpCode || otpCode.length !== 8) {
      throw new Error("Invalid OTP code: must be exactly 8 characters");
    }

    // Generate a device ID (UUID with dashes, required by reMarkable)
    const deviceId = _generateUUID();

    // Try multiple endpoints for resilience (matching old implementation)
    const deviceTokenUrls = DEVICE_TOKEN_URLS;

    const payload = {
      code: otpCode,
      deviceDesc: "desktop-linux",
      deviceID: deviceId,
    };
    const body = JSON.stringify(payload);

    let token = null;
    let lastError = null;

    _logger.info(`Registration attempt (ID: ${deviceId.substring(0, 8)}...)`);

    for (const url of deviceTokenUrls) {
      try {
        _logger.debug(`Trying registration endpoint: ${url}`);
        const resp = await _requestAuth("POST", url, {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=UTF-8" },
          body: body,
        });

        if (resp.ok) {
          token = await resp.text();
          _logger.info("Registration successful!");
          break;
        } else {
          const errText = await resp.text();
          _logger.warn(`Registration attempt at ${url} failed (${resp.status}): ${errText}`);
          lastError = new AuthError(
            `Device registration failed (${resp.status}) at ${url}: ${errText}`,
            { url, status: resp.status }
          );
        }
      } catch (e) {
        _logger.error(`Network error at ${url}: ${e.message}`);
        lastError = e;
      }
    }

    if (!token) {
      _logger.error(`Device registration failed: no valid response from any endpoint. Last error: ${lastError?.message || "unknown"}`);
      throw lastError || new AuthError("Device registration failed: no valid response from any endpoint");
    }

    const deviceToken = token.trim();

    // Validate that we got a non-empty device token
    if (!deviceToken) {
      _logger.error(`Device registration returned empty token. Raw response: "${token}"`);
      throw new AuthError("Device registration returned an empty token from reMarkable Cloud");
    }

    _logger.debug(`Device token obtained (length: ${deviceToken.length})`);

    // Store device token via credential store
    if (_credentialStore) {
      await _credentialStore.set("deviceToken", deviceToken);
      await _credentialStore.set("deviceId", deviceId);
    }

    _logger.info("Device registered and token saved.");

    // Exchange device credentials for user token
    const userToken = await _exchangeForUserToken(deviceToken);

    // Store user token via credential store
    if (_credentialStore) {
      await _credentialStore.set("userToken", userToken);
    }

    _logger.info("Device registered and user token obtained");

    return {
      deviceToken,
      deviceId,
      userToken,
    };
  }

  /**
   * Exchange device token for a user token.
   * Based on old/src/rm-client.js _refreshUserToken() implementation.
   * @param {string} deviceToken - Device token string.
   * @returns {Promise<string>} User token.
   */
  async function _exchangeForUserToken(deviceToken) {
    const userTokenUrls = USER_TOKEN_URLS;

    let token = null;
    let lastError = null;

    for (const url of userTokenUrls) {
      try {
        const resp = await _requestAuth("POST", url, {
          headers: { Authorization: `Bearer ${deviceToken}` },
        });

        if (resp.ok) {
          token = await resp.text();
          break;
        } else if (resp.status === 401) {
          const errText = await resp.text();
          throw new AuthError(
            "Device token expired or invalid. Please reconnect in Preferences → zTrM.\n" + errText,
            { status: 401 }
          );
        } else {
          const errText = await resp.text();
          lastError = new AuthError(
            `User token refresh failed (${resp.status}): ${errText}`,
            { url, status: resp.status }
          );
        }
      } catch (e) {
        if (e.name === "AuthError") throw e;
        lastError = e;
      }
    }

    if (!token) {
      _logger.error(`User token exchange failed: no valid response from any endpoint. Last error: ${lastError?.message || "unknown"}`);
      throw lastError || new ApiChangedError(
        "reMarkable Cloud API appears to have changed or is unavailable. Please reconnect or update the plugin.",
        { phase: "user-token" }
      );
    }

    const trimmed = token.trim();
    if (!trimmed) {
      _logger.error(`User token exchange returned empty token. Raw response: "${token}"`);
      throw new AuthError("User token exchange returned an empty token from reMarkable Cloud");
    }

    _logger.debug(`User token obtained (length: ${trimmed.length})`);
    return trimmed;
  }

  /**
   * Refresh the user token if expired.
   * @returns {Promise<string>} Valid user token.
   */
  async function _refreshUserToken() {
    if (!_credentialStore) throw new AuthError("Credential store is not initialized.");
    const deviceToken = await _credentialStore.get("deviceToken");

    if (!deviceToken) {
      throw new AuthError("No device token available. Please register a device first.");
    }

    const userToken = await _exchangeForUserToken(deviceToken);

    // Store the new user token
    if (_credentialStore) {
      await _credentialStore.set("userToken", userToken);
    }

    _logger.debug("User token refreshed");
    return userToken;
  }

  /**
   * Ensure we have a valid user token. Refreshes if needed.
   * @returns {Promise<string>} Valid user token.
   */
  async function ensureAuth() {
    if (!_credentialStore) throw new AuthError("Credential store is not initialized.");
    const userToken = await _credentialStore.get("userToken");

    if (userToken) {
      // Try to use existing token — it will be validated on first API call
      return userToken;
    }

    const deviceToken = await _credentialStore.get("deviceToken");
    if (deviceToken) {
      return await _refreshUserToken();
    }

    throw new AuthError("No device credentials available. Please register a device first.");
  }

  /**
   * Validate current credentials by making a test request.
   * @returns {Promise<boolean>} True if credentials are valid.
   */
  async function validateCredential() {
    try {
      await ensureAuth();
      // Make a simple request to verify the token works
      const syncBaseUrl = typeof RM_SYNC_BASE_URL !== 'undefined' ? RM_SYNC_BASE_URL : "https://internal.cloud.remarkable.com";
      const url = syncBaseUrl + RM_SYNC_V4_ROOT;
      const resp = await _requestAuth("GET", url, {
        headers: { Authorization: `Bearer ${await ensureAuth()}` },
      });
      return resp.ok || resp.status === 200;
    } catch (e) {
      _logger.debug(`Credential validation failed: ${e.message}`);
      return false;
    }
  }

  /**
   * Set device token manually (e.g., from reMarkable website).
   * @param {string} token - Device token string.
   */
  async function setDeviceToken(token) {
    if (!_credentialStore) throw new AuthError("Credential store is not initialized.");
    await _credentialStore.set("deviceToken", token.trim());
    _logger.info("Manual device token set");

    // Clear user token and refresh
    await _credentialStore.set("userToken", null);
    await _refreshUserToken();
  }

  /**
   * Logout / disconnect — clear all credentials.
   */
  async function logout() {
    if (!_credentialStore) {
      throw new AuthError("Credential store is not initialized.");
    }

    await _credentialStore.clearAll();
    _logger.info("reMarkable credentials cleared");
  }

  /**
   * Alias for logout (backward compatibility).
   */
  async function disconnect() {
    await logout();
  }

  /**
   * Get credential summary (non-sensitive).
   * @returns {Promise<Object>} Summary object.
   */
  async function getSummary() {
    if (_credentialStore) return _credentialStore.getSummary();
    return { hasDeviceCredentials: false, hasUserToken: false, isAuthenticated: false };
  }

  // ===== Internal Helpers =====

  /**
   * Generate a UUID v4 (matching old implementation's _generateUUID).
   * @returns {string} UUID string.
   */
  function _generateUUID() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === "x" ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  async function _requestAuth(method, url, options = {}) {
    if (!_request) {
      throw new AuthError("Authentication HTTP boundary is not initialized.");
    }
    return _request(method, url, options);
  }

  return {
    init,
    isAuthenticated,
    requiresRegistration,
    getRegistrationUrl,
    registerDevice,
    setDeviceToken,
    ensureAuth,
    refreshUserToken: _refreshUserToken,
    validateCredential,
    logout,
    disconnect,
    getSummary,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createRmAuth;
}

if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createRmAuth = createRmAuth;
}
