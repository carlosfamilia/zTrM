import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

it("updates logging live and removes observers on reload and shutdown", () => {
  const handlers = new Map();
  let enabled = false;
  const prefs = {
    get: () => enabled,
    registerObserver(key, handler, global) {
      expect(key).toBe("extensions.ztrm.debugLogging");
      expect(global).toBe(true);
      const id = Symbol();
      handlers.set(id, handler);
      return id;
    },
    unregisterObserver: id => handlers.delete(id),
  };
  const context = { Zotero: { Prefs: prefs } };
  runInNewContext(readFileSync("src/zTrM.js", "utf8"), context);
  const plugin = context.zTrM;
  plugin._logger = { setLevel: vi.fn(), debug: vi.fn() };
  plugin._watchDebugLogging();
  plugin._watchDebugLogging();
  expect(handlers.size).toBe(1);
  enabled = true;
  handlers.forEach(apply => apply());
  expect(plugin._logger.setLevel).toHaveBeenLastCalledWith("debug");
  expect(plugin._logger.debug).toHaveBeenCalledWith("Debug logging enabled");
  enabled = false;
  handlers.forEach(apply => apply());
  expect(plugin._logger.setLevel).toHaveBeenLastCalledWith("info");
  plugin._stopWatchingDebugLogging();
  expect(handlers.size).toBe(0);
});
