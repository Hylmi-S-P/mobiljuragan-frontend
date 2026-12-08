"use client";

import dynamic from "next/dynamic";
import { useToast } from "@/components/ui/useToast";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Panel } from "@/components/ui/PageLayout";
import { StatusChip } from "@/components/ui/StatusChip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/Table";
import {
  IconArrowRight,
  IconCreditCard,
  IconSearch,
} from "@/components/ui/icons";
import { formatRupiah, formatDateTimeWit } from "@/lib/format";
import { PAYMENT_METHOD_LABEL, PAYMENT_STATUS } from "@/lib/labels";
import { apiClient } from "@/lib/axios";
import { useAdminProfile } from "@/components/providers/AdminProfileContext";
import { useDebounce } from "@/lib/useDebounce";
import type { AdminPaymentItem, AdminPaymentsResponse } from "@/lib/types";

const PaymentProofModal = dynamic(
  () => import("@/components/payments/PaymentProofModal").then((m) => m.PaymentProofModal),
  { ssr: false },
);

type Props = {
  initialResponse?: AdminPaymentsResponse;
  isActive?: boolean;
};

type TabFilter = "semua" | "menunggu" | "dibayar" | "ditolak";

export function PaymentVerificationHub({ initialResponse, isActive = true }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const contextAdmin = useAdminProfile();

  // Ambil identitas staf/admin yang aktif login untuk modal verifikasi dan audit trail
  const { data: queriedAdmin } = useQuery<{ id: string; fullName: string; role: string } | null>({
    queryKey: ["currentAdminMe"],
    queryFn: async () => {
      try {
        const res = await apiClient.get("/admin/auth/me");
        return res.data?.data?.user ?? null;
      } catch {
        return null;
      }
    },
    enabled: !contextAdmin,
    staleTime: 5 * 60 * 1000,
  });

  const currentAdmin = contextAdmin ?? queriedAdmin;

  // Search & Tab Filter States
  const [activeTab, setActiveTab] = useState<TabFilter>("menunggu");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearch = useDebounce(searchQuery, 300);

  // Modal State
  const [selectedPayment, setSelectedPayment] = useState<AdminPaymentItem | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const { show, node } = useToast();

  const trimmedSearch = debouncedSearch.trim();
  const isDefaultAllQuery = activeTab === "semua" && trimmedSearch.length === 0;

  // TanStack Query for dynamic caching & syncing with backend
  const { data: response, isFetching } = useQuery<AdminPaymentsResponse>({
    queryKey: ["adminPayments", activeTab, debouncedSearch],
    queryFn: async (): Promise<AdminPaymentsResponse> => {
      const baseParams: Record<string, string> = { limit: "100" };
      if (trimmedSearch) {
        baseParams.search = trimmedSearch;
      }

      // Backend Zod schema hanya menerima satu PaymentStatus; tab Ditolak mencakup FAILED + REFUNDED.
      if (activeTab === "ditolak") {
        const [failedRes, refundedRes] = await Promise.all([
          apiClient.get("/admin/payments", {
            params: { ...baseParams, status: "FAILED" },
          }),
          apiClient.get("/admin/payments", {
            params: { ...baseParams, status: "REFUNDED" },
          }),
        ]);
        const failedData = (failedRes.data?.data || failedRes.data) as AdminPaymentsResponse;
        const refundedData = (refundedRes.data?.data || refundedRes.data) as AdminPaymentsResponse;
        const seen = new Set<string>();
        const merged: AdminPaymentItem[] = [];
        for (const item of [...(failedData.items ?? []), ...(refundedData.items ?? [])]) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          merged.push(item);
        }
        merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        const total =
          (failedData.pagination?.total ?? failedData.items?.length ?? 0) +
          (refundedData.pagination?.total ?? refundedData.items?.length ?? 0);
        return {
          items: merged,
          pagination: {
            page: 1,
            limit: 100,
            total,
            totalPages: Math.max(1, Math.ceil(total / 100)),
          },
        };
      }

      const params: Record<string, string> = { ...baseParams };
      if (activeTab === "menunggu") {
        params.status = "PENDING_VERIFICATION";
      } else if (activeTab === "dibayar") {
        params.status = "PAID";
      }

      const res = await apiClient.get("/admin/payments", { params });
      return (res.data?.data || res.data) as AdminPaymentsResponse;
    },
    initialData: isDefaultAllQuery ? initialResponse : undefined,
    placeholderData:
      !trimmedSearch && initialResponse
        ? {
            items: initialResponse.items.filter((item) => {
              if (activeTab === "menunggu") return item.status === "PENDING_VERIFICATION";
              if (activeTab === "dibayar") return item.status === "PAID";
              if (activeTab === "ditolak")
                return item.status === "FAILED" || item.status === "REFUNDED";
              return true;
            }),
            pagination: initialResponse.pagination,
          }
        : undefined,
    staleTime: 15_000,
    refetchInterval: isActive ? 20_000 : false,
    refetchIntervalInBackground: false,
  });

  // Ringkasan jumlah global per tab dari server agar tidak turun jadi 0 saat berpindah tab.
  const { data: globalCounts } = useQuery({
    queryKey: ["adminPaymentCounts"],
    queryFn: async () => {
      const [allRes, pendingRes, paidRes, failedRes, refundedRes] = await Promise.all([
        apiClient.get("/admin/payments", { params: { limit: "1" } }),
        apiClient.get("/admin/payments", {
          params: { status: "PENDING_VERIFICATION", limit: "1" },
        }),
        apiClient.get("/admin/payments", { params: { status: "PAID", limit: "1" } }),
        apiClient.get("/admin/payments", { params: { status: "FAILED", limit: "1" } }),
        apiClient.get("/admin/payments", { params: { status: "REFUNDED", limit: "1" } }),
      ]);
      const totalOf = (res: { data?: { data?: AdminPaymentsResponse } & AdminPaymentsResponse }) => {
        const payload = (res.data?.data || res.data) as AdminPaymentsResponse;
        return payload?.pagination?.total ?? payload?.items?.length ?? 0;
      };
      return {
        all: totalOf(allRes),
        pending: totalOf(pendingRes),
        paid: totalOf(paidRes),
        rejected: totalOf(failedRes) + totalOf(refundedRes),
      };
    },
    staleTime: 15_000,
    refetchInterval: isActive ? 20_000 : false,
    refetchIntervalInBackground: false,
  });

  const rawItems = useMemo(() => response?.items ?? [], [response?.items]);

  // Pakai jumlah global dari server, dan jatuh ke snapshot SSR awal sementara query berjalan.
  const counts = useMemo(() => {
    if (globalCounts) return globalCounts;

    const fallbackItems = initialResponse?.items ?? [];
    let pending = 0;
    let paid = 0;
    let rejected = 0;

    for (const item of fallbackItems) {
      if (item.status === "PENDING_VERIFICATION") pending++;
      else if (item.status === "PAID") paid++;
      else if (item.status === "FAILED" || item.status === "REFUNDED") rejected++;
    }

    return {
      all: initialResponse?.pagination?.total ?? fallbackItems.length,
      pending,
      paid,
      rejected,
    };
  }, [globalCounts, initialResponse]);

  // Client-side fallback filter
  const displayedItems = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return rawItems.filter((item) => {
      // Filter tab
      if (activeTab === "menunggu" && item.status !== "PENDING_VERIFICATION") return false;
      if (activeTab === "dibayar" && item.status !== "PAID") return false;
      if (
        activeTab === "ditolak" &&
        item.status !== "FAILED" &&
        item.status !== "REFUNDED"
      )
        return false;

      // Filter search
      if (q.length === 0) return true;
      const bookingCode = item.booking?.bookingCode ?? "";
      const customerName = item.booking?.customer?.fullName ?? "";
      const phone = item.booking?.customer?.phoneNumber ?? "";
      const sender = item.senderAccount ?? "";
      const bank = item.bankName ?? "";

      return [bookingCode, customerName, phone, sender, bank].some((field) =>
        field.toLowerCase().includes(q),
      );
    });
  }, [rawItems, activeTab, debouncedSearch]);

  function handleOpenModal(item: AdminPaymentItem) {
    setSelectedPayment(item);
    setIsModalOpen(true);
  }

  function handleVerifySuccess(updated: AdminPaymentItem, action: "APPROVE" | "REJECT") {
    // Invalidate react-query cache & segarkan data server halaman pemesanan.
    queryClient.invalidateQueries({ queryKey: ["adminPayments"] });
    queryClient.invalidateQueries({ queryKey: ["adminPaymentCounts"] });
    router.refresh();

    const bookingCode = updated.booking?.bookingCode || "booking";
    if (action === "APPROVE") {
      show(
        `Pembayaran ${bookingCode} berhasil disetujui. Status sewa kini tervalidasi lunas (PAID).`,
        "success",
      );
    } else {
      show(`Bukti pembayaran ${bookingCode} telah ditolak.`, "error");
    }
  }

  return (
    <div className="space-y-4">
      {node}

      <Panel>
        {/* Controls: Search and Segmented Tab Filter */}
        <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Segmented Filter Pills */}
          <div className="flex flex-wrap items-center gap-1 rounded-sm border border-rule bg-canvas p-1">
            <button
              type="button"
              onClick={() => setActiveTab("semua")}
              className={`rounded-xs px-3 py-1.5 text-meta font-medium transition-colors ${
                activeTab === "semua"
                  ? "bg-surface font-semibold text-ink shadow-xs"
                  : "text-ink-soft hover:bg-surface/50 hover:text-ink"
              }`}
            >
              Semua {counts.all > 0 ? `(${counts.all})` : ""}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("menunggu")}
              className={`rounded-xs px-3 py-1.5 text-meta font-medium transition-colors ${
                activeTab === "menunggu"
                  ? "bg-surface font-semibold text-ink shadow-xs"
                  : "text-ink-soft hover:bg-surface/50 hover:text-ink"
              }`}
            >
              Menunggu Verifikasi{" "}
              {counts.pending > 0 ? (
                <span className="ml-1 inline-flex items-center rounded-full bg-gold/40 px-1.5 py-0.2 text-micro font-bold text-ink">
                  {counts.pending}
                </span>
              ) : (
                ""
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("dibayar")}
              className={`rounded-xs px-3 py-1.5 text-meta font-medium transition-colors ${
                activeTab === "dibayar"
                  ? "bg-surface font-semibold text-ink shadow-xs"
                  : "text-ink-soft hover:bg-surface/50 hover:text-ink"
              }`}
            >
              Dibayar {counts.paid > 0 ? `(${counts.paid})` : ""}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("ditolak")}
              className={`rounded-xs px-3 py-1.5 text-meta font-medium transition-colors ${
                activeTab === "ditolak"
                  ? "bg-surface font-semibold text-ink shadow-xs"
                  : "text-ink-soft hover:bg-surface/50 hover:text-ink"
              }`}
            >
              Ditolak {counts.rejected > 0 ? `(${counts.rejected})` : ""}
            </button>
          </div>

          {/* Search Box */}
          <div className="relative min-w-[280px]">
            <input
              id="payment-search"
              maxLength={50}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari kode booking, nama, rekening..."
              className="h-10 w-full rounded-sm border border-rule bg-canvas pl-9 pr-3 text-meta text-ink focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy"
            />
            <IconSearch className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-ink-soft" />
          </div>
        </div>

        {/* Tabel Antrean Verifikasi Pembayaran */}
        <Table caption="Daftar Antrean Pembayaran dan Verifikasi Bukti Transfer MobilJuragan">
          <TableHead>
            <TableRow>
              <TableHeaderCell className="text-left">Kode &amp; Jadwal</TableHeaderCell>
              <TableHeaderCell className="text-left">Pelanggan</TableHeaderCell>
              <TableHeaderCell className="text-right">Nominal</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell className="text-right">Aksi</TableHeaderCell>
            </TableRow>
          </TableHead>

          <TableBody>
            {displayedItems.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-12 text-center text-ink-soft">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <IconCreditCard className="h-8 w-8 text-ink-soft/60" />
                    <p className="text-body font-medium text-ink">
                      {isFetching
                        ? "Memuat data pembayaran..."
                        : "Tidak ada transaksi pembayaran yang cocok"}
                    </p>
                    <p className="max-w-[42ch] text-meta text-ink-soft">
                      {debouncedSearch.trim()
                        ? `Tidak ada transaksi yang cocok dengan kata kunci "${debouncedSearch}". Coba ganti kata kunci pencarian.`
                        : activeTab === "menunggu"
                          ? "Semua bukti transfer telah diverifikasi. Tidak ada antrean pending saat ini."
                          : "Belum ada transaksi pada kategori ini."}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              displayedItems.map((payment) => {
                const statusCfg = PAYMENT_STATUS[payment.status] ?? {
                  label: payment.status,
                  tone: "neutral" as const,
                };
                const isPending = payment.status === "PENDING_VERIFICATION";

                return (
                  <TableRow key={payment.id}>
                    {/* Kode Booking & Waktu */}
                    <TableCell className="text-left">
                      <div className="min-w-0">
                        <Link
                          href={`/bookings/${encodeURIComponent(payment.booking?.bookingCode || payment.bookingId)}`}
                          className="font-semibold text-teal hover:underline"
                        >
                          {payment.booking?.bookingCode || payment.bookingId}
                        </Link>
                        <p className="text-micro text-ink-soft">
                          {formatDateTimeWit(payment.createdAt)}
                        </p>
                        {payment.booking?.vehicle ? (
                          <p className="truncate text-micro text-ink-soft">
                            {payment.booking.vehicle.name} ({payment.booking.vehicle.licensePlate})
                          </p>
                        ) : null}
                      </div>
                    </TableCell>

                    {/* Pelanggan */}
                    <TableCell className="text-left">
                      <div className="min-w-0">
                        <p className="font-medium text-ink">
                          {payment.booking?.customer?.fullName || "Pelanggan"}
                        </p>
                        <p className="text-micro text-ink-soft">
                          {payment.booking?.customer?.phoneNumber || "-"}
                        </p>
                      </div>
                    </TableCell>


                    {/* Nominal tagihan (tanpa kode unik) */}
                    <TableCell className="text-right">
                      <div className="flex flex-col items-end">
                        <span className="font-semibold text-ink tabular-nums">
                          {formatRupiah(payment.totalAmount)}
                        </span>
                        <span className="text-micro text-ink-soft tabular-nums">
                          {PAYMENT_METHOD_LABEL[payment.method] || payment.method} · Tarif: {formatRupiah(payment.baseAmount)}
                        </span>
                      </div>
                    </TableCell>

                    {/* Status Badge */}
                    <TableCell>
                      <StatusChip tone={statusCfg.tone}>{statusCfg.label}</StatusChip>
                      {payment.acknowledgedBy ? (
                        <p
                          className="mt-1 max-w-[18ch] truncate text-micro text-ink-soft"
                          title={`Diverifikasi oleh: ${payment.acknowledgedBy}${payment.acknowledgedAt ? ` (${formatDateTimeWit(payment.acknowledgedAt)})` : ""}`}
                        >
                          Oleh: {payment.acknowledgedBy.split(" (")[0]}
                        </p>
                      ) : null}
                    </TableCell>


                    {/* Aksi */}
                    <TableCell className="text-right">
                      <button
                        type="button"
                        onClick={() => handleOpenModal(payment)}
                        className={`inline-flex items-center gap-1 rounded-sm px-2.5 py-1 text-meta font-medium transition-colors ${
                          isPending
                            ? "bg-navy text-white hover:bg-navy-hover"
                            : "border border-rule bg-canvas text-ink hover:border-navy hover:text-navy"
                        }`}
                      >
                        <span>{isPending ? "Periksa" : "Rincian"}</span>
                        <IconArrowRight className="h-3 w-3" />
                      </button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </Panel>

      {/* Modal Pemeriksaan Bukti & Verifikasi Pembayaran.
          `key` mengikat state modal ke pembayaran yang sedang dibuka. Tanpa ini,
          centang "sudah dicocokkan" dan tahap konfirmasi terbawa ke pembayaran
          berikutnya, sehingga admin bisa menandai lunas tanpa membaca peringatan. */}
      {isModalOpen && selectedPayment ? (
        <PaymentProofModal
          key={`${selectedPayment.id}-${selectedPayment.status}-${selectedPayment.updatedAt}`}
          open={isModalOpen}
          payment={selectedPayment}
          onClose={() => {
            setIsModalOpen(false);
            setSelectedPayment(null);
          }}
          onSuccess={handleVerifySuccess}
          currentAdmin={currentAdmin}
        />
      ) : null}
    </div>
  );
}
