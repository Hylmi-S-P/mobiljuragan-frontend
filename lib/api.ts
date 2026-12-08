import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import type {
  AdminAccount,
  AdminPaymentItem,
  AdminPaymentsResponse,
  AdminRole,
  CanonicalBookingStatus,
  FaqItem,
  BookingDocument,
} from "./types";

const API_BASE_URL =
  process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const SAFE_UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SAFE_ENTITY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function assertSafePathId(id: string, strictUuid = true): string {
  const trimmed = id.trim();
  const valid = strictUuid ? SAFE_UUID_RE.test(trimmed) : SAFE_ENTITY_ID_RE.test(trimmed);
  if (!valid) {
    throw new ApiError(400, "INVALID_ID", "Penanda data tidak valid.");
  }
  return encodeURIComponent(trimmed);
}

// Mengembalikan undefined jika dipanggil di luar konteks request Next.js.
export async function getSessionToken(): Promise<string | undefined> {
  try {
    const cookieStore = await cookies();
    return cookieStore.get("admin_token")?.value;
  } catch {
    return undefined;
  }
}

export const getCurrentAdminProfile = cache(async (): Promise<{
  id: string;
  fullName: string;
  role: "SUPER_ADMIN" | "ADMIN";
} | null> => {
  const token = await getSessionToken();
  if (!token) return null;

  try {
    const res = await fetch(`${API_BASE_URL}/admin/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const user = json?.data?.user;
    if (!user?.id || !user?.role) return null;
    return {
      id: String(user.id),
      fullName: String(user.fullName ?? ""),
      role: user.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "ADMIN",
    };
  } catch {
    return null;
  }
});

// Autentikasi admin/super admin hanya menggunakan username dan kata sandi.
export async function apiAdminLogin(username: string, password: string, rememberMe = false) {
  const res = await fetch(`${API_BASE_URL}/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: username.trim().toLowerCase(),
      password,
      rememberMe,
    }),
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "LOGIN_FAILED",
      json?.error?.message || "Username atau kata sandi salah.",
      json?.error?.details,
    );
  }

  return json.data as {
    token: string;
    user: { id: string; fullName: string; username?: string | null; phoneNumber?: string | null; role: string };
  };
}

export async function apiAdminLogout(token: string): Promise<void> {
  await fetch(`${API_BASE_URL}/admin/auth/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(3000),
  });
}

// Menyelaraskan enum role Prisma backend (SUPER_ADMIN / ADMIN) ke model peran dashboard.
type StaffUserPayload = {
  id: string;
  fullName: string;
  username?: string | null;
  phoneNumber?: string | null;
  role: string;
  isActive: boolean;
};

function mapUserToAdminAccount(user: StaffUserPayload): AdminAccount {
  const role: AdminRole = user.role === "SUPER_ADMIN" ? "super_admin" : "staf_operasional";
  return {
    id: user.id,
    name: user.fullName,
    username: user.username ?? user.phoneNumber ?? "",
    role,
    active: Boolean(user.isActive),
  };
}

/*
 * Memuat daftar akun staf/admin dari Express.
 *
 * Sebelumnya fungsi ini diam-diam mengembalikan data contoh ketika backend tidak
 * terjangkau atau menolak permintaan. Cara itu menyembunyikan kegagalan: tabel tetap
 * terisi seolah semuanya normal, padahal datanya bukan dari database. Sekarang kegagalan
 * dilempar sebagai ApiError supaya halaman bisa menampilkan penyebabnya.
 */
export async function getAdminAccounts(): Promise<AdminAccount[]> {
  const token = await getSessionToken();

  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE_URL}/admin/users`, {
    method: "GET",
    headers,
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "FETCH_ADMIN_ACCOUNTS_FAILED",
      json?.error?.message || "Gagal memuat daftar akun admin dari backend.",
    );
  }

  return Array.isArray(json?.data) ? json.data.map(mapUserToAdminAccount) : [];
}

export async function apiCreateAdminAccount(data: {
  fullName: string;
  username: string;
  role: AdminRole;
  password: string;
}) {
  const token = await getSessionToken();
  const backendRole = data.role === "super_admin" ? "SUPER_ADMIN" : "ADMIN";

  const res = await fetch(`${API_BASE_URL}/admin/users`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      fullName: data.fullName,
      username: data.username.trim().toLowerCase(),
      role: backendRole,
      password: data.password,
    }),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_ADMIN_FAILED",
      json?.error?.message || "Gagal membuat akun admin.",
      json?.error?.details,
    );
  }

  return mapUserToAdminAccount(json.data);
}

