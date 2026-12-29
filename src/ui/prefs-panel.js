/**
 * src/ui/prefs-panel.js — Preferences pane controller for zTrM.
 *
 * Loaded into the preference-pane sandbox through the supported `scripts`
 * registration option. The pane fragment invokes load/unload from its root
 * lifecycle attributes.
 */

/**
 * zTrM preferences controller.
 * Initialized once during plugin startup, then load/unload are called by Zotero.
 */
const zTrMPreferences = {
  /** @type {boolean} */
  _initialized: false,

  /** @type {Object|null} - Auth manager instance */
  _auth: null,

  /** @type {Object|null} - Application-level sync service */
  _syncService: null,

  /** @type {Object|null} - Plugin controller instance */
  _pluginController: null,

  /**
   * Called by Zotero when the preferences pane is shown.
   * @param {Document} doc - The XUL document for the preferences window.
   * @param {string} paneId - The pane ID ("ztrm").
   */
  load(doc, paneId) {
    if (paneId !== "ztrm") return;

    // Initialize services on first load
    if (!this._initialized) {
      this._initServices();
      this._initialized = true;
    }

    // Bind UI elements and load current preferences
    this._bindUI(doc);
    this._loadPrefs(doc);

    // Update auth status display (async — call and return immediately)
    this._refreshAuthStatus(doc);
  },

  /**
   * Called by Zotero when the preferences pane is hidden.
   * @param {Document} doc - The XUL document for the preferences window.
   * @param {string} paneId - The pane ID ("ztrm").
   */
  unload(doc, paneId) {
    if (paneId !== "ztrm") return;
    // No cleanup needed — UI state is preserved in Zotero.Prefs
  },

  /**
   * Initialize service references.
   */
  _initServices() {
    // Access services through the global Zotero.zTrM object set up in zTrM.js
    this._ztrmGlobal = Zotero.zTrM || {};

    // Get auth manager
    this._auth = this._ztrmGlobal.auth || null;

    this._syncService = this._ztrmGlobal.syncService || null;

    // Get plugin controller
    this._pluginController = this._ztrmGlobal.pluginController || null;
  },

  /**
   * Check if the user is authenticated with reMarkable.
   * @returns {Promise<boolean>}
   */
  async _isAuthenticated() {
    try {
      if (this._auth && typeof this._auth.isAuthenticated === "function") {
        return await this._auth.isAuthenticated();
      }
    } catch (e) {
      // Silently fail — auth status will show "Not authenticated"
    }
    return false;
  },

  /**
   * Refresh the auth status display.
   * @param {Document} doc - The XUL document.
   */
  async _refreshAuthStatus(doc) {
    try {
      const authenticated = await this._isAuthenticated();
      this._updateAuthStatus(doc, authenticated);
    } catch (e) {
      this._updateAuthStatus(doc, false);
    }
  },

  /**
   * Bind event handlers to UI elements.
   * @param {Document} doc - The XUL document.
   */
  _bindUI(doc) {
    const otpInput = doc.getElementById("ztrm-otp-input");
    if (otpInput) {
      otpInput.removeEventListener("input", this._onOtpInput);
      this._onOtpInput = () => {
        const normalized = String(otpInput.value || "")
          .replace(/[^a-zA-Z0-9]/g, "")
          .slice(0, 8);
        if (otpInput.value !== normalized) otpInput.value = normalized;
      };
      otpInput.addEventListener("input", this._onOtpInput);

      otpInput.removeEventListener("keydown", this._onOtpKeyDown);
      this._onOtpKeyDown = async event => {
        if (event.key !== "Enter") return;
        event.preventDefault?.();
        await this._handleRegister(doc);
      };
      otpInput.addEventListener("keydown", this._onOtpKeyDown);
    }

    const codePageBtn = doc.getElementById("ztrm-open-code-page");
    if (codePageBtn) {
      codePageBtn.removeEventListener("command", this._onOpenCodePage);
      this._onOpenCodePage = () => {
        const url = this._auth?.getRegistrationUrl?.() ||
          "https://my.remarkable.com/device/desktop/connect";
        if (typeof Zotero.launchURL === "function") {
          Zotero.launchURL(url);
        } else {
          doc.defaultView?.open?.(url, "_blank", "noopener");
        }
      };
      codePageBtn.addEventListener("command", this._onOpenCodePage);
    }

    // Register button
    const registerBtn = doc.getElementById("ztrm-register-btn");
    if (registerBtn) {
      // Remove existing listener to prevent duplicates on repeated load() calls
      registerBtn.removeEventListener("command", this._onRegister);
      this._onRegister = async () => {
        await this._handleRegister(doc);
      };
      registerBtn.addEventListener("command", this._onRegister);
    }

    // Unregister button
    const unregisterBtn = doc.getElementById("ztrm-unregister-btn");
    if (unregisterBtn) {
      unregisterBtn.removeEventListener("command", this._onUnregister);
      this._onUnregister = async () => {
        await this._handleUnregister(doc);
      };
      unregisterBtn.addEventListener("command", this._onUnregister);
    }

    // Sync button
    const syncBtn = doc.getElementById("ztrm-sync-btn");
    if (syncBtn) {
      syncBtn.removeEventListener("command", this._onSync);
      this._onSync = async () => {
        await this._handleSync(doc);
      };
      syncBtn.addEventListener("command", this._onSync);
    }

    // Root folder textbox — save on change
    const rootFolder = doc.getElementById("ztrm-root-folder");
    if (rootFolder) {
      rootFolder.removeEventListener("change", this._onRootFolderChange);
      this._onRootFolderChange = () => {
        const value = this._normalizeRootFolder(rootFolder.value);
        rootFolder.value = value;
        Zotero.Prefs.set("extensions.ztrm.rmRootFolder", value, true);
      };
      rootFolder.addEventListener("change", this._onRootFolderChange);
    }

    // Conflict policy menulist — save on change
    const conflictPolicy = doc.getElementById("ztrm-conflict-policy");
    if (conflictPolicy) {
      conflictPolicy.removeEventListener("command", this._onConflictPolicyChange);
      this._onConflictPolicyChange = () => {
        const value = conflictPolicy.value ||
          conflictPolicy.getAttribute("value") ||
          "merge_annotations";
        Zotero.Prefs.set(
          "extensions.ztrm.defaultResolutionPolicy",
          value,
          true
        );
      };
      conflictPolicy.addEventListener("command", this._onConflictPolicyChange);
    }

    // Debug logging checkbox — toggle on change
    const debugCheckbox = doc.getElementById("ztrm-debug-logging-checkbox");
    if (debugCheckbox) {
      debugCheckbox.removeEventListener("command", this._onDebugLoggingChange);
      this._onDebugLoggingChange = () => {
        const checked = debugCheckbox.checked;
        Zotero.Prefs.set("extensions.ztrm.debugLogging", checked, true);
      };
      debugCheckbox.addEventListener("command", this._onDebugLoggingChange);
    }

    // reMarkable link — intercept click and open in browser
    const remarkableLink = doc.getElementById("ztrm-remarkable-link");
    if (remarkableLink) {
      remarkableLink.removeEventListener("click", this._onRemarkableLinkClick);
      this._onRemarkableLinkClick = event => {
        event.preventDefault();
        Zotero.launchURL("https://my.remarkable.com/device/apps/connect");
      };
      remarkableLink.addEventListener("click", this._onRemarkableLinkClick);
    }
  },

  /**
   * Load current preferences into UI elements.
   * @param {Document} doc - The XUL document.
   */
  _loadPrefs(doc) {
    const rootFolder = doc.getElementById("ztrm-root-folder");
    if (rootFolder) {
      const current = Zotero.Prefs.get("extensions.ztrm.rmRootFolder", true);
      rootFolder.value = current || "/Zotero";
    }

    const conflictPolicy = doc.getElementById("ztrm-conflict-policy");
    if (conflictPolicy) {
      const current = Zotero.Prefs.get("extensions.ztrm.defaultResolutionPolicy", true) ||
        "merge_annotations";
      conflictPolicy.value = current;
      conflictPolicy.setAttribute("value", current);
    }

    // Debug logging checkbox — restore saved state
    const debugCheckbox = doc.getElementById("ztrm-debug-logging-checkbox");
    if (debugCheckbox) {
      const checked = Zotero.Prefs.get("extensions.ztrm.debugLogging", true);
      debugCheckbox.checked = !!checked;
    }

    // reMarkable link — restore href (no state to load)
    const remarkableLink = doc.getElementById("ztrm-remarkable-link");
    if (remarkableLink) {
      remarkableLink.setAttribute("href", "https://my.remarkable.com/device/apps/connect");
    }
  },

  _normalizeRootFolder(value) {
    let normalized = String(value || "").trim() || "/Zotero";
    if (!normalized.startsWith("/")) normalized = `/${normalized}`;
    normalized = normalized.replace(/\/+/g, "/");
    if (normalized.length > 1 && normalized.endsWith("/")) {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  },

  /**
   * Update the authentication status display.
   * @param {Document} doc - The XUL document.
   * @param {boolean} authenticated - Whether the user is authenticated.
   */
  _updateAuthStatus(doc, authenticated) {
    const statusEl = doc.getElementById("ztrm-auth-status");
    if (statusEl) {
      statusEl.setAttribute(
        "value",
        authenticated ? "\u00A0Connected" : "\u00A0Disconnected"
      );
    }

    const indicator = doc.getElementById("ztrm-auth-indicator");
    if (indicator) {
      const color = authenticated ? "#2e8b57" : "#b42318";
      indicator.setAttribute("style", `color: ${color} !important; font-size: 16px;`);
    }

    // Update the connected/disconnected view visibility
    const connectedView = doc.getElementById("ztrm-prefs-connected-view");
    if (connectedView) {
      connectedView.hidden = !authenticated;
    }

    const disconnectedView = doc.getElementById("ztrm-prefs-disconnected-view");
    if (disconnectedView) {
      disconnectedView.hidden = authenticated;
    }

    // Focus OTP input when not authenticated
    if (!authenticated) {
      const otpInput = doc.getElementById("ztrm-otp-input");
      otpInput?.focus?.();
    }
  },

  /**
   * Show a status message in the auth or sync message area.
   * @param {Document} doc - The XUL document.
   * @param {string} message - The message to display.
   * @param {"auth"|"sync"} type - Whether this is an auth or sync message.
   */
  _showMessage(doc, message, type = "auth", state = "info") {
    const id = type === "auth" ? "ztrm-auth-message" : "ztrm-sync-status";
    const msgEl = doc.getElementById(id);
    if (!msgEl) return;

    msgEl.removeAttribute("value");
    msgEl.textContent = message;
    msgEl.hidden = !message;
    msgEl.setAttribute("data-state", state);
  },

  /**
   * Clear the status message.
   * @param {Document} doc - The XUL document.
   */
  _clearMessage(doc) {
    const msgEl = doc.getElementById("ztrm-auth-message");
    if (msgEl) {
      msgEl.removeAttribute("value");
      msgEl.textContent = "";
      msgEl.hidden = true;
      msgEl.removeAttribute("data-state");
    }
  },

  // --- Event handlers ---

  /**
   * Handle register button click.
   */
  async _handleRegister(doc) {
    const otpInput = doc.getElementById("ztrm-otp-input");
    const otpCode = otpInput?.value?.trim();

    if (!otpCode || otpCode.length !== 8) {
      this._showMessage(
        doc,
        "Enter the complete 8-character one-time access code.",
        "auth",
        "error"
      );
      otpInput?.focus?.();
      return;
    }

    try {
      const registerBtn = doc.getElementById("ztrm-register-btn");
      if (registerBtn) {
        registerBtn.disabled = true;
        registerBtn.label = "Connecting…";
        registerBtn.setAttribute("label", "Connecting…");
      }

      this._showMessage(doc, "Registering device with reMarkable Cloud...", "auth");

      // Use the auth manager
      if (this._auth && typeof this._auth.registerDevice === "function") {
        await this._auth.registerDevice(otpCode);

        // Clear OTP input on success
        if (otpInput) {
          otpInput.value = "";
        }

        // Update auth status (indicator already shows "Connected")
        await this._refreshAuthStatus(doc);
        this._showMessage(doc, "Connected to reMarkable Cloud.", "auth", "success");
      } else {
        throw new Error("Auth manager not available");
      }
    } catch (e) {
      this._showMessage(
        doc,
        `Connection failed: ${e.message}`,
        "auth",
        "error"
      );
      otpInput?.focus?.();
    } finally {
      const registerBtn = doc.getElementById("ztrm-register-btn");
      if (registerBtn) {
        registerBtn.disabled = false;
        registerBtn.label = "Connect";
        registerBtn.setAttribute("label", "Connect");
      }
    }
  },

  /**
   * Handle unregister button click.
   */
  async _handleUnregister(doc) {
    // Services is a global in Zotero's privileged preferences window.
    const confirmed = Services.prompt.confirm(
      doc.defaultView,
      "Disconnect from reMarkable",
      "Are you sure you want to disconnect this device? " +
        "All stored reMarkable credentials will be removed."
    );

    if (!confirmed) return;

    try {
      this._showMessage(doc, "Removing credentials…", "auth");

      if (!this._auth?.logout) {
        throw new Error("Authentication service is unavailable");
      }

      await this._auth.logout();
      await this._refreshAuthStatus(doc);

      this._showMessage(
        doc,
        "Disconnected successfully.",
        "auth",
        "success"
      );
    } catch (error) {
      this._showMessage(
        doc,
        `Disconnect failed: ${error.message}`,
        "auth",
        "error"
      );
    }
  },

  /**
   * Handle sync button click.
   */
  async _handleSync(doc) {
    try {
      const syncBtn = doc.getElementById("ztrm-sync-btn");
      if (syncBtn) {
        syncBtn.disabled = true;
        syncBtn.label = "Syncing…";
        syncBtn.setAttribute("label", "Syncing…");
      }

      const statusEl = doc.getElementById("ztrm-sync-status");
      if (statusEl) {
        this._showMessage(doc, "Synchronizing…", "sync");
      }

      if (this._syncService && typeof this._syncService.sync === "function") {
        const results = await this._syncService.sync();
        if (statusEl) {
          if (results.syncNotice) {
            this._showMessage(doc, results.syncNotice, "sync", "error");
            return;
          }
          const failed = results.failed?.length || 0;
          const conflicts = results.conflicts?.length || 0;
          const skipped = results.skipped?.length || 0;
          const summary = `${results.success?.length || 0} succeeded, ${failed} failed, ${conflicts} conflicts, ${skipped} skipped`;
          this._showMessage(doc, results.syncMessage || `Sync complete: ${summary}`, "sync", failed || conflicts ? "error" : "success");
        }
      } else {
        throw new Error("Sync service not available");
      }
    } catch (e) {
      const statusEl = doc.getElementById("ztrm-sync-status");
      if (statusEl) {
        this._showMessage(doc, `Sync failed: ${e.message}`, "sync", "error");
      }
    } finally {
      const syncBtn = doc.getElementById("ztrm-sync-btn");
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.label = "Sync Now";
        syncBtn.setAttribute("label", "Sync Now");
      }
    }
  },

  /**
   * Open the reMarkable connection page in the default browser.
   */
  _openRemarkablePage() {
    Zotero.launchURL("https://my.remarkable.com/device/apps/connect");
  },

};

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = zTrMPreferences;
}

// Also export the factory for backward compatibility with existing loadSubScript() usage
function createPrefsPanel(logger) {
  return zTrMPreferences;
}

// Export factory for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createPrefsPanel;
}

// loadSubScript() does not expose top-level lexical declarations as properties
// on the Zotero window. Register the controller explicitly for PreferencePanes.
if (typeof globalThis !== "undefined") {
  globalThis.zTrMPreferences = zTrMPreferences;
  if (globalThis.zTrMModules) {
    globalThis.zTrMModules.createPrefsPanel = createPrefsPanel;
  }
}

// Pane scripts run in a sandbox whose prototype is the preferences window.
// Publish through Zotero.zTrM so the imported fragment's lifecycle attributes
// can reach this sandbox-created controller without relying on window globals.
if (typeof Zotero !== "undefined" && Zotero.zTrM) {
  Zotero.zTrM.preferences = zTrMPreferences;
}
