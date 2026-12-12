import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);
const sharp = require(process.env.SHARP_PATH || 'sharp');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RAW_TRANS_DIR = path.join(ROOT, 'raw_nb3_transparent');
const RAW_2X_DIR = path.join(ROOT, 'raw_nb3_2x');
const RAW_1X_DIR = path.join(ROOT, 'raw_nb3');
const OUT_MODEL_DIR = path.join(ROOT, 'public/model');
const OUT_PARTS_DIR = path.join(OUT_MODEL_DIR, 'parts');
const SCRATCH_DIR = path.join(ROOT, '.scratch');

fs.mkdirSync(OUT_PARTS_DIR, { recursive: true });
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

// Logical rig space stays 864x1152 (100% compatible with upstream Misakago/langcore-live2d-studio!)
// while ALL 47 exported PNG parts are native 2x (1728x2304 space) => 4x SSAA anti-aliasing!
const W1 = 864;
const H1 = 1152;
const SCALE = 2;
const W = W1 * SCALE; // 1728
const H = H1 * SCALE; // 2304
const MID_X = W / 2;  // 864

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function createEmpty(w = W, h = H) {
  return new PNG({ width: w, height: h });
}

function clonePng(src) {
  const out = new PNG({ width: src.width, height: src.height });
  src.data.copy(out.data);
  return out;
}

/**
 * Load a native RGBA transparent PNG and cleanly Lanczos3-scale to exact 2x (1728x2304)
 * with premultiplied-alpha-aware resampling (sharp handles alpha premultiplication automatically!)
 */
async function loadTransparent2x(filePath) {
  const buf = await sharp(filePath)
    .ensureAlpha()
    .resize(W, H, { kernel: 'lanczos3' })
    .png()
    .toBuffer();
  return PNG.sync.read(buf);
}

async function loadNativeRgba(filePath) {
  const buf = await sharp(filePath).ensureAlpha().png().toBuffer();
  return PNG.sync.read(buf);
}

async function loadResized2x(filePath) {
  const buf = await sharp(filePath)
    .resize(W, H, { kernel: 'lanczos3' })
    .ensureAlpha()
    .png()
    .toBuffer();
  return PNG.sync.read(buf);
}

/**
 * Soft Color-Unmixing Chroma-Green Keying — used ONLY for the 4 retained 2x green-screen layers
 * (unified one-piece mini-dress, floating wings, head bows, back ribbons, ears).
 */
function keyChromaGreenSoft(src, { mode = 'default', clearCornerWatermark = true } = {}) {
  const sw = src.width, sh = src.height;
  const out = clonePng(src);
  const bg = new Uint8Array(sw * sh);
  const greenExcess = (r, g, b) => g - Math.max(r, b);

  if (clearCornerWatermark) {
    const wmX = Math.floor(sw * 0.90);
    const wmY = Math.floor(sh * 0.93);
    for (let y = wmY; y < sh; y++) {
      for (let x = wmX; x < sw; x++) bg[y * sw + x] = 1;
    }
  }

  const queue = new Int32Array(sw * sh);
  let head = 0, tail = 0;
  const pushBg = (x, y) => {
    const p = y * sw + x;
    if (bg[p]) return;
    const i = p * 4;
    const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2];
    if (g > 110 && greenExcess(r, g, b) > 58) {
      bg[p] = 1;
      queue[tail++] = p;
    }
  };
  for (let x = 0; x < sw; x++) { pushBg(x, 0); pushBg(x, sh - 1); }
  for (let y = 0; y < sh; y++) { pushBg(0, y); pushBg(sw - 1, y); }
  while (head < tail) {
    const p = queue[head++];
    const x = p % sw, y = (p - x) / sw;
    if (x > 0) pushBg(x - 1, y);
    if (x + 1 < sw) pushBg(x + 1, y);
    if (y > 0) pushBg(x, y - 1);
    if (y + 1 < sh) pushBg(x, y + 1);
  }
  for (let p = 0; p < sw * sh; p++) {
    if (!bg[p]) {
      const i = p * 4;
      const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2];
      if (g > 135 && greenExcess(r, g, b) > 74) bg[p] = 1;
    }
  }

  const dist = new Uint8Array(sw * sh);
  dist.fill(255);
  for (let p = 0; p < sw * sh; p++) if (bg[p]) dist[p] = 0;
  for (let ring = 1; ring <= 3; ring++) {
    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        const p = y * sw + x;
        if (dist[p] !== 255) continue;
        if (
          dist[p - 1] === ring - 1 || dist[p + 1] === ring - 1 ||
          dist[p - sw] === ring - 1 || dist[p + sw] === ring - 1 ||
          (ring === 1 && (
            dist[p - sw - 1] === 0 || dist[p - sw + 1] === 0 ||
            dist[p + sw - 1] === 0 || dist[p + sw + 1] === 0
          ))
        ) {
          dist[p] = ring;
        }
      }
    }
  }

  for (let p = 0; p < sw * sh; p++) {
    const i = p * 4;
    if (bg[p]) {
      out.data[i] = out.data[i + 1] = out.data[i + 2] = out.data[i + 3] = 0;
      continue;
    }
    let r = out.data[i], g = out.data[i + 1], b = out.data[i + 2];
    const ring = dist[p];
    let fgGreenCap;
    if (mode === 'crimson') fgGreenCap = Math.min(r * 0.48, b * 1.02 + 5);
    else if (mode === 'lavender') fgGreenCap = Math.min(r, b) * 0.88;
    else if (mode === 'white') fgGreenCap = Math.min(b, (r + b) * 0.5 + 1);
    else fgGreenCap = Math.max(r, b);

    const ex = Math.max(0, g - fgGreenCap);
    let alpha = 1.0;

    if (ring <= 3 && ex > 1.5) {
      const denom = Math.max(85, 255 - Math.min(195, fgGreenCap));
      const bgFrac = clamp((ex - 1.5) / (denom * (ring === 1 ? 0.78 : ring === 2 ? 0.96 : 1.18)), 0, 1);
      alpha = 1 - bgFrac;
      if (alpha < 0.008) {
        out.data[i] = out.data[i + 1] = out.data[i + 2] = out.data[i + 3] = 0;
        continue;
      }
      const invA = 1 / Math.max(0.24, alpha);
      r = clamp(Math.round(r * invA), 0, 255);
      b = clamp(Math.round(b * invA), 0, 255);
      const cleanG =
        mode === 'crimson' ? Math.round(Math.min(r * 0.45, b * 1.00 + 4))
        : mode === 'lavender' ? Math.round(Math.min(r, b) * 0.86)
        : mode === 'white' ? Math.round((r + b) * 0.5)
        : Math.round(Math.min(g, Math.max(r, b)));
      g = clamp(Math.min(Math.round((g - (1 - alpha) * 255) * invA), cleanG), 0, 255);
    } else if (ex > 2) {
      g = clamp(Math.round(Math.min(g, fgGreenCap)), 0, 255);
    }

    out.data[i] = r;
    out.data[i + 1] = g;
    out.data[i + 2] = b;
    out.data[i + 3] = clamp(Math.round(alpha * 255), 0, 255);
  }

  const aCopy = new Uint8Array(sw * sh);
  for (let p = 0; p < sw * sh; p++) aCopy[p] = out.data[p * 4 + 3];
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const p = y * sw + x;
      if (aCopy[p] === 0) continue;
      if (aCopy[p - 1] < 16 && aCopy[p + 1] < 16 && aCopy[p - sw] < 16 && aCopy[p + sw] < 16) {
        out.data[p * 4 + 3] = 0;
      }
    }
  }
  return out;
}

/**
 * Iterative RGB Edge Color Bleeding (8px outward dilation into alpha=0 pixels).
 * Eliminates dark/grey WebGL2 bilinear & mipmap halos on BOTH light and dark backgrounds!
 */
function bleedEdgeRGB(png, iterations = 8) {
  const sw = png.width, sh = png.height;
  const known = new Uint8Array(sw * sh);
  for (let p = 0; p < sw * sh; p++) {
    if (png.data[p * 4 + 3] > 6) known[p] = 1;
  }
  const nextKnown = new Uint8Array(sw * sh);
  const tmpR = new Uint8Array(sw * sh);
  const tmpG = new Uint8Array(sw * sh);
  const tmpB = new Uint8Array(sw * sh);

  for (let iter = 0; iter < iterations; iter++) {
    nextKnown.set(known);
    let filled = 0;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const p = y * sw + x;
        if (known[p]) continue;
        let sr = 0, sg = 0, sb = 0, swt = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = y + oy;
          if (ny < 0 || ny >= sh) continue;
          for (let ox = -1; ox <= 1; ox++) {
            if (ox === 0 && oy === 0) continue;
            const nx = x + ox;
            if (nx < 0 || nx >= sw) continue;
            const np = ny * sw + nx;
            if (!known[np]) continue;
            const wt = (ox === 0 || oy === 0) ? 2 : 1;
            const ni = np * 4;
            sr += png.data[ni] * wt;
            sg += png.data[ni + 1] * wt;
            sb += png.data[ni + 2] * wt;
            swt += wt;
          }
        }
        if (swt > 0) {
          tmpR[p] = Math.round(sr / swt);
          tmpG[p] = Math.round(sg / swt);
          tmpB[p] = Math.round(sb / swt);
          nextKnown[p] = 1;
          filled++;
        }
      }
    }
    for (let p = 0; p < sw * sh; p++) {
      if (!known[p] && nextKnown[p]) {
        const i = p * 4;
        png.data[i] = tmpR[p];
        png.data[i + 1] = tmpG[p];
        png.data[i + 2] = tmpB[p];
      }
    }
    known.set(nextKnown);
    if (filled === 0) break;
  }
  return png;
}

function findBBox(png, minAlpha = 8) {
  let minX = png.width, minY = png.height, maxX = -1, maxY = -1;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      if (png.data[(y * png.width + x) * 4 + 3] >= minAlpha) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return { x: 0, y: 0, w: 4, h: 4 };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function copyRegion(src, predicate) {
  const out = createEmpty(src.width, src.height);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      if (!predicate(x, y)) continue;
      const i = (y * src.width + x) * 4;
      if (src.data[i + 3] === 0) continue;
      out.data[i] = src.data[i];
      out.data[i + 1] = src.data[i + 1];
      out.data[i + 2] = src.data[i + 2];
      out.data[i + 3] = src.data[i + 3];
    }
  }
  return out;
}

