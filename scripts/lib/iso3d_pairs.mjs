// scripts/lib/iso3d_pairs.mjs
//
// Reference pair images for Stage 1 iso3d PAID run outputs: every paid render
// ships the ORIGINAL input satellite tile beside it, so the delivered output
// can always be compared against the ground truth the model was conditioned on
// (input_image_0 = source tile, recorded as srcPath on the result).
//
// Layout matches the repo triptych row (scripts/post_render_verify.mjs):
// a 30px black label bar over two 512px square panels, left = ORIGINAL SAT,
// right = AI RENDER -> 1024x542 PNG. Both label columns carry the CELL ID
// (z<z>/<x>_<y>) and the STYLE NAME, e.g.
//   z15/5655_13120 | studioghibli | ORIGINAL SAT
//   z15/5655_13120 | studioghibli | AI RENDER (LIGHT-LEVELED)
// so a single pair image (or a crop of it) is self-identifying without the
// folder path. Under --light-normalize the batch writes a second pair per cell
// whose right panel is the light-leveled render; the left panel stays the raw
// original satellite tile in both.
//
// composeIso3dPairRgb is the pure core (unit tested in iso3d_smoke.mjs);
// composeIso3dPairBuf wraps it with sharp for PNG buffers and is wired into
// iso3d_batch.mjs, which writes <out>/pairs/<style>/z<z>/<x>_<y>.png for every
// produced render and records pairPath (and lightPairPath) in report.json.
import sharp from "sharp";

export const ISO3D_PAIR_PANEL_SIZE = 512;
export const ISO3D_PAIR_LABEL_HEIGHT = 30;
export const ISO3D_PAIR_LEFT_LABEL = "ORIGINAL SAT";
export const ISO3D_PAIR_RIGHT_LABEL = "AI RENDER";
export const ISO3D_PAIR_LIGHT_RIGHT_LABEL = "AI RENDER (LIGHT-LEVELED)";

/**
 * Pure core: place the satellite panel (left) and the render panel (right)
 * side by side. Both panels must have the same square size and be 3-channel
 * RGB ({ data, width, height }, 3 bytes per pixel).
 * Returns { data, width: 2 * panelSize, height, panelSize }.
 */
export function composeIso3dPairRgb({ satRgb, renderRgb } = {}) {
  if (!satRgb || !satRgb.data || !renderRgb || !renderRgb.data) {
    throw new Error("iso3d-pairs: missing rgb");
  }
  const w = satRgb.width, h = satRgb.height;
  if (!w || !h) throw new Error("iso3d-pairs: empty panel");
  if (renderRgb.width !== w || renderRgb.height !== h) {
    throw new Error(
      "iso3d-pairs: panel size mismatch " + w + "x" + h + " vs " + renderRgb.width + "x" + renderRgb.height
    );
  }
  const rowBytes = w * 3;
  if (satRgb.data.length < rowBytes * h || renderRgb.data.length < rowBytes * h) {
    throw new Error("iso3d-pairs: rgb buffer too short for panel size");
  }
  const data = new Uint8ClampedArray(rowBytes * 2 * h);
  for (let y = 0; y < h; y++) {
    const src = y * rowBytes;
    const dst = y * rowBytes * 2;
    data.set(satRgb.data.subarray(src, src + rowBytes), dst);
    data.set(renderRgb.data.subarray(src, src + rowBytes), dst + rowBytes);
  }
  return { data, width: w * 2, height: h, panelSize: w };
}

/**
 * Label bar texts for one pair: both columns are prefixed with
 * "<tileLabel> | <style>" (the cell id) when available, so the pair is
 * self-identifying (e.g. "z15/5655_13120 | studioghibli | ORIGINAL SAT").
 */
export function iso3dPairLabelTexts({
  tileLabel = "",
  style = "",
  leftLabel = ISO3D_PAIR_LEFT_LABEL,
  rightLabel = ISO3D_PAIR_RIGHT_LABEL,
} = {}) {
  const id = [String(tileLabel || "").trim(), String(style || "").trim()].filter(Boolean).join(" | ");
  const prefix = id ? id + " | " : "";
  return { leftText: prefix + leftLabel, rightText: prefix + rightLabel, id };
}

function xmlEscape(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]
  ));
}

/** Label bar SVG text: left column over the sat panel, right column over the render panel. */
export function pairLabelSvgString({
  width = ISO3D_PAIR_PANEL_SIZE * 2,
  height = ISO3D_PAIR_LABEL_HEIGHT,
  panelSize = ISO3D_PAIR_PANEL_SIZE,
  leftText = ISO3D_PAIR_LEFT_LABEL,
  rightText = ISO3D_PAIR_RIGHT_LABEL,
} = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="#000"/>` +
    `<text x="10" y="21" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="14" fill="#ffffff">${xmlEscape(leftText)}</text>` +
    `<text x="${panelSize + 10}" y="21" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="14" fill="#b8f5c8">${xmlEscape(rightText)}</text>` +
    `</svg>`;
}

/**
 * Buffer wrapper: decode the source satellite tile and the render, resize both
 * to panelSize x panelSize, compose sat | render and prepend the label bar
 * carrying the cell id (<tileLabel> | <style>) on both panels.
 * Returns { buf (PNG), width, height, panelSize, labelHeight, leftText, rightText }.
 */
export async function composeIso3dPairBuf({
  satBuf,
  renderBuf,
  panelSize = ISO3D_PAIR_PANEL_SIZE,
  style = "",
  leftLabel = ISO3D_PAIR_LEFT_LABEL,
  rightLabel = ISO3D_PAIR_RIGHT_LABEL,
  tileLabel = "",
} = {}) {
  if (!satBuf || !renderBuf) throw new Error("iso3d-pairs: missing input buffer");
  const P = Math.max(1, Math.trunc(panelSize));
  const decode = async (buf) => {
    const { data, info } = await sharp(buf)
      .removeAlpha()
      .resize(P, P, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new Error("iso3d-pairs: expected 3 channels, got " + info.channels);
    return { data, width: info.width, height: info.height };
  };
  const satRgb = await decode(satBuf);
  const renderRgb = await decode(renderBuf);
  const core = composeIso3dPairRgb({ satRgb, renderRgb });
  const W = core.width, H = core.height;
  const LH = ISO3D_PAIR_LABEL_HEIGHT;
  const { leftText, rightText } = iso3dPairLabelTexts({ tileLabel, style, leftLabel, rightLabel });
  const label = Buffer.from(pairLabelSvgString({
    width: W, height: LH, panelSize: P, leftText, rightText,
  }));
  const buf = await sharp(Buffer.from(core.data), {
    raw: { width: W, height: H, channels: 3 },
  })
    .extend({ top: LH, bottom: 0, left: 0, right: 0, background: { r: 0, g: 0, b: 0 } })
    .composite([{ input: label, top: 0, left: 0 }])
    .png()
    .toBuffer();
  return { buf, width: W, height: H + LH, panelSize: P, labelHeight: LH, leftText, rightText };
}
