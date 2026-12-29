import { readFileSync } from "node:fs";
import vm from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../../bootstrap.js", import.meta.url), "utf8");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createHarness({ loadError = null } = {}) {
  const main = deferred();
  const chromeHandle = { destruct: vi.fn() };
  const plugin = {
    init: vi.fn(),
    addToAllWindows: vi.fn(),
    main: vi.fn(() => main.promise),
    removeFromAllWindows: vi.fn(),
    removeFromWindow: vi.fn(),
    releaseWindow: vi.fn(),
    destroy: vi.fn().mockResolvedValue(undefined),
  };
  const context = {
    Promise,
    Object,
    JSON,
    String,
    Error,
    Zotero: {
      debug: vi.fn(),
      getMainWindows: vi.fn(() => [{ id: "main-window" }]),
    },
    Ci: { amIAddonManagerStartup: {} },
    Cc: {
      "@mozilla.org/addons/addon-manager-startup;1": {
        getService: vi.fn(() => ({
          registerChrome: vi.fn(() => chromeHandle),
        })),
      },
    },
    Services: {
      io: { newURI: vi.fn(value => value) },
      scriptloader: {
        loadSubScript: vi.fn(() => {
          if (loadError) throw loadError;
          context.zTrM = plugin;
        }),
      },
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  new vm.Script(source, { filename: "bootstrap.js" }).runInContext(context);
  return { context, plugin, main, chromeHandle };
}

describe("bootstrap lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("logs startup success only after main resolves", async () => {
    const { context, main } = createHarness();
    const startupPromise = context.startup(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      "ADDON_ENABLE"
    );

    expect(context.Zotero.debug).not.toHaveBeenCalledWith(
      expect.stringContaining("Startup complete")
    );
    main.resolve();
    await startupPromise;
    expect(context.Zotero.debug).toHaveBeenCalledWith(
      expect.stringContaining("Startup complete")
    );
  });

  it("redacts credentials from early bootstrap diagnostics", () => {
    const { context } = createHarness();

    context.log('request failed Bearer secret-token-123 "userToken":"user-secret-value"');
    context.logImportant('authorization payload {"api_key":"api-secret-value"}');

    const messages = context.Zotero.debug.mock.calls.map(([message]) => message).join("\n");
    expect(messages).toContain("Bearer [REDACTED]");
    expect(messages).toContain('"userToken":"[REDACTED]"');
    expect(messages).toContain('"api_key":"[REDACTED]"');
    expect(messages).not.toContain("secret-token-123");
    expect(messages).not.toContain("user-secret-value");
    expect(messages).not.toContain("api-secret-value");
  });

  it("cleans plugin state and chrome registration after async startup failure", async () => {
    const { context, plugin, main, chromeHandle } = createHarness();
    const startupPromise = context.startup(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      "APP_STARTUP"
    );
    main.reject(new Error("initialization failed"));

    await expect(startupPromise).rejects.toThrow("initialization failed");
    expect(plugin.destroy).toHaveBeenCalled();
    expect(chromeHandle.destruct).toHaveBeenCalledTimes(1);
  });

  it("cleans chrome registration when module loading fails synchronously", async () => {
    const { context, chromeHandle } = createHarness({
      loadError: new Error("load failed"),
    });

    await expect(context.startup(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      "APP_STARTUP"
    )).rejects.toThrow("load failed");
    expect(chromeHandle.destruct).toHaveBeenCalledTimes(1);
  });

  it("waits for startup before shutdown and destructs chrome once", async () => {
    const { context, plugin, main, chromeHandle } = createHarness();
    context.startup(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      "APP_STARTUP"
    );
    const shutdownPromise = context.shutdown(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      "ADDON_DISABLE"
    );

    expect(plugin.destroy).not.toHaveBeenCalled();
    main.resolve();
    await shutdownPromise;
    expect(plugin.destroy).toHaveBeenCalledTimes(1);
    expect(chromeHandle.destruct).toHaveBeenCalledTimes(1);
  });

  it("requests credential cleanup when uninstalling the add-on", async () => {
    const { context, plugin, main } = createHarness();
    context.startup(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      "APP_STARTUP"
    );
    main.resolve();
    await context.zTrMInitialization;

    await context.shutdown(
      { id: "ztrm", version: "1.0.0", rootURI: "file:///ztrm/" },
      6
    );

    expect(plugin.destroy).toHaveBeenCalledWith({
      appShutdown: false,
      uninstall: true,
    });
  });

  it("releases a closing window without mutating its DOM", () => {
    const { context, plugin } = createHarness();
    const window = { document: { id: "closing-document" } };
    context.zTrM = plugin;

    context.onMainWindowUnload({ window });

    expect(plugin.releaseWindow).toHaveBeenCalledWith(window);
    expect(plugin.removeFromWindow).not.toHaveBeenCalled();
  });
});
