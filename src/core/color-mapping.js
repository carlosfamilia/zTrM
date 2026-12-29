/**
 * Shared semantic color mapping for Zotero annotations and reMarkable v6.
 * RM uses separate numeric ID spaces for glyphs, lines, and highlighters;
 * those format-specific IDs are kept at the edges of one semantic palette.
 */
(function installZtrmColorMapping(global) {
  const colors = [
    { name: "black", hex: "#000000", rgb: [0, 0, 0], ids: { glyph: [0], line: [15, 17, 0], highlighter: [] } },
    { name: "gray", hex: "#aaaaaa", rgb: [156, 163, 175], ids: { glyph: [1, 8], line: [8, 16, 1], highlighter: [1, 8] } },
    { name: "white", hex: "#ffffff", rgb: [255, 255, 255], ids: { glyph: [2], line: [2], highlighter: [] } },
    { name: "yellow", hex: "#ffd400", rgb: [253, 224, 71], ids: { glyph: [3, 9, 13], line: [3, 9, 13], highlighter: [3, 13] } },
    { name: "green", hex: "#5fb236", rgb: [22, 163, 74], ids: { glyph: [4, 10], line: [4, 10], highlighter: [4, 10] } },
    { name: "blue", hex: "#2ea8e5", rgb: [116, 210, 232], rgbAliases: [[190, 234, 254]], ids: { glyph: [6, 11, 14], line: [5, 11, 14, 18, 6], highlighter: [6, 14] } },
    { name: "red", hex: "#ff6666", rgb: [239, 68, 68], ids: { glyph: [7], line: [7], highlighter: [7] } },
    { name: "magenta", hex: "#e56eee", rgb: [229, 110, 238], ids: { glyph: [12], line: [12], highlighter: [12] } },
    // reMarkable uses the same native purple/magenta pen slot for these
    // closely related colors; preserve the Zotero RGB value in the scene
    // color field so the visual color remains distinct on round-trip.
    { name: "purple", hex: "#a28ae5", rgb: [162, 138, 229], ids: { glyph: [12], line: [12], highlighter: [12] } },
    { name: "pink", hex: "#ec4899", rgb: [236, 72, 153], ids: { glyph: [5], line: [], highlighter: [5] } },
    { name: "orange", hex: "#f19837", rgb: [255, 195, 140], ids: { glyph: [15], line: [15], highlighter: [15] } },
  ];

  const clamp = value => Math.max(0, Math.min(255, Number(value) || 0));
  const rgbValue = color => ({ r: clamp(color?.r), g: clamp(color?.g), b: clamp(color?.b) });
  const distance = (a, b) => Math.hypot(a.r - b[0], a.g - b[1], a.b - b[2]);

  function fromId(id, kind = "line") {
    const numericId = Number(id);
    return colors.find(color => color.ids[kind]?.includes(numericId))?.hex || null;
  }

  function fromRgb(rgb, kind = "line") {
    if (!rgb) return null;
    const value = rgbValue(rgb);
    return colors
      .filter(color => kind !== "highlighter" || color.ids.highlighter.length)
      .reduce((best, color) => {
        const currentDistance = [color.rgb, ...(color.rgbAliases || [])]
          .reduce((bestDistance, paletteRgb) => Math.min(bestDistance, distance(value, paletteRgb)), Infinity);
        return currentDistance < best.distance
          ? { hex: color.hex, distance: currentDistance }
          : best;
      }, { hex: colors[0].hex, distance: Infinity }).hex;
  }

  function toRm(color, kind = "line") {
    const normalized = String(color || "").trim().toLowerCase();
    const selected = colors.reduce((best, candidate) => {
      const parsed = normalized.match(/^#([0-9a-f]{6})$/);
      const value = parsed
        ? { r: parseInt(parsed[1].slice(0, 2), 16), g: parseInt(parsed[1].slice(2, 4), 16), b: parseInt(parsed[1].slice(4, 6), 16) }
        : rgbValue(null);
      const currentDistance = normalized === candidate.hex ? 0 : distance(value, candidate.rgb);
      return currentDistance < best.distance
        ? { color: candidate, distance: currentDistance }
        : best;
    }, { color: colors[0], distance: Infinity }).color;
    const ids = selected.ids[kind]?.length ? selected.ids[kind] : selected.ids.line;
    return { id: ids[ids.length - 1] ?? 0, name: selected.name, rgb: selected.rgb.slice(), hex: selected.hex };
  }

  global.zTrMColorMapping = Object.freeze({
    colors: Object.freeze(colors.map(color => Object.freeze({ ...color }))),
    fromId,
    fromRgb,
    toRm,
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
