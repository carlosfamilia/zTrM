/* bootstrap.js — zTrM Plugin Bootstrap
 *
 * Lifecycle hooks, chrome registration, and module loading.
 * Plugin logic lives in src/ and is loaded in dependency order via loadSubScript().
 *
 * NOTE: Cc, Ci, Cu, and Services are provided as globals inside bootstrap functions
 * by Zotero's plugin loader. No explicit imports needed at module level.
 */

var zTrM;
var chromeHandle;
var zTrMStartupData;
var zTrMInitialization = null;
var zTrMShutdown = null;

/**
 * Redact credentials from early bootstrap diagnostics before they reach
 * Zotero.debug. The structured logger performs the same final-boundary
 * protection after startup; bootstrap must protect its own fallback path.
 */
function _redactDiagnostic(value) {
    var text = typeof value === "string" ? value : String(value);
    text = text.replace(/Bearer\s+[0-9a-zA-Z_.=/-]+/gi, "Bearer [REDACTED]");
    text = text.replace(/(["'](?:authorization|x-rm-token)["']\s*:\s*["'])[^"']+(["'])/gi, "$1[REDACTED]$2");
    text = text.replace(/(["'](?:api[_-]?key|device[_-]?token|user[_-]?token|token|credential)["']\s*:\s*["'])[^"']+(["'])/gi, "$1[REDACTED]$2");
    return text;
}

/**
 * Debug-aware logger for bootstrap.js.
 * Only outputs when extensions.ztrm.debugLogging is true (or during errors/fatal events).
 */
function log(msg) {
    // Check the debug preference before outputting — keeps startup noise down.
    try {
        if (!Zotero.Prefs.get("extensions.ztrm.debugLogging", true)) {
            return;
        }
    } catch (_) {
        // Zotero.Prefs may not be available during very early bootstrap — fall through.
    }
    Zotero.debug("zTrM: " + _redactDiagnostic(msg));
}

/**
 * Force-output a message regardless of debug preference.
 * Use for errors, warnings, and important lifecycle events.
 */
function logImportant(msg) {
    Zotero.debug("zTrM: " + _redactDiagnostic(msg));
}

async function cleanupFailedStartup(error) {
    var errorMessage = error ? (error.stack || error.message || String(error)) : "unknown";
    log("Startup failed: " + errorMessage);

    try {
        if (zTrM && typeof zTrM.destroy === "function") {
            await zTrM.destroy();
        }
    } catch (cleanupError) {
        var cleanupMessage = cleanupError ? (cleanupError.stack || cleanupError.message || String(cleanupError)) : "unknown";
        log("Startup cleanup failed: " + cleanupMessage);
    }

    if (chromeHandle) {
        try {
            chromeHandle.destruct();
        } catch (chromeError) {
            log("Chrome handle destruction on cleanup failed: " + (chromeError.message || chromeError));
        }
        chromeHandle = null;
    }

    zTrMStartupData = null;
}

/**
 * Gate 1.2: Truthful startup — log success only after main() resolves,
 * handle failures with cleanup of partial registrations.
 */
function startup({ id, version, rootURI }, reason) {
    zTrMStartupData = { id, version, rootURI };
    zTrMShutdown = null;


    var mainWindow;
    try {
        // Register chrome using addon-manager-startup service
        var aomStartup = Cc["@mozilla.org/addons/addon-manager-startup;1"]
            .getService(Ci.amIAddonManagerStartup);

        // rootURI is a string (e.g., "file:///path/to/extension/").
        // Use Services.io.newURI() to create a URI for the manifest.json.
        var manifestURI = Services.io.newURI(rootURI + "manifest.json");
        chromeHandle = aomStartup.registerChrome(manifestURI, [
            ["content", "ztrm", rootURI + "chrome/content/"],
            ["locale", "ztrm", "en-US", rootURI + "chrome/locale/en-US/"],
        ]);

        log("Chrome registered");

        // Get the main Zotero window for passing to zTrM
        mainWindow = Zotero.getMainWindows()[0];


        // Load the main zTrM entry point which loads all modules via _loadSubScript()
        Services.scriptloader.loadSubScript(rootURI + "src/zTrM.js");

        // Validate that zTrM global exists and has expected shape before proceeding
        if (!zTrM || typeof zTrM.init !== "function" || typeof zTrM.main !== "function") {
            throw new Error(
                "zTrM global not properly initialized after loading zTrM.js. " +
                "Missing init/main: zTrM=" + (zTrM ? JSON.stringify(Object.keys(zTrM)) : "undefined")
            );
        }
    } catch (error) {
        zTrMInitialization = cleanupFailedStartup(error).then(function () {
            throw error;
        });
        return zTrMInitialization;
    }

    // Initialize the plugin and await main() completion before logging success.
    // Zotero's bootstrap hook does not await the return value, so we handle
    // the promise explicitly and log truthfully.
    var initialization = Promise.resolve().then(function () {
        zTrM.init(Object.assign({}, zTrMStartupData, { window: mainWindow }));
        zTrM.addToAllWindows();

        return zTrM.main();
    });

    zTrMInitialization = initialization.then(
        function onSuccess() {
            log("Startup complete (reason=" + reason + ")");
        },
        async function onError(error) {
            await cleanupFailedStartup(error);
            throw error;
        }
    );

    return zTrMInitialization;
}

function shutdown({ id, version, rootURI }, reason) {
    // During Zotero shutdown (APP_SHUTDOWN), internal services (file I/O,
    // profile directory, DOM) may already be torn down.  Any error thrown here
    // prevents the bootstrap promise from resolving, which causes Zotero to hang
    // indefinitely.  We therefore treat all shutdown errors as non-fatal and log
    // them only.
    //
    // During APP_SHUTDOWN the main window's DOM is already being destroyed by
    // Zotero itself (onMainWindowUnload was called).  Calling removeFromAllWindows()
    // which accesses window.document can block or crash, so we skip it for
    // APP_SHUTDOWN — the DOM elements are already gone.
    //
    // CRITICAL: During APP_SHUTDOWN, we must return undefined IMMEDIATELY.
    // Zotero's bootstrap system may track any promise returned from shutdown(),
    // and even creating a promise internally can cause hangs if services are torn
    // down.  We do NOTHING here — just return undefined and let Zotero clean up.
    // Zotero/Firefox bootstrap reason constants: 1=APP_STARTUP, 2=APP_SHUTDOWN,
    // 3=ADDON_ENABLE, 4=ADDON_DISABLE, 5=ADDON_INSTALL, 6=ADDON_UNINSTALL.
    // During APP_SHUTDOWN (reason === 2), internal services (file I/O, profile
    // directory, DOM) are already torn down.  We must return undefined IMMEDIATELY
    // — do nothing and let Zotero clean up all resources.
    if (reason === 2 /* APP_SHUTDOWN */) {
        // Return immediately — do nothing.  Zotero will clean up all resources.
        // APP_SHUTDOWN: log once then return immediately — Zotero's I/O/DOM may be torn down.
        logImportant("<<< zTrM v" + (zTrMStartupData?.version || "?") + " shutting down (APP_SHUTDOWN) >>>");
        return;
    } else {
        // Normal shutdown (disable/uninstall) — use promise chain.
        zTrMShutdown = Promise.resolve(zTrMInitialization)
            .catch(function () { /* startup already logged its failure */ })
            .then(async function () {
                if (zTrM) {
                    try { zTrM.removeFromAllWindows(); } catch (e) { /* ignore */ }
                    if (typeof zTrM.destroy === "function") {
                        await zTrM.destroy({
                            appShutdown: false,
                            uninstall: reason === 6 /* ADDON_UNINSTALL */,
                        });
                    }
                }
            })
            .finally(function () {
                if (chromeHandle) {
                    try { chromeHandle.destruct(); } catch (e) { /* ignore */ }
                }
                chromeHandle = null;
                zTrMStartupData = null;
                zTrMInitialization = null;
            })
            .then(
                function () {
                    log("Shutdown complete (reason=" + reason + ")");
                },
                function (error) {
                    log("Shutdown encountered an error (non-fatal): " + (error.stack || error.message || error));
                }
            );
        return zTrMShutdown;
    }
}

function install({ id, version, rootURI }, reason) {
    log("Install");
}

function uninstall({ id, version, rootURI }, reason) {
    log("Uninstall");
}

function onMainWindowLoad({ window }) {
    if (!zTrMShutdown && zTrM && zTrM.addToWindow) {
        // Ensure the window is stored for module loading (only if not already set)
        if (!zTrM._window) {
            zTrM._window = window;
        }
        zTrM.addToWindow(window);
    }
}

function onMainWindowUnload({ window }) {
    
    // Zotero destroys the closing window's DOM itself. Touching XUL/custom
    // elements here can block window teardown; only release retained
    // references. Explicit DOM removal remains part of add-on shutdown while
    // windows are still open (for disable/uninstall).
    if (zTrM && zTrM.releaseWindow) {
        zTrM.releaseWindow(window);
    }
}