export async function apiUpdateAdminAccount(
  id: string,
  data: {
    fullName?: string;
    username?: string;
    role?: AdminRole;
    password?: string;
    isActive?: boolean;
  },
) {
  const token = await getSessionToken();
  const backendRole =
    data.role !== undefined ? (data.role === "super_admin" ? "SUPER_ADMIN" : "ADMIN") : undefined;

  const safeId = assertSafePathId(id, true);
  const res = await fetch(`${API_BASE_URL}/admin/users/${safeId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      fullName: data.fullName,
      username: data.username,
      role: backendRole,
      password: data.password ? data.password : undefined,
      isActive: data.isActive,
    }),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_ADMIN_FAILED",
      json?.error?.message || "Gagal memperbarui akun admin.",
      json?.error?.details,
    );
  }

  return mapUserToAdminAccount(json.data);
}
// Pesan dari backend sudah menjelaskan alasan penolakan (mis. akun masih terikat
// pemesanan atau merupakan admin aktif terakhir), jadi ApiError diteruskan apa adanya
// supaya Server Action bisa menampilkan sebabnya ke pengguna.
export async function apiDeleteAdminAccount(id: string) {
  const token = await getSessionToken();
  const safeId = assertSafePathId(id, true);

  const res = await fetch(`${API_BASE_URL}/admin/users/${safeId}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_ADMIN_FAILED",
      json?.error?.message || "Gagal menghapus akun admin.",
      json?.error?.details,
    );
  }

  return json.data as { id: string; fullName: string };
}
// Balasan tim pada tiket customer care. Endpoint mengubah status tiket menjadi
// menunggu pelanggan, jadi pemanggil perlu merevalidasi halaman terkait.
export async function apiReplyToTicket(ticketId: string, body: string) {
  const token = await getSessionToken();

  const res = await fetch(
    `${API_BASE_URL}/admin/tickets/${encodeURIComponent(ticketId)}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ body }),
    },
  );

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "TICKET_REPLY_FAILED",
      json?.error?.message || "Gagal mengirim balasan tiket.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Mengambil alih tiket bantuan dari asisten AI agar dapat ditangani langsung oleh staf/admin manusia.
export async function apiTakeOverTicket(ticketId: string) {
  const token = await getSessionToken();

  const res = await fetch(
    `${API_BASE_URL}/admin/tickets/${encodeURIComponent(ticketId)}/handover`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    },
  );

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "TICKET_TAKEOVER_FAILED",
      json?.error?.message || "Gagal mengambil alih tiket dari AI.",
      json?.error?.details,
    );
  }

  return json.data;
}
// Memperbarui status pemesanan sewa (konfirmasi tarif, penolakan, pelunasan, serah terima, selesai).
// Nominal tarif tidak lagi dikirim: server menghitungnya dari katalog dan tarif supir global.
export async function apiUpdateBookingStatus(
  id: string,
  status: CanonicalBookingStatus,
  note?: string,
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/bookings/${encodeURIComponent(id)}/status`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      status,
      ...(note ? { note } : {}),
    }),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_BOOKING_STATUS_FAILED",
      json?.error?.message || "Gagal memperbarui status pemesanan.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Menugaskan supir resmi ke pesanan sewa bertipe WITH_DRIVER.
export async function apiAssignDriverToBooking(id: string, driverId: string, note?: string) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/bookings/${encodeURIComponent(id)}/driver`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      driverId,
      ...(note ? { note } : {}),
    }),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "ASSIGN_DRIVER_FAILED",
      json?.error?.message || "Gagal menugaskan supir ke pemesanan.",
      json?.error?.details,
    );
  }

  return json.data;
}

/**
 * Menambah penyesuaian biaya manual (surcharge) pada satu pesanan.
 *
 * `nominal` dikirim sebagai angka POSITIF; arahnya ditentukan `arah`. Backend
 * menyimpannya apa adanya ditambah `arah`, jadi laporan bisa menjumlahkan
 * penambahan dan pengurangan secara terpisah.
 */
export async function apiCreateBookingLineItem(
  bookingId: string,
  data: {
    kategori: string;
    deskripsi: string;
    nominal: number;
    arah: "TAMBAH" | "KURANG";
    justifikasi: string;
  },
) {
  const token = await getSessionToken();

  const res = await fetch(
    `${API_BASE_URL}/admin/bookings/${encodeURIComponent(bookingId)}/line-items`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(data),
    },
  );

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_LINE_ITEM_FAILED",
      json?.error?.message || "Gagal menyimpan penyesuaian biaya.",
      json?.error?.details,
    );
  }

  return json.data;
}

/**
 * Membatalkan penyesuaian biaya.
 *
 * Barisnya tidak dihapus di backend, hanya ditandai dibatalkan, supaya
 * penyesuaian yang sudah pernah menagih pelanggan tetap bisa ditelusuri.
 */
export async function apiCancelBookingLineItem(bookingId: string, lineItemId: string) {
  const token = await getSessionToken();

  const res = await fetch(
    `${API_BASE_URL}/admin/bookings/${encodeURIComponent(bookingId)}/line-items/${encodeURIComponent(lineItemId)}`,
    {
      method: "DELETE",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    },
  );

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CANCEL_LINE_ITEM_FAILED",
      json?.error?.message || "Gagal membatalkan penyesuaian biaya.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Menambah pengemudi resmi baru ke roster supir.

/** Golongan SIM yang diterima backend. Harus sama dengan enum DriverLicenseType. */
export type DriverLicenseTypePayload = "SIM_A" | "SIM_B1" | "SIM_B2" | "SIM_C";

export async function apiCreateDriver(data: {
  fullName: string;
  phoneNumber?: string;
  licenseNumber?: string;
  licenseType?: DriverLicenseTypePayload | null;
  licensePhotoUrl?: string | null;
  routeScope: "DALAM_KOTA" | "LUAR_KOTA";
}) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/drivers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_DRIVER_FAILED",
      json?.error?.message || "Gagal mendaftarkan supir baru.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Memperbarui data supir dan wilayah rute tugas.
export async function apiUpdateDriver(
  id: string,
  data: {
    fullName?: string;
    phoneNumber?: string;
    licenseNumber?: string;
    licenseType?: DriverLicenseTypePayload | null;
    licensePhotoUrl?: string | null;
    routeScope?: "DALAM_KOTA" | "LUAR_KOTA";
  },
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/drivers/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_DRIVER_FAILED",
      json?.error?.message || "Gagal memperbarui data supir.",
      json?.error?.details,
    );
  }

  return json.data;
}

/**
 * Mengambil tiket yang belum dipegang siapa pun.
 *
 * Ditolak 409 kalau ternyata sudah dipegang admin lain — bukan ditimpa diam-diam,
 * karena admin perlu tahu ada orang lain yang sedang mengerjakannya.
 */
export async function apiClaimTicket(ticketId: string) {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/tickets/${encodeURIComponent(ticketId)}/assign`, {
    method: "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CLAIM_TICKET_FAILED",
      json?.error?.message || "Gagal mengambil tiket.",
      json?.error?.details,
    );
  }
  return json.data;
}

