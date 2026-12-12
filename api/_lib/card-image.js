// Turns any picture of a card (issuer product shot, screenshot, phone photo of a flat card) into clean,
// uniform card art: finds the card, crops away background and shadow, squares it to the ISO card ratio,
// and exports WebP at two widths. It never upscales: art narrower than a display needs is reported as
// low resolution so the front end can treat it differently instead of blowing it up.
import sharp from 'sharp';

export const CARD_RATIO = 85.6 / 53.98;      // ISO/IEC 7810 ID-1, about 1.586
export const SIZES = [1200, 480];            // stored widths; the largest one is capped at the source width
export const MIN_WIDTH = 240;                // below this the art is not worth keeping
export const HI_RES_WIDTH = 680;             // big card view: 340 CSS px at 2x
const ANALYSIS_WIDTH = 600;

sharp.cache(false);

// Bounding box of the card on a small copy of the image, as fractions of the full image.
async function findCard(img) {
  const { data, info } = await img.clone()
    .resize({ width: ANALYSIS_WIDTH, height: ANALYSIS_WIDTH, fit: 'inside', withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const px = (x, y) => (y * w + x) * 4;

  // Transparent background (common for issuer PNGs): the card is whatever is opaque.
  const cornerAlpha = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]].map(([x, y]) => data[px(x, y) + 3]);
  const transparentBg = cornerAlpha.filter(a => a < 32).length >= 3;

  // Otherwise the background colour is the median of the outer 2% frame.
  let bg = [255, 255, 255];
  if (!transparentBg) {
    const samples = [[], [], []];
    const m = Math.max(1, Math.round(Math.min(w, h) * 0.02));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= m && x < w - m && y >= m && y < h - m) continue;
      const i = px(x, y); for (let c = 0; c < 3; c++) samples[c].push(data[i + c]);
    }
    bg = samples.map(s => s.sort((a, b) => a - b)[s.length >> 1]);
  }
  const isCard = i => transparentBg
    ? data[i + 3] >= 128
    : data[i + 3] >= 128 && Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > 34;

  const rows = new Float64Array(h), cols = new Float64Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isCard(px(x, y))) { rows[y]++; cols[x]++; }
  // A row or column belongs to the card when at least half as much of it is card as in the fullest one.
  // Drop shadows fade out and fall under that line; rounded corners stay above it.
  const span = (arr, len) => {
    const max = Math.max(...arr);
    if (max < len * 0.02) return null;
    let a = 0, b = arr.length - 1;
    while (a < b && arr[a] < max * 0.5) a++;
    while (b > a && arr[b] < max * 0.5) b--;
    return [a, b + 1];
  };
  const ys = span(rows, w), xs = span(cols, h);
  if (!ys || !xs) return null;
  let [top, bottom] = ys, [left, right] = xs;
  if (!transparentBg) {
    // A heavy shadow can pass the 50% test along one side. A shadow fades out; the card's own edge is
    // a sharp step. So snap each side to the sharpest step within 15% of where it landed.
    const lum = (x, y) => { const i = px(x, y); return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; };
    const step = (pos, horizontal) => {
      // mean |difference| between line pos-1 and pos, over the middle 60% of the card
      const [a, b] = horizontal ? [left, right] : [top, bottom];
      const from = Math.round(a + (b - a) * 0.2), to = Math.round(b - (b - a) * 0.2);
      let s = 0;
      for (let k = from; k < to; k++) s += horizontal ? Math.abs(lum(k, pos) - lum(k, pos - 1)) : Math.abs(lum(pos, k) - lum(pos - 1, k));
      return s / Math.max(1, to - from);
    };
    const snap = (edge, size, limit, horizontal) => {
      const reach = Math.round(size * 0.15);
      let best = edge, bestVal = -1;
      for (let p = Math.max(1, edge - reach); p <= Math.min(limit - 1, edge + reach); p++) {
        const v = step(p, horizontal);
        if (v > bestVal) { bestVal = v; best = p; }
      }
      return bestVal >= 8 ? best : edge;       // no clear step: keep the first estimate
    };
    const hgt = bottom - top, wid = right - left;
    top = snap(top, hgt, h, true); bottom = snap(bottom, hgt, h, true);
    left = snap(left, wid, w, false); right = snap(right, wid, w, false);
    if (bottom - top < hgt * 0.6 || right - left < wid * 0.6) [top, bottom, left, right] = [ys[0], ys[1], xs[0], xs[1]];
  }
  return { left: left / w, top: top / h, width: (right - left) / w, height: (bottom - top) / h, transparentBg };
}

