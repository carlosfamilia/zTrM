import { beforeEach, describe, expect, it, vi } from "vitest";
import createPreferenceService from "../../src/application/preference-service.js";

describe("preference-service", () => {
  let values;
  let types;
  let branch;
  let logger;

  beforeEach(() => {
    values = new Map();
    types = new Map();
    branch = {
      prefHasUserValue: vi.fn(key => values.has(key)),
      getPrefType: vi.fn(key => types.get(key) ?? 0),
      getCharPref: vi.fn(key => values.get(key)),
      getIntPref: vi.fn(key => values.get(key)),
      getBoolPref: vi.fn(key => values.get(key)),
      setCharPref: vi.fn((key, value) => {
        values.set(key, value);
        types.set(key, 32);
      }),
      setIntPref: vi.fn((key, value) => {
        values.set(key, value);
        types.set(key, 64);
      }),
      setBoolPref: vi.fn((key, value) => {
        values.set(key, value);
        types.set(key, 128);
      }),
      clearUserPref: vi.fn(key => {
        values.delete(key);
        types.delete(key);
      }),
    };
    globalThis.Components = {
      classes: {
        "@mozilla.org/preferences-service;1": {
          getService: () => ({ getBranch: vi.fn(() => branch) }),
        },
      },
      interfaces: {
        nsIPrefService: {},
        nsIPrefBranch: {
          PREF_INVALID: 0,
          PREF_STRING: 32,
          PREF_INT: 64,
          PREF_BOOL: 128,
        },
      },
    };
    logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn() };
  });

  it("uses a rooted branch with relative keys and preserves scalar types", () => {
    const service = createPreferenceService(logger);
    service.set("extensions.ztrm.autoSync", true);
    service.set("syncInterval", 600);
    service.set("logLevel", "debug");

    expect(branch.setBoolPref).toHaveBeenCalledWith("autoSync", true);
    expect(branch.setIntPref).toHaveBeenCalledWith("syncInterval", 600);
    expect(branch.setCharPref).toHaveBeenCalledWith("logLevel", "debug");
    expect(service.get("autoSync")).toBe(true);
    expect(service.get("syncInterval")).toBe(600);
    expect(service.get("logLevel")).toBe("debug");
  });

  it("round-trips arrays through the tagged JSON representation", () => {
    const service = createPreferenceService(logger);
    service.setSyncCollections(["A", "B"]);

    expect(branch.setCharPref).toHaveBeenCalledWith(
      "syncCollections",
      'json:["A","B"]'
    );
    expect(service.getSyncCollections()).toEqual(["A", "B"]);
  });

  it("surfaces persistence failures", () => {
    branch.setBoolPref.mockImplementation(() => {
      throw new Error("write failed");
    });
    const service = createPreferenceService(logger);

    expect(() => service.set("autoSync", true)).toThrow("write failed");
  });

  it("migrates the preferences pane conflict policy into the runtime key", () => {
    values.set("conflictPolicy", "ask");
    types.set("conflictPolicy", 32);
    const service = createPreferenceService(logger);

    service.init();

    expect(values.get("defaultResolutionPolicy")).toBe("ask");
    expect(service.getDefaultResolutionPolicy()).toBe("ask");
  });
});