/** Mengambil alih tiket yang sedang dipegang admin lain. Khusus ADMIN. */
export async function apiTakeoverTicket(ticketId: string) {
  const token = await getSessionToken();
  const res = await fetch(
    `${API_BASE_URL}/admin/tickets/${encodeURIComponent(ticketId)}/takeover`,
    {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    },
  );
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "TAKEOVER_TICKET_FAILED",
      json?.error?.message || "Gagal mengambil alih tiket.",
      json?.error?.details,
    );
  }
  return json.data;
}

/** Melepas tiket supaya bisa diambil admin lain. */
export async function apiReleaseTicket(ticketId: string) {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/tickets/${encodeURIComponent(ticketId)}/assign`, {
    method: "DELETE",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "RELEASE_TICKET_FAILED",
      json?.error?.message || "Gagal melepas tiket.",
      json?.error?.details,
    );
  }
  return json.data;
}

// Mengubah status kesiapan supir (SIAGA / LIBUR).
export async function apiUpdateDriverReadiness(
  id: string,
  readiness: "SIAGA" | "LIBUR",
  note?: string,
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/drivers/${encodeURIComponent(id)}/readiness`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      readiness,
      ...(note ? { note } : {}),
    }),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_READINESS_FAILED",
      json?.error?.message || "Gagal mengubah status kesiapan supir.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Menonaktifkan / menghapus supir dari roster operasional.
export async function apiDeleteDriver(id: string) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/drivers/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_DRIVER_FAILED",
      json?.error?.message || "Gagal menonaktifkan supir.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Memperbarui status tiket bantuan (RESOLVED / CLOSED / IN_PROGRESS / OPEN).
export async function apiUpdateTicketStatus(
  ticketId: string,
  status: "OPEN" | "IN_PROGRESS" | "WAITING_CUSTOMER" | "RESOLVED" | "CLOSED",
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/tickets/${encodeURIComponent(ticketId)}/status`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ status }),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_TICKET_STATUS_FAILED",
      json?.error?.message || "Gagal memperbarui status tiket bantuan.",
      json?.error?.details,
    );
  }

  return json.data;
}

// Konfigurasi AI Gateway (9Router / LiteLLM / OpenRouter)
export async function apiUpdateAiConfig(payload: {
  gatewayUrl?: string;
  apiKey?: string;
  activeModel?: string;
  fallbackModel?: string;
  fallbackGatewayUrl?: string;
  fallbackApiKey?: string;
  autoFallbackEnabled?: boolean;
  proxyUrl?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  enableRag?: boolean;
}) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/config`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_AI_CONFIG_FAILED",
      json?.error?.message || "Gagal menyimpan konfigurasi AI.",
    );
  }
  return json.data;
}

// Health check dan deteksi kuota / rate-limit live
export async function apiCheckAiGatewayHealth() {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/health`, {
    method: "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CHECK_HEALTH_FAILED",
      json?.error?.message || "Gagal memeriksa kesehatan AI Gateway.",
    );
  }
  return json.data;
}

// Basis Pengetahuan (Knowledge Base RAG)
export async function apiCreateKnowledgeDocument(payload: {
  title: string;
  category: string;
  content: string;
  isActive?: boolean;
}) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/documents`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_DOC_FAILED",
      json?.error?.message || "Gagal membuat dokumen pengetahuan.",
    );
  }
  return json.data;
}

