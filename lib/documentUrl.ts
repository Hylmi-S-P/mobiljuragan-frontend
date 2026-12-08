/**
 * Mengubah URL berkas dokumen dari API menjadi URL yang bisa dipakai browser.
 *
 * Express menyimpan path relatif (`/api/v1/documents/file/<booking>/<berkas>`)
 * dan mewajibkan header Authorization. Tag `<img>` tidak bisa mengirim header,
 * jadi path diarahkan ke route handler `/api/documents/file/...` yang menyisipkan
 * token dari cookie sesi admin.
 */
const API_FILE_MARKER = "/api/v1/documents/file/";
const LOCAL_FILE_PREFIX = "/api/documents/file/";
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export function resolveDocumentUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;

  if (trimmed.startsWith("data:")) {
    return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }

  const markerIndex = trimmed.indexOf(API_FILE_MARKER);
  if (markerIndex >= 0) {
    return `${LOCAL_FILE_PREFIX}${trimmed.slice(markerIndex + API_FILE_MARKER.length)}`;
  }

  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** Dokumen bertipe PDF tidak bisa dirender `<img>`. */
export function isPdfUrl(url: string): boolean {
  return /\.pdf(?:$|\?)/i.test(url);
}
