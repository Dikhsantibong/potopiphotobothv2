import { NextResponse } from 'next/server';

// ── File asli template/stiker ─────────────────────────────────────────────
// Server (potopi.site) berada di belakang CDN Hostinger yang memperkecil dan
// mengompres ulang setiap gambar /storage/... (terukur: 4492 px → 1600 px).
// Template yang diambil lewat URL itu membuat bingkai di foto akhir buram.
// Untuk template & stiker, ambil file aslinya lewat API server
// (/api/storage-files, autentikasi token mesin). Bila gagal — server lama,
// jaringan, atau file tidak ada — kembali ke cara lama (fetch URL langsung).
const ORIGINAL_FOLDERS = ['templates/', 'stickers/'];

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** Path storage (mis. "templates/abc.png") bila url menunjuk ke /storage server kita. */
function storagePathFor(url: string): string | null {
  const baseUrl = (process.env.BASE_URL || '').replace(/\/$/, '').trim();
  if (!baseUrl) return null;
  const prefix = `${baseUrl}/storage/`;
  if (!url.startsWith(prefix)) return null;
  let path: string;
  try {
    path = decodeURIComponent(url.slice(prefix.length).split(/[?#]/)[0]);
  } catch {
    return null;
  }
  return ORIGINAL_FOLDERS.some((folder) => path.startsWith(folder)) ? path : null;
}

/** Pastikan isi benar-benar gambar (bukan halaman error) sebelum dipakai. */
function looksLikeImage(buf: Uint8Array): boolean {
  if (buf.length < 12) return false;
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const gif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;
  const webp = buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45;
  return png || jpeg || gif || webp;
}

async function fetchOriginal(path: string): Promise<{ data: ArrayBuffer; contentType: string } | null> {
  const baseUrl = (process.env.BASE_URL || '').replace(/\/$/, '').trim();
  const token = process.env.TOKEN;
  if (!baseUrl || !token) return null;
  try {
    const res = await fetch(`${baseUrl}/api/storage-files?path=${encodeURIComponent(path)}`, {
      headers: { 'X-Machine-Token': token, 'Accept': 'application/octet-stream' },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      console.warn(`[Image Proxy] File asli ${path} tidak tersedia (HTTP ${res.status}), memakai URL biasa.`);
      return null;
    }
    const data = await res.arrayBuffer();
    if (!looksLikeImage(new Uint8Array(data))) {
      console.warn(`[Image Proxy] Respons file asli ${path} bukan gambar, memakai URL biasa.`);
      return null;
    }
    const ext = path.split('.').pop()?.toLowerCase() || '';
    return { data, contentType: MIME_BY_EXT[ext] || 'image/png' };
  } catch (err) {
    console.warn(`[Image Proxy] Gagal mengambil file asli ${path}, memakai URL biasa:`, (err as Error).message);
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const url = searchParams.get('url');

    if (!url) {
      return new NextResponse('URL parameter is required', { status: 400 });
    }

    const headers = new Headers();
    headers.set('Cache-Control', 'public, max-age=86400');
    // Set CORS headers so the canvas can load it without being tainted
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');

    const storagePath = storagePathFor(url);
    const original = storagePath ? await fetchOriginal(storagePath) : null;
    if (original) {
      headers.set('Content-Type', original.contentType);
      headers.set('X-Image-Source', 'original');
      return new NextResponse(original.data, { status: 200, headers });
    }

    const response = await fetch(url);

    if (!response.ok) {
      return new NextResponse(`Failed to fetch image: ${response.statusText}`, { status: response.status });
    }

    const arrayBuffer = await response.arrayBuffer();
    const contentType = response.headers.get('content-type') || 'image/png';

    headers.set('Content-Type', contentType);
    headers.set('X-Image-Source', 'direct');

    return new NextResponse(arrayBuffer, {
      status: 200,
      headers,
    });
  } catch (error) {
    console.error('Image Proxy Error:', error);
    return new NextResponse('Internal Server Error', { status: 500 });
  }
}
