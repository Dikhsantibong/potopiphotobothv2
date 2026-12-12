import { getCameraBridge } from "../hooks/useCamera";

// ── Foto asli untuk upload ───────────────────────────────────────────────
// Foto yang dipakai tampilan, render, dan cetak adalah versi 1920 px (hemat
// memori & muat di localStorage). Untuk upload ke server, foto per frame
// diambil dari FILE ASLI kamera di folder sesi — byte-per-byte apa adanya,
// tanpa resize dan tanpa re-encode (EXIF kamera ikut utuh).
//
// Hanya berlaku untuk kamera DSLR (digiCamControl) yang memang menghasilkan
// file. Bila file asli tidak bisa dibaca (webcam, build lama, file terhapus),
// pemanggil memakai foto versi tampilan seperti sebelumnya.

/** localStorage: path file asli per frame (index = index frame), null bila tidak ada. */
export const ORIGINAL_PATHS_KEY = "originalPhotoPaths";

export function readOriginalPaths(): (string | null)[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(ORIGINAL_PATHS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.map((p) => (typeof p === "string" && p ? p : null)) : [];
  } catch {
    return [];
  }
}

export async function loadOriginalPhoto(filePath: string | null | undefined): Promise<{ blob: Blob; filename: string; isOriginal: boolean } | null> {
  if (!filePath) return null;
  const bridge = getCameraBridge();
  if (!bridge?.readOriginalPhoto) return null;
  try {
    const res = await bridge.readOriginalPhoto(filePath);
    if (!res?.ok || !res.data || res.data.byteLength === 0) {
      console.warn("[OriginalPhoto] File asli tidak bisa dibaca, memakai foto versi tampilan:", res?.error);
      return null;
    }
    // isOriginal=false: foto sesi ini terpaksa diambil dari pratinjau
    // digiCamControl dan file aslinya belum bisa diambil ulang. File itu tetap
    // yang terbaik yang tersedia (tidak lebih kecil dari versi tampilan).
    const isOriginal = res.isOriginal !== false;
    if (!isOriginal) console.warn("[OriginalPhoto] File asli kamera tidak tersedia, memakai pratinjau digiCamControl:", filePath);
    else if (res.recovered) console.log("[OriginalPhoto] File asli berhasil diambil ulang dari kamera:", res.filename);
    return { blob: new Blob([res.data as BlobPart], { type: "image/jpeg" }), filename: res.filename || "original.jpg", isOriginal };
  } catch (err) {
    console.warn("[OriginalPhoto] Gagal membaca file asli, memakai foto versi tampilan:", err);
    return null;
  }
}

/**
 * Server menolak request karena ukuran/validasi file (413 dari web server,
 * atau 422 dari Laravel bila PHP membuang upload yang melebihi batas). Dalam
 * kasus ini upload diulang dengan foto versi tampilan — perilaku lama — agar
 * transaksi tetap masuk ke server.
 */
export function isRejectedUpload(status: number): boolean {
  return status === 413 || status === 422;
}

export interface UploadQuality {
  /** Foto akhir versi HD (false = versi standar). */
  hd: boolean;
  /** File asli kamera per frame (false = foto versi tampilan). */
  originals: boolean;
}

/**
 * Kualitas untuk percobaan berikutnya setelah server menolak. Bila Laravel
 * menyebut field yang bermasalah, hanya bagian itu yang diturunkan; selain itu
 * keduanya. Selalu turun, jadi pengulangan pasti berhenti.
 */
export function lowerUploadQuality(current: UploadQuality, response: unknown): UploadQuality {
  const fields = Object.keys((response as { errors?: Record<string, unknown> } | null)?.errors || {});
  const imageOnly = fields.length > 0 && fields.every((f) => f === "image");
  const photosOnly = fields.length > 0 && fields.every((f) => f.startsWith("photos"));
  if (imageOnly && current.hd) return { ...current, hd: false };
  if (photosOnly && current.originals) return { ...current, originals: false };
  return { hd: false, originals: false };
}
