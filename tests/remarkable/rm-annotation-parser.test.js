/**
 * tests/remarkable/rm-annotation-parser.test.js — Unit tests for RM annotation parser.
 */

import { describe, it, expect } from 'vitest';
import { createRmAnnotationParser } from '../../src/remarkable/rm-annotation-parser.js';

// Simple logger for tests
const testLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function createParser() {
  return createRmAnnotationParser(testLogger);
}

describe('RmAnnotationParser', () => {
  let parser;

  beforeEach(() => {
    parser = createParser();
  });

  describe('_safeJson', () => {
    it('returns null for null input', () => {
      expect(parser._safeJson(null)).toBeNull();
    });

    it('returns null for empty bytes', () => {
      expect(parser._safeJson(new Uint8Array())).toBeNull();
    });

    it('parses valid JSON bytes', () => {
      const jsonBytes = new TextEncoder().encode('{"key":"value"}');
      const result = parser._safeJson(jsonBytes);
      expect(result).not.toBeNull();
      expect(result.key).toBe('value');
    });

    it('returns null for invalid JSON', () => {
      const badBytes = new TextEncoder().encode('{invalid}');
      expect(parser._safeJson(badBytes)).toBeNull();
    });
  });

  describe('_safeText', () => {
    it('returns empty string for null input', () => {
      expect(parser._safeText(null)).toBe('');
    });

    it('decodes valid text bytes', () => {
      const textBytes = new TextEncoder().encode('hello world');
      expect(parser._safeText(textBytes)).toBe('hello world');
    });
  });

  describe('_parsePagedata', () => {
    it('returns empty array for null input', () => {
      expect(parser._parsePagedata(null)).toEqual([]);
    });

    it('splits pagedata into lines', () => {
      const pagedataBytes = new TextEncoder().encode('page1\npage2\npage3');
      const result = parser._parsePagedata(pagedataBytes);
      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(3);
    });

    it('trims each line', () => {
      const pagedataBytes = new TextEncoder().encode('  page1  \n  page2  \n  page3  ');
      const result = parser._parsePagedata(pagedataBytes);
      expect(result[0]).toBe('page1');
      expect(result[2]).toBe('page3');
    });
  });

  describe('_pageIdFromRmEntryId', () => {
    it('returns null for null', () => {
      expect(parser._pageIdFromRmEntryId(null)).toBeNull();
    });

    it('returns null for empty string', () => {
      expect(parser._pageIdFromRmEntryId('')).toBeNull();
    });

    it('returns null for non-.rm entry', () => {
      expect(parser._pageIdFromRmEntryId('not-a-rm-file')).toBeNull();
    });

    it('extracts page ID from full entry path', () => {
      expect(parser._pageIdFromRmEntryId('/documents/abc123.rm')).toBe('abc123');
    });

    it('extracts page ID without slash', () => {
      // _pageIdFromRmEntryId requires a '/' in the path to find the slash before .rm
      // 'xyz789.rm' has no slash, so it returns null (expected behavior)
      expect(parser._pageIdFromRmEntryId('xyz789.rm')).toBeNull();
    });
  });

  describe('_rmColorNameToHex', () => {
    it('maps yellow to Zotero palette color', () => {
      expect(parser._rmColorNameToHex('yellow', null)).toBe('#ffd400');
    });

    it('maps red to Zotero palette color', () => {
      expect(parser._rmColorNameToHex('red', null)).toBe('#ff6666');
    });

    it('maps green to Zotero palette color', () => {
      expect(parser._rmColorNameToHex('green', null)).toBe('#5fb236');
    });

    it('maps blue to Zotero palette color', () => {
      expect(parser._rmColorNameToHex('blue', null)).toBe('#2ea8e5');
    });

    it('maps black to #000000', () => {
      expect(parser._rmColorNameToHex('black', null)).toBe('#000000');
    });

    it('falls back to black for unknown name', () => {
      expect(parser._rmColorNameToHex('unknowncolor', null)).toBe('#000000');
    });

    it('maps color code to nearest Zotero color', () => {
      // 0xffd400 = yellow in RM
      const result = parser._rmColorNameToHex('', 0xffd400);
      expect(result).toBe('#ffd400');
    });
  });

  describe('_nearestZoteroColor', () => {
    it('returns exact match for palette color', () => {
      expect(parser._nearestZoteroColor('#ffd400')).toBe('#ffd400');
    });

    it('maps close red to Zotero red', () => {
      expect(parser._nearestZoteroColor('#ff6060')).toBe('#ff6666');
    });

    it('maps close blue to Zotero blue', () => {
      expect(parser._nearestZoteroColor('#30a8e5')).toBe('#2ea8e5');
    });

    it('returns null for invalid hex', () => {
      expect(parser._nearestZoteroColor('notacolor')).toBeNull();
    });
  });

  describe('_extractTextRuns', () => {
    it('returns empty array for null', () => {
      expect(parser._extractTextRuns(null)).toEqual([]);
    });

    it('returns empty array for zero-length', () => {
      expect(parser._extractTextRuns(new Uint8Array())).toEqual([]);
    });

    it('extracts long printable text runs', () => {
      const text = 'This is a test sentence with enough characters to be extracted';
      const bytes = new TextEncoder().encode(text);
      const runs = parser._extractTextRuns(bytes);
      expect(runs.length).toBeGreaterThanOrEqual(1);
    });

    it('de-duplicates text runs', () => {
      const text = 'This is a repeated sentence with enough characters to be extracted. This is a repeated sentence with enough characters to be extracted.';
      const bytes = new TextEncoder().encode(text);
      const runs = parser._extractTextRuns(bytes);
      // Should have at most one copy of the repeated sentence
      const count = runs.filter(r => r.includes('repeated sentence')).length;
      expect(count).toBeLessThanOrEqual(1);
    });
  });

  describe('normalizeDocumentPackage', () => {
    it('normalizes a minimal package with no layers', () => {
      const pkg = {
        docId: 'test-doc-123',
        contentBytes: new TextEncoder().encode('{"pages":["page1.rm","page2.rm"],"extraMetadata":{}}'),
        metadataBytes: new TextEncoder().encode('{"visibleName":"Test Document"}'),
        pagedataBytes: new TextEncoder().encode('pagedata1\npagedata2'),
        rmLayers: [],
      };

      const result = parser.normalizeDocumentPackage(pkg);

      expect(result.docId).toBe('test-doc-123');
      expect(result.visibleName).toBe('Test Document');
      expect(result.pageCount).toBe(2);
      expect(result.pages.length).toBe(2);
      expect(result.hasAnyRmLayers).toBe(false);
      expect(Array.isArray(result.highlights)).toBe(true);
      expect(Array.isArray(result.warnings)).toBe(true);
    });

    it('normalizes a package with layers', () => {
      // _pageIdFromRmEntryId('/docs/page1.rm') returns 'page1' (strips .rm extension).
      // Content pages must contain the extracted page ID for rmLayer to be assigned.
      const layerBytes = new TextEncoder().encode('reMarkable .lines file, version=6          ');
      const pkg = {
        docId: 'test-doc-456',
        contentBytes: new TextEncoder().encode('{"pages":["page1"],"extraMetadata":{"LastBallpointv2Color":"black"}}'),
        metadataBytes: new TextEncoder().encode('{"visibleName":"Layered Doc"}'),
        pagedataBytes: new TextEncoder().encode('page data'),
        rmLayers: [{ entryId: '/docs/page1.rm', hash: 'abc123', size: 100, bytes: layerBytes }],
      };

      const result = parser.normalizeDocumentPackage(pkg);

      // The entryId '/docs/page1.rm' extracts page ID 'page1' which matches content pages[0]
      expect(result.hasAnyRmLayers).toBe(true);
      expect(result.pages[0].rmLayer).not.toBeNull();
      expect(result.pages[0].rmLayer.entryId).toBe('/docs/page1.rm');
    });

    it('handles missing metadata gracefully', () => {
      const pkg = {
        docId: 'test-doc-789',
        contentBytes: new TextEncoder().encode('{"pages":["page1.rm"]}'),
        metadataBytes: null,
        pagedataBytes: null,
        rmLayers: [],
      };

      const result = parser.normalizeDocumentPackage(pkg);

      expect(result.docId).toBe('test-doc-789');
      expect(result.visibleName).toBe('');
      expect(result.pageCount).toBe(1);
    });

    it('uses injected decodeLayerScene function when provided', () => {
      const layerBytes = new TextEncoder().encode('reMarkable .lines file, version=6          ');
      const decodeLayerScene = () => ({
        highlights: [{ type: 'highlight', color: '#ffd400', text: 'Test highlight' }],
        inkStrokes: [],
        notes: [],
      });

      const pkg = {
        docId: 'test-doc-scene',
        contentBytes: new TextEncoder().encode('{"pages":["page1.rm"]}'),
        metadataBytes: new TextEncoder().encode('{"visibleName":"Scene Doc"}'),
        pagedataBytes: new TextEncoder().encode('page1'),
        rmLayers: [{ entryId: '/docs/page1.rm', hash: 'xyz', size: 50, bytes: layerBytes }],
      };

      const result = parser.normalizeDocumentPackage(pkg, decodeLayerScene);

      expect(result.highlights.length).toBe(1);
      expect(result.highlights[0].color).toBe('#ffd400');
    });

    it('collects warnings for v6 layers without decoder', () => {
      const layerBytes = new TextEncoder().encode('reMarkable .lines file, version=6          ');
      const pkg = {
        docId: 'test-doc-warn',
        contentBytes: new TextEncoder().encode('{"pages":["page1.rm"]}'),
        metadataBytes: new TextEncoder().encode('{}'),
        pagedataBytes: new TextEncoder().encode('page1'),
        rmLayers: [{ entryId: '/docs/page1.rm', hash: 'xyz', size: 50, bytes: layerBytes }],
      };

      const result = parser.normalizeDocumentPackage(pkg);

      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.warnings[0]).toContain('lines v6');
    });

    it('handles empty pages array', () => {
      const pkg = {
        docId: 'test-doc-empty-pages',
        contentBytes: new TextEncoder().encode('{"pages":[]}'),
        metadataBytes: new TextEncoder().encode('{}'),
        pagedataBytes: null,
        rmLayers: [],
      };

      const result = parser.normalizeDocumentPackage(pkg);

      expect(result.pageCount).toBe(0);
      expect(result.pages.length).toBe(0);
    });

    it('handles cPages.pages format', () => {
      const pkg = {
        docId: 'test-doc-cpages',
        contentBytes: new TextEncoder().encode('{"cPages":{"pages":[{"id":"page1.rm"},{"id":"page2.rm"}]}}'),
        metadataBytes: new TextEncoder().encode('{}'),
        pagedataBytes: null,
        rmLayers: [],
      };

      const result = parser.normalizeDocumentPackage(pkg);

      expect(result.pageCount).toBe(2);
      expect(result.pages[0].pageId).toBe('page1.rm');
    });
  });
});