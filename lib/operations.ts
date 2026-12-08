import "server-only";
import { cache } from "react";
import { getSessionToken, ApiError } from "./api";
import { normalisasiTransmisi } from "./labels";
import type { JumlahBulanOmzet } from "./financePeriod";
import type {
  AdminPaymentItem,
  AdminPaymentsResponse,
  Booking,
  BookingDocumentStatus,
  BookingMode,
  BookingRefund,
  BookingStatus,
  CanonicalBookingStatus,
  DocumentRejectionTarget,
  Driver,
  DriverRoute,
  DriverStatus,
  LineItem,
  PaymentStatus,
  RefundInitiator,
  RefundStatus,
  Vehicle,
  VehicleStatus,
} from "./types";

const TARGET_PENOLAKAN_SAH: DocumentRejectionTarget[] = ["KTP", "SIM", "STATEMENT"];

/**
 * Merapikan daftar dokumen yang ditolak menjadi array yang pasti.
 *
 * Kolomnya berupa teks JSON di basis data, jadi bisa datang sebagai array
 * (setelah dirapikan server), sebagai string `["SIM"]` (baris lama), atau
 * kosong. Tanpa penyamaan di sini, layar membandingkan string dengan `includes`
 * dan bisa menandai dokumen yang salah.
 */
function normalisasiTargetPenolakan(nilai: unknown): DocumentRejectionTarget[] {
  let mentah: unknown = nilai;
  if (typeof mentah === "string") {
    try {
      mentah = JSON.parse(mentah);
    } catch {
      mentah = [];
    }
  }
  if (!Array.isArray(mentah)) return [];
  return mentah.filter((item): item is DocumentRejectionTarget =>
    TARGET_PENOLAKAN_SAH.includes(item as DocumentRejectionTarget),
  );
}

/**
 * Pemanggil API Express untuk data operasional, khusus dipakai Server Component.
 *
 * Semua fungsi di sini memetakan bentuk respons Express ke tipe tampilan yang sudah
 * dipakai komponen dashboard. Pemisahan ini disengaja: komponen tidak perlu tahu nama
 * field backend (mis. `licensePlate`), dan kalau kontrak backend berubah, hanya berkas
 * ini yang ikut berubah.
 *
 * Catatan: `fetch` tidak melempar error saat status 4xx/5xx, jadi setiap panggilan
 * memeriksa `res.ok` dan melempar ApiError supaya halaman bisa menampilkan penyebabnya.
 */
const API_BASE_URL =
  process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1";

async function apiGet<T>(path: string, options?: { timeoutMs?: number }): Promise<T> {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(options?.timeoutMs ?? 10_000),
  });

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "API_REQUEST_FAILED",
      json?.error?.message || `Gagal memuat data dari ${path}.`,
      json?.error?.details,
    );
  }

  return json?.data as T;
}

/* Kendaraan */

const VEHICLE_STATUS: Record<string, VehicleStatus> = {
  AVAILABLE: "tersedia",
  BOOKED: "disewa",
  MAINTENANCE: "servis",
  /* Masa pemeriksaan setelah sewa berakhir. Unit sengaja tidak kembali ke
     katalog sampai admin menutupnya lewat "Selesai Inspeksi". */
  IN_SERVICE: "pemeriksaan",
  UNAVAILABLE: "tidak_tersedia",
};

type ApiVehicle = {
  id: string;
  externalId: string | null;
  name: string;
  licensePlate: string;
  category: string | null;
  transmission: string | null;
  seatingCapacity: number | null;
  pricePerDay?: number | null;
  imageUrl?: string | null;
  operationalStatus: string;
  /* Booking yang sedang mengunci unit. Kosong berarti unit bebas. */
  bookings?: Array<{ id: string; bookingCode: string; status: string }>;
};

/**
 * Menentukan status tampil armada.
 *
 * operationalStatus hanya berubah lewat perubahan manual admin, jadi unit yang
 * sedang disewa tetap tertulis AVAILABLE dan katalog menampilkan "Tersedia" untuk
 * mobil yang sudah keluar. Status tampil karena itu diturunkan dari booking aktif,
 * bukan dari kolom itu.
 *
 * Servis dan tidak tersedia tetap menang atas "disewa": unit yang sedang diperbaiki
 * tidak boleh tampil seolah sedang disewa pelanggan.
 */
function statusTampil(v: ApiVehicle): VehicleStatus {
  const dasar = VEHICLE_STATUS[v.operationalStatus] ?? "tidak_tersedia";

  /* Servis, pemeriksaan, dan tidak tersedia adalah keadaan gudang yang sengaja
     dipilih admin, jadi menang atas "disewa": unit yang sedang diperiksa tidak
     boleh tampil seolah sedang disewa pelanggan. */
  if (dasar === "servis" || dasar === "pemeriksaan" || dasar === "tidak_tersedia") {
    return dasar;
  }

  const adaBookingAktif = (v.bookings ?? []).length > 0;
  return adaBookingAktif ? "disewa" : dasar;
}

