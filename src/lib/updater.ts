/**
 * Helper murni untuk tampilan & penanganan pesan pembaruan aplikasi (bahasa non-teknis).
 */

export function formatUpdaterErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = raw.toLowerCase();

  if (
    /network|offline|timed?\s*out|dns|enotfound|econn|connect|connection|unreachable|socket|failed to send|error sending request|fetch failed/i.test(
      lower,
    )
  ) {
    return 'Tidak dapat terhubung ke internet untuk memeriksa pembaruan. Anda tetap dapat menggunakan SI Guru BK secara normal tanpa koneksi internet.';
  }

  if (/404|not found|no release|release|manifest|empty response/i.test(lower)) {
    return 'Belum ada paket pembaruan resmi yang tersedia saat ini. Silakan periksa kembali beberapa saat lagi.';
  }

  if (/signature|pubkey|verify|invalid|digest|checksum|minisign|decode/i.test(lower)) {
    return 'Berkas pembaruan belum dapat diverifikasi keamanannya, sehingga pemasangan dibatalkan. Silakan coba lagi nanti atau unduh versi resmi terbaru secara manual.';
  }

  return 'Pemeriksaan atau pemasangan pembaruan belum berhasil dilakukan saat ini. Pastikan koneksi internet stabil lalu coba kembali.';
}

export function calcDownloadProgressPercent(
  downloadedBytes: number,
  totalBytes?: number | null,
): number | null {
  if (!totalBytes || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return null;
  }
  const safeDownloaded = Number.isFinite(downloadedBytes) && downloadedBytes > 0 ? downloadedBytes : 0;
  return Math.max(0, Math.min(100, Math.round((safeDownloaded / totalBytes) * 100)));
}

export function formatReleaseSummary(body?: string | null): string {
  const cleaned = (body ?? '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return 'Penyempurnaan fitur, performa, dan kestabilan aplikasi SI Guru BK.';
  }
  return cleaned;
}