function alphaComposite(dst, src, dx = 0, dy = 0, opacity = 1) {
  const dw = dst.width, dh = dst.height;
  for (let y = 0; y < src.height; y++) {
    const ty = Math.round(y + dy);
    if (ty < 0 || ty >= dh) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = Math.round(x + dx);
      if (tx < 0 || tx >= dw) continue;
      const si = (y * src.width + x) * 4;
      const sa = (src.data[si + 3] / 255) * opacity;
      if (sa <= 0.001) continue;
      const di = (ty * dw + tx) * 4;
      const da = dst.data[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA > 0) {
        dst.data[di] = Math.round((src.data[si] * sa + dst.data[di] * da * (1 - sa)) / outA);
        dst.data[di + 1] = Math.round((src.data[si + 1] * sa + dst.data[di + 1] * da * (1 - sa)) / outA);
        dst.data[di + 2] = Math.round((src.data[si + 2] * sa + dst.data[di + 2] * da * (1 - sa)) / outA);
        dst.data[di + 3] = Math.round(outA * 255);
      }
    }
  }
}

function shiftPng(src, dx, dy) {
  const out = createEmpty(src.width, src.height);
  alphaComposite(out, src, dx, dy, 1);
  return out;
}

/**
 * Crop 2x full-canvas part aligned cleanly to integer 1x bounds, bleed edge RGB 8px, and save native 2x PNG.
 */
function cropAndSave2x(fullPng, id, pad1x = 8) {
  const raw2 = findBBox(fullPng, 4);
  const bx1 = Math.max(0, Math.floor(raw2.x / SCALE) - pad1x);
  const by1 = Math.max(0, Math.floor(raw2.y / SCALE) - pad1x);
  const bx2 = Math.min(W1, Math.ceil((raw2.x + raw2.w) / SCALE) + pad1x);
  const by2 = Math.min(H1, Math.ceil((raw2.y + raw2.h) / SCALE) + pad1x);
  const bw1 = Math.max(2, bx2 - bx1);
  const bh1 = Math.max(2, by2 - by1);

  const x0 = bx1 * SCALE, y0 = by1 * SCALE;
  const cw = bw1 * SCALE, ch = bh1 * SCALE;
  const cropped = new PNG({ width: cw, height: ch });
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((y0 + y) * W + (x0 + x)) * 4;
      const di = (y * cw + x) * 4;
      cropped.data[di] = fullPng.data[si];
      cropped.data[di + 1] = fullPng.data[si + 1];
      cropped.data[di + 2] = fullPng.data[si + 2];
      cropped.data[di + 3] = fullPng.data[si + 3];
    }
  }
  bleedEdgeRGB(cropped, 8);
  fs.writeFileSync(path.join(OUT_PARTS_DIR, `${id}.png`), PNG.sync.write(cropped));
  return {
    src: `./model/parts/${id}.png`,
    bounds: { x: bx1, y: by1, w: bw1, h: bh1 },
    rawBox1x: { x: raw2.x / SCALE, y: raw2.y / SCALE, w: raw2.w / SCALE, h: raw2.h / SCALE },
  };
}

function paintSupersampled(png, x0, y0, x1, y1, evalFn, samples = 4) {
  const sw = png.width, sh = png.height;
  const inv = 1 / samples;
  const inv2 = inv * inv;
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(sh - 1, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(sw - 1, Math.ceil(x1)); x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const res = evalFn(x + (sx + 0.5) * inv, y + (sy + 0.5) * inv);
          if (res && res[3] > 0) {
            sr += res[0] * res[3];
            sg += res[1] * res[3];
            sb += res[2] * res[3];
            sa += res[3];
          }
        }
      }
      if (sa > 0.002) {
        const i = (y * sw + x) * 4;
        const avgA = sa * inv2;
        const nr = clamp(Math.round(sr / sa), 0, 255);
        const ng = clamp(Math.round(sg / sa), 0, 255);
        const nb = clamp(Math.round(sb / sa), 0, 255);
        const da = png.data[i + 3] / 255;
        const combA = avgA + da * (1 - avgA);
        if (combA > 0) {
          png.data[i] = Math.round((nr * avgA + png.data[i] * da * (1 - avgA)) / combA);
          png.data[i + 1] = Math.round((ng * avgA + png.data[i + 1] * da * (1 - avgA)) / combA);
          png.data[i + 2] = Math.round((nb * avgA + png.data[i + 2] * da * (1 - avgA)) / combA);
          png.data[i + 3] = Math.round(combA * 255);
        }
      }
    }
  }
}

function sampleCubicCurve(p0, p1, p2, p3, steps = 40) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0];
    const y = mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1];
    pts.push([x, y, t]);
  }
  return pts;
}

function distToCurve(px, py, pts, radiusFn) {
  let bestSd = 1e9, bestT = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay, at] = pts[i], [bx, by, bt] = pts[i + 1];
    const vx = bx - ax, vy = by - ay;
    const len2 = vx * vx + vy * vy || 1e-6;
    const u = clamp(((px - ax) * vx + (py - ay) * vy) / len2, 0, 1);
    const d = Math.hypot(px - (ax + vx * u), py - (ay + vy * u));
    const t = at + (bt - at) * u;
    const sd = d - radiusFn(t);
    if (sd < bestSd) { bestSd = sd; bestT = t; }
  }
  return { sd: bestSd, t: bestT };
}

/**
 * 1. Merge First-Edition Slender Arms (`nb3_arms_slender.png`) with Hidden Medial Rounded Ball-Joint
 *    Shoulder Caps (`nb3_arms_wide_caps.png` strictly medial of the lace edge x1 >= 324 / x1 <= 540, y1 <= 485).
 *    Result: 100% dainty slender first-edition outer shoulders + zero blotches + +18..36px hidden medial shoulder overlap
 *    + white ruffled cuffs WITH tight horizontal red wrap strap (bow & hanging tails live BEHIND hands!).
 */
async function buildFirstEditionSlenderArms2x(slenderPath, wideCapsPath) {
  const slender = await loadTransparent2x(slenderPath);
  const wideCaps = await loadTransparent2x(wideCapsPath);
  const out = createEmpty(W, H);

  // Layer 1 (underneath): medial hidden rounded shoulder ball caps ONLY inside the dress-covered shoulder zone!
  for (let y = 386 * SCALE; y <= 490 * SCALE; y++) {
    const y1 = y / SCALE;
    const botFade = 1 - smoothstep(474, 490, y1);
    for (let x = 0; x < W; x++) {
      const x1 = x / SCALE;
      // Only take medial hidden shoulder region (well inward of the slender outer shoulder curve!)
      let mask = 0;
      if (x1 < 432) {
        mask = smoothstep(322, 330, x1) * botFade;
      } else {
        mask = (1 - smoothstep(534, 542, x1)) * botFade;
      }
      if (mask <= 0.005) continue;
      const i = (y * W + x) * 4;
      const sa = (wideCaps.data[i + 3] / 255) * mask;
      if (sa <= 0.005) continue;
      out.data[i] = wideCaps.data[i];
      out.data[i + 1] = wideCaps.data[i + 1];
      out.data[i + 2] = wideCaps.data[i + 2];
      out.data[i + 3] = Math.round(sa * 255);
    }
  }

  // Layer 2 (on top): 100% untouched dainty first-edition slender arms, cuffs with red wrap band & hands!
  alphaComposite(out, slender, 0, 0, 1);
  return out;
}

/**
 * 2. Build First-Edition Shorts-Free Inner Body & Slender Warm-Porcelain Legs from transparent `nb3_body_legs.png`:
 *    - Trims off the small side shoulder stumps at y1 = 365..475 (outside bodice) so our separate arms own the shoulders.
 *    - Adds subtle warm natural cast shadow directly under the ruffled mini-skirt hem (y1 = 868..942).
 */
async function buildFirstEditionBodyLegs2x(bodyLegsPath) {
  const raw = await loadTransparent2x(bodyLegsPath);
  const out = clonePng(raw);
  for (let y = 0; y < H; y++) {
    const y1 = y / SCALE;
    for (let x = 0; x < W; x++) {
      const x1 = x / SCALE;
      const i = (y * W + x) * 4;
      let a = out.data[i + 3];
      if (a === 0) continue;

      // Trim side shoulder stumps cleanly outside the white tank straps (y1 = 365..485)
      if (y1 >= 365 && y1 <= 495) {
        const distC = Math.abs(x1 - 431.5);
        const maxW = y1 < 415 ? 88 : 88 + (y1 - 415) * 0.22;
        if (distC > maxW) {
          const fade = 1 - smoothstep(maxW, maxW + 7, distC);
          a = Math.round(a * fade);
          out.data[i + 3] = a;
          if (a === 0) continue;
        }
      }

      // Subtle warm natural cast shadow directly below the mini-skirt hem
      if (y1 >= 868 && y1 <= 944) {
        const sh = smoothstep(868, 896, y1) * (1 - smoothstep(906, 942, y1)) * 0.11;
        out.data[i] = clamp(Math.round(out.data[i] * (1 - sh) + 216 * sh), 0, 255);
        out.data[i + 1] = clamp(Math.round(out.data[i + 1] * (1 - sh * 1.25) + 168 * sh * 1.25), 0, 255);
        out.data[i + 2] = clamp(Math.round(out.data[i + 2] * (1 - sh * 1.15) + 168 * sh * 1.15), 0, 255);
      }
    }
  }
  return out;
}

/**
 * 3. Build Clean 2x Pure Back Hair Curtain from user-provided transparent `nb3_back_hair_02.png` (2720x1530 RGBA):
 *    - Extracts tight non-empty hair bbox, gently clamps any faint residual green-screen edge spill
 *      (pure lavender hair always has g <= min(r, b) * 0.90), bleeds edge RGB 6px, then uniformly Lanczos3-scales
 *      and registers dead-center onto master_front.png (cx1=431.5, top y1=73.5, 1x width ~517px).
 */