export async function apiUpdateKnowledgeDocument(
  id: string,
  payload: {
    title?: string;
    category?: string;
    content?: string;
    isActive?: boolean;
  },
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/documents/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_DOC_FAILED",
      json?.error?.message || "Gagal memperbarui dokumen pengetahuan.",
    );
  }
  return json.data;
}

export async function apiDeleteKnowledgeDocument(id: string) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_DOC_FAILED",
      json?.error?.message || "Gagal menghapus dokumen pengetahuan.",
    );
  }
  return json.data;
}


export type AiGatewayLog = {
  id: string;
  timestamp: string;
  event:
    | "CHAT_COMPLETION"
    | "HEALTH_CHECK"
    | "GATEWAY_ROUTING"
    | "DOC_PARSED"
    | "TOOL_CALL"
    | "RAG_RETRIEVAL";
  model: string;
  status: number;
  latencyMs: number;
  tokens?: number;
  tokensPerSecond?: number;
  details: string;
};

export type AiGatewayLogData = {
  httpLogs: AiGatewayLog[];
  rawLogs: string[];
};

export async function apiGetAiGatewayLogs(): Promise<AiGatewayLogData> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/ai/logs`, {
    method: "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, "FETCH_LOGS_FAILED", "Gagal memuat log gateway.");
  if (Array.isArray(json?.data)) {
    return { httpLogs: json.data, rawLogs: [] };
  }
  return {
    httpLogs: json?.data?.httpLogs || [],
    rawLogs: json?.data?.rawLogs || [],
  };
}

export async function apiClearAiGatewayLogs(): Promise<void> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/ai/logs`, {
    method: "DELETE",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) throw new ApiError(res.status, "CLEAR_LOGS_FAILED", "Gagal membersihkan log.");
}

export async function apiParseKnowledgeFile(
  filename: string,
  contentBase64: string,
): Promise<{
  title: string;
  content: string;
  format: string;
  lineCount: number;
}> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/ai/documents/parse-file`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ filename, contentBase64 }),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "PARSE_FILE_FAILED",
      json?.error?.message || json?.message || "Gagal mengekstrak isi dokumen.",
    );
  }
  return json.data;
}

export type RagReindexResult = {
  documentsProcessed: number;
  faqsProcessed: number;
  chunksTotal: number;
  embeddedNow: number;
  reused: number;
  failedEmbeddings: number;
  embeddingModel: string;
};

export async function apiReindexRagKnowledge(force: boolean = false): Promise<RagReindexResult> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/ai/rag/reindex`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ force }),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "REINDEX_RAG_FAILED",
      json?.message || json?.error?.message || "Gagal menyinkronkan indeks RAG.",
    );
  }
  return json.data as RagReindexResult;
}

export async function apiTestAiChat(
  prompt: string,
  history?: Array<{ role: string; content: string }>,
  options?: { temperature?: number; maxTokens?: number; systemPrompt?: string },
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/chat/test`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      prompt,
      history,
      temperature: options?.temperature,
      maxTokens: options?.maxTokens,
      systemPrompt: options?.systemPrompt,
    }),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "TEST_CHAT_FAILED",
      json?.error?.message || "Gagal memproses pesan uji chat.",
    );
  }
  return json.data as {
    reply: string;
    modelUsed: string;
    tokens?: number | null;
    latencyMs: number;
    tokensPerSecond?: number;
    ragDocumentsInjected: number;
    ragFaqsInjected?: number;
    referencedDocuments?: string[];
    ragMode?: "HYBRID_VECTOR" | "LEXICAL_FALLBACK" | "NONE";
    ragLatencyMs?: number;
    ragChunksUsed?: Array<{
      id: string;
      sourceType: string;
      title: string;
      category: string;
      score: number;
    }>;
    toolsUsed?: Array<{
      name: string;
      ok: boolean;
      durationMs: number;
      summary: string;
    }>;
    intentGuard?: "PASSED" | "PROMPT_INJECTION" | "ROADSIDE_EMERGENCY";
    isSimulationFallback: boolean;
    isFallbackTriggered?: boolean;
    fallbackReason?: string;
    gatewayNotice?: string;
  };
}

// Manajemen FAQ (Admin & Publik)

export async function getAdminFaqs(params?: {
  category?: string;
  search?: string;
  isActive?: boolean;
}): Promise<FaqItem[]> {
  const token = await getSessionToken();
  const query = new URLSearchParams();
  if (params?.category) query.append("category", params.category);
  if (params?.search) query.append("search", params.search);
  if (params?.isActive !== undefined) query.append("isActive", String(params.isActive));

  const url = `${API_BASE_URL}/admin/faqs${query.toString() ? `?${query.toString()}` : ""}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "FETCH_FAQS_FAILED",
      json?.error?.message || "Gagal memuat daftar FAQ dari backend.",
    );
  }

  return Array.isArray(json?.data) ? (json.data as FaqItem[]) : [];
}

export async function apiCreateFaq(data: {
  question: string;
  answer: string;
  category: string;
  orderIndex?: number;
  isActive?: boolean;
}): Promise<FaqItem> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/faqs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_FAQ_FAILED",
      json?.error?.message || "Gagal menambahkan FAQ baru.",
      json?.error?.details,
    );
  }

  return json.data as FaqItem;
}

