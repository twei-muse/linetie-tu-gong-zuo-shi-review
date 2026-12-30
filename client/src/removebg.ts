// Automatic background removal for generated sticker images.
//
// The image generator cannot produce a transparent background, so the
// generation prompt asks for one single flat solid key color (pure
// magenta / green / blue, chosen to avoid the character's own colors).
// This module turns that solid background transparent in the browser:
//   1. sample the background color from the four corners,
//   2. flood-fill inward from every border pixel (edge-connected, so
//      same-colored parts inside the character are not eaten),
//   3. feather alpha by color distance across a tolerance band,
//   4. despill edge pixels by unmixing the key color out of them.
// For older images whose background is not a perfect solid, the corner
// sample is the dominant corner color and the flood fill also follows
// gradual color steps, which handles soft gradients/shadows to a
// degree. Fur edges, pale fur close to the background color, and text
// touching the image edge can still leave a fringe — the UI keeps the
// previous version restorable for exactly that case.

export interface RemoveBgStats {
  /** Fraction of pixels fully transparent after removal (0..1). */
  transparentRatio: number;
  /** Fraction already (near-)transparent before removal (0..1). */
  alreadyTransparentRatio: number;
  /** Sampled background color. */
  bg: { r: number; g: number; b: number };
}

export interface RemoveBgResult {
  stats: RemoveBgStats;
  /** True when the image already had a transparent background. */
  alreadyTransparent: boolean;
}

/** Tolerance slider range shared by the UI. */
export const BG_TOLERANCE_MIN = 0;
export const BG_TOLERANCE_MAX = 100;
export const BG_TOLERANCE_DEFAULT = 40;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Dominant background color from the four corner patches (median per
 * channel, ignoring already-transparent pixels). */