async function buildFirstEditionBackHair2x(backHairTransPath) {
  const nativeRaw = await loadNativeRgba(backHairTransPath);
  const box = findBBox(nativeRaw, 8);
  const pad = 4;
  const x0 = Math.max(0, box.x - pad);
  const y0 = Math.max(0, box.y - pad);
  const cw = Math.min(nativeRaw.width - x0, box.w + pad * 2);
  const ch = Math.min(nativeRaw.height - y0, box.h + pad * 2);
  const sub = createEmpty(cw, ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((y0 + y) * nativeRaw.width + (x0 + x)) * 4;
      const di = (y * cw + x) * 4;
      const a = nativeRaw.data[si + 3];
      if (a === 0) continue;
      let r = nativeRaw.data[si];
      let g = nativeRaw.data[si + 1];
      let b = nativeRaw.data[si + 2];
      // Gentle lavender-safe de-spill on semi-transparent outer fringe (preserves 100% of lavender tones)
      const capG = Math.round(Math.min(r, b) * 0.90);
      if (g > capG + 4) {
        g = capG;
      }
      sub.data[di] = r;
      sub.data[di + 1] = g;
      sub.data[di + 2] = b;
      sub.data[di + 3] = a;
    }
  }
  bleedEdgeRGB(sub, 6);

  // Uniform scale fitting master_front.png back_hair silhouette (target 2x width ~1034px, cx1=431.5, top y1=73.5)
  const scale = 1034 / Math.max(1, box.w);
  const dstW = Math.max(2, Math.round(cw * scale));
  const dstH = Math.max(2, Math.round(ch * scale));
  const resizedBuf = await sharp(PNG.sync.write(sub))
    .resize(dstW, dstH, { kernel: 'lanczos3' })
    .ensureAlpha()
    .png()
    .toBuffer();
  const resized = PNG.sync.read(resizedBuf);
  const full = createEmpty(W, H);
  const localCx = (box.x - x0) + box.w * 0.5;
  const localTop = (box.y - y0);
  const placeX = Math.round(431.5 * SCALE - localCx * scale);
  const placeY = Math.round(73.5 * SCALE - localTop * scale);
  alphaComposite(full, resized, placeX, placeY, 1);
  return full;
}

/**
 * 4. ULTRA-HD 7-LAYER FIRST-EDITION EMERALD EYES FROM NATIVE RGBA TRANSPARENT MACRO PNG (`1152x864`)!
 *    ZERO chroma keying, ZERO green/magenta halo — pure native 8-bit alpha on lashes, crease & sclera!
 *    Each eye is ~430x335 native transparent pixels -> Lanczos3-downsampled 3.1x into 2x canvas!
 */
async function extractMacroTransparentEyes7Layer(macroEyesPath) {
  const src = await loadNativeRgba(macroEyesPath);
  const SW = src.width, SH = src.height;

  async function processSingleEye(isLeft) {
    const xStart = isLeft ? Math.floor(SW / 2) : 0;
    const xEnd = isLeft ? SW - 1 : Math.floor(SW / 2) - 1;

    // 1. Measure exact geometric iris ellipse (in nb3_eyes_macro.png, EVERY iris pixel has g - r >= 25!)
    let iMinX = SW, iMaxX = 0, iMinY = SH, iMaxY = 0;
    for (let y = 0; y < SH; y++) {
      for (let x = xStart; x <= xEnd; x++) {
        const i = (y * SW + x) * 4;
        if (src.data[i + 3] < 160) continue;
        const r = src.data[i], g = src.data[i + 1], b = src.data[i + 2];
        if (g - r > 22 && b - r > 14) {
          if (x < iMinX) iMinX = x; if (x > iMaxX) iMaxX = x;
          if (y < iMinY) iMinY = y; if (y > iMaxY) iMaxY = y;
        }
      }
    }
    const icx = (iMinX + iMaxX) * 0.5;
    const icy = (iMinY + iMaxY) * 0.5;
    const irx = (iMaxX - iMinX) * 0.505;
    const iry = (iMaxY - iMinY) * 0.505;

    // Local tight workspace around single eye
    const lx0 = Math.max(xStart, Math.floor(icx - 290));
    const ly0 = Math.max(0, Math.floor(icy - 230));
    const lx1 = Math.min(xEnd, Math.ceil(icx + 290));
    const ly1 = Math.min(SH - 1, Math.ceil(icy + 190));
    const lw = lx1 - lx0 + 1, lh = ly1 - ly0 + 1;
    const lcx = icx - lx0, lcy = icy - ly0;

    const creaseL = createEmpty(lw, lh);
    const lashUpL = createEmpty(lw, lh);
    const lashLoL = createEmpty(lw, lh);
    const scleraL = createEmpty(lw, lh);
    const irisL = createEmpty(lw, lh);
    const hlMainL = createEmpty(lw, lh);
    const hlSubL = createEmpty(lw, lh);

    const isDark = new Uint8Array(lw * lh);
    const isWhite = new Uint8Array(lw * lh);
    const isIrisMask = new Uint8Array(lw * lh);

    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const si = ((ly0 + y) * SW + (lx0 + x)) * 4;
        const a = src.data[si + 3];
        if (a < 4) continue;
        const r = src.data[si], g = src.data[si + 1], b = src.data[si + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const dx = (x - lcx) / irx, dy = (y - lcy) / iry;
        const dIris = Math.hypot(dx, dy);
        const isEmerald = g - r > 18 && b - r > 10;

        if (dIris < 1.03 && (isEmerald || (dIris < 0.94 && lum > 205 && sat < 32))) {
          isIrisMask[y * lw + x] = 1;
        }
        if (a > 120 && lum > 175 && sat < 50 && !isIrisMask[y * lw + x]) {
          isWhite[y * lw + x] = 1;
        }
        // Dark lash or crease: pure warm espresso/black strictly OUTSIDE iris!
        const insideIrisRim = dIris < 1.06 && y > lcy - iry * 0.94 && y < lcy + iry * 0.96;
        if (!isIrisMask[y * lw + x] && !isWhite[y * lw + x] && !isEmerald && lum < 175 && r >= g - 4) {
          if (!insideIrisRim || y <= lcy - iry * 0.93 || y >= lcy + iry * 0.95) {
            isDark[y * lw + x] = 1;
          }
        }
      }
    }

    // Connected components of isDark cleanly separate:
    // - floating double-eyelid crease (completely detached above upper lash!)
    // - thick arched upper lash with winged outer flicks
    // - delicate curved lower lash + tiny ticks below sclera
    const compId = new Int32Array(lw * lh).fill(-1);
    const comps = [];
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const p = y * lw + x;
        if (!isDark[p] || compId[p] !== -1) continue;
        const cid = comps.length;
        const q = [p];
        compId[p] = cid;
        let qi = 0, minY = lh, maxY = 0, sumYc = 0;
        while (qi < q.length) {
          const cur = q[qi++];
          const cx0 = cur % lw, cy0 = (cur - cx0) / lw;
          if (cy0 < minY) minY = cy0;
          if (cy0 > maxY) maxY = cy0;
          sumYc += cy0;
          for (const [nx, ny] of [
            [cx0 - 1, cy0], [cx0 + 1, cy0], [cx0, cy0 - 1], [cx0, cy0 + 1],
            [cx0 - 1, cy0 - 1], [cx0 + 1, cy0 - 1], [cx0 - 1, cy0 + 1], [cx0 + 1, cy0 + 1],
          ]) {
            if (nx < 0 || nx >= lw || ny < 0 || ny >= lh) continue;
            const np = ny * lw + nx;
            if (isDark[np] && compId[np] === -1) { compId[np] = cid; q.push(np); }
          }
        }
        comps.push({ cid, size: q.length, minY, maxY, avgY: sumYc / q.length, pixels: q });
      }
    }

    comps.sort((a, b) => b.size - a.size);
    const mainUpperCid = comps[0]?.cid ?? -1;

    for (const c of comps) {
      if (c.size < 12) continue;
      let target;
      if (c.cid === mainUpperCid) {
        target = lashUpL;
      } else if (c.avgY < lcy - iry * 0.90 && c.maxY < lcy - iry * 0.45) {
        target = creaseL;
      } else if (c.avgY > lcy + iry * 0.45) {
        target = lashLoL;
      } else {
        target = lashUpL;
      }
      for (const p of c.pixels) {
        const x = p % lw, y = (p - x) / lw;
        const dst = (target === lashUpL && y > lcy + iry * 0.85) ? lashLoL : target;
        const si = ((ly0 + y) * SW + (lx0 + x)) * 4;
        const di = p * 4;
        dst.data[di] = src.data[si];
        dst.data[di + 1] = src.data[si + 1];
        dst.data[di + 2] = src.data[si + 2];
        dst.data[di + 3] = src.data[si + 3];
      }
    }

    // 2. Smooth sclera mask filling interior eye opening (tucked safely behind thick upper lash!)
    for (let x = 0; x < lw; x++) {
      let topIn = lh, botIn = -1;
      for (let y = 0; y < lh; y++) {
        const p = y * lw + x;
        if (isWhite[p] || isIrisMask[p]) {
          if (y < topIn) topIn = y;
          if (y > botIn) botIn = y;
        }
      }
      if (botIn <= topIn + 6) continue;
      const yTopFill = Math.max(0, topIn - 10);
      const yBotFill = Math.min(lh - 1, botIn + 3);
      const span = Math.max(1, yBotFill - yTopFill);
      for (let y = yTopFill; y <= yBotFill; y++) {
        const i = (y * lw + x) * 4;
        const t = (y - yTopFill) / span;
        // Authentic first-edition pale-lavender cool upper-eyelid sclera shadow across top 34%
        const sh = Math.max(0, 1 - t / 0.34);
        const edgeTop = smoothstep(yTopFill, yTopFill + 4, y);
        const edgeBot = 1 - smoothstep(yBotFill - 4, yBotFill, y);
        scleraL.data[i] = Math.round(253 - sh * 38);
        scleraL.data[i + 1] = Math.round(254 - sh * 36);
        scleraL.data[i + 2] = Math.round(255 - sh * 14);
        scleraL.data[i + 3] = Math.round(255 * edgeTop * edgeBot);
      }
    }

    // 3. Separate pure glossy white specular highlights vs pristine emerald-jade iris & cyan lower glow
    const isMainHl = new Uint8Array(lw * lh);
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const p = y * lw + x;
        const dx = (x - lcx) / irx, dy = (y - lcy) / iry;
        const d = Math.hypot(dx, dy);
        if (d > 0.98) continue;
        const si = ((ly0 + y) * SW + (lx0 + x)) * 4;
        if (src.data[si + 3] < 100) continue;
        const r = src.data[si], g = src.data[si + 1], b = src.data[si + 2];
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const isNeutralWhite = r > 224 && g > 224 && b > 224 && sat < 28;
        const inUpperLeftHl = dx > -0.85 && dx < 0.05 && dy > -0.82 && dy < 0.05;
        const inLowerRightHl = dx > 0.42 && dx < 0.98 && dy > 0.32 && dy < 0.85;
        if (isNeutralWhite && (inUpperLeftHl || inLowerRightHl)) isMainHl[p] = 1;
      }
    }
    const inpaintMain = new Uint8Array(lw * lh);
    for (let y = 4; y < lh - 4; y++) {
      for (let x = 4; x < lw - 4; x++) {
        let hit = false;
        for (let oy = -4; oy <= 4 && !hit; oy++) {
          for (let ox = -4; ox <= 4; ox++) {
            if (ox * ox + oy * oy <= 18 && isMainHl[(y + oy) * lw + (x + ox)]) { hit = true; break; }
          }
        }
        if (hit) inpaintMain[y * lw + x] = 1;
      }
    }

    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const p = y * lw + x;
        const dx = (x - lcx) / (irx * 1.01);
        const dy = (y - lcy) / (iry * 1.01);
        const d = Math.hypot(dx, dy);
        if (d > 1.02) continue;
        const si = ((ly0 + y) * SW + (lx0 + x)) * 4;
        const srcA = src.data[si + 3] / 255;
        if (srcA < 0.05) continue;
        const r = src.data[si], g = src.data[si + 1], b = src.data[si + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const edgeFade = d < 0.94 ? 1 : clamp((1.02 - d) / 0.08, 0, 1);
        const di = p * 4;

        if (isMainHl[p]) {
          const hlA = smoothstep(215, 246, lum);
          hlMainL.data[di] = 255; hlMainL.data[di + 1] = 255; hlMainL.data[di + 2] = 255;
          hlMainL.data[di + 3] = Math.round(255 * hlA * edgeFade);
        }

        if (inpaintMain[p]) {
          const tY = clamp((y - (lcy - iry)) / (2 * iry), 0, 1);
          const rimDark = smoothstep(0.80, 1.0, d);
          irisL.data[di] = Math.round((2 + tY * 22) * (1 - rimDark * 0.5));
          irisL.data[di + 1] = Math.round((82 + tY * 125) * (1 - rimDark * 0.5));
          irisL.data[di + 2] = Math.round((88 + tY * 105) * (1 - rimDark * 0.5));
          irisL.data[di + 3] = Math.round(255 * edgeFade);
          continue;
        }

        // Skip warm brown top/bottom lash pixels touching iris outer rim
        if (r > g + 8 && r > b + 4 && lum < 175 && Math.abs(dy) > 0.78) continue;
        // Skip outer white sclera pixels
        if (d > 0.90 && lum > 205 && sat < 30) continue;

        irisL.data[di] = r; irisL.data[di + 1] = g; irisL.data[di + 2] = b;
        irisL.data[di + 3] = Math.round(255 * edgeFade * srcA);

        // Luminous lower emerald-aqua sub-highlight glow
        const subY = smoothstep(lcy + iry * 0.20, lcy + iry * 0.52, y);
        const subGlow = smoothstep(180, 248, g) * smoothstep(160, 225, b) * subY * (1 - smoothstep(0.76, 0.94, d));
        if (subGlow > 0.02) {
          hlSubL.data[di] = Math.min(255, r + 52);
          hlSubL.data[di + 1] = Math.min(255, g + 26);
          hlSubL.data[di + 2] = Math.min(255, b + 24);
          hlSubL.data[di + 3] = Math.round(145 * subGlow * edgeFade);
        }
      }
    }

    // Exact 1:1 first-edition master_front.png eye centers & aspect-matched scale!
    // master_front.png (1x) has wider/rounder eye silhouette (lashW/lashH = 1.43 vs macro 1.28)
    // and symmetric IPD = 97.5px around midX = 431.5 (matching master_front pupil IPD = 97.1px):
    // eyeR=(382.75, 246.0), eyeL=(480.25, 246.0), sx=0.340, sy=0.316 (fit:'fill').
    const targetCx = (isLeft ? 480.25 : 382.75) * SCALE;
    const targetCy = 246.0 * SCALE;
    const sxEye = 0.340;
    const syEye = 0.316;

    async function placeLayer2x(layerPng, sx, sy, yOff = 0) {
      bleedEdgeRGB(layerPng, 6);
      const dstW = Math.max(2, Math.round(lw * sx));
      const dstH = Math.max(2, Math.round(lh * sy));
      const placeX = Math.round(targetCx - lcx * sx);
      const placeY = Math.round(targetCy + yOff - lcy * sy);
      const resizedBuf = await sharp(PNG.sync.write(layerPng))
        .resize(dstW, dstH, { fit: 'fill', kernel: 'lanczos3' })
        .ensureAlpha()
        .png()
        .toBuffer();
      const resized = PNG.sync.read(resizedBuf);
      const full = createEmpty(W, H);
      alphaComposite(full, resized, placeX, placeY, 1);
      return full;
    }

    return {
      scleraPng: await placeLayer2x(scleraL, sxEye, syEye),
      irisPng: await placeLayer2x(irisL, sxEye, syEye),
      hlMainPng: await placeLayer2x(hlMainL, sxEye, syEye),
      hlSubPng: await placeLayer2x(hlSubL, sxEye, syEye),
      lashesUpperPng: await placeLayer2x(lashUpL, sxEye, syEye),
      lashesLowerPng: await placeLayer2x(lashLoL, sxEye, syEye),
      creasePng: await placeLayer2x(creaseL, sxEye, syEye),
      center: [targetCx / W, targetCy / H],
      cx: targetCx,
      cy: targetCy,
      rx: irx * sxEye,
      ry: iry * syEye,
    };
  }

  return {
    eyeR: await processSingleEye(false),
    eyeL: await processSingleEye(true),
  };
}