export async function apiUpdateFaq(
  id: string,
  data: {
    question?: string;
    answer?: string;
    category?: string;
    orderIndex?: number;
    isActive?: boolean;
  },
): Promise<FaqItem> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/faqs/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_FAQ_FAILED",
      json?.error?.message || "Gagal memperbarui FAQ.",
      json?.error?.details,
    );
  }

  return json.data as FaqItem;
}

export async function apiDeleteFaq(id: string): Promise<{ id: string }> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/faqs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_FAQ_FAILED",
      json?.error?.message || "Gagal menghapus FAQ.",
      json?.error?.details,
    );
  }

  return json.data as { id: string };
}

export async function apiToggleFaqActive(id: string, isActive?: boolean): Promise<FaqItem> {
  if (isActive !== undefined) {
    return apiUpdateFaq(id, { isActive });
  }

  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/faqs/${encodeURIComponent(id)}/toggle`, {
    method: "PATCH",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "TOGGLE_FAQ_FAILED",
      json?.error?.message || "Gagal mengubah status aktif FAQ.",
      json?.error?.details,
    );
  }

  return json.data as FaqItem;
}

// Verifikasi Pembayaran (Admin Payment Queue)

export async function getAdminPayments(params?: {
  status?: string;
  method?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<AdminPaymentsResponse> {
  const token = await getSessionToken();
  const query = new URLSearchParams();
  if (params?.status && params.status !== "ALL" && params.status !== "semua") {
    query.append("status", params.status);
  }
  if (params?.method) query.append("method", params.method);
  if (params?.search) query.append("search", params.search);
  if (params?.page) query.append("page", String(params.page));
  if (params?.limit) query.append("limit", String(params.limit));

  const qs = query.toString();
  const url = `${API_BASE_URL}/admin/payments${qs ? `?${qs}` : ""}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "FETCH_PAYMENTS_FAILED",
      json?.error?.message || "Gagal memuat antrean pembayaran dari backend.",
    );
  }

  return json?.data as AdminPaymentsResponse;
}

export async function apiVerifyPayment(
  id: string,
  data: { action: "APPROVE" | "REJECT"; notes?: string },
): Promise<AdminPaymentItem> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/payments/${encodeURIComponent(id)}/verify`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "VERIFY_PAYMENT_FAILED",
      json?.error?.message || "Gagal memproses verifikasi pembayaran.",
    );
  }

  return json?.data as AdminPaymentItem;
}

export type VehiclePayload = {
  name: string;
  licensePlate: string;
  category?: string;
  transmission?: string;
  seatingCapacity?: number;
  pricePerDay: number;
  brand?: string;
  model?: string;
  imageUrl?: string;
  operationalStatus?: "AVAILABLE" | "BOOKED" | "MAINTENANCE" | "UNAVAILABLE";
};

export async function apiCreateVehicle(payload: VehiclePayload) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/vehicles`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_VEHICLE_FAILED",
      json?.error?.message || "Gagal menambah armada baru ke sistem.",
      json?.error?.details,
    );
  }

  return json.data;
}

/**
 * Mengunggah foto armada lewat multipart.
 *
 * Berkas dikirim apa adanya, bukan sebagai Base64 di dalam JSON. Untuk foto
 * 5 MB, Base64 membengkak menjadi sekitar 6,7 MB teks yang harus ditampung di
 * memori peramban sekaligus. Dengan multipart, yang dikirim adalah byte asli
 * dan server yang menormalkannya lewat sharp.
 *
 * Mengembalikan tautan media yang siap dipakai sebagai `imageUrl`.
 */
export async function apiUnggahFotoKendaraan(id: string, berkas: File): Promise<string> {
  const token = await getSessionToken();
  const safeId = assertSafePathId(id, false);

  const form = new FormData();
  form.append("file", berkas, berkas.name);

  const res = await fetch(`${API_BASE_URL}/admin/vehicles/${safeId}/photo`, {
    method: "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPLOAD_VEHICLE_PHOTO_FAILED",
      json?.error?.message || "Gagal mengunggah foto armada.",
      json?.error?.details,
    );
  }

  /* Balasan endpoint foto berbentuk { vehicle, media: { id, url, ... } }. */
  return json?.data?.media?.url ?? "";
}
export async function apiUpdateVehicle(id: string, payload: Partial<VehiclePayload>) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/vehicles/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_VEHICLE_FAILED",
      json?.error?.message || "Gagal memperbarui data & tarif armada.",
      json?.error?.details,
    );
  }

  return json.data;
}

/**
 * Menutup masa pemeriksaan armada setelah sewa selesai.
 *
 * Unit yang baru dikembalikan pelanggan berstatus IN_SERVICE dan tidak muncul di
 * katalog sampai admin menyatakan inspeksi selesai. Catatan wajib diisi karena
 * menjadi satu-satunya jejak kondisi unit saat diterima kembali.
 */