function mapVehicle(v: ApiVehicle): Vehicle {
  return {
    id: v.externalId || v.id,
    name: v.name,
    plate: v.licensePlate,
    status: statusTampil(v),
    category: v.category,
    /* Backend menyimpan MANUAL/AUTOMATIC; layar memakai Manual/Automatic.
       Diseragamkan di sini supaya semua komponen menerima bentuk yang sama. */
    transmission: normalisasiTransmisi(v.transmission),
    seats: v.seatingCapacity,
    pricePerDay: v.pricePerDay ?? null,
    imageUrl: v.imageUrl ?? null,
    /*
     * `usage` tidak dikirim backend, jadi dibiarkan null daripada dikarang.
     *
     * `allowedModes` juga tidak dikirim, TETAPI tidak boleh dibiarkan kosong:
     * form edit memakai array ini untuk mencentang kotak mode rental, dan array
     * kosong membuat validasi menolak setiap penyimpanan unit lama. Karena
     * backend memang tidak membatasi mode rental per unit, keduanya dianggap
     * diizinkan sampai ada kolomnya sendiri.
     */
    usage: null,
    allowedModes: ["lepas_kunci", "dengan_supir"] as BookingMode[],
  };
}

/*
 * Portal staf memakai `operationalStatus=ALL`.
 *
 * `GET /vehicles` tanpa parameter hanya mengembalikan unit berstatus AVAILABLE, yang tepat
 * untuk pelanggan yang mencari unit siap sewa. Portal staf justru perlu melihat seluruh unit:
 * kalau unit yang sedang perawatan atau disewa disembunyikan, tabel Katalog diam-diam
 * kehilangan baris, dan tabel Pesanan yang mencari kendaraan lewat id akan menampilkan sel
 * nama kosong.
 */
export const getAllVehicles = cache(async (): Promise<Vehicle[]> => {
  const data = await apiGet<ApiVehicle[]>("/vehicles?operationalStatus=ALL");
  return (data ?? []).map(mapVehicle);
});