/**
 * 5. Extract First-Edition Eyebrows, Minimalist Nose + Shadow, Broken-Line Smile Mouth (`有断线的嘴巴`),
 *    AND Ultra-HD Hand-Painted Closed Smiling Eyelashes (`nb3_eyes_closed_macro_2x.png`, white-unmixed 6x SSAA)
 *    + supersampled starry eyes & 5-layer + 2-layer O/U mouths!
 */
async function buildFirstEditionFacialParts2x(macroFeaturesPath, closedMacroPath, eyeR, eyeL) {
  const macro = await loadNativeRgba(macroFeaturesPath);
  const MW = macro.width;

  async function cropAndPlaceMacro(x0, y0, x1, y1, targetCx, targetCy, scaleX, scaleY) {
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const sub = createEmpty(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const si = ((y0 + y) * MW + (x0 + x)) * 4;
        const di = (y * cw + x) * 4;
        sub.data[di] = macro.data[si];
        sub.data[di + 1] = macro.data[si + 1];
        sub.data[di + 2] = macro.data[si + 2];
        sub.data[di + 3] = macro.data[si + 3];
      }
    }
    const raw = findBBox(sub, 8);
    const localCx = raw.x + raw.w * 0.5;
    const localCy = raw.y + raw.h * 0.5;
    bleedEdgeRGB(sub, 6);
    const dstW = Math.max(2, Math.round(cw * scaleX));
    const dstH = Math.max(2, Math.round(ch * scaleY));
    const resized = PNG.sync.read(
      await sharp(PNG.sync.write(sub))
        .resize(dstW, dstH, { kernel: 'lanczos3' })
        .ensureAlpha()
        .png()
        .toBuffer()
    );
    const full = createEmpty(W, H);
    alphaComposite(
      full,
      resized,
      Math.round(targetCx - localCx * scaleX),
      Math.round(targetCy - localCy * scaleY),
      1
    );
    return full;
  }

  // Exact first-edition master_front.png eyebrows (measured directly pixel-by-pixel on master_front.png!):
  // Long, sweeping, needle-tapered delicate lavender-plum arches spanning 72px (1x) each:
  // brow_R: outer (340, 201.0) -> crest (365..375, 197.0) -> inner (412, 207.8)
  // brow_L: outer (523, 201.0) -> crest (498..488, 197.0) -> inner (451, 207.8)
  const browR = createEmpty(W, H);
  const browL = createEmpty(W, H);
  function paintMasterFrontBrow(dst, isLeft) {
    const cx = 431.5;
    const mx = (x1) => (isLeft ? (cx + (cx - x1)) : x1) * SCALE;
    const pts = sampleCubicCurve(
      [mx(340.0), 201.0 * SCALE],
      [mx(364.0), 195.6 * SCALE],
      [mx(390.0), 196.4 * SCALE],
      [mx(412.5), 207.8 * SCALE],
      56
    );
    const minX = Math.min(mx(340.0), mx(412.5)) - 8 * SCALE;
    const maxX = Math.max(mx(340.0), mx(412.5)) + 8 * SCALE;
    paintSupersampled(dst, minX, 188 * SCALE, maxX, 218 * SCALE, (px, py) => {
      const { sd, t } = distToCurve(px, py, pts, (u) => {
        // Needle-fine outer tail (u=0) smoothly thickening through mid-inner arch (u=0.58) then tapering cleanly to inner tip (u=1)
        const env = Math.pow(Math.sin(clamp(u, 0, 1) * Math.PI), 0.72);
        const weightBias = 0.85 + 0.35 * smoothstep(0.18, 0.72, u);
        return (0.18 + 0.92 * env * weightBias) * SCALE;
      });
      const a = 1 - smoothstep(-0.35, 0.85, sd);
      if (a <= 0.005) return null;
      // Softly fade the very outermost needle tip over temple bangs just like master_front.png
      const tipSoft = smoothstep(0.0, 0.14, t) * (1 - 0.18 * smoothstep(0.86, 1.0, t));
      const finalA = a * (0.35 + 0.65 * tipSoft) * 0.92;
      return [96, 70, 114, finalA];
    });
  }
  paintMasterFrontBrow(browR, false);
  paintMasterFrontBrow(browL, true);

  // - Minimalist anime nose stroke + canonical master_front.png nose bridge highlight & warm rosy-peach nose shadow!
  const noseStroke = await cropAndPlaceMacro(460, 590, 565, 695, 431.5 * SCALE, 284.5 * SCALE, 0.42, 0.42);
  const nose = createEmpty(W, H);
  // 1) Left-side creamy nose bridge highlight (matches master_front rgb(255,251,246) at x=428..430, y=278..287)
  paintSupersampled(nose, 424 * SCALE, 275 * SCALE, 434 * SCALE, 291 * SCALE, (px, py) => {
    const x1 = px / SCALE, y1 = py / SCALE;
    const dx = (x1 - 429.0) / 2.35;
    const dy = (y1 - 282.6) / 4.8;
    const d = Math.hypot(dx, dy);
    if (d >= 1.25) return null;
    const a = Math.pow(1 - smoothstep(0.12, 1.22, d), 1.30) * 0.68;
    return a > 0.005 ? [255, 253, 250, a] : null;
  });
  // 2) Right-side warm rosy-peach vertical nose shadow teardrop (matches master_front rgb(247,211,202) contrast at 88%-200% zoom!)
  paintSupersampled(nose, 429 * SCALE, 276 * SCALE, 441 * SCALE, 293 * SCALE, (px, py) => {
    const x1 = px / SCALE, y1 = py / SCALE;
    const tY = (y1 - 284.4) / 5.7;
    if (Math.abs(tY) > 1.15) return null;
    const widthMod = 1 - 0.25 * tY * tY - 0.14 * Math.max(0, -tY);
    const centerX = 433.7 - 0.45 * Math.max(0, -tY);
    const dx = (x1 - centerX) / (3.05 * widthMod);
    const d = Math.hypot(dx, tY);
    if (d >= 1.15) return null;
    const ridgeCut = smoothstep(430.5, 431.5, x1);
    const falloff = Math.pow(1 - smoothstep(0.26, 1.14, d), 1.18);
    const a = falloff * ridgeCut * 0.56;
    return a > 0.005 ? [228, 142, 128, a] : null;
  });
  // 3) Crisp dark vertical nose line on top
  alphaComposite(nose, noseStroke, 0, 0, 1);

  // - Iconic cute first-edition BROKEN-LINE SMILE MOUTH (`有断线的嘴巴`) + delicate under-lip shadow at (431.5, 308.5) * SCALE
  const mCx = 431.5 * SCALE, mCy = 308.5 * SCALE;
  const mouthClosed = await cropAndPlaceMacro(400, 725, 625, 855, mCx, mCy + 2.2 * SCALE, 0.385, 0.385);

  // Ultra-HD 6x-SSAA Hand-Painted Closed Smiling Eyelashes extracted from `nb3_eyes_closed_macro_2x.png` (2336x1752 on #FFFFFF)
  // Matches open upper lashes 1:1 in espresso-to-warm-chestnut gradient, feathered inner/outer lash spikes, and dramatic wing!
  const closedMacro = await loadNativeRgba(closedMacroPath);
  async function extractClosedEye2x(isLeft, eye) {
    const CW = closedMacro.width, CH = closedMacro.height;
    const xa = isLeft ? Math.floor(CW / 2) : 0;
    const xb = isLeft ? CW - 1 : Math.floor(CW / 2) - 1;
    let mnX = CW, mxX = 0, mnY = CH, mxY = 0;
    for (let y = 0; y < CH; y++) {
      for (let x = xa; x <= xb; x++) {
        const i = (y * CW + x) * 4;
        const minC = Math.min(closedMacro.data[i], closedMacro.data[i + 1], closedMacro.data[i + 2]);
        if (minC < 235) {
          if (x < mnX) mnX = x; if (x > mxX) mxX = x;
          if (y < mnY) mnY = y; if (y > mxY) mxY = y;
        }
      }
    }
    const pad = 12;
    const x0 = Math.max(xa, mnX - pad), y0 = Math.max(0, mnY - pad);
    const x1 = Math.min(xb, mxX + pad), y1 = Math.min(CH - 1, mxY + pad);
    const sw = x1 - x0 + 1, sh = y1 - y0 + 1;
    const unmixed = createEmpty(sw, sh);

    // Exact mathematical white-background color unmixing for dark espresso / warm chestnut lashes:
    // Zero white halo on dark mode, zero grey halo on light mode, pure feathery 8-bit alpha on every 1px lash tip!
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const si = ((y0 + y) * CW + (x0 + x)) * 4;
        const r = closedMacro.data[si];
        const g = closedMacro.data[si + 1];
        const b = closedMacro.data[si + 2];
        const minC = Math.min(r, g, b);
        if (minC >= 252) continue;
        const di = (y * sw + x) * 4;
        if (minC <= 46) {
          unmixed.data[di] = r;
          unmixed.data[di + 1] = g;
          unmixed.data[di + 2] = b;
          unmixed.data[di + 3] = 255;
        } else {
          const alpha = clamp((253 - minC) / (253 - 46), 0, 1);
          const invA = 1 / Math.max(0.14, alpha);
          unmixed.data[di] = clamp(Math.round((r - (1 - alpha) * 255) * invA), 0, 255);
          unmixed.data[di + 1] = clamp(Math.round((g - (1 - alpha) * 255) * invA), 0, 255);
          unmixed.data[di + 2] = clamp(Math.round((b - (1 - alpha) * 255) * invA), 0, 255);
          unmixed.data[di + 3] = clamp(Math.round(alpha * 255), 0, 255);
        }
      }
    }
    bleedEdgeRGB(unmixed, 6);

    // Scale horizontally to match open upper lash exact span (71.5px 1x = 143px 2x) with 6x Lanczos3 SSAA!
    const rawW = Math.max(1, mxX - mnX + 1);
    const scale = (71.5 * SCALE) / rawW;
    const dstW = Math.max(2, Math.round(sw * scale));
    const dstH = Math.max(2, Math.round(sh * scale));
    const resizedBuf = await sharp(PNG.sync.write(unmixed))
      .resize(dstW, dstH, { kernel: 'lanczos3' })
      .ensureAlpha()
      .png()
      .toBuffer();
    const resized = PNG.sync.read(resizedBuf);
    const full = createEmpty(W, H);
    // Align outer wing & inner corner to exact eye_lashes_upper horizontal center (eye.cx -/+ 9px 1x outward for wing asymmetry)
    // and vertically right on the eyelid closure line (y1 = 250.0)!
    const localCx = ((mnX + mxX) * 0.5) - x0;
    const localCy = ((mnY + mxY) * 0.5) - y0;
    const targetCx = eye.cx + (isLeft ? 8.8 : -8.8) * SCALE;
    const targetCy = 250.0 * SCALE;
    alphaComposite(full, resized, Math.round(targetCx - localCx * scale), Math.round(targetCy - localCy * scale), 1);
    return full;
  }
  const eyeRClosed = await extractClosedEye2x(false, eyeR);
  const eyeLClosed = await extractClosedEye2x(true, eyeL);

  const eyeRStarry = createEmpty(W, H);
  const eyeLStarry = createEmpty(W, H);
  const mouthCavity = createEmpty(W, H);
  const mouthTeeth = createEmpty(W, H);
  const mouthTongue = createEmpty(W, H);
  const mouthLipOpen = createEmpty(W, H);
  const mouthPout = createEmpty(W, H);

  // Luminous Grimoire Starry Eye overlays
  function paintStarry(dst, eye) {
    const cx = eye.cx, cy = eye.cy + 1.5 * SCALE;
    const R = 11.5 * SCALE;
    paintSupersampled(dst, cx - R * 1.6, cy - R * 1.6, cx + R * 1.6, cy + R * 1.6, (px, py) => {
      const dx = (px - cx) / R, dy = (py - cy) / R;
      const star = Math.pow(Math.abs(dx), 0.62) + Math.pow(Math.abs(dy), 0.62);
      const core = 1 - smoothstep(0.45, 0.92, star);
      const halo = (1 - smoothstep(0.3, 1.35, Math.hypot(dx, dy))) * 0.55;
      const a = clamp(Math.max(core, halo), 0, 1);
      if (a <= 0.01) return null;
      return [
        Math.round(255 * core + 135 * (1 - core)),
        Math.round(255 * core + 255 * (1 - core)),
        Math.round(250 * core + 235 * (1 - core)),
        a,
      ];
    });
  }
  paintStarry(eyeRStarry, eyeR);
  paintStarry(eyeLStarry, eyeL);

  // 5-layer Stencil Open Mouth (A/I/E) + Matching 2-Layer Gradient Rounded O/U Pout Mouth (no teeth, no center dot!)
  const mrX = 12.2 * SCALE, mrY = 10.2 * SCALE;
  const openMouthSdf = (px, py) => {
    const nx = (px - mCx) / mrX;
    const ny = (py - (mCy + 2.0 * SCALE)) / mrY;
    if (Math.abs(nx) > 1.25 || Math.abs(ny) > 1.35) return 10;
    const topY = -0.62 + 0.24 * nx * nx;
    const botY = 1.02 - 0.88 * nx * nx;
    if (botY <= topY) return 10;
    const dVert = Math.max(topY - ny, ny - botY);
    const dHorz = Math.abs(nx) - 1.0;
    return Math.max(dVert, dHorz);
  };

  paintSupersampled(mouthCavity, mCx - 20 * SCALE, mCy - 12 * SCALE, mCx + 20 * SCALE, mCy + 20 * SCALE, (px, py) => {
    const d = openMouthSdf(px, py);
    const a = 1 - smoothstep(-0.04, 0.05, d);
    if (a <= 0.01) return null;
    const t = clamp((py - (mCy - 6 * SCALE)) / (20 * SCALE), 0, 1);
    return [Math.round(132 + t * 52), Math.round(44 + t * 24), Math.round(58 + t * 24), a];
  });

  paintSupersampled(mouthTongue, mCx - 16 * SCALE, mCy - 2 * SCALE, mCx + 16 * SCALE, mCy + 19 * SCALE, (px, py) => {
    const dx = (px - mCx) / (10.0 * SCALE);
    const dy = (py - (mCy + 8.8 * SCALE)) / (6.4 * SCALE);
    const d = Math.hypot(dx, dy);
    const a = 1 - smoothstep(0.86, 1.02, d);
    if (a <= 0.01) return null;
    const t = clamp(1 - d, 0, 1);
    return [Math.round(228 + t * 22), Math.round(122 + t * 34), Math.round(134 + t * 28), a];
  });

  paintSupersampled(mouthTeeth, mCx - 14 * SCALE, mCy - 10 * SCALE, mCx + 14 * SCALE, mCy + 4 * SCALE, (px, py) => {
    const nx = (px - mCx) / (10.8 * SCALE);
    const top = mCy - 6.6 * SCALE + 1.8 * SCALE * nx * nx;
    const bot = mCy - 1.4 * SCALE - 0.8 * SCALE * nx * nx;
    const d = Math.max(top - py, py - bot, (Math.abs(nx) - 1.0) * 8 * SCALE);
    const a = 1 - smoothstep(-0.35, 0.7, d);
    return a > 0.01 ? [252, 251, 255, a] : null;
  });

  paintSupersampled(mouthLipOpen, mCx - 20 * SCALE, mCy - 13 * SCALE, mCx + 20 * SCALE, mCy + 20 * SCALE, (px, py) => {
    const d = openMouthSdf(px, py);
    const rim = Math.abs(d) - 0.055;
    const a = 1 - smoothstep(-0.025, 0.045, rim);
    return a > 0.01 ? [86, 44, 58, a * 0.94] : null;
  });

  paintSupersampled(mouthPout, mCx - 14 * SCALE, mCy - 10 * SCALE, mCx + 14 * SCALE, mCy + 15 * SCALE, (px, py) => {
    const poutCy = mCy + 2.0 * SCALE;
    const rx = 7.2 * SCALE;
    const ry = 7.6 * SCALE;
    const dx = (px - mCx) / rx;
    const dy = (py - poutCy) / ry;
    const d = Math.hypot(dx, dy);

    const rimDist = Math.abs(d - 1.0) * 7.6 - 0.56;
    const rimA = (1 - smoothstep(-0.18, 0.30, rimDist)) * 0.94;
    const insideA = 1 - smoothstep(0.95, 1.03, d);
    if (insideA <= 0.005 && rimA <= 0.005) return null;

    let ir = 0, ig = 0, ib = 0;
    if (insideA > 0.005) {
      const tCav = clamp((dy + 1) * 0.5, 0, 1);
      const cr = 132 + tCav * 52;
      const cg = 44 + tCav * 24;
      const cb = 58 + tCav * 24;

      const tdx = (px - mCx) / (6.2 * SCALE);
      const tdy = (py - (poutCy + 5.2 * SCALE)) / (4.4 * SCALE);
      const td = Math.hypot(tdx, tdy);
      const tongueA = 1 - smoothstep(0.82, 1.04, td);
      const tTon = clamp(1 - td, 0, 1);
      const tr = 228 + tTon * 22;
      const tg = 122 + tTon * 34;
      const tb = 134 + tTon * 28;

      ir = cr * (1 - tongueA) + tr * tongueA;
      ig = cg * (1 - tongueA) + tg * tongueA;
      ib = cb * (1 - tongueA) + tb * tongueA;
    }

    const outA = rimA + insideA * (1 - rimA);
    if (outA <= 0.005) return null;
    const r = Math.round((86 * rimA + ir * insideA * (1 - rimA)) / outA);
    const g = Math.round((44 * rimA + ig * insideA * (1 - rimA)) / outA);
    const b = Math.round((58 * rimA + ib * insideA * (1 - rimA)) / outA);
    return [r, g, b, outA];
  });

  return {
    nose, mouthClosed, browR, browL, eyeRClosed, eyeLClosed, eyeRStarry, eyeLStarry,
    mouthCavity, mouthTeeth, mouthTongue, mouthLipOpen, mouthPout,
    mouthCenter: [mCx / W, mCy / H],
  };
}