export async function apiCompleteVehicleService(id: string, note: string) {
  const token = await getSessionToken();

  const res = await fetch(
    `${API_BASE_URL}/admin/vehicles/${encodeURIComponent(id)}/service/complete`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ note }),
    },
  );

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "COMPLETE_SERVICE_FAILED",
      json?.error?.message || "Gagal menutup masa pemeriksaan armada.",
      json?.error?.details,
    );
  }

  return json.data;
}

export async function apiDeleteVehicle(id: string) {  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/vehicles/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_VEHICLE_FAILED",
      json?.error?.message || "Gagal menghapus armada dari sistem.",
      json?.error?.details,
    );
  }

  return json.data;
}

/** Kategori dokumen pengetahuan untuk RAG. */
export type KnowledgeCategoryApi = {
  id: string;
  slug: string;
  label: string;
  orderIndex: number;
  jumlahDokumen?: number;
};

export async function apiGetKnowledgeCategories(): Promise<KnowledgeCategoryApi[]> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/categories`, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "GET_CATEGORIES_FAILED",
      json?.error?.message || "Gagal memuat kategori pengetahuan.",
    );
  }
  return (json?.data ?? []) as KnowledgeCategoryApi[];
}

export async function apiCreateKnowledgeCategory(label: string) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/categories`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ label }),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CREATE_CATEGORY_FAILED",
      json?.error?.message || "Gagal menambah kategori.",
    );
  }
  return json.data as KnowledgeCategoryApi;
}

export async function apiUpdateKnowledgeCategory(
  id: string,
  payload: { label?: string; orderIndex?: number },
) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/categories/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_CATEGORY_FAILED",
      json?.error?.message || "Gagal memperbarui kategori.",
    );
  }
  return json.data as KnowledgeCategoryApi;
}

export async function apiDeleteKnowledgeCategory(id: string) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/ai/categories/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_CATEGORY_FAILED",
      json?.error?.message || "Gagal menghapus kategori.",
    );
  }
  return json.data;
}

export async function apiGetBookingDocuments(bookingId: string): Promise<BookingDocument | null> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/bookings/${encodeURIComponent(bookingId)}/documents`, {
    method: "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "GET_DOCUMENTS_FAILED",
      json?.error?.message || "Gagal mengambil dokumen pemesanan.",
    );
  }
  return json.data as BookingDocument | null;
}

export async function apiAdminVerifyBookingDocuments(
  bookingId: string,
  action: "APPROVE" | "REJECT",
  rejectionReason?: string,
  rejectionTargets?: string[],
): Promise<BookingDocument> {
  const token = await getSessionToken();

  const res = await fetch(
    `${API_BASE_URL}/admin/bookings/${encodeURIComponent(bookingId)}/documents/verify`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action, rejectionReason, targets: rejectionTargets }),
    },
  );

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "VERIFY_DOCUMENTS_FAILED",
      json?.error?.message || "Gagal memverifikasi dokumen pemesanan.",
    );
  }

  /*
   * Backend membalas `{ bookingId, bookingCode, document }`, bukan dokumennya
   * langsung. Sebelumnya yang dikembalikan adalah objek pembungkus itu, sehingga
   * pemanggil membaca `.status` dari objek yang tidak punya `status` dan kartu
   * verifikasi tidak pernah tahu status terbarunya.
   *
   * Bentuk `document` diambil apa adanya; kalau karena satu dan lain hal tidak
   * ada, yang dikembalikan objek aslinya supaya pemanggil tidak menerima
   * `undefined` tanpa penjelasan.
   */
  return (json?.data?.document ?? json?.data) as BookingDocument;
}

// Template Dokumen Resmi (Form Kesanggupan)

/**
 * Satu versi dokumen yang tersimpan.
 *
 * Dokumen berupa berkas unggahan admin, bukan isi terstruktur. Karena itu yang
 * disimpan adalah keterangan berkasnya, bukan klausul per butir.
 */
export type VersiTemplate = {
  id: string;
  kode: string;
  judul: string;
  versi: number;
  berkasNama: string;
  berkasMime: string;
  berkasByte: number;
  isActive: boolean;
  catatan: string | null;
  dibuatOleh: string | null;
  diperbaruiOleh: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Keterangan dokumen yang sedang aktif. */
export type TemplateAktif = {
  id: string;
  kode: string;
  judul: string;
  versi: number;
  berkasNama: string;
  berkasMime: string;
  berkasByte: number;
  catatan: string | null;
  dibuatOleh: string | null;
  createdAt: string;
};

export async function getDaftarVersiTemplate(kode?: string): Promise<VersiTemplate[]> {
  const token = await getSessionToken();
  const query = kode ? `?kode=${encodeURIComponent(kode)}` : "";

  const res = await fetch(`${API_BASE_URL}/admin/document-templates${query}`, {
    method: "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "FETCH_TEMPLATES_FAILED",
      json?.error?.message || "Gagal memuat daftar versi dokumen.",
    );
  }

  return Array.isArray(json?.data?.items) ? (json.data.items as VersiTemplate[]) : [];
}

export async function getTemplateAktif(): Promise<TemplateAktif | null> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/document-templates/aktif`, {
    method: "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "FETCH_TEMPLATE_FAILED",
      json?.error?.message || "Gagal memuat dokumen aktif.",
    );
  }

  return (json?.data ?? null) as TemplateAktif | null;
}

