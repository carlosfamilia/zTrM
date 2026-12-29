/**
 * tests/zotero/zotero-attachments.test.js — Unit tests for Zotero attachments adapter.
 *
 * Tests pure hashing, PDF sanity check logic, and MIME type detection in isolation.
 */

// ============================================================
// Pure function tests (no Zotero dependency)
// These test the hashing and MIME type logic extracted from the adapter.
// ============================================================

/**
 * Extracted pure function for testing — mirrors _hashBytes from zotero-attachments.js
 */
async function hashBytes(data) {
  if (!data || !(data instanceof Uint8Array)) return null;

  try {
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = new Uint8Array(hashBuffer);
    return Array.from(hashArray)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch (e) {
    return null;
  }
}

/**
 * Extracted pure function for testing — mirrors computeSha256Bytes from zotero-attachments.js
 */
async function computeSha256Bytes(data) {
  if (!data || !(data instanceof Uint8Array)) return null;
  return hashBytes(data);
}

/**
 * Extracted pure function for testing — mirrors getMimeTypeFromName from zotero-attachments.js
 */
function getMimeTypeFromName(fileName) {
  if (!fileName || typeof fileName !== "string") return "";

  const ext = fileName.toLowerCase().slice(fileName.lastIndexOf("."));
  switch (ext) {
    case ".pdf":
      return "application/pdf";
    case ".txt":
      return "text/plain";
    case ".html":
    case ".htm":
      return "text/html";
    case ".rtf":
      return "application/rtf";
    default:
      return "";
  }
}

/**
 * Extracted pure function for testing — mirrors PDF header check from validatePdfSanity
 */
function checkPdfHeader(bytes) {
  if (!bytes || bytes.length < 5) return false;
  const header = new TextDecoder().decode(bytes.slice(0, 5));
  return header.startsWith("%PDF-");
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

async function ait(name, fn) {
  tests.push({ name, fn: async () => await fn() });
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
// Tests: getMimeTypeFromName (pure function)
// ============================================================
it("should return 'application/pdf' for .pdf files", () => {
  assertEquals(getMimeTypeFromName("document.pdf"), "application/pdf");
  assertEquals(getMimeTypeFromName("/path/to/file.PDF"), "application/pdf");
});

it("should return 'text/plain' for .txt files", () => {
  assertEquals(getMimeTypeFromName("notes.txt"), "text/plain");
});

it("should return 'text/html' for .html and .htm files", () => {
  assertEquals(getMimeTypeFromName("page.html"), "text/html");
  assertEquals(getMimeTypeFromName("page.htm"), "text/html");
});

it("should return 'application/rtf' for .rtf files", () => {
  assertEquals(getMimeTypeFromName("document.rtf"), "application/rtf");
});

it("should return empty string for unknown extensions", () => {
  assertEquals(getMimeTypeFromName("file.xyz"), "");
});

it("should return empty string for no extension", () => {
  assertEquals(getMimeTypeFromName("Makefile"), "");
});

it("should return empty string for null/undefined", () => {
  assertEquals(getMimeTypeFromName(null), "");
  assertEquals(getMimeTypeFromName(undefined), "");
});

// ============================================================
// Tests: checkPdfHeader (pure function)
// ============================================================
it("should return true for valid PDF header", () => {
  const bytes = new TextEncoder().encode("%PDF-1.4 test");
  assert(checkPdfHeader(bytes) === true);
});

it("should return false for non-PDF header", () => {
  const bytes = new TextEncoder().encode("This is not a PDF");
  assert(checkPdfHeader(bytes) === false);
});

it("should return false for too-small input", () => {
  const bytes = new TextEncoder().encode("%PD");
  assert(checkPdfHeader(bytes) === false);
});

it("should return false for null/undefined", () => {
  assert(checkPdfHeader(null) === false);
  assert(checkPdfHeader(undefined) === false);
});

// ============================================================
// Tests: computeSha256Bytes (async, requires Web Crypto)
// ============================================================
ait("should compute correct SHA-256 for empty data", async () => {
  const hash = await computeSha256Bytes(new Uint8Array(0));
  // SHA-256 of empty string
  assertEquals(hash, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

ait("should compute correct SHA-256 for 'hello world'", async () => {
  const data = new TextEncoder().encode("hello world");
  const hash = await computeSha256Bytes(data);
  assertEquals(hash, "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9");
});

ait("should return null for non-Uint8Array input", async () => {
  assertEquals(await computeSha256Bytes(null), null);
  assertEquals(await computeSha256Bytes(undefined), null);
  assertEquals(await computeSha256Bytes("string"), null);
});

ait("should produce different hashes for different input", async () => {
  const data1 = new TextEncoder().encode("test 1");
  const data2 = new TextEncoder().encode("test 2");
  const hash1 = await computeSha256Bytes(data1);
  const hash2 = await computeSha256Bytes(data2);
  assert(hash1 !== hash2, "Different inputs should produce different hashes");
});

ait("should produce consistent results for same input", async () => {
  const data = new TextEncoder().encode("consistent test");
  const hash1 = await computeSha256Bytes(data);
  const hash2 = await computeSha256Bytes(data);
  assertEquals(hash1, hash2, "Same input should produce same hash");
});

// ============================================================
// Run tests
// ============================================================
async function runTests() {
  console.log("Running zotero-attachments tests...\n");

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
  module.exports = { runTests, computeSha256Bytes, getMimeTypeFromName, checkPdfHeader };
}

// Run if executed directly
if (require.main === module) {
  runTests().then((result) => {
    process.exit(result.failed > 0 ? 1 : 0);
  });
}