function buildNeckShadow2x(bodyInner, chinY2x) {
  const neckShadow = createEmpty(W, H);
  const ncx = 431.5 * SCALE, ncy = chinY2x + 6 * SCALE, nrx = 26 * SCALE, nry = 16 * SCALE;
  for (let y = Math.floor(ncy - 22 * SCALE); y <= Math.ceil(ncy + 22 * SCALE); y++) {
    for (let x = Math.floor(ncx - 32 * SCALE); x <= Math.ceil(ncx + 32 * SCALE); x++) {
      const i = (y * W + x) * 4;
      if (bodyInner.data[i + 3] < 100) continue;
      const d = Math.hypot((x - ncx) / nrx, (y - ncy) / nry);
      if (d < 1.0) {
        const falloff = Math.pow(1 - d, 1.55);
        neckShadow.data[i] = 128; neckShadow.data[i + 1] = 88; neckShadow.data[i + 2] = 114;
        neckShadow.data[i + 3] = Math.round(falloff * 112);
      }
    }
  }
  return neckShadow;
}

// =========================================================================
// MAIN PIPELINE EXECUTION — FIRST-EDITION TRUE-TRANSPARENT NB3 + UNIFIED 2x DRESS
// =========================================================================
console.log('Loading native RGBA transparent first-edition NB3 layers...');