/**
 * Mengunggah berkas dokumen sebagai versi baru.
 *
 * Memakai FormData, bukan JSON, karena berkas bisa berukuran beberapa megabita.
 * Mengubahnya menjadi Base64 akan membengkakkan ukurannya sekitar sepertiga dan
 * memaksa seluruh isi berkas ditampung di memori dua kali.
 */
export async function apiUnggahTemplate(data: {
  berkas: File;
  judul?: string;
  catatan?: string;
}): Promise<VersiTemplate> {
  const token = await getSessionToken();

  const form = new FormData();
  form.append("berkas", data.berkas, data.berkas.name);
  if (data.judul) form.append("judul", data.judul);
  if (data.catatan) form.append("catatan", data.catatan);

  const res = await fetch(`${API_BASE_URL}/admin/document-templates`, {
    method: "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPLOAD_TEMPLATE_FAILED",
      json?.error?.message || "Gagal mengunggah dokumen.",
    );
  }

  return json.data as VersiTemplate;
}

export async function apiAktifkanVersi(id: string): Promise<VersiTemplate> {
  const token = await getSessionToken();
  const safeId = assertSafePathId(id, true);

  const res = await fetch(`${API_BASE_URL}/admin/document-templates/${safeId}/aktifkan`, {
    method: "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "ACTIVATE_TEMPLATE_FAILED",
      json?.error?.message || "Gagal mengaktifkan versi dokumen.",
    );
  }

  return json.data as VersiTemplate;
}

// Akun Pelanggan & Jejak Identitas

export type CustomerAccount = {
  id: string;
  fullName: string;
  phoneNumber: string;
  isActive: boolean;
  phoneVerifiedAt: string | null;
  passwordUpdatedAt: string | null;
  lastLoginAt: string | null;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  tokenVersion: number;
  createdAt: string;
  updatedAt: string;
  jumlahBooking: number;
  jumlahTiket: number;
  umurHari: number;
  perluDiperiksa: boolean;
  punyaKataSandi: boolean;
};

export type IdentityAuditItem = {
  id: string;
  userId: string;
  actorType: "SELF" | "ADMIN" | "SYSTEM";
  actorId: string | null;
  action: string;
  field: string;
  before: string | null;
  after: string | null;
  reason: string | null;
  ipAddress: string | null;
  createdAt: string;
  user?: { fullName: string; phoneNumber: string };
};

async function ambilJson(path: string): Promise<unknown> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      (json as { error?: { code?: string } })?.error?.code || "REQUEST_FAILED",
      (json as { error?: { message?: string } })?.error?.message || "Permintaan gagal.",
    );
  }
  return (json as { data?: unknown })?.data;
}

/** Daftar akun pelanggan. `curiga` menyaring akun yang identitasnya pernah berubah. */
export async function getCustomerAccounts(params?: {
  cari?: string;
  curiga?: boolean;
  tanpaSandi?: boolean;
}): Promise<{ items: CustomerAccount[]; pagination: { total: number } }> {
  const query = new URLSearchParams();
  if (params?.cari) query.set("cari", params.cari);
  if (params?.curiga) query.set("curiga", "true");
  if (params?.tanpaSandi) query.set("tanpaSandi", "true");
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return (await ambilJson(`/admin/customers${suffix}`)) as {
    items: CustomerAccount[];
    pagination: { total: number };
  };
}

/** Profil satu pelanggan beserta riwayat identitasnya. */
export async function getCustomerDetail(id: string): Promise<{
  user: CustomerAccount;
  riwayatIdentitas: IdentityAuditItem[];
}> {
  return (await ambilJson(`/admin/customers/${encodeURIComponent(id)}`)) as {
    user: CustomerAccount;
    riwayatIdentitas: IdentityAuditItem[];
  };
}

/** Jejak identitas lintas akun. */
export async function getIdentityAudit(params?: {
  action?: string;
}): Promise<{ items: IdentityAuditItem[]; pagination: { total: number } }> {
  const query = new URLSearchParams();
  if (params?.action) query.set("action", params.action);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return (await ambilJson(`/admin/identity-audit${suffix}`)) as {
    items: IdentityAuditItem[];
    pagination: { total: number };
  };
}

/** Koreksi nama pelanggan. Alasan wajib agar jejaknya bisa ditelusuri. */
export async function apiCorrectCustomerName(
  id: string,
  fullName: string,
  reason: string,
): Promise<{ message: string }> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/customers/${encodeURIComponent(id)}/name`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ fullName, reason }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "CORRECT_NAME_FAILED",
      json?.error?.message || "Gagal mengoreksi nama pelanggan.",
    );
  }
  return json.data as { message: string };
}

/** Mengubah status aktif/nonaktif akun pelanggan. */
export async function apiSetCustomerActive(
  id: string,
  isActive: boolean,
  reason?: string,
): Promise<{ message: string }> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/customers/${encodeURIComponent(id)}/active`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ isActive, ...(reason ? { reason } : {}) }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "SET_CUSTOMER_ACTIVE_FAILED",
      json?.error?.message || "Gagal mengubah status aktif pelanggan.",
    );
  }
  return json.data as { message: string };
}

