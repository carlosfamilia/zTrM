/**
 * src/zotero/credential-store.js — Secure credential storage for zTrM.
 *
 * Stores device credentials and user tokens using Zotero's login manager
 * (Firefox password manager backend), which encrypts secrets with the
 * platform-specific keychain.
 */

/**
 * Create a credential store instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Credential store instance.
 */
function createCredentialStore(logger) {
  let _initialized = false;
  let _loading = false;
  let _credentials = null;

  // Login manager host for zTrM credentials
  const _LOGIN_HOST = "https://ztrm.invalid";
  const _LOGIN_REALM = "zTrM reMarkable credentials";
  const _LEGACY_LOGIN_HOST = "ztrm://credentials";

  function _isPluginLogin(login) {
    if (!login || typeof login.username !== "string") return false;
    return (
      (login.hostname === _LOGIN_HOST && login.httpRealm === _LOGIN_REALM) ||
      login.hostname === _LEGACY_LOGIN_HOST
    ) && login.username.startsWith("cred_");
  }

  /**
   * Initialize the credential store.
   * 
   * In Zotero 9, the login manager may not be ready during bootstrap startup.
   * This method sets a flag and defers actual loading until Zotero is ready.
   * Credentials are loaded lazily on first access if not already loaded.
   */
  async function init() {
    if (_initialized) return;
    
    // If already loading, just wait (init may be called multiple times concurrently)
    if (_loading) {
      return _waitForLoading();
    }

    // Start deferred loading — actual credential retrieval happens lazily
    _initialized = true;
    logger.debug("Credential store initialized (deferred loading)");
  }

  /**
   * Wait for any pending load operation to complete.
   * @returns {Promise<void>}
   */
  function _waitForLoading() {
    return new Promise((resolve) => {
      const check = () => {
        if (!_loading) resolve();
        else setTimeout(check, 50);
      };
      check();
    });
  }

  /**
   * Load credentials from the login manager (deferred/lazy).
   * @returns {Promise<void>}
   */
  async function _ensureLoaded() {
    // Already loaded
    if (_initialized && !_loading && _credentials) return;

    // If already loading, wait
    if (_loading) {
      await _waitForLoading();
      return;
    }

    // If initialized but never loaded, do lazy load now
    if (_initialized && !_credentials) {
      await _doLoad();
    }
  }

  /**
   * Actually load credentials from the login manager.
   * @returns {Promise<void>}
   */
  async function _doLoad() {
    _loading = true;

    try {
      const loginManager = Components.classes["@mozilla.org/login-manager;1"]
        .getService(Components.interfaces.nsILoginManager);

      // Find all logins for our host
      const logins = await _getAllLogins(loginManager);

      _credentials = {};
      for (const login of logins) {
        // Store username as key, password as value
        // Format keys as "cred_<username>" to avoid collisions
        if (login.username.startsWith("cred_")) {
          _credentials[login.username.substring(5)] = login.password;
        } else {
          _credentials[login.username] = login.password;
        }
      }

      logger.debug(`Credential store loaded ${Object.keys(_credentials).length} credentials from login manager`);
    } catch (e) {
      logger.error(`Failed to load credentials from login manager: ${e.message}`);
      _credentials = null;
      throw e;
    } finally {
      _loading = false;
    }
  }

  async function _getAllLogins(loginManager) {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Credential store login-manager request timed out after 10s"));
      }, 10000);
      Promise.resolve(loginManager.getAllLogins()).then(logins => {
        clearTimeout(timer);
        resolve(Array.isArray(logins)
          ? logins.filter(_isPluginLogin)
          : []);
      }, error => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  /**
   * Check if the store is initialized.
   * @returns {boolean}
   */
  function isInitialized() {
    return _initialized;
  }

  /**
   * Check if device is registered.
   * @returns {Promise<boolean>}
   */
  async function hasDeviceCredentials() {
    await _ensureLoaded();
    return Boolean(_credentials?.deviceId && _credentials?.deviceToken);
  }

  /**
   * Check if user is authenticated.
   * @returns {Promise<boolean>}
   */
  async function hasUserToken() {
    await _ensureLoaded();
    return Boolean(await get("userToken"));
  }

  /**
    * Check if fully authenticated.
    * @returns {Promise<boolean>}
    */
  async function isAuthenticated() {
    await _ensureLoaded();
    const [hasDevice, hasUser] = await Promise.all([
      hasDeviceCredentials(),
      hasUserToken(),
    ]);
    return hasDevice && hasUser;
  }

  /**
   * Get a credential value.
   * @param {string} key - Credential key.
   * @returns {Promise<string|null>} Credential value or null.
   */
  async function get(key) {
    await _ensureLoaded();
    return _credentials?.[key] || null;
  }

  /**
   * Set a credential value.
   * @param {string} key - Credential key.
   * @param {string} value - Credential value.
   */
  async function set(key, value) {
    if (!_initialized) await init();
    await _ensureLoaded();

    try {
      const loginManager = Components.classes["@mozilla.org/login-manager;1"]
        .getService(Components.interfaces.nsILoginManager);

      const origin = _LOGIN_HOST;
      const username = "cred_" + key;
      const password = value || "";

      // Check if login already exists
      const existingLogins = await _getAllLogins(loginManager);
      let foundLogin = null;
      for (const login of existingLogins) {
        if (login.username === username && _isPluginLogin(login)) {
          foundLogin = login;
          break;
        }
      }

      if (foundLogin) {
        // Update existing login
        if (value) {
          await _modifyLogin(loginManager, foundLogin, username, password);
        } else {
          await _removeLogin(loginManager, foundLogin);
        }
      } else if (value) {
        // Create new login
        await _addLogin(loginManager, origin, username, password);
      }

      // Update in-memory cache
      if (value) {
        _credentials[key] = value;
      } else {
        delete _credentials[key];
      }

      logger.debug(`Credential stored: ${key}`);
    } catch (e) {
      logger.error(`Failed to store credential ${key}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Remove a credential.
   * @param {string} key - Credential key to remove.
   */
  async function remove(key) {
    await _ensureLoaded();

    try {
      const loginManager = Components.classes["@mozilla.org/login-manager;1"]
        .getService(Components.interfaces.nsILoginManager);

      const origin = _LOGIN_HOST;
      const username = "cred_" + key;

      // Find and remove the login
      const logins = await _getAllLogins(loginManager);
      for (const login of logins) {
        if (login.username === username && _isPluginLogin(login)) {
          await _removeLogin(loginManager, login);
          break;
        }
      }

      // Remove from memory
      if (_credentials[key]) {
        delete _credentials[key];
      }

      logger.debug(`Credential removed: ${key}`);
    } catch (e) {
      logger.error(`Failed to remove credential ${key}: ${e.message}`);
      throw e;
    }
  }

  /**
   * Clear all credentials.
   */
  async function clearAll() {
    await _ensureLoaded();

    try {
      const loginManager = Components.classes["@mozilla.org/login-manager;1"]
        .getService(Components.interfaces.nsILoginManager);

      const logins = await _getAllLogins(loginManager);
      for (const login of logins) {
        if (_isPluginLogin(login)) {
          await _removeLogin(loginManager, login);
        }
      }

      // Clear memory
      _credentials = {};
      logger.info("All credentials cleared from login manager");
    } catch (e) {
      logger.error(`Failed to clear credentials: ${e.message}`);
      throw e;
    }
  }

  /**
   * Add a new login to the login manager.
   * @param {Object} loginManager - nsILoginManager service.
   * @param {string} origin - Login origin.
   * @param {string} username - Login username.
   * @param {string} password - Login password.
   */
  function _addLogin(loginManager, origin, username, password) {
    const login = Components.classes["@mozilla.org/login-manager/loginInfo;1"]
      .createInstance(Components.interfaces.nsILoginInfo);
    login.init(origin, null, _LOGIN_REALM, username, password, "", "");
    return typeof loginManager.addLoginAsync === "function"
      ? loginManager.addLoginAsync(login)
      : Promise.resolve(loginManager.addLogin(login));
  }

  /**
   * Modify an existing login.
   * @param {Object} loginManager - nsILoginManager service.
   * @param {Object} oldLogin - The existing login to modify.
   * @param {string} newUsername - New username.
   * @param {string} newPassword - New password.
   */
  function _modifyLogin(loginManager, oldLogin, newUsername, newPassword) {
    const updated = oldLogin.clone();
    updated.hostname = _LOGIN_HOST;
    updated.formSubmitURL = null;
    updated.httpRealm = _LOGIN_REALM;
    updated.username = newUsername;
    updated.password = newPassword;
    return typeof loginManager.modifyLoginAsync === "function"
      ? loginManager.modifyLoginAsync(oldLogin, updated)
      : Promise.resolve(loginManager.modifyLogin(oldLogin, updated));
  }

  /**
   * Remove a login from the login manager.
   * @param {Object} loginManager - nsILoginManager service.
   * @param {Object} login - The login to remove.
   */
  function _removeLogin(loginManager, login) {
    return typeof loginManager.removeLoginAsync === "function"
      ? loginManager.removeLoginAsync(login)
      : Promise.resolve(loginManager.removeLogin(login));
  }

  /**
   * Get credential summary (non-sensitive).
   * @returns {Promise<Object>} Summary object.
   */
  async function getSummary() {
    await _ensureLoaded();
    return {
      hasDeviceCredentials: await hasDeviceCredentials(),
      hasUserToken: await hasUserToken(),
      isAuthenticated: await isAuthenticated(),
      credentialCount: _credentials ? Object.keys(_credentials).length : 0,
    };
  }

  return {
    init,
    isInitialized,
    hasDeviceCredentials,
    hasUserToken,
    isAuthenticated,
    get,
    set,
    remove,
    clearAll,
    getSummary,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createCredentialStore;
}
