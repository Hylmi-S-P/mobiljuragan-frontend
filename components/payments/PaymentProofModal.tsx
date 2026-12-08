"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { StatusChip } from "@/components/ui/StatusChip";
import { IconAlert, IconCreditCard } from "@/components/ui/icons";
import { AutoGrowTextarea } from "@/components/ui/AutoGrowTextarea";
import { formatRupiah, formatDateTimeWit } from "@/lib/format";
import { tautanMedia } from "@/lib/media";
import { PAYMENT_METHOD_LABEL, PAYMENT_STATUS } from "@/lib/labels";
import { apiClient } from "@/lib/axios";
import type { AdminPaymentItem } from "@/lib/types";

type Props = {
  payment: AdminPaymentItem | null;
  open: boolean;
  onClose: () => void;
  onSuccess?: (updated: AdminPaymentItem, action: "APPROVE" | "REJECT") => void;
  currentAdmin?: { fullName?: string; role?: string } | null;
};

export function PaymentProofModal({ payment, open, onClose, onSuccess }: Props) {
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [imageRetryKey, setImageRetryKey] = useState(0);

  /* Menandai lunas tidak bisa dibatalkan dari layar ini: setelah PAID, tombol
     setujui dan tolak hilang, dan backend menolak perubahan status apa pun. Karena
     itu persetujuan dibuat dua tahap — admin harus menyatakan sudah mencocokkan
     dana lebih dulu, baru tombolnya aktif. */
  const [danaDicocokkan, setDanaDicocokkan] = useState(false);
  /* Konfirmasi saat mencentang "Dana sudah masuk". */
  const [konfirmasiCentang, setKonfirmasiCentang] = useState(false);
  /* Dua konfirmasi berurutan saat menekan tombol verifikasi. 0 = belum,
     1 = peringatan pertama, 2 = peringatan terakhir. */
  const [tahapKonfirmasi, setTahapKonfirmasi] = useState<0 | 1 | 2>(0);

  /* Reset form state saat modal tertutup.
     Dikerjakan saat render, bukan di dalam effect: memanggil setState dari
     effect memicu render tambahan yang tidak perlu dan ditandai oleh aturan
     `react-hooks/set-state-in-effect`. Pola ini yang disarankan React untuk
     menyesuaikan state ketika prop berubah. */
  const [sebelumnyaTerbuka, setSebelumnyaTerbuka] = useState(open);
  if (sebelumnyaTerbuka !== open) {
    setSebelumnyaTerbuka(open);
    if (!open) {
      setDanaDicocokkan(false);
      setKonfirmasiCentang(false);
      setTahapKonfirmasi(0);
      setNotes("");
      setError(null);
      setImageError(false);
      setImageRetryKey(0);
    }
  }

  if (!payment) return null;

  const rawResolvedUrl = tautanMedia(payment.proofImageUrl);
  const cacheBust = payment.updatedAt ? new Date(payment.updatedAt).getTime() : null;
  const resolvedImageUrl =
    rawResolvedUrl &&
    cacheBust &&
    (rawResolvedUrl.startsWith("http://") || rawResolvedUrl.startsWith("https://"))
      ? `${rawResolvedUrl}${rawResolvedUrl.includes("?") ? "&" : "?"}t=${cacheBust}`
      : rawResolvedUrl;
  const imageDisplayUrl =
    resolvedImageUrl && imageRetryKey > 0
      ? `${resolvedImageUrl}${resolvedImageUrl.includes("?") ? "&" : "?"}r=${imageRetryKey}`
      : resolvedImageUrl;
  const isPending = payment.status === "PENDING_VERIFICATION";
  const statusConfig = PAYMENT_STATUS[payment.status] ?? {
    label: payment.status,
    tone: "neutral" as const,
  };

  async function handleVerify(action: "APPROVE" | "REJECT") {
    if (!payment || isSubmitting) return;
    if (action === "REJECT" && !notes.trim()) {
      setError("Mohon isi alasan penolakan pada kolom catatan verifikasi.");
      return;
    }

    /* Untuk persetujuan, permintaan baru dikirim setelah admin melewati dua
       konfirmasi. Ini mencegah status lunas tersimpan karena salah tekan. */
    if (action === "APPROVE" && tahapKonfirmasi < 2) {
      setTahapKonfirmasi((n) => (n === 0 ? 1 : 2));
      setError(null);
      return;
    }

    try {
      setIsSubmitting(true);
      setError(null);

      const res = await apiClient.patch(
        `/admin/payments/${encodeURIComponent(payment.id)}/verify`,
        {
          action,
          notes: notes.trim() || undefined,
        },
      );

      const updated = (res.data?.data || res.data) as AdminPaymentItem;
      setTahapKonfirmasi(0);
      onSuccess?.(updated, action);
      onClose();
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message || "Gagal memproses verifikasi pembayaran. Silakan coba lagi.";
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  }

  const modalFooter = (
    <div className="flex w-full flex-wrap items-center justify-between gap-3">
      <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
        Tutup
      </Button>

      {isPending ? (
        <div className="flex flex-col items-end gap-2">
          {/* Pernyataan admin dipisah dari checkbox supaya label tetap ringkas. */}
          <label className="flex max-w-md items-start gap-2 text-meta text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={danaDicocokkan}
              onChange={(event) => {
                /* Mencentang harus dikonfirmasi dulu: ini pernyataan bahwa dana
                   benar-benar sudah diperiksa di aplikasi keuangan. */
                if (event.target.checked) setKonfirmasiCentang(true);
                else setDanaDicocokkan(false);
              }}
              className="mt-0.5 h-4 w-4 shrink-0 rounded-xs border border-rule-strong cursor-pointer"
            />
            <span className="leading-snug break-words">
              <strong className="font-semibold text-navy">Dana sudah masuk</strong> — saya sudah memeriksa
              mutasi di aplikasi keuangan dan dana benar-benar masuk sebesar nominal tagihan.
            </span>
          </label>

          <div className="flex items-center gap-2">
            <Button variant="danger" onClick={() => handleVerify("REJECT")} disabled={isSubmitting}>
              {isSubmitting ? "Memproses..." : "Tolak Pembayaran"}
            </Button>
            <Button
              variant="confirm"
              onClick={() => handleVerify("APPROVE")}
              disabled={isSubmitting || !danaDicocokkan}
            >
              {isSubmitting ? "Memproses..." : "Verifikasi Pembayaran"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-end gap-0.5 text-meta text-ink-soft">
          <div>
            {payment.status === "PAID"
              ? "Pembayaran ini sudah lunas terverifikasi."
              : payment.status === "FAILED"
                ? "Pembayaran ini sudah ditolak. Menunggu pelanggan mengunggah ulang bukti pembayaran yang baru."
                : "Status pembayaran: " + statusConfig.label}
          </div>
          {payment.acknowledgedBy ? (
            <div className="text-micro text-teal">
              Diverifikasi oleh:{" "}
              <span className="font-medium text-ink">{payment.acknowledgedBy}</span>
              {payment.acknowledgedAt ? ` pada ${formatDateTimeWit(payment.acknowledgedAt)}` : ""}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Periksa Bukti & Verifikasi Pembayaran"
        description={`Kode Booking: ${payment.booking?.bookingCode || payment.bookingId}`}
        footer={modalFooter}
      >
        <div className="space-y-4">
          {error ? (
            <div className="flex items-start gap-2.5 rounded-sm border border-danger/20 bg-danger/5 p-3 text-meta text-danger">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="flex-1">{error}</p>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {/* Kolom Kiri: Pratinjau Gambar Bukti Transfer */}
            <div className="flex flex-col gap-2">
              <p className="text-micro font-semibold uppercase text-ink-soft">
                Bukti Transfer Pelanggan
              </p>
              <div className="relative flex min-h-[260px] flex-col items-center justify-center overflow-hidden rounded-md border border-rule-strong bg-canvas p-2">
                {imageDisplayUrl && !imageError ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={imageDisplayUrl}
                      alt="Bukti Transfer Pelanggan"
                      onError={() => setImageError(true)}
                      className="max-h-[340px] w-auto max-w-full rounded object-contain shadow-xs transition-transform hover:scale-[1.02]"
                    />
                    <div className="mt-2 flex w-full justify-center">
                      <a
                        href={resolvedImageUrl ?? imageDisplayUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-micro font-medium text-teal hover:underline"
                      >
                        Buka Gambar Asli di Tab Baru &rarr;
                      </a>
                    </div>
                  </>
                ) : resolvedImageUrl && imageError ? (
                  <div className="flex flex-col items-center justify-center p-6 text-center text-ink-soft">
                    <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-danger/10 text-danger shadow-xs">
                      <IconAlert className="h-6 w-6" />
                    </div>
                    <p className="text-meta font-medium text-ink">
                      Gagal memuat gambar bukti transfer
                    </p>
                    <p className="mt-1 max-w-[30ch] text-micro text-ink-soft">
                      Pratinjau gambar gagal dimuat atau sesi tautan telah kedaluwarsa.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setImageError(false);
                          setImageRetryKey((k) => k + 1);
                        }}
                      >
                        Muat Ulang Gambar
                      </Button>
                      <a
                        href={resolvedImageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-micro font-medium text-teal hover:underline"
                      >
                        Buka Gambar Asli di Tab Baru &rarr;
                      </a>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center p-6 text-center text-ink-soft">
                    <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-surface text-ink-soft shadow-xs">
                      <IconCreditCard className="h-6 w-6" />
                    </div>
                    <p className="text-meta font-medium text-ink">
                      {payment.method === "QRIS"
                        ? "Pembayaran Otomatis QRIS"
                        : payment.method === "CASH"
                          ? "Pembayaran Tunai di Kantor"
                          : "Tidak Ada Gambar Bukti"}
                    </p>
                    <p className="mt-1 max-w-[28ch] text-micro">
                      {payment.method === "QRIS"
                        ? "Verifikasi mutasi QRIS Gopay Merchant diverifikasi melalui webhook atau pencocokan nominal pas."
                        : payment.method === "CASH"
                          ? "Uang tunai diterima dan dicatat staf di kantor, bukan dipilih pelanggan dari aplikasi."
                          : "Pelanggan belum mengunggah gambar struk transfer."}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Kolom Kanan: Rincian Pembayaran & Rekonsiliasi */}
            <div className="flex flex-col gap-3.5">
              <div className="rounded-md border border-rule bg-canvas p-3.5">
                <p className="text-micro font-semibold uppercase text-ink-soft">
                  Rincian Tagihan
                </p>

                <div className="mt-2 space-y-1.5">
                  <div className="flex items-center justify-between text-meta">
                    <span className="text-ink-soft">Tarif Dasar Sewa:</span>
                    <span className="font-medium text-ink tabular-nums">
                      {formatRupiah(payment.baseAmount)}
                    </span>
                  </div>
                  <div className="border-t border-rule pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-body font-semibold text-ink">Nominal Tagihan:</span>
                      <span className="text-subtitle font-bold text-navy tabular-nums">
                        {formatRupiah(payment.totalAmount)}
                      </span>
                    </div>
                    <p className="mt-1 text-micro text-ink-soft">
                      *Tanpa kode unik. Cocokkan nominal dan bukti transfer, lalu setujui
                      secara manual.
                    </p>
                  </div>
                </div>
              </div>

              {/* Informasi Pelanggan & Rekening */}
              <div className="grid grid-cols-2 gap-2 text-meta">
                <div>
                  <p className="text-micro font-semibold uppercase text-ink-soft">Pelanggan</p>
                  <p className="font-medium text-ink">
                    {payment.booking?.customer?.fullName || "Pelanggan"}
                  </p>
                  {payment.booking?.customer?.phoneNumber ? (
                    <p className="text-micro text-ink-soft">
                      {payment.booking.customer.phoneNumber}
                    </p>
                  ) : null}
                </div>

                <div>
                  <p className="text-micro font-semibold uppercase text-ink-soft">Status Tagihan</p>
                  <div className="mt-1">
                    <StatusChip tone={statusConfig.tone}>{statusConfig.label}</StatusChip>
                  </div>
                </div>

                <div>
                  <p className="text-micro font-semibold uppercase text-ink-soft">Metode Bayar</p>
                  <p className="font-medium text-ink">
                    {PAYMENT_METHOD_LABEL[payment.method] || payment.method}
                  </p>
                  {payment.bankName ? (
                    <p className="text-micro text-ink-soft">{payment.bankName}</p>
                  ) : null}
                </div>

                <div>
                  <p className="text-micro font-semibold uppercase text-ink-soft">
                    Rekening Pengirim
                  </p>
                  <p className="font-medium text-ink">{payment.senderAccount || "-"}</p>
                </div>

                {payment.acknowledgedBy ? (
                  <div className="col-span-2 rounded-xs border border-rule bg-canvas p-2.5 text-meta">
                    <p className="text-micro font-semibold uppercase text-ink-soft">
                      Pemeriksa Mutasi Bank (Audit Trail)
                    </p>
                    <p className="mt-0.5 font-medium text-ink">{payment.acknowledgedBy}</p>
                    {payment.acknowledgedAt ? (
                      <p className="text-micro text-ink-soft">
                        {formatDateTimeWit(payment.acknowledgedAt)}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Input Catatan Staf / Alasan Penolakan */}
              <div className="mt-1">
                <label htmlFor="verify-notes" className="block text-meta font-medium text-ink">
                  Catatan Verifikasi / Alasan Penolakan {isPending ? "(Wajib jika ditolak)" : ""}
                </label>
                <AutoGrowTextarea
                  maxHeight={200}
                  maxLength={300}
                  id="verify-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Tuliskan catatan rekonsiliasi m-banking atau alasan jika menolak bukti..."
                  className="mt-1 w-full rounded-sm border border-rule-strong bg-surface p-2.5 text-body text-ink placeholder:text-ink-soft/60 focus:border-navy focus:outline-none focus:ring-2 focus:ring-navy"
                  disabled={isSubmitting}
                />
                <p className="mt-1 text-right text-micro tabular-nums text-ink-soft">
                  {notes.length}/300
                </p>
              </div>
            </div>
          </div>
        </div>
      </Modal>
      {/* Konfirmasi centang "Dana sudah masuk".
          Ami meminta centang memunculkan confirmation modal lebih dulu, karena
          centang ini pernyataan bahwa dana sudah diperiksa langsung di aplikasi
          keuangan, bukan sekadar melihat bukti transfer. */}
      <Modal
        open={konfirmasiCentang}
        onClose={() => setKonfirmasiCentang(false)}
        title="Dana sudah masuk?"
        description="Centang ini menyatakan Anda sudah memeriksa mutasi langsung."
        footer={
          <>
            <Button variant="outline" onClick={() => setKonfirmasiCentang(false)}>
              Belum, cek lagi
            </Button>
            <Button
              variant="confirm"
              onClick={() => {
                setDanaDicocokkan(true);
                setKonfirmasiCentang(false);
              }}
            >
              Ya, dana sudah masuk
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-body text-ink">
            Pastikan Anda sudah membuka aplikasi keuangan (m-banking, Gopay Merchant, atau rekening
            perusahaan) dan melihat dana masuk sebesar nominal tagihan ini. Bukti transfer saja
            belum cukup.
          </p>
          <div className="rounded-sm border border-rule bg-canvas p-3 text-meta text-ink-soft">
            <p>
              Kalau dana belum terlihat, tutup dialog ini dan cek lagi nanti. Jangan menandai lunas
              berdasarkan bukti transfer yang belum cocok.
            </p>
          </div>
        </div>
      </Modal>

      {/* Konfirmasi pertama tombol verifikasi. */}
      <Modal
        open={tahapKonfirmasi === 1}
        onClose={() => setTahapKonfirmasi(0)}
        title="Tandai pembayaran ini lunas?"
        description="Langkah 1 dari 2."
        footer={
          <>
            <Button variant="outline" onClick={() => setTahapKonfirmasi(0)}>
              Batal
            </Button>
            <Button variant="confirm" onClick={() => setTahapKonfirmasi(2)}>
              Ya, lanjutkan
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-body text-ink">
            Pembayaran ini akan ditandai <strong>lunas terverifikasi</strong> atas nama Anda, dan
            tercatat di jejak audit.
          </p>
          <div className="rounded-sm border border-rule bg-canvas p-3 text-meta text-ink-soft">
            <p>
              Satu langkah lagi sebelum tersimpan. Anda masih bisa membatalkan di langkah
              berikutnya.
            </p>
          </div>
        </div>
      </Modal>

      {/* Konfirmasi kedua: peringatan terakhir. */}
      <Modal
        open={tahapKonfirmasi === 2}
        onClose={isSubmitting ? () => {} : () => setTahapKonfirmasi(0)}
        title="Perubahan ini tidak bisa dikembalikan"
        description="Langkah 2 dari 2."
        footer={
          <>
            <Button variant="outline" onClick={() => setTahapKonfirmasi(0)} disabled={isSubmitting}>
              Batal
            </Button>
            <Button
              variant="danger"
              onClick={() => handleVerify("APPROVE")}
              disabled={isSubmitting}
            >
              {isSubmitting ? "Memproses..." : "Ya, tandai lunas sekarang"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-body text-ink">
            Setelah tersimpan, status lunas <strong>tidak bisa dibatalkan</strong> dan tidak bisa
            dikembalikan ke menunggu verifikasi.
          </p>
          <div className="rounded-sm border border-danger/40 bg-danger/10 p-3 text-meta text-danger">
            <p>Kalau Anda ragu, batalkan sekarang dan periksa ulang mutasi rekening.</p>
          </div>
        </div>
      </Modal>
    </>
  );
}
