import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(
  new URL("../../src/zTrM.js", import.meta.url),
  "utf8"
);

function createHarness(register) {
  const context = {
    console,
    Error,
    Object,
    Promise,
    Zotero: {
      PreferencePanes: { register },
    },
  };
  context.globalThis = context;
  context.window = context;
  vm.createContext(context);
  new vm.Script(source, { filename: "src/zTrM.js" }).runInContext(context);
  context.zTrM.id = "zTrM@carlosfamilia.github.com";
  context.zTrM.log = vi.fn();
  return context.zTrM;
}

describe("zTrM preference-pane registration", () => {
  it("awaits registration and uses Zotero's supported pane resources", async () => {
    let resolveRegistration;
    const registration = new Promise(resolve => {
      resolveRegistration = resolve;
    });
    const register = vi.fn(() => registration);
    const plugin = createHarness(register);

    const pending = plugin._registerPrefsPane();

    expect(plugin._prefsPaneId).toBeUndefined();
    expect(register).toHaveBeenCalledWith({
      id: "ztrm",
      pluginID: "zTrM@carlosfamilia.github.com",
      label: "zTrM",
      src: "chrome/content/ztrm-prefs.xhtml",
      scripts: ["src/ui/prefs-panel.js"],
      stylesheets: ["chrome/content/prefs.css"],
    });

    resolveRegistration("ztrm");
    await pending;

    expect(plugin._prefsPaneId).toBe("ztrm");
    expect(plugin.log).toHaveBeenCalledWith(
      "Preferences pane registered successfully (ztrm)"
    );
  });

  it("surfaces asynchronous registration failures", async () => {
    const plugin = createHarness(
      vi.fn().mockRejectedValue(new Error("pane registration failed"))
    );

    await expect(plugin._registerPrefsPane())
      .rejects.toThrow("pane registration failed");
    expect(plugin.log).toHaveBeenCalledWith(
      expect.stringContaining("ERROR: Failed to register preferences pane")
    );
  });
});

describe("zTrM Tools synchronization command", () => {
  it("runs a full synchronization through the application service", async () => {
    const plugin = createHarness(vi.fn());
    const result = { success: [{ key: "A" }], failed: [] };
    const sync = vi.fn().mockResolvedValue(result);
    plugin._syncService = { sync };

    await expect(plugin.synchronize()).resolves.toBe(result);
    expect(sync).toHaveBeenCalledWith();
  });

  it("rejects commands before the synchronization service is ready", async () => {
    const plugin = createHarness(vi.fn());
    plugin._syncService = null;

    await expect(plugin.synchronize()).rejects.toThrow(
      "synchronization service is not ready"
    );
  });
});
