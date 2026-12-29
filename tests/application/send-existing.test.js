import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

it("registers an existing reMarkable collection without re-adding the article", async () => {
  const item = { id: 8, libraryID: 1, isRegularItem: () => true };
  const collection = {
    key: "TEST1234", name: "reMarkable",
    getChildItems: ids => ids ? [item.id] : [item],
  };
  const context = { Zotero: {
    Items: { get: () => item },
    Collections: { getByLibrary: () => [collection] },
    Prefs: { get: vi.fn(), set: vi.fn() },
  }};
  for (const file of ["zTrM", "zotero/collection-registry"]) {
    runInNewContext(readFileSync("src/" + file + ".js", "utf8"), context);
  }
  runInNewContext("Object.getPrototypeOf(new Map().values()).map = undefined", context);
  const plugin = context.zTrM;
  plugin._logger = { info: vi.fn(), error: vi.fn() };
  plugin._collectionRegistry = context.createCollectionRegistry(plugin._logger);
  plugin._collectionRegistry.init();
  expect(await plugin._sendItemsToRm([item])).toMatchObject({ added: 0, alreadyPresent: 1 });
  expect(context.Zotero.Prefs.set).toHaveBeenCalledWith("extensions.ztrm.queueCollection",
    JSON.stringify({ libraryID: 1, collectionKey: collection.key }), true);
});