function ratioOk(r) { return r >= 1.38 && r <= 1.82; }

export class ArtError extends Error {
  constructor(message, status = 422) { super(message); this.status = status; }
}

// Returns { variants: [{ width, height, buffer }], width, sourceWidth, sourceHeight, lowRes, rotated, detected }
export async function processCardImage(input) {
  let img = sharp(input, { failOn: 'error', limitInputPixels: 60e6, animated: false }).rotate();
  let meta;
  try { meta = await img.metadata(); } catch { throw new ArtError('That file is not an image this can read (PNG, JPEG, WebP, GIF or AVIF).'); }
  // metadata() reports pre-rotation size; take the post-rotation size from a flattened copy.
  const base = await img.toBuffer({ resolveWithObject: true });
  img = sharp(base.data);
  let W = base.info.width, H = base.info.height;
  const sourceWidth = W, sourceHeight = H;
  if (!W || !H) throw new ArtError('That image is empty.');

  // 1. Find the card and crop to it.
  let box = await findCard(img);
  let detected = false;
  if (box) {
    const cw = box.width * W, ch = box.height * H;
    const r = cw >= ch ? cw / ch : ch / cw;
    if (ratioOk(r) && Math.min(box.width, box.height) > 0.25) {
      detected = true;
      // Pull in 1% on every side to drop anti-aliased edges and the last of any shadow.
      const inset = 0.01;
      const left = Math.round((box.left + box.width * inset) * W), top = Math.round((box.top + box.height * inset) * H);
      const width = Math.round(box.width * (1 - 2 * inset) * W), height = Math.round(box.height * (1 - 2 * inset) * H);
      img = sharp(await img.extract({ left, top, width: Math.min(width, W - left), height: Math.min(height, H - top) }).toBuffer());
      W = Math.min(width, W - left); H = Math.min(height, H - top);
    }
  }
  if (!detected) {
    // No clean card edge (e.g. a white card on a white page): use the whole picture if its shape is card-like.
    const r = W >= H ? W / H : H / W;
    if (r < 1.2 || r > 2.2) {
      throw new ArtError(`Couldn't find a card in that image (it's ${W}×${H}). Use a straight-on picture of just the card, like the one on the issuer's product page.`);
    }
  }

  // 2. Vertical cards are turned on their side so every card fills the same horizontal frame.
  let rotated = false;
  if (H > W) {
    img = sharp(await img.rotate(-90).toBuffer());
    [W, H] = [H, W];
    rotated = true;
  }

  // 3. Square up to the exact card ratio (a small centred crop; no stretching).
  let cw = W, ch = Math.round(W / CARD_RATIO);
  if (ch > H) { ch = H; cw = Math.round(H * CARD_RATIO); }
  img = sharp(await img.extract({ left: (W - cw) >> 1, top: (H - ch) >> 1, width: cw, height: ch }).toBuffer());
  W = cw; H = ch;

  if (W < MIN_WIDTH) {
    throw new ArtError(`That card is only ${W} px wide once cropped. Find a larger image (at least ${HI_RES_WIDTH} px wide looks sharp everywhere).`);
  }

  // 4. Export. Never enlarge: the biggest variant is the source width when that's under 1200.
  const widths = [...new Set(SIZES.map(s => Math.min(s, W)))].sort((a, b) => b - a);
  const variants = [];
  for (const width of widths) {
    const height = Math.round(width / CARD_RATIO);
    const buffer = await img.clone()
      .resize({ width, height, fit: 'fill', kernel: 'lanczos3' })
      .webp({ quality: 88, alphaQuality: 90, effort: 5, smartSubsample: true })
      .toBuffer();
    variants.push({ width, height, buffer });
  }
  return { variants, width: widths[0], sourceWidth, sourceHeight, lowRes: widths[0] < HI_RES_WIDTH, rotated, detected };
}