// Keep first-edition bangs & side locks at exact 1:1 master_front.png registration (dx=0, dy=0, verified via SAD = 0,0)!
// Softly tuck side-hair upper root tips strictly underneath hair_bangs (y1 < 142) so outer crown silhouette stays 100% crisp!
const hairSides = await loadTransparent2x(path.join(RAW_TRANS_DIR, 'nb3_hair_sides.png'));
const hairBangs = await loadTransparent2x(path.join(RAW_TRANS_DIR, 'nb3_hair_bangs.png'));
const backHair = await buildFirstEditionBackHair2x(path.join(RAW_TRANS_DIR, 'nb3_back_hair_02.png'));
for (let y = 0; y < 145 * SCALE; y++) {
  const fade = smoothstep(108, 142, y / SCALE);
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (hairSides.data[i + 3] > 0) hairSides.data[i + 3] = Math.round(hairSides.data[i + 3] * fade);
  }
}

const hairRibbonsBack = keyChromaGreenSoft(await loadResized2x(path.join(RAW_2X_DIR, 'nb3_hair_ribbons_back_2x.png')), { mode: 'crimson' });
const floatingWings = keyChromaGreenSoft(await loadResized2x(path.join(RAW_2X_DIR, 'nb3_floating_wings_2x.png')), { mode: 'white' });
const bodyInner = await buildFirstEditionBodyLegs2x(path.join(RAW_TRANS_DIR, 'nb3_body_legs.png'));
const wristRibbons = await loadTransparent2x(path.join(RAW_TRANS_DIR, 'nb3_wrist_ribbons.png'));
const armsCuffs = await buildFirstEditionSlenderArms2x(
  path.join(RAW_TRANS_DIR, 'nb3_arms_slender.png'),
  path.join(RAW_TRANS_DIR, 'nb3_arms_wide_caps.png')
);
// Load canonical 2-layer split-placket dress + inner ruffled petticoat mini-skirt at FULL native 1752x2336,
// key softly FIRST at 3.4x oversampling, bleed RGB edges, then Lanczos3-register uniformly (0.592x) onto collar & hem!
async function loadCanonicalDress2x(dressPath) {
  const nativeRaw = await loadNativeRgba(dressPath);
  const keyed = keyChromaGreenSoft(nativeRaw, { mode: 'white' });
  bleedEdgeRGB(keyed, 6);
  const scale = 0.592;
  const dstW = Math.round(keyed.width * scale);
  const dstH = Math.round(keyed.height * scale);
  const resizedBuf = await sharp(PNG.sync.write(keyed))
    .resize(dstW, dstH, { kernel: 'lanczos3' })
    .ensureAlpha()
    .png()
    .toBuffer();
  const resized = PNG.sync.read(resizedBuf);
  const full = createEmpty(W, H);
  // Anchor collar top (y=178 -> y1=335 => 670) and center (cx=875 -> cx1=431.5 => 863)
  const placeX = Math.round(431.5 * SCALE - 875.0 * scale);
  const placeY = Math.round(335.0 * SCALE - 178.0 * scale);
  alphaComposite(full, resized, placeX, placeY, 1);
  return full;
}

const dressOnePiece = await loadCanonicalDress2x(path.join(RAW_2X_DIR, 'nb3_dress_canonical_2x.png'));
const faceBase = await loadTransparent2x(path.join(RAW_TRANS_DIR, 'nb3_face_base.png'));
const earsOnly = keyChromaGreenSoft(await loadResized2x(path.join(RAW_1X_DIR, 'nb3_ears_only.png')), { mode: 'default', clearCornerWatermark: false });
const hairBows = keyChromaGreenSoft(await loadResized2x(path.join(RAW_2X_DIR, 'nb3_hair_bows_2x.png')), { mode: 'crimson' });

console.log('Extracting 7-layer first-edition emerald eyes & broken-line mouth/nose/brows from macro transparent PNGs...');
const { eyeR, eyeL } = await extractMacroTransparentEyes7Layer(path.join(RAW_TRANS_DIR, 'nb3_eyes_macro.png'));
const micro = await buildFirstEditionFacialParts2x(
  path.join(RAW_TRANS_DIR, 'nb3_brows_nose_mouth_macro.png'),
  path.join(RAW_2X_DIR, 'nb3_eyes_closed_macro_2x.png'),
  eyeR,
  eyeL
);

const hairRibbonBackR = copyRegion(hairRibbonsBack, (x) => x < MID_X);
const hairRibbonBackL = copyRegion(hairRibbonsBack, (x) => x >= MID_X);
const wingR = copyRegion(floatingWings, (x) => x < MID_X);
const wingL = copyRegion(floatingWings, (x) => x >= MID_X);
const wristRibbonR = copyRegion(wristRibbons, (x) => x < MID_X);
const wristRibbonL = copyRegion(wristRibbons, (x) => x >= MID_X);
const armR = copyRegion(armsCuffs, (x) => x < MID_X);
const armL = copyRegion(armsCuffs, (x) => x >= MID_X);
const earR = shiftPng(copyRegion(earsOnly, (x) => x < MID_X), 12, -4);
const earL = shiftPng(copyRegion(earsOnly, (x) => x >= MID_X), -12, -4);
const hairBowR = copyRegion(hairBows, (x) => x < MID_X);
const hairBowL = copyRegion(hairBows, (x) => x >= MID_X);
const hairSideR = copyRegion(hairSides, (x) => x < MID_X);
const hairSideL = copyRegion(hairSides, (x) => x >= MID_X);