export function sampleBackgroundColor(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { r: number; g: number; b: number } {
  const patch = Math.max(2, Math.round(Math.min(width, height) * 0.04));
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const corners: [number, number][] = [
    [0, 0],
    [width - patch, 0],
    [0, height - patch],
    [width - patch, height - patch],
  ];
  for (const [cx, cy] of corners) {
    for (let y = cy; y < Math.min(height, cy + patch); y++) {
      for (let x = cx; x < Math.min(width, cx + patch); x++) {
        const i = (y * width + x) * 4;
        if ((data[i + 3] ?? 0) < 128) continue;
        rs.push(data[i] ?? 0);
        gs.push(data[i + 1] ?? 0);
        bs.push(data[i + 2] ?? 0);
      }
    }
  }
  if (rs.length === 0) return { r: 255, g: 255, b: 255 };
  return { r: median(rs), g: median(gs), b: median(bs) };
}

/**
 * Remove the background in place on RGBA pixel data.
 * `tolerance` 0..100: higher removes more (wider color band).
 * Returns stats; the caller decides whether the result is usable
 * (too little removed = no solid background found, too much = the
 * character itself was eaten) and keeps the original on failure.
 */
export function removeBackgroundPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance: number,
): RemoveBgResult {
  const total = width * height;
  let alreadyTransparent = 0;
  for (let p = 0; p < total; p++) {
    if ((data[p * 4 + 3] ?? 0) < 16) alreadyTransparent += 1;
  }
  const alreadyTransparentRatio = total ? alreadyTransparent / total : 0;
  const bg = sampleBackgroundColor(data, width, height);
  // Already transparent (e.g. removed earlier): leave pixels untouched.
  if (alreadyTransparentRatio > 0.08) {
    return {
      stats: { transparentRatio: alreadyTransparentRatio, alreadyTransparentRatio, bg },
      alreadyTransparent: true,
    };
  }

  const tol = Math.min(BG_TOLERANCE_MAX, Math.max(BG_TOLERANCE_MIN, tolerance));
  // Color-distance band: at/below `inner` fully transparent, at/above
  // `outer` fully opaque, feathered in between.
  const outer = 24 + tol * 2.4; // 24..264 (max RGB distance ~441)
  const inner = outer * 0.45;
  // Gradual-step allowance so a soft gradient/shadow background is
  // followed even where it drifts beyond `outer` from the corner color.
  const stepLimit = 10 + tol * 0.35;
  const driftLimit = outer * 1.9;

  const distToBg = (i: number): number => {
    const dr = (data[i] ?? 0) - bg.r;
    const dg = (data[i + 1] ?? 0) - bg.g;
    const db = (data[i + 2] ?? 0) - bg.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  // Edge-connected flood fill from the border.
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;
  const push = (p: number) => {
    if (!visited[p]) {
      visited[p] = 1;
      queue[qTail++] = p;
    }
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  // Border seeds that are clearly not background (character touching
  // the edge) must not start the flood: drop seeds far from bg color,
  // unless already transparent.
  // (Rebuild the queue with only plausible seeds.)
  {
    let kept = 0;
    for (let q = 0; q < qTail; q++) {
      const p = queue[q] ?? 0;
      const i = p * 4;
      if ((data[i + 3] ?? 0) < 128 || distToBg(i) <= driftLimit) {
        queue[kept++] = p;
      } else {
        visited[p] = 0;
      }
    }
    qTail = kept;
  }

  const inBackground = new Uint8Array(total);
  while (qHead < qTail) {
    const p = queue[qHead++] ?? 0;
    inBackground[p] = 1;
    const x = p % width;
    const y = (p - x) / width;
    const i = p * 4;
    const neighbors: number[] = [];
    if (x > 0) neighbors.push(p - 1);
    if (x < width - 1) neighbors.push(p + 1);
    if (y > 0) neighbors.push(p - width);
    if (y < height - 1) neighbors.push(p + width);
    for (const n of neighbors) {
      if (visited[n]) continue;
      const ni = n * 4;
      if ((data[ni + 3] ?? 0) < 128) {
        push(n);
        continue;
      }
      const d = distToBg(ni);
      if (d <= outer) {
        push(n);
        continue;
      }
      // Follow gradual drift (gradient/shadow) a limited way.
      if (d <= driftLimit) {
        const dr = (data[ni] ?? 0) - (data[i] ?? 0);
        const dg = (data[ni + 1] ?? 0) - (data[i + 1] ?? 0);
        const db = (data[ni + 2] ?? 0) - (data[i + 2] ?? 0);
        if (Math.sqrt(dr * dr + dg * dg + db * db) <= stepLimit) push(n);
      }
    }
  }

  // Enclosed pockets of a saturated key color (e.g. between arm and
  // body) are not border-connected; clear near-exact key color
  // everywhere when the background is a chroma key, which the prompt
  // guarantees the character does not use.
  const bgSaturation = Math.max(bg.r, bg.g, bg.b) - Math.min(bg.r, bg.g, bg.b);
  const isChromaKey = bgSaturation > 140;
  if (isChromaKey) {
    for (let p = 0; p < total; p++) {
      if (inBackground[p]) continue;
      const i = p * 4;
      if ((data[i + 3] ?? 0) >= 128 && distToBg(i) <= inner) inBackground[p] = 1;
    }
  }

  // Chroma-key fringe ring: anti-aliased edge pixels are blends of
  // character and key color, often farther from the key than `outer`,
  // so the flood fill stops before them and they would stay as an
  // opaque magenta/green halo. For two rings around the removed
  // region, estimate coverage from the distance to the key color and
  // unmix. Only pixels actually tinted toward the key color qualify,
  // so a naturally key-adjacent character color is left alone.
  const keyTinted = (i: number): boolean => {
    const channels = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
    const bgChannels = [bg.r, bg.g, bg.b];
    // Key-dominant channels (high in bg) must exceed key-absent
    // channels (low in bg) in the pixel, as a key blend would.
    let tinted = false;
    for (let c = 0; c < 3; c++) {
      if ((bgChannels[c] ?? 0) > 180) {
        for (let o = 0; o < 3; o++) {
          if ((bgChannels[o] ?? 0) < 80 && (channels[c] ?? 0) > (channels[o] ?? 0) + 30) {
            tinted = true;
          }
        }
      }
    }
    return tinted;
  };
  const edgeAlpha = new Float32Array(total).fill(-1);
  if (isChromaKey) {
    let frontier = inBackground;
    for (let ring = 0; ring < 2; ring++) {
      const next = new Uint8Array(total);
      for (let p = 0; p < total; p++) {
        if (inBackground[p] || (edgeAlpha[p] ?? -1) >= 0) continue;
        const x = p % width;
        const y = (p - x) / width;
        const touches =
          (x > 0 && frontier[p - 1]) ||
          (x < width - 1 && frontier[p + 1]) ||
          (y > 0 && frontier[p - width]) ||
          (y < height - 1 && frontier[p + width]);
        if (!touches) continue;
        const i = p * 4;
        if ((data[i + 3] ?? 0) < 128) continue;
        const d = distToBg(i);
        if (d > outer * 1.9 || !keyTinted(i)) continue;
        // Blend model: d ~= (1 - coverage) * dist(fg, key); with a
        // typical fg-to-key distance this estimates coverage well
        // enough for a 1-2px feather ring.
        const coverage = Math.min(1, Math.max(0.05, 1 - d / (outer * 2.6)));
        edgeAlpha[p] = coverage;
        next[p] = 1;
      }
      frontier = next;
    }
  }

  let transparent = 0;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    const origAlpha = data[i + 3] ?? 0;
    if (!inBackground[p]) {
      if (origAlpha < 16) transparent += 1;
      const coverage = edgeAlpha[p] ?? -1;
      if (coverage >= 0 && origAlpha >= 16) {
        const alpha = Math.round(origAlpha * coverage);
        const a = Math.max(0.05, alpha / 255);
        const unmix = (obs: number, bgc: number) =>
          Math.min(255, Math.max(0, Math.round((obs - (1 - a) * bgc) / a)));
        data[i] = unmix(data[i] ?? 0, bg.r);
        data[i + 1] = unmix(data[i + 1] ?? 0, bg.g);
        data[i + 2] = unmix(data[i + 2] ?? 0, bg.b);
        data[i + 3] = alpha;
        if (alpha < 16) transparent += 1;
      }
      continue;
    }
    if (origAlpha < 16) {
      data[i + 3] = 0;
      transparent += 1;
      continue;
    }
    const d = distToBg(i);
    let alpha: number;
    if (d <= inner) alpha = 0;
    else if (d >= outer) alpha = origAlpha;
    else {
      const t = (d - inner) / (outer - inner);
      const smooth = t * t * (3 - 2 * t);
      alpha = Math.round(origAlpha * smooth);
    }
    if (alpha <= 0) {
      data[i + 3] = 0;
      transparent += 1;
      continue;
    }
    if (alpha < origAlpha) {
      // Despill: unmix the key color from the semi-transparent edge
      // pixel, observed = a*fg + (1-a)*bg  =>  fg = (obs-(1-a)*bg)/a.
      const a = alpha / 255;
      const unmix = (obs: number, bgc: number) =>
        Math.min(255, Math.max(0, Math.round((obs - (1 - a) * bgc) / a)));
      data[i] = unmix(data[i] ?? 0, bg.r);
      data[i + 1] = unmix(data[i + 1] ?? 0, bg.g);
      data[i + 2] = unmix(data[i + 2] ?? 0, bg.b);
      data[i + 3] = alpha;
      if (alpha < 16) transparent += 1;
    }
  }

  return {
    stats: {
      transparentRatio: total ? transparent / total : 0,
      alreadyTransparentRatio,
      bg,
    },
    alreadyTransparent: false,
  };
}

/** Whether a removal result is safe to save over the original. */
export function removalUsable(result: RemoveBgResult): { ok: boolean; reason?: string } {
  if (result.alreadyTransparent) return { ok: true };
  const ratio = result.stats.transparentRatio;
  if (ratio < 0.03) {
    return { ok: false, reason: "找不到可去除的純色背景（透明比例太低），已保留原圖；可調高去背強度再試" };
  }
  if (ratio > 0.92) {
    return { ok: false, reason: "去背範圍太大、可能把角色也去掉了，已保留原圖；請調低去背強度再試" };
  }
  return { ok: true };
}

async function loadBitmap(url: string): Promise<ImageBitmap> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("讀取圖片失敗，請重新整理後再試");
  return createImageBitmap(await response.blob());
}