export const getVehicleById = cache(async (id: string): Promise<Vehicle | null> => {
  const token = await getSessionToken();

  const res = await fetch(`${API_BASE_URL}/vehicles/${encodeURIComponent(id)}`, {
    method: "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });

  // 404 bukan kegagalan halaman; pemanggil yang memutuskan memanggil notFound().
  if (res.status === 404) return null;
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw new ApiError(
      res.status,
      json?.error?.code || "VEHICLE_FETCH_FAILED",
      json?.error?.message || "Gagal memuat detail kendaraan.",
      json?.error?.details,
    );
  }

  const json = await res.json();
  return json?.data ? mapVehicle(json.data) : null;
});

/* Supir */

const DRIVER_READINESS: Record<string, DriverStatus> = {
  SIAGA: "siaga",
  LIBUR: "libur",
  SEDANG_TUGAS: "sedang_tugas",
};

const DRIVER_ROUTE: Record<string, DriverRoute> = {
  DALAM_KOTA: "dalam_kota",
  LUAR_KOTA: "luar_kota",
};

type ApiDriver = {
  id: string;
  externalId: string | null;
  fullName: string;
  phoneNumber: string | null;
  licenseNumber: string | null;
  licenseType: string | null;
  licensePhotoUrl: string | null;
  routeScope: string;
  readiness: string;
};

function mapDriver(d: ApiDriver): Driver {
  return {
    id: d.externalId || d.id,
    uuid: d.id,
    label: d.fullName,
    route: DRIVER_ROUTE[d.routeScope] ?? "dalam_kota",
    contact: d.phoneNumber,
    licenseNumber: d.licenseNumber,
    /* Nilai dari server bisa berupa string apa pun; disaring ke golongan yang
       dikenal supaya tipe di frontend tetap sempit. */
    licenseType: (["SIM_A", "SIM_B1", "SIM_B2", "SIM_C"] as const).includes(
      d.licenseType as "SIM_A",
    )
      ? (d.licenseType as Driver["licenseType"])
      : null,
    licensePhotoUrl: d.licensePhotoUrl,
    status: DRIVER_READINESS[d.readiness] ?? "siaga",
  };
}

export const getDrivers = cache(async (): Promise<Driver[]> => {
  // includeInactive agar supir nonaktif tetap tampil di roster beserta statusnya.
  const data = await apiGet<ApiDriver[]>("/admin/drivers?includeInactive=true");
  return (data ?? []).map(mapDriver);
});

/* Pemesanan */

const BOOKING_STATUS_MAP: Record<CanonicalBookingStatus, BookingStatus> = {
  CREATED: "perlu_konfirmasi_tarif",
  PENDING_CONFIRMATION: "perlu_konfirmasi_tarif",
  CONFIRMED: "tarif_terkonfirmasi",
  REJECTED: "ditolak",
  IN_PROGRESS: "sewa_berjalan",
  COMPLETED: "selesai",
  CANCELLED: "ditolak",
};

/* Pesanan yang sudah dikonfirmasi tetapi belum punya supir harus muncul sebagai
   "perlu alokasi supir", bukan "tarif terkonfirmasi". Sebelumnya status ini tidak
   pernah dihasilkan sama sekali, sehingga pill "Perlu Alokasi Sopir" di halaman
   Pemesanan Masuk selalu menampilkan angka nol dan terlihat seperti filter rusak. */
function resolveBookingStatus(b: ApiBooking): BookingStatus {
  const dasar = BOOKING_STATUS_MAP[b.status] ?? "perlu_konfirmasi_tarif";

  if (b.status === "CONFIRMED" && b.payment?.status === "PAID") {
    return "siap_serah_terima";
  }

  const butuhSupir = b.rentalType === "WITH_DRIVER";
  const sudahDikonfirmasi = dasar === "tarif_terkonfirmasi";
  const supirBelumAda = b.driverId === null || b.driverId === undefined;

  if (butuhSupir && sudahDikonfirmasi && supirBelumAda) {
    return "perlu_alokasi_sopir";
  }

  return dasar;
}

type ApiBooking = {
  id: string;
  bookingCode: string;
  vehicleId: string;
  driverId: string | null;
  startDateTime: string;
  endDateTime: string;
  rentalType: string;
  pickupLocation: string | null;
  customerRequest?: string | null;
  numberGuests: number | null;
  tariffStatus: string;
  quotedAmount: string | number | null;
  finalAmount?: string | number | null;
  status: CanonicalBookingStatus;
  customer?: { fullName: string; phoneNumber: string } | null;
  vehicle?: {
    externalId: string | null;
    id: string;
    name: string;
    licensePlate: string;
    category?: string | null;
    transmission?: string | null;
    seatingCapacity?: number | null;
    operationalStatus?: string;
    /* Tarif harian dari katalog. Backend sudah mengirimnya (`vehicle: true`)
       tetapi sebelumnya dibuang saat pemetaan, sehingga dashboard tidak punya
       angka resmi dan memakai konstanta karangan. */
    pricePerDay?: number | null;
  } | null;
  driver?: { fullName: string; readiness?: string } | null;
  payment?: {
    id: string;
    status: PaymentStatus;
    proofImageUrl?: string | null;
    method?: string | null;
    totalAmount?: string | number | null;
  } | null;
  document?: {
    id: string;
    bookingId: string;
    statementLetterUrl: string | null;
    ktpUrl: string | null;
    simUrl: string | null;
    status: BookingDocumentStatus;
    rejectionReason: string | null;
    /** Teks JSON dari server; dirapikan oleh `normalisasiTargetPenolakan`. */
    rejectionTargets?: unknown;
    verifiedAt: string | null;
    verifiedBy: string | null;
    createdAt: string;
    updatedAt: string;
  } | null;
  /** Penyesuaian biaya manual. Baris yang dibatalkan tetap dikirim, ditandai. */
  lineItems?: Array<{
    id: string;
    kategori: string;
    deskripsi: string;
    nominal: string | number;
    arah: "TAMBAH" | "KURANG";
    justifikasi: string;
    dibatalkanPada: string | null;
  }> | null;
  /* Catatan pengembalian dana untuk pesanan yang batal/ditolak setelah dibayar. */
  refund?: {
    id: string;
    status: RefundStatus;
    totalDibayar: string | number;
    potongan: string | number;
    nominal: string | number;
    dibatalkanOleh: RefundInitiator;
    alasan: string | null;
    danaTerverifikasi: boolean;
    namaBank: string | null;
    nomorRekening: string | null;
    namaPemilik: string | null;
    buktiMediaId: string | null;
    buktiUrl?: string | null;
    dicatatPada: string;
    diselesaikanPada: string | null;
  } | null;
};

function countDays(start: string, end: string): number {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  const days = Math.ceil(ms / (1000 * 60 * 60 * 24));
  return days > 0 ? days : 1;
}

function mapBooking(b: ApiBooking): Booking {
  const isDriverService = b.rentalType === "WITH_DRIVER";

  const lineItems: LineItem[] = [
    {
      id: `${b.id}-sewa`,
      kind: "sewa",
      label: isDriverService ? "Sewa unit dengan supir" : "Sewa unit lepas kunci",
      // Nominal hanya ditampilkan kalau tim sudah mengonfirmasi tarifnya.
      amount:
        b.quotedAmount !== null && b.quotedAmount !== undefined ? String(b.quotedAmount) : null,
      note: `${countDays(b.startDateTime, b.endDateTime)} hari`,
    },
  ];

  /*
   * Penyesuaian biaya manual yang tersimpan ikut ditampilkan.
   *
   * Sebelumnya rincian ini hanya hidup di state React dan hilang saat halaman
   * dimuat ulang. Sekarang sumbernya database, jadi yang tampil selalu sama
   * dengan yang tersimpan.
   *
   * Baris yang sudah dibatalkan sengaja dilewati: pembatalan berarti
   * penyesuaian itu tidak lagi ditagihkan. Jejaknya tetap ada di database dan
   * audit log untuk keperluan penelusuran, bukan untuk ditampilkan sebagai
   * tagihan aktif.
   */
  for (const li of b.lineItems ?? []) {
    if (li.dibatalkanPada) continue;

    const nominal = Number(li.nominal);
    lineItems.push({
      id: li.id,
      kind: "penyesuaian",
      label: li.deskripsi,
      /* Nominal dikirim bertanda supaya tabel tagihan bisa menampilkan
         pengurangan apa adanya, sesuai bentuk yang sudah dipakai layar. */
      amount: `${li.arah === "KURANG" ? "-" : "+"}${nominal}`,
      note: `${li.kategori} — ${li.justifikasi}`,
    });
  }

  return {
    id: b.id,
    code: b.bookingCode,
    customerName: b.customer?.fullName ?? "Pelanggan",
    customerContext: b.customer?.phoneNumber ?? null,
    vehicleId: b.vehicle?.externalId || b.vehicleId,
    pricePerDay: b.vehicle?.pricePerDay ?? null,
    mode: isDriverService ? "dengan_supir" : "lepas_kunci",
    startDate: b.startDateTime,
    endDate: b.endDateTime,
    dayCount: countDays(b.startDateTime, b.endDateTime),
    status: resolveBookingStatus(b),
    rawStatus: b.status,
    tariffStatus: b.tariffStatus,
    quotedAmount:
      b.quotedAmount !== null && b.quotedAmount !== undefined ? Number(b.quotedAmount) : null,
    finalAmount:
      b.finalAmount !== null && b.finalAmount !== undefined ? Number(b.finalAmount) : null,
    driverId: b.driverId,
    serviceType: isDriverService ? "Dengan Supir" : "Lepas Kunci",
    pickupRoute: b.pickupLocation,
    customerRequest: b.customerRequest ?? null,
    driverName: b.driver?.fullName ?? null,
    driverStatus: b.driver?.readiness ? (DRIVER_READINESS[b.driver.readiness] ?? null) : null,
    whatsappIntent:
      (b as { whatsappIntent?: { message: string; url: string } }).whatsappIntent ?? null,
    lineItems,
    payment: b.payment
      ? {
          id: b.payment.id,
          status: b.payment.status,
          proofImageUrl: b.payment.proofImageUrl ?? null,
          method: b.payment.method ?? null,
          totalAmount:
            b.payment.totalAmount !== null && b.payment.totalAmount !== undefined
              ? Number(b.payment.totalAmount)
              : null,
        }
      : null,
    document: b.document
      ? {
          id: b.document.id,
          bookingId: b.document.bookingId,
          statementLetterUrl: b.document.statementLetterUrl ?? null,
          ktpUrl: b.document.ktpUrl ?? null,
          simUrl: b.document.simUrl ?? null,
          status: b.document.status,
          rejectionReason: b.document.rejectionReason ?? null,
          /* Server menyimpan target penolakan sebagai teks JSON. Bentuk array
             dijaga di sini supaya layar tidak pernah menerima string dan
             membandingkannya dengan `includes` yang menghasilkan tebakan. */
          rejectionTargets: normalisasiTargetPenolakan(b.document.rejectionTargets),
          verifiedAt: b.document.verifiedAt ?? null,
          verifiedBy: b.document.verifiedBy ?? null,
          createdAt: b.document.createdAt,
          updatedAt: b.document.updatedAt,
        }
      : null,
    refund: b.refund
      ? {
          id: b.refund.id,
          bookingId: b.id,
          bookingCode: b.bookingCode,
          customerName: b.customer?.fullName ?? "Pelanggan",
          customerPhone: b.customer?.phoneNumber ?? null,
          status: b.refund.status,
          totalDibayar: Number(b.refund.totalDibayar),
          potongan: Number(b.refund.potongan),
          nominal: Number(b.refund.nominal),
          dibatalkanOleh: b.refund.dibatalkanOleh,
          alasan: b.refund.alasan ?? null,
          danaTerverifikasi: b.refund.danaTerverifikasi ?? true,
          namaBank: b.refund.namaBank ?? null,
          nomorRekening: b.refund.nomorRekening ?? null,
          namaPemilik: b.refund.namaPemilik ?? null,
          buktiMediaId: b.refund.buktiMediaId ?? null,
          buktiUrl: b.refund.buktiUrl ?? null,
          dicatatPada: b.refund.dicatatPada,
          diselesaikanPada: b.refund.diselesaikanPada ?? null,
        }
      : null,
  };
}

export const getBookings = cache(async (): Promise<Booking[]> => {
  const allItems: ApiBooking[] = [];
  let page = 1;
  const maxPages = 20;

  while (page <= maxPages) {
    const data = await apiGet<{
      items: ApiBooking[];
      pagination?: { page: number; limit: number; totalItems: number; totalPages: number };
    }>(`/admin/bookings?page=${page}&limit=100`);

    const items = data?.items ?? [];
    allItems.push(...items);

    const totalPages = data?.pagination?.totalPages ?? 1;
    if (page >= totalPages || items.length === 0) break;
    page += 1;
  }

  return allItems.map(mapBooking);
});

// Booking memakai identifier yang sama untuk detail: kode booking (MJ-...) maupun UUID.
export const getBookingDetailWithVehicle = cache(
  async (id: string): Promise<{ booking: Booking; vehicle: Vehicle | null } | null> => {
    const token = await getSessionToken();

    const res = await fetch(`${API_BASE_URL}/admin/bookings/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 404) return null;
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new ApiError(
        res.status,
        json?.error?.code || "BOOKING_FETCH_FAILED",
        json?.error?.message || "Gagal memuat detail pemesanan.",
        json?.error?.details,
      );
    }

    const json = await res.json();
    const raw = json?.data as ApiBooking | undefined;
    if (!raw) return null;

    const vehicle =
      raw.vehicle && raw.vehicle.operationalStatus !== undefined
        ? mapVehicle({
            ...raw.vehicle,
            category: raw.vehicle.category ?? null,
            transmission: raw.vehicle.transmission ?? null,
            seatingCapacity: raw.vehicle.seatingCapacity ?? null,
            operationalStatus: raw.vehicle.operationalStatus ?? "AVAILABLE",
          })
        : null;

    return { booking: mapBooking(raw), vehicle };
  },
);

export const getBookingById = cache(async (id: string): Promise<Booking | null> => {
  const detail = await getBookingDetailWithVehicle(id);
  return detail?.booking ?? null;
});

/* Kalender armada */

export type FleetSchedule = {
  bookingId: string;
  bookingCode: string;
  startDateTime: string;
  endDateTime: string;
  status: CanonicalBookingStatus;
  customerName: string | null;
};

export type FleetEntry = Vehicle & {
  activeBookingsCount: number;
  schedules: FleetSchedule[];
};

type ApiFleetEntry = ApiVehicle & {
  activeBookingsCount: number;
  schedules: Array<{
    bookingId: string;
    bookingCode: string;
    startDateTime: string;
    endDateTime: string;
    status: CanonicalBookingStatus;
    customerName: string | null;
  }>;
};

export type FleetCalendar = {
  timeRange: { start: string; end: string } | null;
  totalVehicles: number;
  fleet: FleetEntry[];
};

export async function getFleetCalendar(): Promise<FleetCalendar> {
  const data = await apiGet<{
    timeRange: { start: string; end: string } | null;
    totalVehicles: number;
    fleet: ApiFleetEntry[];
  }>("/admin/fleet/calendar");

  return {
    timeRange: data?.timeRange ?? null,
    totalVehicles: data?.totalVehicles ?? 0,
    fleet: (data?.fleet ?? []).map((entry) => ({
      ...mapVehicle(entry),
      activeBookingsCount: entry.activeBookingsCount ?? 0,
      schedules: entry.schedules ?? [],
    })),
  };
}
/* Customer care */

export type SupportTicketView = {
  id: string;
  ticketNumber: string;
  customerLabel: string;
  title: string;
  category: string;
  status: string;
  /* Status mentah dari server. Dipakai tab Arsip untuk memisahkan tiket yang
     menunggu konfirmasi pelanggan dari tiket yang sudah benar-benar ditutup —
     keduanya dipetakan ke "selesai" untuk tampilan. */
  rawStatus: string;
  handledBy?: "AI" | "HUMAN" | string;
  handoverAt?: string | null;
  /* Admin yang sedang memegang tiket. Null berarti belum diambil
     siapa pun, dan selama itu admin mana pun boleh membalas. */
  assignedAdminId: string | null;
  assignedAdminName: string | null;
  assignedAt: string | null;
  /* true kalau tiket ini dipegang admin yang sedang membuka halaman. */
  isMine: boolean;
  messageCount: number;
  updatedAt: string;
  /* Kode pesanan untuk tiket yang dibuka dari aplikasi pelanggan. Null untuk
     tiket yang dibuat lewat formulir pusat bantuan. */
  bookingCode: string | null;
  bookingStatus: string | null;
};

export type TicketMessageView = {
  id: string;
  from: "pelanggan" | "tim";
  text: string;
  sentAt: string;
  senderName: string;
};

const TICKET_STATUS_MAP: Record<string, string> = {
  OPEN: "baru",
  IN_PROGRESS: "ditangani",
  /* Tim sudah menjawab, sekarang giliran pelanggan. */
  WAITING_CUSTOMER: "menunggu_pelanggan",
  RESOLVED: "selesai",
  CLOSED: "selesai",
};

type ApiTicket = {
  id: string;
  ticketNumber: string;
  title: string;
  category: string;
  status: string;
  handledBy?: string;
  handoverAt?: string | null;
  /* Admin yang sedang memegang tiket. Null berarti belum diambil siapa pun. */
  assignedAdmin?: { id: string; fullName: string } | null;
  assignedAt?: string | null;
  /* Dihitung di server: apakah tiket ini dipegang admin yang meminta. */
  isMine?: boolean;
  updatedAt: string;
  customer?: { fullName: string } | null;
  /* Tiket yang lahir dari tombol "Chat dengan CS" di aplikasi membawa kode
     pesanan, supaya staf tahu ini soal sewa yang mana. */
  booking?: { id: string; bookingCode: string; status: string } | null;
  _count?: { messages: number };
};

export const getSupportTickets = cache(async (): Promise<SupportTicketView[]> => {
  const data = await apiGet<ApiTicket[]>("/admin/tickets");
  return (data ?? []).map((t) => ({
    id: t.id,
    ticketNumber: t.ticketNumber,
    customerLabel: t.customer?.fullName ?? "Pelanggan",
    title: t.title,
    category: t.category,
    status: TICKET_STATUS_MAP[t.status] ?? "baru",
    rawStatus: t.status,
    handledBy: t.handledBy,
    handoverAt: t.handoverAt,
    assignedAdminId: t.assignedAdmin?.id ?? null,
    assignedAdminName: t.assignedAdmin?.fullName ?? null,
    assignedAt: t.assignedAt ?? null,
    isMine: Boolean(t.isMine),
    messageCount: t._count?.messages ?? 0,
    updatedAt: t.updatedAt,
    bookingCode: t.booking?.bookingCode ?? null,
    bookingStatus: t.booking?.status ?? null,
  }));
});

type ApiTicketDetail = ApiTicket & {
  messages: Array<{
    id: string;
    body: string;
    isCustomer: boolean;
    isAi?: boolean;
    sentAt: string;
    sender?: { fullName: string } | null;
  }>;
};

export async function getTicketMessages(ticketId: string): Promise<TicketMessageView[]> {
  const detail = await getTicketDetail(ticketId);
  return detail.messages;
}

export async function getTicketDetail(
  ticketId: string,
): Promise<{
  messages: TicketMessageView[];
  handledBy?: string;
  assignedAdminId?: string | null;
  assignedAdminName?: string | null;
  isMine?: boolean;
  status?: string;
  rawStatus?: string;
}> {
  const data = await apiGet<ApiTicketDetail>(`/admin/tickets/${encodeURIComponent(ticketId)}`);
  const customerName = data?.customer?.fullName ?? "Pelanggan";
  const messages = (data?.messages ?? []).map((m) => ({
    id: m.id,
    from: m.isCustomer ? ("pelanggan" as const) : ("tim" as const),
    text: m.body,
    sentAt: m.sentAt,
    senderName: m.isCustomer
      ? (m.sender?.fullName ?? customerName)
      : (m.isAi ? "Bot AI" : (m.sender?.fullName ?? "Admin")),
  }));
  return {
    messages,
    handledBy: data?.handledBy,
    assignedAdminId: data?.assignedAdmin?.id ?? null,
    assignedAdminName: data?.assignedAdmin?.fullName ?? null,
    isMine: Boolean(data?.isMine),
    status: data?.status ? (TICKET_STATUS_MAP[data.status] ?? "baru") : undefined,
    rawStatus: data?.status,
  };
}

/* Laporan Keuangan */

export type FinanceSummary = {
  range?: string;
  /* Rentang bulan yang dipakai backend untuk grafik pemasukan. Dikirim balik supaya
     tampilan tidak perlu menebak nilai default mana yang sedang berlaku. */
  bulan?: number;

  summary: {
    totalRevenue: number;
    rentalRevenue?: number;
    cancellationFeeRevenue?: number;
    completedBookingsCount: number;
    confirmedOrActiveCount: number;
    totalAllBookings: number;
    bookingBreakdown?: {
      paidCount: number;
      refundWithFeeCount: number;
      refundFullCount: number;
      pendingRefundCount: number;
      unpaidCount: number;
    };
  };

  /* Perbandingan model sewa. Angkanya dihitung dari pemasukan sewa lunas
     ditambah potongan pembatalan, sehingga persentasenya selalu berjumlah 100%. */
  rentalTypes?: {
    withoutDriver: {
      count: number;
      feeCount?: number;
      feeRevenue?: number;
      revenue: number;
      percentage: number;
    };
    withDriver: {
      count: number;
      feeCount?: number;
      feeRevenue?: number;
      revenue: number;
      percentage: number;
    };
  };

  fleetBreakdown: Array<{
    vehicleId: string;
    externalId: string;
    name: string;
    licensePlate: string;
    category: string | null;
    completedBookings: number;
    totalRevenue: number;
    activeBookings: number;
  }>;
  monthlyTrends: Array<{
    label: string;
    shortLabel: string;
    tahun: number;
    bulan: number;
    revenue: number;
    bookings: number;
    refundFeeCount?: number;
    weekly: number[];
  }>;
  weeklyBreakdown: Array<{
    label: string;
    tahun: number;
    bulan: number;
    minggu: Array<{ label: string; revenue: number }>;
  }>;
  yearOverYear: Array<{
    tahun: number;
    revenue: number;
    bookings: number;
    refundFeeCount?: number;
  }>;
};

/* Daftar rentang bulan tinggal di `lib/financePeriod.ts` supaya komponen klien
   bisa memakainya tanpa ikut menyeret modul server ini ke bundel browser.
 *
 * Default di sini 12 bulan, bukan 1 seperti default API. Alasannya: pemanggil
 * yang tidak menyebut rentang (dashboard) memakai `monthlyTrends` sebagai tren
 * setahun untuk sparkline. Kalau ikut default API yang 1 bulan, sparkline-nya
 * menciut jadi satu titik. Halaman laporan keuangan menyebut rentangnya sendiri,
 * jadi tidak ada pemanggil yang bergantung pada nilai bawaan ini secara diam. */
export const getFinanceSummary = cache(
  async (range: string = "all", bulan: JumlahBulanOmzet = 12): Promise<FinanceSummary> => {
    const params = new URLSearchParams({ range, bulan: String(bulan) });
    return await apiGet<FinanceSummary>(`/admin/finance/summary?${params.toString()}`);
  },
);

/* Konfigurasi AI & Knowledge Base */

export type AiConfigData = {
  config: {
    id: string;
    gatewayUrl: string;
    apiKey?: string | null;
    hasApiKey?: boolean;
    activeModel: string;
    embeddingModel?: string;
    fallbackModel: string;
    fallbackGatewayUrl: string | null;
    fallbackApiKey?: string | null;
    autoFallbackEnabled: boolean;
    proxyUrl: string | null;
    healthStatus: string;
    lastLatencyMs: number | null;
    lastHealthCheckedAt: string | null;
    systemPrompt: string;
    temperature: number;
    maxTokens: number;
    enableRag: boolean;
    updatedAt: string;
  };
  stats: {
    documentCount: number;
    activeDocumentCount: number;
    faqCount?: number;
    activeFaqCount?: number;
    chunkCount?: number;
    activeChunkCount?: number;
    embeddedChunkCount?: number;
  };
};

export type AiGatewayHealth = {
  healthStatus: "HEALTHY" | "RATE_LIMITED" | "DEGRADED" | "OFFLINE";
  statusCode: number;
  latencyMs: number;
  message: string;
  checkedAt: string;
  gatewayUrl: string;
  activeModel: string;
  fallbackModel: string;
  autoFallbackEnabled: boolean;
  proxyUrl?: string;
};

export async function getAiGatewayHealth(): Promise<AiGatewayHealth> {
  return await apiGet<AiGatewayHealth>("/admin/ai/health", { timeoutMs: 5_000 });
}

export type KnowledgeDocument = {
  id: string;
  title: string;
  category: string;
  content: string;
  isActive: boolean;
  chunkCount?: number;
  embeddedChunkCount?: number;
  createdAt: string;
  updatedAt: string;
};

export async function getAiConfig(): Promise<AiConfigData> {
  return await apiGet<AiConfigData>("/admin/ai/config");
}

export async function getKnowledgeDocuments(): Promise<KnowledgeDocument[]> {
  return await apiGet<KnowledgeDocument[]>("/admin/ai/documents");
}

/** Kategori dokumen pengetahuan RAG. Dikelola admin dari portal. */
export type KnowledgeCategoryView = {
  id: string;
  slug: string;
  label: string;
  orderIndex: number;
  jumlahDokumen?: number;
};

export async function getKnowledgeCategories(): Promise<KnowledgeCategoryView[]> {
  /* Kegagalan memuat kategori tidak boleh menjatuhkan seluruh halaman AI Hub.
     Daftar kosong membuat layar menampilkan pesan "belum ada kategori", yang
     masih bisa ditindaklanjuti admin. */
  try {
    return await apiGet<KnowledgeCategoryView[]>("/admin/ai/categories");
  } catch {
    return [];
  }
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

export async function getAiGatewayLogs(): Promise<AiGatewayLogData> {
  const res = await apiGet<AiGatewayLogData | AiGatewayLog[]>("/admin/ai/logs");
  if (Array.isArray(res)) {
    return { httpLogs: res, rawLogs: [] };
  }
  return {
    httpLogs: res?.httpLogs || [],
    rawLogs: res?.rawLogs || [],
  };
}

// Verifikasi Pembayaran (Admin Payment Queue)

const fetchAdminPaymentsCached = cache(async (path: string): Promise<AdminPaymentsResponse> => {
  return await apiGet<AdminPaymentsResponse>(path);
});

export async function getAdminPayments(params?: {
  status?: string;
  method?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<AdminPaymentsResponse> {
  const query = new URLSearchParams();
  if (params?.status && params.status !== "ALL" && params.status !== "semua") {
    query.append("status", params.status);
  }
  if (params?.method) query.append("method", params.method);
  if (params?.search) query.append("search", params.search);
  if (params?.page) query.append("page", String(params.page));
  if (params?.limit) query.append("limit", String(params.limit));

  const qs = query.toString();
  const path = `/admin/payments${qs ? `?${qs}` : ""}`;
  return await fetchAdminPaymentsCached(path);
}

export async function verifyPayment(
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
    cache: "no-store",
  });

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.error?.code || "VERIFY_PAYMENT_FAILED",
      json?.error?.message || "Gagal memproses verifikasi pembayaran.",
      json?.error?.details,
    );
  }

  return json?.data as AdminPaymentItem;
}

/**
 * Id unit yang sedang disewa saat ini.
 *
 * Katalog armada memakai ini untuk menampilkan badge "Disewa". Tanpa data ini,
 * katalog hanya membaca `operationalStatus`, yang menyimpan keadaan unit di
 * gudang dan tidak diperbarui saat ada sewa berjalan — sehingga unit yang
 * sedang disewa tetap tampil "Tersedia".
 *
 * Kegagalan mengambil data tidak boleh menjatuhkan halaman katalog. Kalau gagal,
 * hasilnya himpunan kosong dan katalog tampil seperti sebelumnya. Badge yang
 * kurang lengkap lebih baik daripada halaman yang gagal dibuka.
 */
export async function getRentedVehicleIds(): Promise<Set<string>> {
  try {
    const data = await apiGet<{ vehicleIds?: string[] }>("/admin/fleet/rented");
    return new Set(data?.vehicleIds ?? []);
  } catch {
    return new Set();
  }
}

/**
 * Antrean pengembalian dana untuk halaman /refunds.
 *
 * Dipisahkan dari `getBookings()` karena yang dibutuhkan kantor adalah daftar
 * kerja (siapa yang harus ditransfer balik), bukan seluruh pesanan. Datanya
 * dibuat server saat pembatalan, jadi halaman ini tidak pernah menghitung
 * nominal sendiri.
 */
export async function getRefunds(params?: {
  status?: RefundStatus;
  search?: string;
}): Promise<BookingRefund[]> {
  type ApiRefundRow = {
    id: string;
    bookingId?: string;
    status: RefundStatus;
    totalDibayar: string | number;
    potongan: string | number;
    nominal: string | number;
    dibatalkanOleh: RefundInitiator;
    alasan: string | null;
    danaTerverifikasi: boolean;
    namaBank: string | null;
    nomorRekening: string | null;
    namaPemilik: string | null;
    buktiMediaId: string | null;
    buktiUrl?: string | null;
    dicatatPada: string;
    diselesaikanPada: string | null;
    booking: {
      id?: string;
      bookingCode: string;
      customer?: { fullName: string; phoneNumber: string } | null;
    };
  };

  const allItems: ApiRefundRow[] = [];
  let page = 1;
  const maxPages = 20;

  while (page <= maxPages) {
    const query = new URLSearchParams();
    if (params?.status) query.append("status", params.status);
    if (params?.search) query.append("search", params.search);
    query.append("page", String(page));
    query.append("limit", "100");

    const data = await apiGet<{
      items: ApiRefundRow[];
      meta?: { page: number; limit: number; total: number; totalPages: number };
    }>(`/admin/refunds?${query.toString()}`);

    const items = data?.items ?? [];
    allItems.push(...items);

    const totalPages = data?.meta?.totalPages ?? 1;
    if (page >= totalPages || items.length === 0) break;
    page += 1;
  }

  return allItems.map((r) => ({
    id: r.id,
    bookingId: r.bookingId ?? r.booking?.id ?? "",
    bookingCode: r.booking.bookingCode,
    customerName: r.booking.customer?.fullName ?? "Pelanggan",
    customerPhone: r.booking.customer?.phoneNumber ?? null,
    status: r.status,
    totalDibayar: Number(r.totalDibayar),
    potongan: Number(r.potongan),
    nominal: Number(r.nominal),
    dibatalkanOleh: r.dibatalkanOleh,
    alasan: r.alasan ?? null,
    danaTerverifikasi: r.danaTerverifikasi ?? true,
    namaBank: r.namaBank ?? null,
    nomorRekening: r.nomorRekening ?? null,
    namaPemilik: r.namaPemilik ?? null,
    buktiMediaId: r.buktiMediaId ?? null,
    buktiUrl: r.buktiUrl ?? null,
    dicatatPada: r.dicatatPada,
    diselesaikanPada: r.diselesaikanPada ?? null,
  }));
}

export type RefundSummary = {
  menunggu: { status: RefundStatus; jumlah: number; totalNominal: number };
  diproses: { status: RefundStatus; jumlah: number; totalNominal: number };
  selesai: { status: RefundStatus; jumlah: number; totalNominal: number };
};

export const getRefundSummary = cache(async (): Promise<RefundSummary | null> => {
  return apiGet<RefundSummary>("/admin/refunds/summary");
});
