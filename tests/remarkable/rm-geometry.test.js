import { describe, expect, it, vi } from "vitest";
import createRmGeometry from "../../src/remarkable/rm-geometry.js";

describe("reMarkable geometry", () => {
  const sceneContent = { sceneInfo: { paperSize: [1875, 2652] } };

  it("fits A4 pages uniformly in the Paper Pro viewport", () => {
    const geometry = createRmGeometry({ debug: vi.fn() });
    const metric = geometry.resolve(sceneContent, { width: 595.276, height: 841.89 });

    expect(metric.width).toBeCloseTo(1875, 0);
    expect(metric.height).toBeCloseTo(2651.7846, 4);
    expect(metric.top).toBe(0);
    expect(metric.scaleY).toBeCloseTo(metric.scaleX, 8);
  });

  it("uses the v6 SceneInfo paper frame when available", () => {
    const geometry = createRmGeometry({ debug: vi.fn() });
    const metric = geometry.resolve(
      { sceneInfo: { paperSize: [1404, 1872] } },
      { width: 594, height: 792 }
    );

    expect(metric.profile.id).toBe("v6_scene_info");
    expect(metric.viewportWidth).toBe(1404);
    expect(metric.viewportHeight).toBe(1872);
    expect(metric.width).toBeCloseTo(1404, 8);
    expect(metric.height).toBeCloseTo(1872, 8);
    expect(metric.left).toBeCloseTo(-702, 8);
    expect(metric.top).toBe(0);
    expect(metric.scaleX).toBeCloseTo(metric.scaleY, 8);
  });

  it("fits shorter pages uniformly without adding a vertical scene offset", () => {
    const geometry = createRmGeometry({ debug: vi.fn() });
    const metric = geometry.resolve(sceneContent, { width: 594, height: 783 });

    expect(metric.width).toBeCloseTo(1875, 6);
    expect(metric.height).toBeCloseTo(2471.5909, 3);
    expect(metric.top).toBe(0);
    expect(metric.scaleY).toBeCloseTo(metric.scaleX, 8);
  });

  it("round-trips points through the letterboxed 594x783 page", () => {
    const geometry = createRmGeometry({ debug: vi.fn() });
    const pdf = { width: 594, height: 783 };
    const point = { x: 213, y: 521 };
    const rm = geometry.pdfToRm(sceneContent, pdf, point.x, point.y);
    const restored = geometry.rmToPdf(sceneContent, pdf, rm.x, rm.y);

    expect(restored.x).toBeCloseTo(point.x, 8);
    expect(restored.y).toBeCloseTo(point.y, 8);
  });

  it("swaps the calibrated scale axes for landscape pages without rotating coordinates", () => {
    const geometry = createRmGeometry({ debug: vi.fn() });
    const pdf = { width: 842, height: 595 };
    const point = { x: 213, y: 321 };
    const rm = geometry.pdfToRm(sceneContent, pdf, point.x, point.y, { flipY: true });
    const metric = geometry.resolve(sceneContent, pdf);

    expect(metric.width).toBeCloseTo(2652, 3);
    expect(metric.height).toBeCloseTo(1874.038, 3);
    expect(rm.x).toBeCloseTo(metric.left + point.x * metric.width / pdf.width, 8);
    expect(rm.y).toBeCloseTo(metric.top + metric.height - point.y * metric.height / pdf.height, 8);
    const restored = geometry.rmToPdf(sceneContent, pdf, rm.x, rm.y, { flipY: true });
    expect(restored.x).toBeCloseTo(point.x, 8);
    expect(restored.y).toBeCloseTo(point.y, 8);
  });

  it("allows a separate raw SceneInfo calibration for landscape pages", () => {
    const geometry = createRmGeometry({ debug: vi.fn() }, {
      portraitAnnotationScale: { x: 1875 / 1620, y: 2652 / 2160 },
      landscapeAnnotationScale: { x: 1, y: 1 },
    });
    const metric = geometry.resolve(
      { sceneInfo: { paperSize: [1404, 1872] } },
      { width: 842, height: 595 }
    );

    expect(metric.viewportWidth).toBe(1872);
    expect(metric.viewportHeight).toBe(1404);
    expect(metric.width).toBeCloseTo(1872, 8);
    expect(metric.height).toBeCloseTo(1322.850356, 6);
  });

  it("uses explicit rotated-page orientation over width and height", () => {
    const geometry = createRmGeometry({ debug: vi.fn() }, {
      portraitAnnotationScale: { x: 1875 / 1620, y: 2652 / 2160 },
      landscapeAnnotationScale: { x: 1, y: 1 },
    });
    const metric = geometry.resolve(
      { sceneInfo: { paperSize: [1404, 1872] } },
      { width: 600, height: 800, rotation: 90, landscape: true }
    );
    expect(metric.viewportWidth).toBe(1872);
    expect(metric.viewportHeight).toBe(1404);
  });

  it("uses the raw exchanged SceneInfo frame for landscape pages", () => {
    const geometry = createRmGeometry({ debug: vi.fn() }, {
      portraitAnnotationScale: { x: 1875 / 1620, y: 2652 / 2160 },
      landscapeAnnotationScale: { x: 1, y: 1 },
      landscapeOffset: { x: 0, y: 0 },
    });
    const metric = geometry.resolve(
      { sceneInfo: { paperSize: [1404, 1872] } },
      { width: 841.8898, height: 595.2756, landscape: true }
    );
    expect(metric.viewportWidth).toBeCloseTo(1872, 6);
    expect(metric.viewportHeight).toBeCloseTo(1404, 6);
    expect(metric.width).toBeCloseTo(1872, 6);
    expect(metric.height).toBeCloseTo(1323.6363, 4);
    expect(metric.top).toBe(0);
  });

  it("matches the independently paired landscape annotation centers", () => {
    const geometry = createRmGeometry({ debug: vi.fn() }, {
      portraitAnnotationScale: { x: 1875 / 1620, y: 2652 / 2160 },
      landscapeAnnotationScale: {
        x: 1876.771672196906 / 1404,
        y: 2654.2945713496797 / 1872,
      },
      landscapeOffset: { x: -1.3432686275114065, y: -5.386692006780322 },
    });
    const content = { sceneInfo: { paperSize: [1404, 1872] } };
    const pdf = { width: 841.8898, height: 595.2756, landscape: true };
    const metric = geometry.resolve(content, pdf);
    const center = geometry.pdfToRm(
      content,
      pdf,
      (72.951 + 301.295) / 2,
      (507.664 + 518.929) / 2,
      { flipY: true }
    );

    expect(metric.viewportWidth).toBeCloseTo(2654.2945713, 6);
    expect(metric.viewportHeight).toBeCloseTo(1876.7716722, 6);
    expect(metric.width).toBeCloseTo(2654.291437, 6);
    expect(metric.height).toBeCloseTo(1876.7716722, 6);
    expect(metric.left).toBeCloseTo(-1328.488987, 6);
    expect(metric.top).toBeCloseTo(-5.386692, 6);
    expect(center.x).toBeCloseTo((-1103.0508314851702 - 374.0143879058394) / 2, 2);
    expect(center.y).toBeCloseTo((234.347677937556 + 271.8027401806976) / 2, 4);
  });

  it("supports the vertical flip required for highlight annotations", () => {
    const geometry = createRmGeometry({ debug: vi.fn() });
    const pdf = { width: 594, height: 783 };
    const metric = geometry.resolve(sceneContent, pdf);

    expect(geometry.pdfToRm(sceneContent, pdf, 0, 0, { flipY: true }).y)
      .toBeCloseTo(metric.top + metric.height, 8);
    expect(geometry.pdfToRm(sceneContent, pdf, 0, pdf.height, { flipY: true }).y)
      .toBeCloseTo(metric.top, 8);
    expect(geometry.rmToPdf(sceneContent, pdf, 0, metric.top + metric.height, { flipY: true }).y)
      .toBeCloseTo(0, 8);
    expect(geometry.rmToPdf(sceneContent, pdf, 0, metric.top, { flipY: true }).y)
      .toBeCloseTo(pdf.height, 8);
  });
});