const faceBox2 = findBBox(faceBase, 20);
const chinY2 = faceBox2.y + faceBox2.h - 4;
const headPivot = [0.5, (chinY2 / SCALE) / H1];
const neckPivot = [0.5, 396 / H1];

const neckShadow = buildNeckShadow2x(bodyInner, chinY2);

console.log('Exporting 47 native 2x Ultra-HD PNG parts with 8px RGB edge color bleeding...');
const saved = {
  back_hair: cropAndSave2x(backHair, 'back_hair', 12),
  hair_ribbon_back_R: cropAndSave2x(hairRibbonBackR, 'hair_ribbon_back_R', 10),
  hair_ribbon_back_L: cropAndSave2x(hairRibbonBackL, 'hair_ribbon_back_L', 10),
  wing_R: cropAndSave2x(wingR, 'wing_R', 10),
  wing_L: cropAndSave2x(wingL, 'wing_L', 10),
  wrist_ribbon_R: cropAndSave2x(wristRibbonR, 'wrist_ribbon_R', 10),
  wrist_ribbon_L: cropAndSave2x(wristRibbonL, 'wrist_ribbon_L', 10),
  arm_R: cropAndSave2x(armR, 'arm_R', 10),
  arm_L: cropAndSave2x(armL, 'arm_L', 10),
  body_inner: cropAndSave2x(bodyInner, 'body_inner', 8),
  neck_shadow: cropAndSave2x(neckShadow, 'neck_shadow', 6),
  jacket_torso: cropAndSave2x(dressOnePiece, 'jacket_torso', 12),
  ear_R: cropAndSave2x(earR, 'ear_R', 6),
  ear_L: cropAndSave2x(earL, 'ear_L', 6),
  face_base: cropAndSave2x(faceBase, 'face_base', 10),
  nose: cropAndSave2x(micro.nose, 'nose', 6),
  eye_R_sclera: cropAndSave2x(eyeR.scleraPng, 'eye_R_sclera', 6),
  eye_L_sclera: cropAndSave2x(eyeL.scleraPng, 'eye_L_sclera', 6),
  eye_R_iris: cropAndSave2x(eyeR.irisPng, 'eye_R_iris', 6),
  eye_L_iris: cropAndSave2x(eyeL.irisPng, 'eye_L_iris', 6),
  eye_R_highlight_sub: cropAndSave2x(eyeR.hlSubPng, 'eye_R_highlight_sub', 4),
  eye_L_highlight_sub: cropAndSave2x(eyeL.hlSubPng, 'eye_L_highlight_sub', 4),
  eye_R_highlight_main: cropAndSave2x(eyeR.hlMainPng, 'eye_R_highlight_main', 4),
  eye_L_highlight_main: cropAndSave2x(eyeL.hlMainPng, 'eye_L_highlight_main', 4),
  eye_R_starry: cropAndSave2x(micro.eyeRStarry, 'eye_R_starry', 6),
  eye_L_starry: cropAndSave2x(micro.eyeLStarry, 'eye_L_starry', 6),
  eye_R_lashes_lower: cropAndSave2x(eyeR.lashesLowerPng, 'eye_R_lashes_lower', 4),
  eye_L_lashes_lower: cropAndSave2x(eyeL.lashesLowerPng, 'eye_L_lashes_lower', 4),
  eye_R_lashes_upper: cropAndSave2x(eyeR.lashesUpperPng, 'eye_R_lashes_upper', 6),
  eye_L_lashes_upper: cropAndSave2x(eyeL.lashesUpperPng, 'eye_L_lashes_upper', 6),
  eye_R_crease: cropAndSave2x(eyeR.creasePng, 'eye_R_crease', 4),
  eye_L_crease: cropAndSave2x(eyeL.creasePng, 'eye_L_crease', 4),
  eye_R_closed: cropAndSave2x(micro.eyeRClosed, 'eye_R_closed', 6),
  eye_L_closed: cropAndSave2x(micro.eyeLClosed, 'eye_L_closed', 6),
  mouth_cavity: cropAndSave2x(micro.mouthCavity, 'mouth_cavity', 6),
  mouth_tongue: cropAndSave2x(micro.mouthTongue, 'mouth_tongue', 6),
  mouth_teeth: cropAndSave2x(micro.mouthTeeth, 'mouth_teeth', 4),
  mouth_lip_open: cropAndSave2x(micro.mouthLipOpen, 'mouth_lip_open', 6),
  mouth_pout: cropAndSave2x(micro.mouthPout, 'mouth_pout', 6),
  mouth_closed: cropAndSave2x(micro.mouthClosed, 'mouth_closed', 6),
  brow_R: cropAndSave2x(micro.browR, 'brow_R', 6),
  brow_L: cropAndSave2x(micro.browL, 'brow_L', 6),
  hair_ribbon_bow_R: cropAndSave2x(hairBowR, 'hair_ribbon_bow_R', 10),
  hair_ribbon_bow_L: cropAndSave2x(hairBowL, 'hair_ribbon_bow_L', 10),
  hair_side_R: cropAndSave2x(hairSideR, 'hair_side_R', 10),
  hair_side_L: cropAndSave2x(hairSideL, 'hair_side_L', 10),
  hair_bangs: cropAndSave2x(hairBangs, 'hair_bangs', 10),
};

const wingRBox = saved.wing_R.rawBox1x;
const wingLBox = saved.wing_L.rawBox1x;
const bowRBox = saved.hair_ribbon_bow_R.rawBox1x;
const bowLBox = saved.hair_ribbon_bow_L.rawBox1x;

