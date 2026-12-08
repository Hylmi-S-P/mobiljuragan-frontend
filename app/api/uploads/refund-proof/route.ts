import { NextResponse } from "next/server";
import { getSessionToken } from "@/lib/api";

const API_BASE_URL = (
  process.env.API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:4000/api/v1"
).replace(/\/$/, "");

export async function POST(request: Request) {
  const token = await getSessionToken();
  if (!token) {
    return NextResponse.json(
      { success: false, message: "Sesi admin tidak ditemukan." },
      { status: 401 },
    );
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return NextResponse.json(
      { success: false, message: "Format unggahan harus multipart/form-data." },
      { status: 400 },
    );
  }

  const MAX_REFUND_PROOF_BYTES = 5 * 1024 * 1024;
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 6 * 1024 * 1024) {
    return NextResponse.json(
      { success: false, message: "Ukuran berkas bukti transfer maksimal 5 MB." },
      { status: 413 },
    );
  }

  const incoming = await request.formData().catch(() => null);
  const file = incoming?.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      { success: false, message: "Berkas gambar tidak boleh kosong." },
      { status: 400 },
    );
  }

  if (file.size > MAX_REFUND_PROOF_BYTES) {
    return NextResponse.json(
      { success: false, message: "Ukuran berkas bukti transfer maksimal 5 MB." },
      { status: 413 },
    );
  }

  const outbound = new FormData();
  outbound.append("file", file, file.name);
  outbound.append("kategori", "PAYMENT_PROOF");

  let upstream: Response;
  try {
    upstream = await fetch(`${API_BASE_URL}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: outbound,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]),
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Gagal menghubungi server untuk mengunggah bukti transfer." },
      { status: 502 },
    );
  }

  const json = (await upstream.json().catch(() => null)) as {
    data?: { id?: string; url?: string };
    error?: { message?: string };
  } | null;

  if (!upstream.ok) {
    return NextResponse.json(
      {
        success: false,
        message: json?.error?.message || "Gagal mengunggah bukti transfer.",
      },
      { status: upstream.status },
    );
  }

  const mediaId = String(json?.data?.id ?? "");
  if (!mediaId) {
    return NextResponse.json(
      { success: false, message: "Server tidak mengembalikan ID media." },
      { status: 502 },
    );
  }

  return NextResponse.json({
    success: true,
    message: "Bukti transfer berhasil diunggah.",
    mediaId,
    url: String(json?.data?.url ?? ""),
  });
}
