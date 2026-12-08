import { NextResponse } from "next/server";
import { getSessionToken } from "@/lib/api";

export const dynamic = "force-dynamic";

const API_BASE_URL = (
  process.env.API_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:4000/api/v1"
).replace(/\/$/, "");

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isAllowedProxyPath(relPath: string): boolean {
  if (relPath === "admin/auth/login") return false;
  if (relPath.startsWith("admin/")) return true;
  return /^payments\/booking\/[^/]+$/.test(relPath);
}

function isSameOriginMutation(request: Request): boolean {
  const secFetchSite = (request.headers.get("sec-fetch-site") ?? "").toLowerCase();
  if (secFetchSite === "cross-site") {
    return false;
  }

  const origin = request.headers.get("origin");
  if (!origin) return true;

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = (
      request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
      request.headers.get("host") ||
      ""
    ).toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

function resolveAllowedContentType(upstreamType: string | null): string {
  const normalized = (upstreamType ?? "").toLowerCase();
  if (normalized.includes("application/json")) return "application/json; charset=utf-8";
  if (normalized.includes("text/plain")) return "text/plain; charset=utf-8";
  return "application/json; charset=utf-8";
}

async function handleProxy(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const token = await getSessionToken();
  if (!token) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Sesi admin tidak ditemukan." } },
      { status: 401 },
    );
  }

  if (MUTATING_METHODS.has(request.method) && !isSameOriginMutation(request)) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Permintaan lintas situs tidak diizinkan." } },
      { status: 403 },
    );
  }

  const { path } = await context.params;
  const segments = path ?? [];
  if (
    segments.length === 0 ||
    segments.some(
      (seg) =>
        !seg ||
        seg === "." ||
        seg === ".." ||
        seg.includes("..") ||
        seg.includes("/") ||
        seg.includes("\\") ||
        seg.includes("\0"),
    )
  ) {
    return NextResponse.json(
      { error: { code: "INVALID_PATH", message: "Jalur API tidak valid." } },
      { status: 400 },
    );
  }

  const relPath = segments.join("/");
  if (!isAllowedProxyPath(relPath)) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Endpoint tidak tersedia melalui proxy." } },
      { status: 403 },
    );
  }

  const encodedPath = segments.map((seg) => encodeURIComponent(seg)).join("/");
  const incomingUrl = new URL(request.url);
  const targetUrl = `${API_BASE_URL}/${encodedPath}${incomingUrl.search}`;

  const accept = request.headers.get("accept");
  const wantsSse = (accept ?? "").toLowerCase().includes("text/event-stream");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (accept) headers.Accept = accept;

  let body: ArrayBuffer | undefined;
  if (MUTATING_METHODS.has(request.method)) {
    const contentType = request.headers.get("content-type");
    if (contentType) headers["Content-Type"] = contentType;
    const buf = await request.arrayBuffer().catch(() => null);
    if (buf && buf.byteLength > 0) {
      body = buf;
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method: request.method,
      headers,
      ...(body ? { body } : {}),
      cache: "no-store",
      signal: wantsSse
        ? request.signal
        : AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
    });
  } catch {
    return NextResponse.json(
      { error: { code: "BAD_GATEWAY", message: "Gagal menghubungi server backend." } },
      { status: 502 },
    );
  }

  const upstreamCt = (upstream.headers.get("content-type") ?? "").toLowerCase();
  if (upstream.ok && upstreamCt.includes("text/event-stream") && upstream.body) {
    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (upstream.status === 204 || upstream.status === 304) {
    return new NextResponse(null, {
      status: upstream.status,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": resolveAllowedContentType(upstream.headers.get("content-type")),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PUT = handleProxy;
export const PATCH = handleProxy;
export const DELETE = handleProxy;
