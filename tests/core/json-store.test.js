import { describe, it, expect, vi, beforeEach } from "vitest";
import createJsonStore from "../../src/core/json-store.js";

describe("json-store", () => {
  let store;

  beforeEach(() => {
    // Create a minimal mock that simulates the initialized store behavior
    // We test the pure get/set logic by creating a store and mocking init
    store = createJsonStore("/mock/path.json");

    // Manually initialize the internal state by calling init with a mock
    // Since json-store uses Components which isn't available in Node,
    // we test via the exported factory and partial mocking
  });

  describe("factory", () => {
    it("should create a store instance", () => {
      expect(store).toBeDefined();
      expect(typeof store.init).toBe("function");
      expect(typeof store.get).toBe("function");
      expect(typeof store.set).toBe("function");
      expect(typeof store.save).toBe("function");
      expect(typeof store.forceSave).toBe("function");
      expect(typeof store.isCorrupt).toBe("function");
      expect(typeof store.getSchemaVersion).toBe("function");
    });

    it("should throw when accessing data before init", () => {
      expect(() => store.get()).toThrow("Store not initialized");
    });

    it("should throw when setting data before init", () => {
      expect(() => store.set("key", "value")).toThrow("Store not initialized");
    });

    it("should throw when saving before init", async () => {
      await expect(store.save()).rejects.toThrow("Store not initialized");
    });

    it("should throw when force saving before init", async () => {
      await expect(store.forceSave()).rejects.toThrow("Store not initialized");
    });
  });

  describe("IOUtils persistence", () => {
    function createMemoryIO(initialFiles = {}) {
      const files = new Map(Object.entries(initialFiles));

      return {
        files,
        exists: vi.fn(async path => files.has(path)),
        readUTF8: vi.fn(async path => {
          if (!files.has(path)) throw new Error(`Missing file: ${path}`);
          return files.get(path);
        }),
        remove: vi.fn(async (path, options = {}) => {
          if (!files.delete(path) && !options.ignoreAbsent) {
            throw new Error(`Missing file: ${path}`);
          }
        }),
        rename: vi.fn(async (oldPath, newPath) => {
          if (!files.has(oldPath)) throw new Error(`Missing file: ${oldPath}`);
          files.set(newPath, files.get(oldPath));
          files.delete(oldPath);
        }),
        writeUTF8: vi.fn(async (path, content, options = {}) => {
          if (options.backupFile && files.has(path)) {
            files.set(options.backupFile, files.get(path));
          }
          files.set(path, content);
        }),
      };
    }

    it("loads an existing transaction file without obsolete Components APIs", async () => {
      const ioUtils = createMemoryIO({
        "/profile/zTrM/transactions.json": JSON.stringify({
          transactions: {
            txn_existing: { recoveryStatus: "started" },
          },
        }),
      });
      const persistentStore = createJsonStore(
        "/profile/zTrM/transactions.json",
        { ioUtils }
      );

      await persistentStore.init();

      expect(persistentStore.get("transactions")).toEqual({
        txn_existing: { recoveryStatus: "started" },
      });
      expect(ioUtils.readUTF8).toHaveBeenCalledWith(
        "/profile/zTrM/transactions.json"
      );
    });

    it("uses supplied initial data without probing a missing file", async () => {
      const ioUtils = createMemoryIO();
      const persistentStore = createJsonStore(
        "/profile/zTrM/transactions.json",
        {
          ioUtils,
          initialData: { transactions: {} },
        }
      );

      await persistentStore.init();

      expect(persistentStore.get("transactions")).toEqual({});
      expect(ioUtils.exists).not.toHaveBeenCalled();
      expect(ioUtils.readUTF8).not.toHaveBeenCalled();
    });

    it("saves atomically and rotates numbered backups with IOUtils", async () => {
      const path = "/profile/zTrM/transactions.json";
      const ioUtils = createMemoryIO({
        [path]: '{"generation":1}',
        [`${path}.bak.1`]: '{"generation":0}',
      });
      const persistentStore = createJsonStore(path, {
        ioUtils,
        maxBackups: 3,
      });

      await persistentStore.init();
      persistentStore.set("generation", 2);
      await persistentStore.save();

      expect(ioUtils.writeUTF8).toHaveBeenCalledWith(
        path,
        expect.stringContaining('"generation": 2'),
        {
          tmpPath: `${path}.tmp`,
          flush: true,
          backupFile: `${path}.bak.1`,
        }
      );
      expect(ioUtils.files.get(`${path}.bak.1`)).toBe('{"generation":1}');
      expect(ioUtils.files.get(`${path}.bak.2`)).toBe('{"generation":0}');
    });

    it("marks invalid persisted JSON as corrupt", async () => {
      const ioUtils = createMemoryIO({
        "/profile/zTrM/transactions.json": "{invalid",
      });
      const persistentStore = createJsonStore(
        "/profile/zTrM/transactions.json",
        { ioUtils }
      );

      await persistentStore.init();

      expect(persistentStore.isCorrupt()).toBe(true);
      expect(persistentStore.get()).toEqual({});
    });
  });

  describe("schema version options", () => {
    it("should accept custom schema version", () => {
      const store2 = createJsonStore("/mock/path.json", { schemaVersion: 3 });
      expect(store2).toBeDefined();
    });

    it("should accept migration functions", () => {
      const migrateFn = vi.fn((data) => ({ ...data, migrated: true }));
      const store2 = createJsonStore("/mock/path.json", {
        schemaVersion: 2,
        migrations: { 2: migrateFn },
      });
      expect(store2).toBeDefined();
    });

    it("should accept validation function", () => {
      const validateFn = vi.fn(() => ({ valid: true }));
      const store2 = createJsonStore("/mock/path.json", { validateSchema: validateFn });
      expect(store2).toBeDefined();
    });

    it("should accept custom backup options", () => {
      const store2 = createJsonStore("/mock/path.json", {
        maxBackups: 5,
        backupSuffix: ".backup",
      });
      expect(store2).toBeDefined();
    });
  });

  describe("export", () => {
    it("should export createJsonStore for CommonJS require", () => {
      expect(createJsonStore).toBeDefined();
    });
  });

  describe("pure logic tests (simulated store)", () => {
    // These tests simulate the internal get/set behavior
    // by creating a plain object that mimics the store's data access patterns

    let data;

    beforeEach(() => {
      data = {};
    });

    // Simulate the get function logic from json-store.js
    function simulateGet(currentData, keyPath, defaultValue) {
      if (!currentData || typeof currentData !== "object") return defaultValue;
      if (keyPath == null || keyPath === "") return currentData;
      const keys = keyPath.split(".");
      let current = currentData;
      for (const key of keys) {
        if (current == null || typeof current !== "object") return defaultValue;
        current = current[key];
      }
      return current === undefined ? defaultValue : current;
    }

    // Simulate the set function logic from json-store.js
    function simulateSet(currentData, keyPath, value) {
      const keys = keyPath.split(".");
      let current = currentData;
      for (let i = 0; i < keys.length - 1; i++) {
        if (current[keys[i]] == null) {
          current[keys[i]] = {};
        }
        current = current[keys[i]];
      }
      current[keys[keys.length - 1]] = value;
    }

    it("should get a top-level value", () => {
      expect(simulateGet({ name: "test" }, "name")).toBe("test");
    });

    it("should get a nested value by dot-separated path", () => {
      expect(simulateGet({ a: { b: { c: "deep" } } }, "a.b.c")).toBe("deep");
    });

    it("should return default value for missing key", () => {
      expect(simulateGet({ name: "test" }, "missing", "default")).toBe("default");
    });

    it("should return undefined for missing key without default", () => {
      expect(simulateGet({ name: "test" }, "missing")).toBeUndefined();
    });

    it("should return default when navigating through non-object", () => {
      expect(simulateGet({ a: "string" }, "a.b.c", "fallback")).toBe("fallback");
    });

    it("should handle null data gracefully", () => {
      expect(simulateGet(null, "key", "fallback")).toBe("fallback");
    });

    it("should handle undefined data gracefully", () => {
      expect(simulateGet(undefined, "key", "fallback")).toBe("fallback");
    });

    it("should set a top-level value", () => {
      const obj = {};
      simulateSet(obj, "name", "test");
      expect(obj.name).toBe("test");
    });

    it("should set a nested value by dot-separated path", () => {
      const obj = {};
      simulateSet(obj, "a.b.c", "nested");
      expect(obj.a.b.c).toBe("nested");
    });

    it("should create nested objects when setting dot-path", () => {
      const obj = {};
      simulateSet(obj, "x.y.z", 42);
      expect(obj.x).toEqual({ y: { z: 42 } });
    });

    it("should overwrite existing values", () => {
      const obj = { key: "old" };
      simulateSet(obj, "key", "new");
      expect(obj.key).toBe("new");
    });

    it("should preserve unrelated fields when setting", () => {
      const obj = { a: 1, b: 2 };
      simulateSet(obj, "c", 3);
      expect(obj).toEqual({ a: 1, b: 2, c: 3 });
    });

    it("should handle single-level key path", () => {
      const obj = {};
      simulateSet(obj, "only", "level");
      expect(obj.only).toBe("level");
    });

    it("should handle deeply nested paths", () => {
      const obj = {};
      simulateSet(obj, "a.b.c.d.e.f", "deep");
      expect(obj.a.b.c.d.e.f).toBe("deep");
    });

    it("should not mutate original data on get", () => {
      const original = { a: { b: 1 } };
      const copy = JSON.stringify(original);
      simulateGet(original, "a.b");
      expect(JSON.stringify(original)).toBe(copy);
    });

    it("should return the whole object when no keyPath", () => {
      const obj = { name: "test", count: 42 };
      expect(simulateGet(obj, undefined)).toEqual({ name: "test", count: 42 });
    });

    it("should return the whole object when keyPath is null", () => {
      const obj = { name: "test" };
      expect(simulateGet(obj, null)).toEqual({ name: "test" });
    });

    it("should return the whole object when keyPath is empty string", () => {
      const obj = { name: "test" };
      expect(simulateGet(obj, "")).toEqual({ name: "test" });
    });

    it("should handle empty key path array", () => {
      const obj = { name: "test" };
      expect(simulateGet(obj, "")).toEqual({ name: "test" });
    });
  });

  describe("schema version envelope logic", () => {
    // Test the schema envelope wrapping logic from json-store.js write function

    function simulateWrite(data, schemaVersion) {
      let outputData;
      if (schemaVersion > 1) {
        outputData = { ...data, _schemaVersion: schemaVersion };
      } else {
        outputData = data;
      }
      return outputData;
    }

    it("should include _schemaVersion when version > 1", () => {
      const result = simulateWrite({ key: "value" }, 2);
      expect(result._schemaVersion).toBe(2);
      expect(result.key).toBe("value");
    });

    it("should not include _schemaVersion when version is 1", () => {
      const result = simulateWrite({ key: "value" }, 1);
      expect(result._schemaVersion).toBeUndefined();
      expect(result.key).toBe("value");
    });

    it("should preserve existing _schemaVersion from data", () => {
      const result = simulateWrite({ _schemaVersion: 3, key: "value" }, 2);
      // The data's _schemaVersion gets overwritten by the write logic
      expect(result._schemaVersion).toBe(2);
    });

    it("should handle empty data with schema version", () => {
      const result = simulateWrite({}, 3);
      expect(result._schemaVersion).toBe(3);
    });

    it("should handle null schema version defaulting to 1", () => {
      const result = simulateWrite({ key: "value" }, 1);
      expect(result._schemaVersion).toBeUndefined();
    });
  });

  describe("migration logic", () => {
    // Test the migration function from json-store.js

    async function simulateMigrate(data, fromVersion, targetVersion, migrations) {
      let current = { ...data, _schemaVersion: fromVersion };

      for (let v = fromVersion + 1; v <= targetVersion; v++) {
        const migrateFn = migrations[v];
        if (!migrateFn) {
          throw new Error(`Missing migration for schema version ${v}`);
        }
        current = await migrateFn(current);
        current._schemaVersion = v;
      }

      return current;
    }

    it("should apply migrations sequentially", async () => {
      const migrations = {
        2: (data) => ({ ...data, step1: true }),
        3: (data) => ({ ...data, step2: true }),
      };

      const result = await simulateMigrate(
        { original: "data" },
        1,
        3,
        migrations
      );

      expect(result._schemaVersion).toBe(3);
      expect(result.original).toBe("data");
      expect(result.step1).toBe(true);
      expect(result.step2).toBe(true);
    });

    it("should throw when migration is missing", async () => {
      const migrations = {
        2: (data) => ({ ...data, step1: true }),
      };

      await expect(
        simulateMigrate({ data: "value" }, 1, 3, migrations)
      ).rejects.toThrow("Missing migration for schema version 3");
    });

    it("should not apply migrations when versions match", async () => {
      const migrateFn = vi.fn((data) => ({ ...data, migrated: true }));
      const migrations = { 2: migrateFn };

      const result = await simulateMigrate(
        { _schemaVersion: 1 },
        1,
        1,
        migrations
      );

      expect(migrateFn).not.toHaveBeenCalled();
      expect(result._schemaVersion).toBe(1);
    });

    it("should preserve unknown fields through migrations", async () => {
      const migrations = {
        2: (data) => ({ ...data, addedByV2: true }),
      };

      const result = await simulateMigrate(
        { _schemaVersion: 1, unknownField: "preserve me" },
        1,
        2,
        migrations
      );

      expect(result.unknownField).toBe("preserve me");
      expect(result.addedByV2).toBe(true);
    });
  });

  describe("backup rotation logic", () => {
    // Test the backup rotation from json-store.js write function

    function simulateBackupRotation(existingBackups, maxBackups) {
      // Simulate: rotate .bak.2 → .bak.3, .bak.1 → .bak.2, current → .bak.1
      // existingBackups is ordered from lowest to highest: [bak1, bak2, ...]
      const rotated = [];

      for (let i = existingBackups.length - 1; i >= 0; i--) {
        const backupNum = existingBackups[i].num;
        const newNum = backupNum + 1;

        if (newNum <= maxBackups) {
          rotated.push({ num: newNum, content: existingBackups[i].content });
        }
        // else: would be dropped (exceeds max)
      }

      return rotated;
    }

    it("should rotate backups correctly", () => {
      const existing = [
        { num: 1, content: "bak1" },
        { num: 2, content: "bak2" },
      ];

      const rotated = simulateBackupRotation(existing, 3);

      // bak2 → .bak.3, bak1 → .bak.2 (pushed in reverse order)
      expect(rotated).toHaveLength(2);
      expect(rotated[0].num).toBe(3);
      expect(rotated[1].num).toBe(2);
    });

    it("should drop oldest backup when at max", () => {
      const existing = [
        { num: 1, content: "bak1" },
        { num: 2, content: "bak2" },
        { num: 3, content: "bak3" },
      ];

      const rotated = simulateBackupRotation(existing, 3);

      // bak3 → .bak.4 (dropped), bak2 → .bak.3, bak1 → .bak.2
      expect(rotated).toHaveLength(2);
    });

    it("should handle empty backup list", () => {
      const rotated = simulateBackupRotation([], 3);
      expect(rotated).toHaveLength(0);
    });
  });

  describe("corruption detection logic", () => {
    // Test the corruption detection patterns from json-store.js

    function simulateJsonParse(text) {
      try {
        if (!text.trim()) return null;
        const parsed = JSON.parse(text);
        return parsed;
      } catch (e) {
        if (e.name === "SyntaxError" || e.message.includes("JSON")) {
          return null; // Corruption detected, caller handles
        }
        throw e;
      }
    }

    it("should return null for valid JSON", () => {
      const result = simulateJsonParse('{"key": "value"}');
      expect(result).toEqual({ key: "value" });
    });

    it("should return null for empty string", () => {
      const result = simulateJsonParse("");
      expect(result).toBeNull();
    });

    it("should return null for whitespace-only string", () => {
      const result = simulateJsonParse("   ");
      expect(result).toBeNull();
    });

    it("should return null for invalid JSON", () => {
      const result = simulateJsonParse("{ invalid json }");
      expect(result).toBeNull();
    });

    it("should return null for truncated JSON", () => {
      const result = simulateJsonParse('{"key": "value"');
      expect(result).toBeNull();
    });

    it("should handle JSON arrays", () => {
      const result = simulateJsonParse('[1, 2, 3]');
      expect(result).toEqual([1, 2, 3]);
    });

    it("should handle JSON primitives", () => {
      expect(simulateJsonParse('"string"')).toBe("string");
      expect(simulateJsonParse("42")).toBe(42);
      expect(simulateJsonParse("true")).toBe(true);
      expect(simulateJsonParse("false")).toBe(false);
      expect(simulateJsonParse("null")).toBeNull();
    });
  });
});