/** Draw an image URL to a canvas capped at `maxEdge` on the long side. */
export async function imageUrlToCanvas(
  url: string,
  maxEdge: number,
): Promise<HTMLCanvasElement> {
  const bitmap = await loadBitmap(url);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    throw new Error("瀏覽器不支援圖片處理，無法去背");
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

export interface RemovedImage {
  blob: Blob;
  width: number;
  height: number;
  result: RemoveBgResult;
}

/**
 * Full removal for saving: process at up to 1280px (stickers export at
 * 320x270, so this keeps quality while bounding the PNG size) and
 * return a transparent PNG blob. Throws with a user-facing message
 * when the result is not usable; the caller keeps the original.
 */
export async function removeBackgroundFromUrl(
  url: string,
  tolerance: number,
): Promise<RemovedImage> {
  const canvas = await imageUrlToCanvas(url, 1280);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("瀏覽器不支援圖片處理，無法去背");
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const result = removeBackgroundPixels(
    imageData.data,
    canvas.width,
    canvas.height,
    tolerance,
  );
  const usable = removalUsable(result);
  if (!usable.ok) throw new Error(usable.reason ?? "去背失敗，已保留原圖");
  ctx.putImageData(imageData, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("去背結果產生失敗，已保留原圖");
  return { blob, width: canvas.width, height: canvas.height, result };
}
