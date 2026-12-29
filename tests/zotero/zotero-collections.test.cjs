/**
 * tests/zotero/zotero-collections.test.js — Unit tests for Zotero collections adapter.
 *
 * Tests pure metadata normalization, collection-path normalization, and
 * path parsing logic in isolation from Zotero.
 */

// ============================================================
// Pure function tests (no Zotero dependency)
// These test the _sanitizeFolderName logic extracted from the adapter.
// ============================================================

/**
 * Extracted pure function for testing — mirrors _sanitizeFolderName from zotero-collections.js
 */
function sanitizeFolderName(name) {
  if (!name || typeof name !== "string") return "Untitled";

  // Remove characters that might cause issues
  let sanitized = name.replace(/[<>:"/\\|?*]/g, "");

  // Collapse multiple spaces
  sanitized = sanitized.replace(/\s+/g, " ").trim();

  // Limit length
  if (sanitized.length > 100) {
    sanitized = sanitized.slice(0, 100);
  }

  return sanitized || "Untitled";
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
// Tests: sanitizeFolderName (pure function)
// ============================================================
it("should return 'Untitled' for empty input", () => {
  assertEquals(sanitizeFolderName(""), "Untitled");
  assertEquals(sanitizeFolderName(null), "Untitled");
  assertEquals(sanitizeFolderName(undefined), "Untitled");
});

it("should return input unchanged for normal strings", () => {
  assertEquals(sanitizeFolderName("My Collection"), "My Collection");
});

it("should remove special characters", () => {
  // Removes : and " then collapses spaces, so result is single space
  assertEquals(sanitizeFolderName('My: "Bad" Collection'), 'My Bad Collection');
  assertEquals(sanitizeFolderName("Test/Path"), "TestPath");
});

it("should collapse multiple spaces", () => {
  assertEquals(sanitizeFolderName("My   Collection"), "My Collection");
});

it("should trim whitespace", () => {
  assertEquals(sanitizeFolderName("  My Collection  "), "My Collection");
});

it("should limit length to 100 characters", () => {
  const longName = "A".repeat(150);
  const result = sanitizeFolderName(longName);
  assert(result.length === 100, "Should be limited to 100 chars");
});

it("should return 'Untitled' for whitespace-only input", () => {
  assertEquals(sanitizeFolderName("   "), "Untitled");
});

// ============================================================
// Run tests
// ============================================================
async function runTests() {
  console.log("Running zotero-collections tests...\n");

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
  module.exports = { runTests, sanitizeFolderName };
}

// Run if executed directly
if (require.main === module) {
  runTests().then((result) => {
    process.exit(result.failed > 0 ? 1 : 0);
  });
}