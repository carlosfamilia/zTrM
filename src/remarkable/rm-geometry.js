/**
 * Paper Pro PDF/native-scene calibration.
 *
 * v6 scene files carry their actual native frame in SceneInfo.paper_size.
 * Geometry is intentionally metadata-only; there is no device/profile
 * fallback because that would silently misplace annotations.
 */
function createRmGeometry(logger, options = {}) {
  const portraitAnnotationScale = options.portraitAnnotationScale || { x: 1, y: 1 };
  const portraitScaleX = Number(portraitAnnotationScale.x);
  const portraitScaleY = Number(portraitAnnotationScale.y);
  const landscapeAnnotationScale = options.landscapeAnnotationScale || portraitAnnotationScale;
  const landscapeScaleX = Number(landscapeAnnotationScale.x);
  const landscapeScaleY = Number(landscapeAnnotationScale.y);
  const landscapeOffset = options.landscapeOffset || { x: 0, y: 0 };
  const landscapeOffsetX = Number(landscapeOffset.x || 0);
  const landscapeOffsetY = Number(landscapeOffset.y || 0);
  if (!(portraitScaleX > 0) || !(portraitScaleY > 0)) {
    throw new Error("Explicit portrait annotation scene scale is invalid");
  }
  if (!(landscapeScaleX > 0) || !(landscapeScaleY > 0)) {
    throw new Error("Explicit landscape annotation scene scale is invalid");
  }
  function getProfile() {
    return {
      id: portraitScaleX === 1 && portraitScaleY === 1
        ? "v6_scene_info"
        : "v6_scene_info_calibrated",
    };
  }

  function resolve(content, pdfMetric) {
    const scenePaperSize = content?.sceneInfo?.paperSize;
    if (scenePaperSize?.length !== 2 ||
        !(Number(scenePaperSize[0]) > 0) || !(Number(scenePaperSize[1]) > 0)) {
      throw new Error("v6 SceneInfo.paper_size is required for annotation geometry");
    }
    const profile = {
      id: portraitScaleX === 1 && portraitScaleY === 1
        ? "v6_scene_info"
        : "v6_scene_info_calibrated",
      coordinateWidth: 0,
      coordinateHeight: 0,
      centerX: 0,
      topOffset: 0,
    };
    const pdfWidth = Number(pdfMetric.width);
    const pdfHeight = Number(pdfMetric.height);
    const landscape = pdfMetric.landscape === true
      ? true
      : pdfMetric.landscape === false
        ? false
        : pdfWidth > pdfHeight;
    const sceneScaleX = landscape ? landscapeScaleX : portraitScaleX;
    const sceneScaleY = landscape ? landscapeScaleY : portraitScaleY;
    profile.coordinateWidth = Number(scenePaperSize[0]) * sceneScaleX;
    profile.coordinateHeight = Number(scenePaperSize[1]) * sceneScaleY;
    // Landscape pages use the native scene dimensions with their fitted axes
    // exchanged: 2652 wide × 1875 high on Paper Pro. Coordinates themselves
    // remain in the PDF X/Y order; only the metric/scales change.
    const viewportWidth = landscape ? profile.coordinateHeight : profile.coordinateWidth;
    const viewportHeight = landscape ? profile.coordinateWidth : profile.coordinateHeight;
    const baseScale = Math.min(viewportWidth / pdfWidth, viewportHeight / pdfHeight);
    const scaleX = baseScale;
    const scaleY = baseScale;
    const width = pdfWidth * scaleX;
    const height = pdfHeight * scaleY;
    const left = profile.centerX - width / 2 + (landscape ? landscapeOffsetX : 0);
    // The PDF page is top-anchored in the annotation scene. Do not center a
    // shorter page inside the native viewport: that adds a false Y offset
    // when the PDF aspect ratio differs from the canvas.
    const top = profile.topOffset + (landscape ? landscapeOffsetY : 0);
    return {
      profile,
      width,
      height,
      left,
      top,
      scale: scaleX,
      scaleX,
      scaleY,
      viewportWidth,
      viewportHeight,
    };
  }

  function pdfToRm(content, pdfMetric, x, y, options = {}) {
    const metric = resolve(content, pdfMetric);
    const flipY = options.flipY === true;
    return {
      x: metric.left + Number(x) * metric.width / Number(pdfMetric.width),
      y: flipY
        ? metric.top + metric.height - Number(y) * metric.height / Number(pdfMetric.height)
        : metric.top + Number(y) * metric.height / Number(pdfMetric.height),
    };
  }

  function rmToPdf(content, pdfMetric, x, y, options = {}) {
    const metric = resolve(content, pdfMetric);
    const flipY = options.flipY === true;
    return {
      x: (Number(x) - metric.left) * Number(pdfMetric.width) / metric.width,
      y: flipY
        ? (metric.top + metric.height - Number(y)) * Number(pdfMetric.height) / metric.height
        : (Number(y) - metric.top) * Number(pdfMetric.height) / metric.height,
    };
  }

  function log(profile, pdfMetric, geometry, direction) {
    // Geometry is intentionally silent during normal sync. The conversion
    // itself remains unchanged; callers may still invoke this compatibility
    // hook without producing one log line per annotation.
  }

  return { getProfile, resolve, pdfToRm, rmToPdf, log };
}

if (typeof module !== "undefined" && module.exports) module.exports = createRmGeometry;
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createRmGeometry = createRmGeometry;
}
