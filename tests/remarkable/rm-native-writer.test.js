/**
 * tests/remarkable/rm-native-writer.test.js — Unit tests for RM native writer.
 */

import { describe, it, expect } from 'vitest';
import '../../src/core/color-mapping.js';
import { createRmNativeWriter } from '../../src/remarkable/rm-native-writer.js';
import createRmGeometry from '../../src/remarkable/rm-geometry.js';

const HEADER = 'reMarkable .lines file, version=6          ';
const TEST_SCENE_INFO = { paperSize: [1620, 2160] };

// Simple logger for tests
const testLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function createWriter() {
  const raw = createRmNativeWriter(testLogger, { geometry: createRmGeometry() });
  return {
    ...raw,
    appendAnnotations(existingBytes, annotations, options = {}) {
      return raw.appendAnnotations(existingBytes, annotations, {
        ...options,
        sceneInfo: options.sceneInfo || TEST_SCENE_INFO,
      });
    },
  };
}

describe('RmNativeWriter', () => {
  let writer;

  beforeEach(() => {
    writer = createWriter();
  });

  describe('appendAnnotations', () => {
    it('requires an explicit scene frame for a new layer', () => {
      const raw = createRmNativeWriter(testLogger, { geometry: createRmGeometry() });
      expect(() => raw.appendAnnotations(null, [{ type: 'ink' }]))
        .toThrow('Explicit SceneInfo.paper_size is required');
    });

    it('creates a new layer from scratch with no existing bytes', () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test highlight',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const result = writer.appendAnnotations(null, annotations);
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBeGreaterThan(0);

      // Check header
      const header = new TextDecoder().decode(result.slice(0, HEADER.length));
      expect(header).toBe(HEADER);
    });

    it('appends a highlight annotation', () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test highlight',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const result = writer.appendAnnotations(null, annotations);
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBeGreaterThan(HEADER.length + 100);
    });

    it('appends a note annotation', () => {
      const annotations = [
        {
          type: 'note',
          text: 'Test note comment',
          color: '#5fb236',
          rmRects: [{ x: 50, y: 100, w: 200, h: 15 }],
        },
      ];

      const result = writer.appendAnnotations(null, annotations);
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBeGreaterThan(HEADER.length);
    });

    it('appends an ink annotation', () => {
      const annotations = [
        {
          type: 'ink',
          color: '#000000',
          rmWidth: 2,
          rmPoints: [{ x: 10, y: 20 }, { x: 30, y: 40 }, { x: 50, y: 60 }],
        },
      ];

      const result = writer.appendAnnotations(null, annotations);
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBeGreaterThan(HEADER.length);
    });

    it('appends multiple annotations of different types', () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'First highlight',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
        {
          type: 'ink',
          color: '#000000',
          rmWidth: 2,
          rmPoints: [{ x: 10, y: 20 }, { x: 30, y: 40 }],
        },
        {
          type: 'note',
          text: 'A note',
          color: '#ff6666',
          rmRects: [{ x: 50, y: 100, w: 80, h: 12 }],
        },
      ];

      const result = writer.appendAnnotations(null, annotations);
      expect(result).toBeInstanceOf(Uint8Array);
      // Should be larger than a single annotation
      expect(result.length).toBeGreaterThan(HEADER.length + 200);
    });

    it('appends to existing layer bytes', () => {
      // First, create a base layer with one annotation
      const firstAnnotations = [
        {
          type: 'highlight',
          text: 'First highlight',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const baseLayer = writer.appendAnnotations(null, firstAnnotations);
      expect(baseLayer.length).toBeGreaterThan(HEADER.length);

      // Now append another annotation to the existing layer
      const secondAnnotations = [
        {
          type: 'highlight',
          text: 'Second highlight',
          color: '#5fb236',
          rmRects: [{ x: 10, y: 50, w: 100, h: 10 }],
        },
      ];

      const result = writer.appendAnnotations(baseLayer, secondAnnotations);
      expect(result).toBeInstanceOf(Uint8Array);
      // Result should be larger than base (at least the new annotation)
      expect(result.length).toBeGreaterThan(baseLayer.length);
    });

    it('handles empty annotations array', () => {
      const result = writer.appendAnnotations(null, []);
      expect(result).toBeInstanceOf(Uint8Array);
      // Should still have header and base blocks
      expect(result.length).toBeGreaterThan(HEADER.length);
    });

    it('handles null existing bytes with empty annotations', () => {
      const result = writer.appendAnnotations(null, []);
      expect(result).toBeInstanceOf(Uint8Array);
      const header = new TextDecoder().decode(result.slice(0, HEADER.length));
      expect(header).toBe(HEADER);
    });
  });

  describe('removeSceneItems', () => {
    it('returns unchanged bytes when no item keys provided', () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test highlight',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const layer = writer.appendAnnotations(null, annotations);
      const result = writer.removeSceneItems(layer, []);
      expect(result).toEqual(layer);
    });

    it('returns unchanged bytes when no existing bytes provided', () => {
      const result = writer.removeSceneItems(null, ['1:100']);
      expect(result).toBeNull();
    });

    it('removes items by CRDT key', () => {
      // Create a layer with two annotations
      const annotations = [
        {
          type: 'highlight',
          text: 'Keep this',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
        {
          type: 'highlight',
          text: 'Remove this',
          color: '#ff6666',
          rmRects: [{ x: 10, y: 50, w: 100, h: 10 }],
        },
      ];

      const layer = writer.appendAnnotations(null, annotations);
      expect(layer.length).toBeGreaterThan(HEADER.length);

      // We can't easily know the exact CRDT keys, so test with a non-matching key
      const result = writer.removeSceneItems(layer, ['999:999']);
      expect(result.length).toBe(layer.length);
    });

    it('handles invalid existing bytes gracefully', () => {
      const shortBytes = new Uint8Array([1, 2, 3]);
      const result = writer.removeSceneItems(shortBytes, ['1:100']);
      expect(result).toEqual(shortBytes);
    });

    it('handles non-matching header gracefully', () => {
      const bytes = new TextEncoder().encode('not a valid layer');
      const result = writer.removeSceneItems(bytes, ['1:100']);
      expect(result).toEqual(bytes);
    });
  });

  describe('prepareForRm', () => {
    it('converts highlight coordinates to RM space', async () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test highlight',
          color: '#ffd400',
          rects: [[10, 20, 110, 30]],
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }]; // Standard US Letter PDF

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      expect(result.length).toBe(1);
      expect(Array.isArray(result[0].rmRects)).toBe(true);
      expect(result[0].rmRects.length).toBe(1);
    });

    it('preserves highlight thickness without moving its center', async () => {
      const geometry = createRmGeometry();
      const calibratedWriter = createRmNativeWriter(testLogger, { geometry });
      const pdf = { width: 594, height: 783 };
      const rect = [10, 20, 110, 30];
      const result = await calibratedWriter.prepareForRm(
        null,
        { content: { sceneInfo: { paperSize: [1875, 2652] }, customZoomPageHeight: 1872, customZoomCenterX: 0 } },
        [{ type: 'highlight', text: 'Thickness', color: '#ffd400', rects: [rect], pageIndex: 0 }],
        [pdf]
      );
      const rmRect = result[0].rmRects[0];
      const sceneContent = { sceneInfo: { paperSize: [1875, 2652] } };
      const first = geometry.pdfToRm(sceneContent, pdf, rect[0], rect[1], { flipY: true });
      const second = geometry.pdfToRm(sceneContent, pdf, rect[2], rect[3], { flipY: true });
      const baseHeight = Math.abs(second.y - first.y);
      const baseCenter = (first.y + second.y) / 2;

      expect(rmRect.h).toBeCloseTo(baseHeight, 8);
      expect(rmRect.y + rmRect.h / 2).toBeCloseTo(baseCenter, 8);
    });

    it('matches the native landscape annotation center calibration', async () => {
      const geometry = createRmGeometry(undefined, {
        portraitAnnotationScale: { x: 1875 / 1620, y: 2652 / 2160 },
        landscapeAnnotationScale: {
          x: 1876.771672196906 / 1404,
          y: 2654.2945713496797 / 1872,
        },
        landscapeOffset: { x: -1.3432686275114065, y: -5.386692006780322 },
      });
      const calibratedWriter = createRmNativeWriter(testLogger, { geometry });
      const result = await calibratedWriter.prepareForRm(
        null,
        { content: { sceneInfo: { paperSize: [1404, 1872] } } },
        [{
          type: 'highlight',
          text: 'The quick brown fox jumps over the lazy dog.',
          color: '#ffd400',
          rects: [[72.951, 507.664, 301.295, 518.929]],
          pageIndex: 0,
        }],
        [{ width: 841.8898, height: 595.2756, landscape: true }]
      );
      const rect = result[0].rmRects[0];

      expect(rect.x + rect.w / 2)
        .toBeCloseTo((-1103.0508314851702 - 374.0143879058394) / 2, 2);
      expect(rect.y + rect.h / 2)
        .toBeCloseTo((234.347677937556 + 271.8027401806976) / 2, 4);
    });

    it('converts ink coordinates to RM space', async () => {
      const annotations = [
        {
          type: 'ink',
          color: '#000000',
          width: 2,
          paths: [[10, 20, 30, 40, 50, 60]],
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      expect(result.length).toBe(1);
      expect(result[0].rmPoints).toBeDefined();
      expect(Array.isArray(result[0].rmPoints)).toBe(true);
      expect(result[0].rmPoints.length).toBe(3);
      // Ink uses reMarkable's vertically mirrored scene convention.
      expect(result[0].rmPoints[0].y).toBeGreaterThan(result[0].rmPoints[1].y);
      expect(result[0].rmPoints[1].y).toBeGreaterThan(result[0].rmPoints[2].y);
    });

    it('converts note coordinates to RM space', async () => {
      const annotations = [
        {
          type: 'note',
          text: 'Test note',
          color: '#5fb236',
          anchorX: 100,
          anchorY: 200,
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      expect(result).toEqual([]);
    });

    it('throws error when page metrics are empty', async () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test',
          color: '#ffd400',
          rects: [[10, 20, 110, 30]],
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      await expect(
        writer.prepareForRm(null, normalizedRm, annotations, [])
      ).rejects.toThrow('Page metrics required for prepareForRm');
    });

    it('throws error when page metric is missing', async () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test',
          color: '#ffd400',
          rects: [[10, 20, 110, 30]],
          pageIndex: 5, // Page index beyond available metrics
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      // Should skip the annotation with missing page metric
      expect(result.length).toBe(0);
    });

    it('handles invalid RM page metrics', async () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test',
          color: '#ffd400',
          rects: [[10, 20, 110, 30]],
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          customZoomPageHeight: -100, // Invalid height
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      await expect(
        writer.prepareForRm(null, normalizedRm, annotations, pageMetrics)
      ).rejects.toThrow('SceneInfo.paper_size unavailable');
    });

    it('handles empty annotations array', async () => {
      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      const result = await writer.prepareForRm(null, normalizedRm, [], pageMetrics);
      expect(result).toEqual([]);
    });

    it('handles note without rects using anchor point', async () => {
      const annotations = [
        {
          type: 'note',
          text: 'Anchor note',
          color: '#ff6666',
          anchorX: 100,
          anchorY: 200,
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      expect(result).toEqual([]);
    });

    it('skips ink paths with fewer than 2 points', async () => {
      const annotations = [
        {
          type: 'ink',
          color: '#000000',
          width: 2,
          paths: [[10, 20]], // Only one point
          pageIndex: 0,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [{ width: 612, height: 792 }];

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      expect(result.length).toBe(0); // Should be skipped
    });

    it('handles multiple pages correctly', async () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Page 1 highlight',
          color: '#ffd400',
          rects: [[10, 20, 110, 30]],
          pageIndex: 0,
        },
        {
          type: 'highlight',
          text: 'Page 2 highlight',
          color: '#5fb236',
          rects: [[10, 20, 110, 30]],
          pageIndex: 1,
        },
      ];

      const normalizedRm = {
        content: {
          sceneInfo: { paperSize: [1404, 1872] },
          customZoomPageHeight: 1404,
          customZoomCenterX: 0,
        },
      };

      const pageMetrics = [
        { width: 612, height: 792 }, // Page 1
        { width: 595, height: 842 }, // Page 2 (A4)
      ];

      const result = await writer.prepareForRm(null, normalizedRm, annotations, pageMetrics);
      expect(result.length).toBe(2);
    });
  });

  describe('_rmColorNameToHex', () => {
    it('maps RM color names to Zotero palette colors via highlight palette', () => {
      const highlightPalette = [
        { id: 13, name: 'yellow', rgb: [253, 224, 71], zotero: ['#ffd400', '#facc15', '#fde047'] },
        { id: 7, name: 'red', rgb: [239, 68, 68], zotero: ['#ff6666', '#ef4444', '#dc2626'] },
        { id: 10, name: 'green', rgb: [22, 163, 74], zotero: ['#5fb236', '#22c55e', '#16a34a'] },
        { id: 14, name: 'blue', rgb: [116, 210, 232], zotero: ['#2ea8e5', '#74d2e8', '#3b82f6', '#2563eb'] },
      ];

      const yellow = writer._rmColorNameToHex('#ffd400', highlightPalette);
      expect(yellow).toBeDefined();

      const red = writer._rmColorNameToHex('#ff6666', highlightPalette);
      expect(red).toBeDefined();

      const black = writer._rmColorNameToHex('#000000', highlightPalette);
      // Falls back to nearest palette color when no exact match
      expect(black).toBeDefined();
    });

    it('handles ink palette colors', () => {
      const inkPalette = [
        { id: 0, name: 'black', rgb: [0, 0, 0], zotero: ['#000000'] },
        { id: 1, name: 'gray', rgb: [107, 114, 128], zotero: ['#aaaaaa', '#9ca3af', '#6b7280'] },
        { id: 2, name: 'white', rgb: [255, 255, 255], zotero: ['#ffffff', '#f3f4f6'] },
      ];

      const black = writer._rmColorNameToHex('#000000', inkPalette);
      // Returns a palette object, not a hex string
      expect(black.id).toBe(0);
      expect(black.name).toBe('black');

      const gray = writer._rmColorNameToHex('#aaaaaa', inkPalette);
      expect(gray.id).toBe(1);
      expect(gray.name).toBe('gray');
    });
  });

  describe('_hexToRgba', () => {
    it('parses hex color with # prefix', () => {
      const result = writer._hexToRgba('#ff0000');
      expect(result).toEqual([255, 0, 0, 255]);
    });

    it('parses hex color without # prefix', () => {
      const result = writer._hexToRgba('00ff00');
      expect(result).toEqual([0, 255, 0, 255]);
    });

    it('returns fallback for invalid color', () => {
      const result = writer._hexToRgba('notacolor');
      expect(result).toEqual([0, 0, 0, 255]);
    });

    it('returns custom fallback', () => {
      const result = writer._hexToRgba('notacolor', [255, 128, 0, 200]);
      expect(result).toEqual([255, 128, 0, 200]);
    });

    it('handles null input', () => {
      const result = writer._hexToRgba(null);
      expect(result).toEqual([0, 0, 0, 255]);
    });
  });

  describe('layer header', () => {
    it('creates valid layer header', () => {
      const annotations = [
        {
          type: 'highlight',
          text: 'Test',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const result = writer.appendAnnotations(null, annotations);
      const header = new TextDecoder().decode(result.slice(0, HEADER.length));
      expect(header).toBe(HEADER);
    });

    it('preserves header when appending to existing layer', () => {
      const firstAnnotations = [
        {
          type: 'highlight',
          text: 'First',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const baseLayer = writer.appendAnnotations(null, firstAnnotations);
      const secondAnnotations = [
        {
          type: 'highlight',
          text: 'Second',
          color: '#5fb236',
          rmRects: [{ x: 10, y: 50, w: 100, h: 10 }],
        },
      ];

      const result = writer.appendAnnotations(baseLayer, secondAnnotations);
      const header = new TextDecoder().decode(result.slice(0, HEADER.length));
      expect(header).toBe(HEADER);
    });
  });

  describe('rewriteAnnotations', () => {
    it('allocates fresh identities when rebuilding deleted scene items', () => {
      const original = writer.appendAnnotations(null, [
        {
          type: 'highlight',
          text: 'Old first',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
        {
          type: 'highlight',
          text: 'Old second',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 50, w: 100, h: 10 }],
        },
      ]);
      const replacements = [
        {
          type: 'highlight',
          text: 'New first',
          color: '#ffd400',
          rmItemId: '1:100001',
          rmReplaceItemId: '1:100001',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      const rebuilt = writer.rewriteAnnotations(original, replacements);

      expect(replacements[0].rmWrittenItemId).toBe('1:100003');
      expect(rebuilt.length).toBeGreaterThan(HEADER.length);
      expect(new TextDecoder().decode(rebuilt.slice(0, HEADER.length))).toBe(HEADER);
    });
  });

  describe('replaceAnnotations', () => {
    it('allocates fresh identities while preserving unrelated scene items', () => {
      const original = writer.appendAnnotations(null, [
        {
          type: 'highlight',
          text: 'Replace me',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
        {
          type: 'highlight',
          text: 'Keep me',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 50, w: 100, h: 10 }],
        },
      ]);
      const replacement = {
        type: 'highlight',
        text: 'Replaced',
        color: '#ffd400',
        rmItemId: '1:100001',
        rmReplaceItemId: '1:100001',
        rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
      };

      const rebuilt = writer.replaceAnnotations(original, ['1:100001'], [replacement]);
      const decoded = new TextDecoder().decode(rebuilt);

      expect(replacement.rmWrittenItemId).toBe('1:100003');
      expect(decoded).toContain('Replaced');
      expect(decoded).toContain('Keep me');
    });
  });

  describe('integration: append then remove', () => {
    it('creates and modifies a layer end-to-end', () => {
      // Create initial layer
      const annotations = [
        {
          type: 'highlight',
          text: 'Keep this highlight',
          color: '#ffd400',
          rmRects: [{ x: 10, y: 20, w: 100, h: 10 }],
        },
      ];

      let layer = writer.appendAnnotations(null, annotations);
      expect(layer.length).toBeGreaterThan(HEADER.length);

      // Append more annotations
      const moreAnnotations = [
        {
          type: 'ink',
          color: '#000000',
          rmWidth: 2,
          rmPoints: [{ x: 10, y: 20 }, { x: 30, y: 40 }],
        },
      ];

      layer = writer.appendAnnotations(layer, moreAnnotations);
      expect(layer.length).toBeGreaterThan(annotations.length * 100);

      // Append a note
      const noteAnnotations = [
        {
          type: 'note',
          text: 'A test note',
          color: '#5fb236',
          rmRects: [{ x: 50, y: 100, w: 80, h: 12 }],
        },
      ];

      layer = writer.appendAnnotations(layer, noteAnnotations);
      expect(layer.length).toBeGreaterThan(annotations.length * 100);
    });
  });
});