// NOTE: wrist_ribbon_R/L sit directly BEHIND arm_R/L (z=5,6 vs z=7,8) so BOTH hands & all 5 fingers
// remain cleanly IN FRONT of the hanging crimson wrist ribbons, while the cuff's red wrap band sits on arm_R/L!
const parts = [
  { id: 'back_hair', name: 'Long Back Hair (3-Step)', nameZh: '淡紫长后发（三段摆锤）', group: 'hair', pivot: [0.5, 190 / H1], meshCols: 16, meshRows: 18, ...saved.back_hair },
  { id: 'hair_ribbon_back_R', name: 'Right Cascading Red Ribbon', nameZh: '右侧长垂红飘带（三段鞭摆）', group: 'accessory', pivot: [324 / W1, 282 / H1], meshCols: 8, meshRows: 16, ...saved.hair_ribbon_back_R },
  { id: 'hair_ribbon_back_L', name: 'Left Cascading Red Ribbon', nameZh: '左侧长垂红飘带（三段鞭摆）', group: 'accessory', pivot: [540 / W1, 282 / H1], meshCols: 8, meshRows: 16, ...saved.hair_ribbon_back_L },
  { id: 'wing_R', name: 'Right Floating Wing-Tablet', nameZh: '右浮空魔导翼板（悬浮物理）', group: 'accessory', pivot: [(wingRBox.x + wingRBox.w * 0.65) / W1, (wingRBox.y + wingRBox.h * 0.5) / H1], meshCols: 6, meshRows: 6, ...saved.wing_R },
  { id: 'wing_L', name: 'Left Floating Wing-Tablet', nameZh: '左浮空魔导翼板（悬浮物理）', group: 'accessory', pivot: [(wingLBox.x + wingLBox.w * 0.35) / W1, (wingLBox.y + wingLBox.h * 0.5) / H1], meshCols: 6, meshRows: 6, ...saved.wing_L },

  { id: 'wrist_ribbon_R', name: 'Right Wrist Red Ribbon', nameZh: '右腕红色蝴蝶结飘带', group: 'accessory', pivot: [195 / W1, 735 / H1], meshCols: 8, meshRows: 12, ...saved.wrist_ribbon_R },
  { id: 'wrist_ribbon_L', name: 'Left Wrist Red Ribbon', nameZh: '左腕红色蝴蝶结飘带', group: 'accessory', pivot: [668 / W1, 735 / H1], meshCols: 8, meshRows: 12, ...saved.wrist_ribbon_L },
  { id: 'arm_R', name: 'Right Arm & Ruffled Cuff', nameZh: '右臂与白色花边袖套', group: 'body', pivot: [316 / W1, 422 / H1], meshCols: 10, meshRows: 14, ...saved.arm_R },
  { id: 'arm_L', name: 'Left Arm & Ruffled Cuff', nameZh: '左臂与白色花边袖套', group: 'body', pivot: [548 / W1, 422 / H1], meshCols: 10, meshRows: 14, ...saved.arm_L },

  { id: 'body_inner', name: 'Inner Body & Smooth Legs', nameZh: '内搭躯干与平滑双腿', group: 'body', pivot: neckPivot, meshCols: 16, meshRows: 36, ...saved.body_inner },
  { id: 'neck_shadow', name: 'Dynamic Chin Shadow', nameZh: '动态下颌颈影', group: 'body', pivot: [0.5, (chinY2 / SCALE + 6) / H1], meshCols: 6, meshRows: 4, clipBy: 'body_inner', ...saved.neck_shadow },
  { id: 'jacket_torso', name: 'One-Piece Ruffled Gothic Mini-Dress', nameZh: '高领繁复花边连衣短裙（一体布料物理）', group: 'body', pivot: [0.5, 405 / H1], meshCols: 16, meshRows: 28, ...saved.jacket_torso },

  { id: 'ear_R', name: 'Right Ear (Reverse Parallax)', nameZh: '右耳（反视差景深）', group: 'head', pivot: [338 / W1, 265 / H1], meshCols: 4, meshRows: 4, ...saved.ear_R },
  { id: 'ear_L', name: 'Left Ear (Reverse Parallax)', nameZh: '左耳（反视差景深）', group: 'head', pivot: [525 / W1, 265 / H1], meshCols: 4, meshRows: 4, ...saved.ear_L },
  { id: 'face_base', name: 'Earless Face (4x4 Bezier)', nameZh: '无耳脸部底模（四阶贝塞尔）', group: 'head', pivot: headPivot, meshCols: 14, meshRows: 14, ...saved.face_base },
  { id: 'nose', name: 'Nose (+2.5D Parallax)', nameZh: '鼻尖（高景深视差）', group: 'face', pivot: [431.5 / W1, 284.5 / H1], meshCols: 2, meshRows: 2, ...saved.nose },

  { id: 'eye_R_sclera', name: 'Right Sclera (Mask)', nameZh: '右眼眼白（蒙版）', group: 'face', pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_sclera },
  { id: 'eye_L_sclera', name: 'Left Sclera (Mask)', nameZh: '左眼眼白（蒙版）', group: 'face', pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_sclera },
  { id: 'eye_R_iris', name: 'Right Emerald Iris (Jelly)', nameZh: '右眼翡翠虹膜（果冻物理）', group: 'face', pivot: eyeR.center, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera', ...saved.eye_R_iris },
  { id: 'eye_L_iris', name: 'Left Emerald Iris (Jelly)', nameZh: '左眼翡翠虹膜（果冻物理）', group: 'face', pivot: eyeL.center, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera', ...saved.eye_L_iris },
  { id: 'eye_R_highlight_sub', name: 'Right Emerald Sub-Sparkle', nameZh: '右眼碧光次高光', group: 'face', pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_highlight_sub },
  { id: 'eye_L_highlight_sub', name: 'Left Emerald Sub-Sparkle', nameZh: '左眼碧光次高光', group: 'face', pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_highlight_sub },
  { id: 'eye_R_highlight_main', name: 'Right Jelly Highlight', nameZh: '右眼果冻主高光', group: 'face', pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_highlight_main },
  { id: 'eye_L_highlight_main', name: 'Left Jelly Highlight', nameZh: '左眼果冻主高光', group: 'face', pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_highlight_main },
  { id: 'eye_R_starry', name: 'Right Grimoire Starry Eye', nameZh: '右眼魔导星芒（星星眼）', group: 'face', pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_starry },
  { id: 'eye_L_starry', name: 'Left Grimoire Starry Eye', nameZh: '左眼魔导星芒（星星眼）', group: 'face', pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_starry },
  { id: 'eye_R_lashes_lower', name: 'Right Lower Lash', nameZh: '右眼下睫毛', group: 'face', pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_lashes_lower },
  { id: 'eye_L_lashes_lower', name: 'Left Lower Lash', nameZh: '左眼下睫毛', group: 'face', pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_lashes_lower },
  { id: 'eye_R_lashes_upper', name: 'Right Upper Lash', nameZh: '右眼上睫毛（路径变形）', group: 'face', pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_lashes_upper },
  { id: 'eye_L_lashes_upper', name: 'Left Upper Lash', nameZh: '左眼上睫毛（路径变形）', group: 'face', pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_lashes_upper },
  { id: 'eye_R_crease', name: 'Right Double Eyelid', nameZh: '右眼双眼皮褶皱', group: 'face', pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_crease },
  { id: 'eye_L_crease', name: 'Left Double Eyelid', nameZh: '左眼双眼皮褶皱', group: 'face', pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_crease },
  { id: 'eye_R_closed', name: 'Right Closed Smile', nameZh: '右眼微笑闭眼', group: 'face', pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_closed },
  { id: 'eye_L_closed', name: 'Left Closed Smile', nameZh: '左眼微笑闭眼', group: 'face', pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_closed },

  { id: 'mouth_cavity', name: 'Mouth Cavity (Mask)', nameZh: '口腔内壁（蒙版）', group: 'face', pivot: micro.mouthCenter, meshCols: 8, meshRows: 6, ...saved.mouth_cavity },
  { id: 'mouth_tongue', name: 'Mouth Tongue', nameZh: '舌头（蒙版裁剪）', group: 'face', pivot: micro.mouthCenter, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', ...saved.mouth_tongue },
  { id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿（蒙版裁剪）', group: 'face', pivot: micro.mouthCenter, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', ...saved.mouth_teeth },
  { id: 'mouth_lip_open', name: 'Open Lip Outline', nameZh: '张口唇线（A/I/E）', group: 'face', pivot: micro.mouthCenter, meshCols: 8, meshRows: 6, ...saved.mouth_lip_open },
  { id: 'mouth_pout', name: 'Rounded Pout O/U', nameZh: '嘟嘴圆唇（O/U 专用）', group: 'face', pivot: micro.mouthCenter, meshCols: 6, meshRows: 6, ...saved.mouth_pout },
  { id: 'mouth_closed', name: 'Closed Lip Line', nameZh: '闭口微笑唇线', group: 'face', pivot: micro.mouthCenter, meshCols: 8, meshRows: 4, ...saved.mouth_closed },

  { id: 'brow_R', name: 'Right Eyebrow (Path)', nameZh: '右眉毛（三点曲线）', group: 'face', pivot: [376 / W1, 200 / H1], meshCols: 10, meshRows: 2, ...saved.brow_R },
  { id: 'brow_L', name: 'Left Eyebrow (Path)', nameZh: '左眉毛（三点曲线）', group: 'face', pivot: [487 / W1, 200 / H1], meshCols: 10, meshRows: 2, ...saved.brow_L },
  { id: 'hair_ribbon_bow_R', name: 'Right Temple Hair Bow', nameZh: '右鬓角红色蝴蝶结发带', group: 'accessory', pivot: [(bowRBox.x + bowRBox.w * 0.85) / W1, (bowRBox.y + bowRBox.h * 0.16) / H1], meshCols: 8, meshRows: 12, ...saved.hair_ribbon_bow_R },
  { id: 'hair_ribbon_bow_L', name: 'Left Temple Hair Bow', nameZh: '左鬓角红色蝴蝶结发带', group: 'accessory', pivot: [(bowLBox.x + bowLBox.w * 0.15) / W1, (bowLBox.y + bowLBox.h * 0.16) / H1], meshCols: 8, meshRows: 12, ...saved.hair_ribbon_bow_L },
  { id: 'hair_side_R', name: 'Right Side Hair (3-Step)', nameZh: '右侧发（独立三段摆）', group: 'hair', pivot: [322 / W1, 175 / H1], meshCols: 10, meshRows: 14, ...saved.hair_side_R },
  { id: 'hair_side_L', name: 'Left Side Hair (3-Step)', nameZh: '左侧发（独立三段摆）', group: 'hair', pivot: [541 / W1, 175 / H1], meshCols: 10, meshRows: 14, ...saved.hair_side_L },
  { id: 'hair_bangs', name: 'Center Bangs & Crown', nameZh: '标志中刘海与头顶发冠', group: 'hair', pivot: [0.5, 130 / H1], meshCols: 14, meshRows: 12, ...saved.hair_bangs },
].map(({ rawBox1x, ...rest }, idx) => ({
  ...rest,
  zIndex: idx,
  visible: true,
  opacity: 1,
}));

const manifest = {
  modelName: 'アル・アジフ Al Azif · First-Edition Transparent NB3 2x Live2D',
  version: '5.0.0-nb3-transparent-first-ed-al-azif',
  canvasWidth: W1,
  canvasHeight: H1,
  headPivot,
  neckPivot,
  eyeLCenter: eyeL.center,
  eyeRCenter: eyeR.center,
  mouthCenter: micro.mouthCenter,
  parts,
};

fs.writeFileSync(path.join(OUT_MODEL_DIR, 'rig.json'), JSON.stringify(manifest, null, 2));
console.log(`Saved ${parts.length} native 2x transparent-source Live2D parts and rig.json!`);

// Build neutral 2x composite (1728x2304) -> downsample to 864x1152 for public/model/master_front.png
// AND save 2x native verification close-ups of face/eyes/hair, hands+ribbons, and skirt+legs!
const comp2x = createEmpty(W, H);
for (let p = 0; p < W * H; p++) {
  const i = p * 4;
  comp2x.data[i] = 128; comp2x.data[i + 1] = 136; comp2x.data[i + 2] = 150; comp2x.data[i + 3] = 255;
}
const neutralIds = [
  'back_hair', 'hair_ribbon_back_R', 'hair_ribbon_back_L', 'wing_R', 'wing_L',
  'wrist_ribbon_R', 'wrist_ribbon_L', 'arm_R', 'arm_L',
  'body_inner', 'neck_shadow', 'jacket_torso',
  'ear_R', 'ear_L', 'face_base', 'nose',
  'eye_R_sclera', 'eye_L_sclera', 'eye_R_iris', 'eye_L_iris',
  'eye_R_highlight_sub', 'eye_L_highlight_sub', 'eye_R_highlight_main', 'eye_L_highlight_main',
  'eye_R_lashes_lower', 'eye_L_lashes_lower', 'eye_R_lashes_upper', 'eye_L_lashes_upper',
  'eye_R_crease', 'eye_L_crease', 'mouth_closed', 'brow_R', 'brow_L',
  'hair_ribbon_bow_R', 'hair_ribbon_bow_L', 'hair_side_R', 'hair_side_L', 'hair_bangs',
];
for (const id of neutralIds) {
  const p = parts.find((x) => x.id === id);
  const img = PNG.sync.read(fs.readFileSync(path.join(OUT_PARTS_DIR, `${id}.png`)));
  alphaComposite(comp2x, img, p.bounds.x * SCALE, p.bounds.y * SCALE, 1);
}
for (const bid of ['brow_R', 'brow_L']) {
  const bp = parts.find((x) => x.id === bid);
  const img = PNG.sync.read(fs.readFileSync(path.join(OUT_PARTS_DIR, `${bid}.png`)));
  alphaComposite(comp2x, img, bp.bounds.x * SCALE, bp.bounds.y * SCALE, 0.65);
}

const comp2xBuf = PNG.sync.write(comp2x);
await sharp(comp2xBuf).resize(W1, H1, { kernel: 'lanczos3' }).png().toFile(path.join(OUT_MODEL_DIR, 'master_front.png'));
await sharp(comp2xBuf).extract({ left: 560, top: 140, width: 608, height: 560 }).png().toFile(path.join(SCRATCH_DIR, 'verify_v5_face_eyes.png'));
await sharp(comp2xBuf).extract({ left: 40, top: 1200, width: 620, height: 800 }).png().toFile(path.join(SCRATCH_DIR, 'verify_v5_hand_ribbon.png'));
await sharp(comp2xBuf).extract({ left: 400, top: 1300, width: 928, height: 760 }).png().toFile(path.join(SCRATCH_DIR, 'verify_v5_skirt_legs.png'));
console.log('Saved v5 master_front.png + face/hand/skirt verification closeups!');
