/**
 * tests/zotero/zotero-annotations.test.js — Unit tests for Zotero annotations adapter.
 *
 * Tests pure annotation sanitization, canonical key computation, comment prefixing,
 * and sort index generation in isolation.
 */

// ============================================================
// Pure function tests (no Zotero dependency)
// These test the pure logic functions extracted from the adapter.
// ============================================================

const PLUGIN_COMMENT_PREFIX = "[zTrM-RM]";

/**
 * Extracted pure function for testing — mirrors _sanitizeRects from zotero-annotations.js
 */
function sanitizeRects(rects) {
  if (!Array.isArray(rects)) return [];

  const out = [];
  for (const rect of rects) {
    if (!Array.isArray(rect) || rect.length !== 4) continue;

    const [x1, y1, x2, y2] = rect.map(Number);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;

    // Ensure x1 <= x2 and y1 <= y2
    let fx1 = Math.min(x1, x2);
    let fy1 = Math.min(y1, y2);
    let fx2 = Math.max(x1, x2);
    let fy2 = Math.max(y1, y2);

    // Must have non-zero area
    if (fx2 - fx1 < 0.5 || fy2 - fy1 < 0.5) continue;

    out.push([fx1, fy1, fx2, fy2]);
  }

  return out;
}

/**
 * Extracted pure function for testing — mirrors _sanitizePaths from zotero-annotations.js
 */
function sanitizePaths(paths) {
  if (!Array.isArray(paths)) return [];

  const out = [];
  for (const path of paths) {
    if (!Array.isArray(path) || path.length < 4) continue;
    if (path.length % 2 !== 0) continue;

    const coords = path.map(Number);
    if (!coords.every(Number.isFinite)) continue;

    out.push(coords);
  }

  return out;
}

/**
 * Extracted pure function for testing — mirrors _prefixedComment from zotero-annotations.js
 */
function prefixedComment(text, sourceDocId, sourceType, idx) {
  const suffix = `${sourceType}:${idx}`;
  const base = `${PLUGIN_COMMENT_PREFIX} ${sourceDocId || "unknown"} ${suffix}`;
  if (!text) return base;
  return `${base}\n${text}`;
}

/**
 * Extracted pure function for testing — mirrors _isPluginAnnotationComment from zotero-annotations.js
 */
function isPluginAnnotationComment(comment) {
  if (!comment || typeof comment !== "string") return false;
  return comment.startsWith(PLUGIN_COMMENT_PREFIX);
}

/**
 * Extracted pure function for testing — mirrors _mkSortIndex from zotero-annotations.js
 */
function mkSortIndex(pageIndex, order) {
  const p = String(Math.max(0, Number(pageIndex) || 0)).padStart(5, "0");
  const i = String(Math.max(0, Number(order) || 0)).padStart(6, "0");
  return `${p}|${i}|00000`;
}

/**
 * Extracted pure function for testing — mirrors _canonicalHighlightKey from zotero-annotations.js
 */
function canonicalHighlightKey(ann) {
  if (!ann) return "";

  const rects = sanitizeRects(ann.rects);
  if (!rects.length) return "";

  return JSON.stringify({
    type: ann.type || "highlight",
    color: ann.color || "",
    text: ann.text || "",
    pageIndex: Math.max(0, Number(ann.pageIndex) || 0),
    rects,
  });
}

/**
 * Extracted pure function for testing — mirrors _canonicalInkKey from zotero-annotations.js
 */
function canonicalInkKey(ann) {
  if (!ann) return "";

  const paths = sanitizePaths(ann.paths);
  if (!paths.length) return "";

  return JSON.stringify({
    type: ann.type || "ink",
    color: ann.color || "",
    pageIndex: Math.max(0, Number(ann.pageIndex) || 0),
    width: ann.width || 0,
    paths,
  });
}

/**
 * Extracted pure function for testing — mirrors _canonicalNoteKey from zotero-annotations.js
 */
function canonicalNoteKey(ann) {
  if (!ann) return "";

  const rects = sanitizeRects(
    ann.rects || [[ann.anchorX, ann.anchorY, (ann.anchorX || 0) + 22, (ann.anchorY || 0) + 22]]
  );
  if (!rects.length) return "";

  return JSON.stringify({
    type: ann.type || "note",
    color: ann.color || "",
    comment: ann.comment || "",
    pageIndex: Math.max(0, Number(ann.pageIndex) || 0),
    rects,
  });
}

/**
 * Extracted pure function for testing — mirrors _canonicalKey from zotero-annotations.js
 */
function canonicalKey(ann) {
  if (!ann) return "";

  const type = ann.type || "highlight";
  if (type === "highlight") return canonicalHighlightKey(ann);
  if (type === "ink") return canonicalInkKey(ann);
  if (type === "note") return canonicalNoteKey(ann);
  return "";
}

