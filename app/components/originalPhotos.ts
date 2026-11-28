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

export async function loadOriginalPhoto(filePath: string | null | undefined): Promise<{ blob: Blob; filename: string } | null> {
  if (!filePath) return null;
  const bridge = getCameraBridge();
  if (!bridge?.readOriginalPhoto) return null;
  try {
    const res = await bridge.readOriginalPhoto(filePath);
    if (!res?.ok || !res.data || res.data.byteLength === 0) {
      console.warn("[OriginalPhoto] File asli tidak bisa dibaca, memakai foto versi tampilan:", res?.error);
      return null;
    }
    return { blob: new Blob([res.data as BlobPart], { type: "image/jpeg" }), filename: res.filename || "original.jpg" };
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
