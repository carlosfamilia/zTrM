/**
 * tests/zotero/zotero-items.test.js — Unit tests for Zotero items adapter.
 *
 * Tests pure metadata normalization and creator normalization logic in isolation.
 */

// ============================================================
// Pure function tests (no Zotero dependency)
// These test the normalizeCreators logic extracted from the adapter.
// ============================================================

/**
 * Extracted pure function for testing — mirrors normalizeCreators from zotero-items.js
 */
function normalizeCreators(creators) {
  if (!Array.isArray(creators)) return [];

  return creators.map((c) => ({
    firstName: c.firstName || "",
    lastName: c.lastName || "",
    name: c.name || "",
    creatorType: c.creatorType,
    fieldMode: c.fieldMode,
  }));
}

/**
 * Extracted pure function for testing — mirrors _mkSortIndex from zotero-items.js
 */
function mkSortIndex(pageIndex, order) {
  const p = String(Math.max(0, Number(pageIndex) || 0)).padStart(5, "0");
  const i = String(Math.max(0, Number(order) || 0)).padStart(6, "0");
  return `${p}|${i}|00000`;
}

// ============================================================
// Test harness
// ============================================================
const tests = [];
let passed = 0;
let failed = 0;

function it(name, fn) {
  tests.push({ name, fn });
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || "Assertion failed");
  }
}

function assertEquals(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${a}`);
  }
}

// ============================================================
// Tests: normalizeCreators (pure function)
// ============================================================
it("should return empty array for non-array input", () => {
  assertEquals(normalizeCreators(null), []);
  assertEquals(normalizeCreators(undefined), []);
  assertEquals(normalizeCreators("string"), []);
});

it("should return empty array for empty input", () => {
  assertEquals(normalizeCreators([]), []);
});

it("should normalize a single creator with firstName/lastName", () => {
  const input = [{ firstName: "John", lastName: "Doe", creatorType: "author" }];
  const result = normalizeCreators(input);
  assertEquals(result.length, 1);
  assertEquals(result[0].firstName, "John");
  assertEquals(result[0].lastName, "Doe");
  assertEquals(result[0].name, "");
  assertEquals(result[0].creatorType, "author");
});

it("should normalize a single creator with name field", () => {
  const input = [{ name: "Institution Name", creatorType: "author" }];
  const result = normalizeCreators(input);
  assertEquals(result.length, 1);
  assertEquals(result[0].name, "Institution Name");
  assertEquals(result[0].firstName, "");
  assertEquals(result[0].lastName, "");
});

it("should preserve fieldMode", () => {
  const input = [{ name: "Test Author", creatorType: "author", fieldMode: 1 }];
  const result = normalizeCreators(input);
  assertEquals(result[0].fieldMode, 1);
});

it("should handle missing optional fields", () => {
  const input = [{ creatorType: "editor" }];
  const result = normalizeCreators(input);
  assertEquals(result[0].firstName, "");
  assertEquals(result[0].lastName, "");
  assertEquals(result[0].name, "");
  assertEquals(result[0].creatorType, "editor");
});

// ============================================================
// Tests: mkSortIndex (pure function)
// ============================================================
it("should create sort index for page 0, order 0", () => {
  assertEquals(mkSortIndex(0, 0), "00000|000000|00000");
});

it("should create sort index for page 1, order 5", () => {
  assertEquals(mkSortIndex(1, 5), "00001|000005|00000");
});

it("should pad page index to 5 digits", () => {
  assertEquals(mkSortIndex(42, 0), "00042|000000|00000");
});

it("should pad order to 6 digits", () => {
  assertEquals(mkSortIndex(0, 999), "00000|000999|00000");
});

it("should handle negative values as zero", () => {
  assertEquals(mkSortIndex(-1, -5), "00000|000000|00000");
});

it("should handle large values", () => {
  assertEquals(mkSortIndex(99999, 999999), "99999|999999|00000");
});

// ============================================================
// Run tests
// ============================================================
async function runTests() {
  console.log("Running zotero-items tests...\n");

  for (const test of tests) {
    try {
      await test.fn();
      passed++;
      console.log(`  ✓ ${test.name}`);
    } catch (e) {
      failed++;
      console.log(`  ✗ ${test.name}: ${e.message}`);
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed, ${tests.length} total`);
  return { passed, failed, total: tests.length };
}

// Export for test runner
if (typeof module !== "undefined" && module.exports) {
  module.exports = { runTests, normalizeCreators, mkSortIndex };
}

// Run if executed directly
if (require.main === module) {
  runTests().then((result) => {
    process.exit(result.failed > 0 ? 1 : 0);
  });
}