/**
 * Extracted pure function for testing — mirrors _dedupeHighlightMarkerNotes from zotero-annotations.js
 */
function dedupeHighlightMarkerNotes(highlights, notes) {
  const highlightKeys = new Set();

  for (const h of highlights || []) {
    const text = String(h?.text || "").trim();
    if (!text) continue;

    const pageIndex = Math.max(0, Number(h?.pageIndex) || 0);
    highlightKeys.add(`${pageIndex}|${text}`);
  }

  return (notes || []).filter((note) => {
    const text = String(note?.text || note?.comment || "").trim();
    if (!text) return true;

    const pageIndex = Math.max(0, Number(note?.pageIndex) || 0);
    return !highlightKeys.has(`${pageIndex}|${text}`);
  });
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

function assertTrue(value, message) {
  assert(value === true, message || `Expected true, got ${value}`);
}

// ============================================================
// Tests: sanitizeRects (pure function)
// ============================================================
it("should return empty array for non-array input", () => {
  assertEquals(sanitizeRects(null), []);
  assertEquals(sanitizeRects(undefined), []);
  assertEquals(sanitizeRects("string"), []);
});

it("should return empty array for empty input", () => {
  assertEquals(sanitizeRects([]), []);
});

it("should filter out invalid rectangles (wrong length)", () => {
  const input = [[1, 2, 3]]; // Only 3 elements
  assertEquals(sanitizeRects(input), []);
});

it("should filter out rectangles with non-finite values", () => {
  const input = [[1, 2, NaN, 4]];
  assertEquals(sanitizeRects(input), []);
});

it("should normalize inverted coordinates", () => {
  const input = [[10, 10, 5, 20]]; // x2 < x1
  const result = sanitizeRects(input);
  assertEquals(result.length, 1);
  assertEquals(result[0], [5, 10, 10, 20]);
});

it("should filter out zero-area rectangles", () => {
  const input = [[1, 2, 1.3, 5]]; // x2 - x1 < 0.5
  assertEquals(sanitizeRects(input), []);
});

it("should accept valid rectangles", () => {
  const input = [[1, 2, 5, 10]];
  const result = sanitizeRects(input);
  assertEquals(result.length, 1);
  assertEquals(result[0], [1, 2, 5, 10]);
});

it("should accept multiple valid rectangles", () => {
  const input = [[1, 2, 5, 10], [20, 30, 40, 50]];
  const result = sanitizeRects(input);
  assertEquals(result.length, 2);
});

// ============================================================
// Tests: sanitizePaths (pure function)
// ============================================================
it("should return empty array for non-array input", () => {
  assertEquals(sanitizePaths(null), []);
  assertEquals(sanitizePaths(undefined), []);
});

it("should filter out paths with fewer than 4 coordinates", () => {
  assertEquals(sanitizePaths([[1, 2]]), []);
});

it("should filter out paths with odd number of coordinates", () => {
  assertEquals(sanitizePaths([[1, 2, 3]]), []);
});

it("should filter out paths with non-finite values", () => {
  assertEquals(sanitizePaths([[1, NaN, 3, 4]]), []);
});

it("should accept valid paths", () => {
  const input = [[1, 2, 3, 4, 5, 6]];
  const result = sanitizePaths(input);
  assertEquals(result.length, 1);
  assertEquals(result[0], [1, 2, 3, 4, 5, 6]);
});

// ============================================================
// Tests: prefixedComment (pure function)
// ============================================================
it("should create prefix without text", () => {
  const result = prefixedComment("", "zTrM", "highlight", 0);
  assertEquals(result, "[zTrM-RM] zTrM highlight:0");
});

it("should create prefix with text", () => {
  const result = prefixedComment("My note", "zTrM", "highlight", 0);
  assertEquals(result, "[zTrM-RM] zTrM highlight:0\nMy note");
});

it("should use 'unknown' for missing sourceDocId", () => {
  const result = prefixedComment("note", null, "ink", 1);
  assertEquals(result, "[zTrM-RM] unknown ink:1\nnote");
});

// ============================================================
// Tests: isPluginAnnotationComment (pure function)
// ============================================================
it("should return true for plugin-prefixed comment", () => {
  assertTrue(isPluginAnnotationComment("[zTrM-RM] zTrM highlight:0"));
  assertTrue(isPluginAnnotationComment("[zTrM-RM] something ink:1\nSome text"));
});

it("should return false for non-plugin comment", () => {
  assert(isPluginAnnotationComment("Regular note") === false);
  assert(isPluginAnnotationComment("[Zotero] Some annotation") === false);
});

it("should return false for empty/null input", () => {
  assert(isPluginAnnotationComment("") === false);
  assert(isPluginAnnotationComment(null) === false);
  assert(isPluginAnnotationComment(undefined) === false);
});

// ============================================================
// Tests: mkSortIndex (pure function)
// ============================================================
it("should create sort index for page 0, order 0", () => {
  assertEquals(mkSortIndex(0, 0), "00000|000000|00000");
});

it("should pad page index to 5 digits", () => {
  assertEquals(mkSortIndex(42, 100), "00042|000100|00000");
});

it("should pad order to 6 digits", () => {
  assertEquals(mkSortIndex(1, 999), "00001|000999|00000");
});

it("should handle negative values as zero", () => {
  assertEquals(mkSortIndex(-1, -5), "00000|000000|00000");
});

// ============================================================
// Tests: canonicalKey (pure function)
// ============================================================
it("should return empty string for null input", () => {
  assertEquals(canonicalKey(null), "");
  assertEquals(canonicalKey(undefined), "");
});

it("should compute highlight canonical key", () => {
  const ann = { type: "highlight", color: "#ffd400", text: "Hello world", pageIndex: 0, rects: [[1, 2, 5, 10]] };
  const result = canonicalKey(ann);
  assert(result !== "", "Should produce non-empty key");
  assertEquals(JSON.parse(result).type, "highlight");
});

it("should compute ink canonical key", () => {
  const ann = { type: "ink", color: "#000000", pageIndex: 1, width: 2, paths: [[1, 2, 3, 4]] };
  const result = canonicalKey(ann);
  assert(result !== "", "Should produce non-empty key");
  assertEquals(JSON.parse(result).type, "ink");
});

it("should compute note canonical key", () => {
  const ann = { type: "note", color: "#f59e0b", comment: "My note", pageIndex: 2, anchorX: 10, anchorY: 20 };
  const result = canonicalKey(ann);
  assert(result !== "", "Should produce non-empty key");
  assertEquals(JSON.parse(result).type, "note");
});

it("should produce same key for equivalent annotations", () => {
  const ann1 = { type: "highlight", color: "#ffd400", text: "Hello", pageIndex: 0, rects: [[1, 2, 5, 10]] };
  const ann2 = { type: "highlight", color: "#ffd400", text: "Hello", pageIndex: 0, rects: [[1, 2, 5, 10]] };
  assertEquals(canonicalKey(ann1), canonicalKey(ann2));
});

it("should produce different keys for different text", () => {
  const ann1 = { type: "highlight", color: "#ffd400", text: "Hello", pageIndex: 0, rects: [[1, 2, 5, 10]] };
  const ann2 = { type: "highlight", color: "#ffd400", text: "World", pageIndex: 0, rects: [[1, 2, 5, 10]] };
  assert(canonicalKey(ann1) !== canonicalKey(ann2), "Different text should produce different keys");
});

// ============================================================
// Tests: dedupeHighlightMarkerNotes (pure function)
// ============================================================
it("should return all notes when no highlights provided", () => {
  const notes = [{ text: "Note A" }, { text: "Note B" }];
  const result = dedupeHighlightMarkerNotes(null, notes);
  assertEquals(result.length, 2);
});

it("should return all empty-text notes", () => {
  const highlights = [{ text: "Highlight A", pageIndex: 0 }];
  const notes = [{ comment: "" }, { text: "   " }];
  const result = dedupeHighlightMarkerNotes(highlights, notes);
  assertEquals(result.length, 2);
});

it("should filter notes matching highlight text on same page", () => {
  const highlights = [{ text: "Highlighted text", pageIndex: 0 }];
  const notes = [
    { comment: "My note" }, // Keep — different text
    { text: "Highlighted text", pageIndex: 0 }, // Remove — matches highlight
  ];
  const result = dedupeHighlightMarkerNotes(highlights, notes);
  assertEquals(result.length, 1);
  assertEquals(result[0].comment, "My note");
});

it("should keep notes with same text on different pages", () => {
  const highlights = [{ text: "Same text", pageIndex: 0 }];
  const notes = [
    { text: "Same text", pageIndex: 1 }, // Keep — different page
  ];
  const result = dedupeHighlightMarkerNotes(highlights, notes);
  assertEquals(result.length, 1);
});

// ============================================================
// Run tests
// ============================================================
async function runTests() {
  console.log("Running zotero-annotations tests...\n");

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
  module.exports = {
    runTests,
    sanitizeRects,
    sanitizePaths,
    prefixedComment,
    isPluginAnnotationComment,
    mkSortIndex,
    canonicalKey,
    dedupeHighlightMarkerNotes,
  };
}

// Run if executed directly
if (require.main === module) {
  runTests().then((result) => {
    process.exit(result.failed > 0 ? 1 : 0);
  });
}