/** Membuka penguncian akun pelanggan. */
export async function apiUnlockCustomer(id: string, reason?: string): Promise<{ message: string }> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/customers/${encodeURIComponent(id)}/unlock`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ reason }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UNLOCK_FAILED",
      json?.error?.message || "Gagal membuka penguncian akun.",
    );
  }
  return json.data as { message: string };
}

/** Mengeluarkan pelanggan dari semua perangkat. */
export async function apiRevokeCustomerSessions(
  id: string,
  reason?: string,
): Promise<{ message: string }> {
  const token = await getSessionToken();
  const res = await fetch(
    `${API_BASE_URL}/admin/customers/${encodeURIComponent(id)}/revoke-sessions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ reason }),
    },
  );
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "REVOKE_FAILED",
      json?.error?.message || "Gagal mencabut sesi pelanggan.",
    );
  }
  return json.data as { message: string };
}

/** Menghapus akun pelanggan secara atomik beserta data pesanannya. Khusus SUPER_ADMIN. */
export async function apiDeleteCustomerAccount(id: string): Promise<{
  id: string;
  fullName: string;
  deletedBookings: number;
  deletedTickets: number;
  releasedVehicles: number;
  releasedDrivers: number;
}> {
  const token = await getSessionToken();
  const res = await fetch(`${API_BASE_URL}/admin/customers/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "DELETE_CUSTOMER_FAILED",
      json?.error?.message || "Gagal menghapus akun pelanggan.",
    );
  }
  return json.data as {
    id: string;
    fullName: string;
    deletedBookings: number;
    deletedTickets: number;
    releasedVehicles: number;
    releasedDrivers: number;
  };
}

// Pengembalian dana (refund)

export type ApiRefundListResponse = {
  items: Array<{
    id: string;
    status: "MENUNGGU" | "DIPROSES" | "SELESAI";
    totalDibayar: string | number;
    potongan: string | number;
    nominal: string | number;
    dibatalkanOleh: "PELANGGAN" | "ADMIN" | "SISTEM";
    alasan: string | null;
    namaBank: string | null;
    nomorRekening: string | null;
    namaPemilik: string | null;
    buktiMediaId: string | null;
    dicatatPada: string;
    diselesaikanPada: string | null;
    booking: {
      id: string;
      bookingCode: string;
      customer?: { fullName: string; phoneNumber: string } | null;
      vehicle?: { name: string; licensePlate: string } | null;
    };
  }>;
  meta: { page: number; limit: number; total: number; totalPages: number };
};

/** Antrean pengembalian dana: pesanan batal/ditolak yang uangnya harus dibalik. */
export async function apiGetRefunds(params?: {
  status?: "MENUNGGU" | "DIPROSES" | "SELESAI";
  search?: string;
  page?: number;
  limit?: number;
}): Promise<ApiRefundListResponse> {
  const token = await getSessionToken();
  const q = new URLSearchParams();
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  if (params?.page) q.set("page", String(params.page));
  if (params?.limit) q.set("limit", String(params.limit));

  const res = await fetch(`${API_BASE_URL}/admin/refunds?${q.toString()}`, {
    method: "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "GET_REFUNDS_FAILED",
      json?.error?.message || "Gagal mengambil antrean pengembalian dana.",
    );
  }
  return json.data as ApiRefundListResponse;
}

export type UpdateRefundPayload = {
  nominal?: number;
  namaBank?: string;
  nomorRekening?: string;
  namaPemilik?: string;
  buktiMediaId?: string;
  catatan?: string;
  status?: "MENUNGGU" | "DIPROSES" | "SELESAI";
  /** `true` = uangnya ada di mutasi bank, `false` = tidak ada. */
  konfirmasiDana?: boolean;
};

/** Menyimpan data rekening dan/atau menutup baris pengembalian dana. */
export async function apiUpdateRefund(id: string, payload: UpdateRefundPayload) {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/admin/refunds/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPDATE_REFUND_FAILED",
      json?.error?.message || "Gagal menyimpan pengembalian dana.",
    );
  }
  return json.data;
}

/** Mengunggah berkas media (misalnya bukti transfer pengembalian dana). */
export async function apiUnggahMedia(
  berkas: File,
  kategori: "PAYMENT_PROOF" | "FLEET_PHOTO" = "PAYMENT_PROOF",
): Promise<{ id: string; url: string }> {
  const token = await getSessionToken();

  const form = new FormData();
  form.append("file", berkas, berkas.name);
  form.append("kategori", kategori);

  const res = await fetch(`${API_BASE_URL}/media`, {
    method: "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "UPLOAD_MEDIA_FAILED",
      json?.error?.message || "Gagal mengunggah berkas media.",
      json?.error?.details,
    );
  }

  return {
    id: String(json?.data?.id ?? ""),
    url: String(json?.data?.url ?? ""),
  };
}

