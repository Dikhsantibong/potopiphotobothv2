import localforage from "localforage";
import { loadOriginalPhoto, readOriginalPaths } from "./originalPhotos";

// ── Foto akhir versi HD ──────────────────────────────────────────────────
// Foto akhir standar (localStorage "finalRenderImage") berukuran sama dengan
// file template. Banyak template hanya 800–1800 px, sehingga foto kamera
// 6000 px menyusut jadi beberapa ratus piksel per frame dan terlihat pecah.
//
// Di sini foto akhir digambar ulang di kanvas 1–4x lebih besar, dengan foto
// dari FILE ASLI kamera. Versi standar tetap dibuat seperti biasa dan menjadi
// cadangan: bila versi HD gagal dibuat, tidak cocok, atau ditolak server,
// alur lama dipakai. Disimpan di IndexedDB karena terlalu besar untuk
// localStorage (batas ±10 MB).

const HD_KEY = "finalRenderHd";

/** Sisi panjang yang dituju: 3600 px = 4R pada 600 dpi. */
const TARGET_LONG_SIDE = 3600;
const MAX_SCALE = 4;

/** Server membatasi field "image" 10 MB; sisakan ruang. */
const MAX_BYTES = 9.5 * 1024 * 1024;

/** Selisih kecerahan rata-rata (0–255) yang masih dianggap gambar yang sama. */
const SAME_IMAGE_TOLERANCE = 12;

const THUMB = 32;

type PhotoEdit = { brightness?: number; contrast?: number; activeFilter?: string };

/** Filter CSS/canvas untuk penyesuaian foto. Dipakai juga oleh halaman kamera. */
export function buildFilterStyle(edit: PhotoEdit): string {
  const b = 100 + (edit.brightness || 0);
  const c = 100 + (edit.contrast || 0);
  let extra = "";
  switch (edit.activeFilter) {
    case "bw": extra = " grayscale(100%)"; break;
    case "sepia": extra = " sepia(100%)"; break;
    case "vintage": extra = " sepia(50%) contrast(90%) brightness(110%) hue-rotate(-10deg)"; break;
    case "cinematic": extra = " contrast(120%) saturate(130%) brightness(95%)"; break;
    case "portrait": extra = " brightness(110%) saturate(110%) contrast(95%)"; break;
    case "vibrant": extra = " saturate(150%) contrast(110%)"; break;
    case "fade": extra = " contrast(85%) brightness(110%) saturate(80%)"; break;
  }
  return `brightness(${b}%) contrast(${c}%)${extra}`;
}

/** Kelipatan bulat agar posisi frame & garis template tetap presisi. */
export function hdScaleFor(width: number, height: number): number {
  return Math.max(1, Math.min(MAX_SCALE, Math.round(TARGET_LONG_SIDE / Math.max(width, height))));
}

export function setHighQualitySmoothing(ctx: CanvasRenderingContext2D) {
  // Bawaan browser "low" membuat foto besar yang diperkecil jadi bergerigi.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Gambar tidak bisa dimuat"));
    img.src = src;
  });
}

/** Kecerahan 32x32 untuk membandingkan isi dua gambar. */
function luminance(source: CanvasImageSource): Float32Array {
  // Dua tahap: langsung dari 6000 px ke 32 px terlalu kasar untuk dibandingkan.
  const mid = document.createElement("canvas");
  mid.width = mid.height = THUMB * 8;
  const midCtx = mid.getContext("2d")!;
  setHighQualitySmoothing(midCtx);
  midCtx.drawImage(source, 0, 0, mid.width, mid.height);

  const px = midCtx.getImageData(0, 0, mid.width, mid.height).data;
  const out = new Float32Array(THUMB * THUMB);
  for (let y = 0; y < mid.height; y++) {
    for (let x = 0; x < mid.width; x++) {
      const i = (y * mid.width + x) * 4;
      out[(y >> 3) * THUMB + (x >> 3)] += (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) / 64;
    }
  }
  return out;
}

function difference(a: Float32Array, b: Float32Array, mirrored = false): number {
  let sum = 0;
  for (let y = 0; y < THUMB; y++) {
    for (let x = 0; x < THUMB; x++) {
      sum += Math.abs(a[y * THUMB + x] - b[y * THUMB + (mirrored ? THUMB - 1 - x : x)]);
    }
  }
  return sum / (THUMB * THUMB);
}

/**
 * Cocokkan file asli dengan foto yang dilihat customer. File asli tidak pernah
 * di-mirror, sedangkan foto di layar bisa di-mirror — arahnya ditentukan dari
 * isi gambar. null = bukan foto yang sama, jangan dipakai.
 */
function matchOriginal(original: HTMLImageElement, shown: HTMLImageElement): { mirrored: boolean } | null {
  const ratio = (original.naturalWidth / original.naturalHeight) / (shown.naturalWidth / shown.naturalHeight);
  if (Math.abs(ratio - 1) > 0.02) return null;
  if (original.naturalWidth <= shown.naturalWidth) return null; // tidak lebih tajam

  const a = luminance(shown);
  const b = luminance(original);
  const normal = difference(a, b);
  const flipped = difference(a, b, true);
  if (Math.min(normal, flipped) > SAME_IMAGE_TOLERANCE) return null;
  return { mirrored: flipped < normal };
}

const toBlob = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

