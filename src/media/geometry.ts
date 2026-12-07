export type Pixels = { width: number; height: number; data: Uint8Array };
type Output = { data: ArrayLike<number> };
type Box = { x: number; y: number; w: number; h: number; score: number; points: number[] };
const size = 640;
export async function detectorInput(image: Pixels) {
  const scale = Math.min(size / image.width, size / image.height);
  const width = Math.round(image.width * scale),
    height = Math.round(image.height * scale);
  const plane = size * size,
    out = new Float32Array(3 * plane);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src =
        4 *
        (Math.min(image.height - 1, Math.floor(y / scale)) * image.width +
          Math.min(image.width - 1, Math.floor(x / scale)));
      const i = y * size + x;
      out[i] = image.data[src + 2];
      out[plane + i] = image.data[src + 1];
      out[2 * plane + i] = image.data[src];
    }
    if (y % 96 === 95) await new Promise((r) => setTimeout(r, 0));
  }
  return { tensor: out, scale };
}
function overlap(a: Box, b: Box) {
  const area =
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return area / (a.w * a.h + b.w * b.h - area);
}
export function boxes(outputs: Record<string, Output>, scale: number, width: number, height: number) {
  const all: Box[] = [];
  for (const stride of [8, 16, 32]) {
    const cols = size / stride,
      cls = outputs['cls_' + stride].data,
      obj = outputs['obj_' + stride].data,
      b = outputs['bbox_' + stride].data,
      k = outputs['kps_' + stride].data;
    for (let i = 0; i < cols * cols; i++) {
      const score = Math.sqrt(Math.max(0, Math.min(1, cls[i])) * Math.max(0, Math.min(1, obj[i])));
      if (score < 0.82) continue;
      const col = i % cols,
        row = Math.floor(i / cols),
        step = stride / scale,
        w = Math.exp(b[i * 4 + 2]) * step,
        h = Math.exp(b[i * 4 + 3]) * step;
      const cx = (col + b[i * 4]) * step,
        cy = (row + b[i * 4 + 1]) * step;
      if (cx >= width || cy >= height || cx < 0 || cy < 0) continue;
      const points = Array.from({ length: 10 }, (_, j) => (k[i * 10 + j] + (j % 2 ? row : col)) * step);
      all.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, points });
    }
  }
  const keep: Box[] = [];
  for (const b of all.sort((a, b) => b.score - a.score))
    if (!keep.some((k) => overlap(k, b) > 0.32)) keep.push(b);
  return keep;
}
const target = [
  38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041,
];
/** Fit an inverse similarity transform from SFace's canonical landmarks to the source. */
export function alignedInput(img: Pixels, p: number[]) {
  let tx = 0,
    ty = 0,
    sx = 0,
    sy = 0;
  for (let j = 0; j < 10; j += 2) {
    tx += target[j] / 5;
    ty += target[j + 1] / 5;
    sx += p[j] / 5;
    sy += p[j + 1] / 5;
  }
  let a = 0,
    b = 0,
    d = 0;
  for (let j = 0; j < 10; j += 2) {
    const x = target[j] - tx,
      y = target[j + 1] - ty,
      u = p[j] - sx,
      v = p[j + 1] - sy;
    a += x * u + y * v;
    b += x * v - y * u;
    d += x * x + y * y;
  }
  a /= d;
  b /= d;
  const side = 112,
    plane = side * side,
    data = new Float32Array(plane * 3);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const u = a * (x - tx) - b * (y - ty) + sx,
        v = b * (x - tx) + a * (y - ty) + sy;
      if (u < 0 || v < 0 || u >= img.width - 1 || v >= img.height - 1) continue;
      const x0 = Math.floor(u),
        y0 = Math.floor(v),
        fx = u - x0,
        fy = v - y0,
        i = (y0 * img.width + x0) * 4;
      for (let c = 0; c < 3; c++) {
        const z = i + c;
        data[c * plane + y * side + x] =
          (1 - fy) * ((1 - fx) * img.data[z] + fx * img.data[z + 4]) +
          fy * ((1 - fx) * img.data[z + 4 * img.width] + fx * img.data[z + 4 * img.width + 4]);
      }
    }
  return data;
}
export function normalized(vals: ArrayLike<number>) {
  const vec = Array.from(vals);
  const len = Math.sqrt(vec.reduce((n, x) => n + x * x, 0));
  if (!len || !Number.isFinite(len)) throw Error('Face model returned an invalid vector.');
  return vec.map((x) => x / len);
}