export interface HdRenderInput {
  width: number;
  height: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  frames: any[];
  /** Gambar template yang sudah dimuat; null bila template tidak punya gambar. */
  templateImage: HTMLImageElement | null;
  /** Foto setelah filter (capturedPhotos) dan sebelum filter (rawPhotos). */
  capturedPhotos: (string | null)[];
  rawPhotos: (string | null)[];
  edits: Record<number, PhotoEdit>;
  /** Gambar lapisan di atas template (stiker, coretan) dalam koordinat template. */
  drawOverlay: (ctx: CanvasRenderingContext2D) => void;
  /** Foto akhir standar, pembanding isi. */
  standardCanvas: HTMLCanvasElement;
}

/** Buat foto akhir HD. null bila tidak ada gunanya atau hasilnya tidak cocok. */
export async function renderFinalImageHd(input: HdRenderInput): Promise<Blob | null> {
  const { width, height, frames, templateImage, capturedPhotos, rawPhotos, edits } = input;
  const scale = hdScaleFor(width, height);

  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  setHighQualitySmoothing(ctx);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Mulai dari sini semua koordinat memakai satuan template.
  ctx.scale(scale, scale);

  const originalPaths = readOriginalPaths();
  let originalsUsed = 0;

  for (let i = 0; i < capturedPhotos.length; i++) {
    const captured = capturedPhotos[i];
    const frame = frames[i];
    if (!captured || !frame) continue;

    let img: HTMLImageElement | null = null;
    let objectUrl: string | null = null;
    let mirrored = false;
    let filter = "none";

    // Satu per satu: foto 24 MP memakan ±96 MB saat di-decode.
    const original = rawPhotos[i] ? await loadOriginalPhoto(originalPaths[i]) : null;
    if (original) {
      objectUrl = URL.createObjectURL(original.blob);
      try {
        const candidate = await loadImage(objectUrl);
        const match = matchOriginal(candidate, await loadImage(rawPhotos[i]!));
        if (match) {
          img = candidate;
          mirrored = match.mirrored;
          filter = buildFilterStyle(edits[i] || {});
          originalsUsed++;
        } else {
          console.warn(`[FinalHD] Frame ${i + 1}: file asli tidak cocok/tidak lebih besar, memakai foto versi tampilan.`);
        }
      } catch (err) {
        console.warn(`[FinalHD] Frame ${i + 1}: file asli gagal dimuat, memakai foto versi tampilan:`, err);
      }
    }
    // Foto versi tampilan sudah memuat mirror & filter.
    if (!img) img = await loadImage(captured);

    const x = parseInt(frame.x, 10);
    const y = parseInt(frame.y, 10);
    const fw = parseInt(frame.width, 10);
    const fh = parseInt(frame.height, 10);
    const angle = frame.angle ? parseFloat(frame.angle) : 0;

    // Crop "cover" — sama persis dengan penggabungan standar di /render.
    const iw = img.naturalWidth, ih = img.naturalHeight;
    let sx = 0, sy = 0, sw = iw, sh = ih;
    if (iw / ih > fw / fh) {
      sw = ih * (fw / fh);
      sx = (iw - sw) / 2;
    } else {
      sh = iw / (fw / fh);
      sy = (ih - sh) / 2;
    }

    ctx.save();
    ctx.translate(x + fw / 2, y + fh / 2);
    ctx.rotate((angle * Math.PI) / 180);
    if (mirrored) ctx.scale(-1, 1);
    ctx.filter = filter;
    ctx.drawImage(img, sx, sy, sw, sh, -fw / 2, -fh / 2, fw, fh);
    ctx.restore();

    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }

  if (scale === 1 && originalsUsed === 0) return null; // tidak lebih baik dari versi standar

  if (templateImage) ctx.drawImage(templateImage, 0, 0, width, height);
  input.drawOverlay(ctx);

  // Pengaman terakhir: isinya harus sama dengan foto akhir yang dilihat customer.
  const diff = difference(luminance(input.standardCanvas), luminance(canvas));
  if (diff > SAME_IMAGE_TOLERANCE) {
    console.warn(`[FinalHD] Hasil HD berbeda dari foto akhir standar (selisih ${diff.toFixed(1)}), tidak dipakai.`);
    return null;
  }

  for (const quality of [0.95, 0.92, 0.88, 0.82]) {
    const blob = await toBlob(canvas, quality);
    if (blob && blob.size <= MAX_BYTES) {
      console.log(`[FinalHD] Foto akhir ${canvas.width}x${canvas.height} (${scale}x template), ${(blob.size / 1024 / 1024).toFixed(1)} MB, ${originalsUsed} foto dari file asli kamera`);
      return blob;
    }
  }
  return null;
}

// Penanda agar versi HD hanya dipakai bersama foto akhir standar pasangannya,
// tidak pernah tertukar dengan sisa sesi sebelumnya.
const pairKey = (standardDataUrl: string) => `${standardDataUrl.length}:${standardDataUrl.slice(-64)}`;

export async function saveFinalImageHd(standardDataUrl: string, blob: Blob) {
  await localforage.setItem(HD_KEY, { pair: pairKey(standardDataUrl), blob });
}

export async function loadFinalImageHd(standardDataUrl: string | null): Promise<Blob | null> {
  if (!standardDataUrl) return null;
  try {
    const saved = await localforage.getItem<{ pair: string; blob: Blob }>(HD_KEY);
    return saved?.blob instanceof Blob && saved.pair === pairKey(standardDataUrl) ? saved.blob : null;
  } catch (err) {
    console.warn("[FinalHD] Gagal membaca foto akhir HD, memakai versi standar:", err);
    return null;
  }
}

export async function clearFinalImageHd() {
  try {
    await localforage.removeItem(HD_KEY);
  } catch { /* abaikan */ }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
