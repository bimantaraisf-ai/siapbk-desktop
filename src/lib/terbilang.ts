const SATUAN = [
  '',
  'Satu',
  'Dua',
  'Tiga',
  'Empat',
  'Lima',
  'Enam',
  'Tujuh',
  'Delapan',
  'Sembilan',
  'Sepuluh',
  'Sebelas',
] as const;

function terbilangChunk(n: number): string {
  if (n <= 0) return '';
  if (n < 12) return SATUAN[n];
  if (n < 20) return `${SATUAN[n - 10]} Belas`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return rem === 0 ? `${SATUAN[tens]} Puluh` : `${SATUAN[tens]} Puluh ${terbilangChunk(rem)}`;
  }
  if (n < 200) {
    const rem = n - 100;
    return rem === 0 ? 'Seratus' : `Seratus ${terbilangChunk(rem)}`;
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    return rem === 0
      ? `${SATUAN[hundreds]} Ratus`
      : `${SATUAN[hundreds]} Ratus ${terbilangChunk(rem)}`;
  }
  if (n < 2000) {
    const rem = n - 1000;
    return rem === 0 ? 'Seribu' : `Seribu ${terbilangChunk(rem)}`;
  }
  if (n < 1_000_000) {
    const thousands = Math.floor(n / 1000);
    const rem = n % 1000;
    return rem === 0
      ? `${terbilangChunk(thousands)} Ribu`
      : `${terbilangChunk(thousands)} Ribu ${terbilangChunk(rem)}`;
  }
  if (n < 1_000_000_000) {
    const millions = Math.floor(n / 1_000_000);
    const rem = n % 1_000_000;
    return rem === 0
      ? `${terbilangChunk(millions)} Juta`
      : `${terbilangChunk(millions)} Juta ${terbilangChunk(rem)}`;
  }
  if (n < 1_000_000_000_000) {
    const billions = Math.floor(n / 1_000_000_000);
    const rem = n % 1_000_000_000;
    return rem === 0
      ? `${terbilangChunk(billions)} Miliar`
      : `${terbilangChunk(billions)} Miliar ${terbilangChunk(rem)}`;
  }
  const trillions = Math.floor(n / 1_000_000_000_000);
  const rem = n % 1_000_000_000_000;
  return rem === 0
    ? `${terbilangChunk(trillions)} Triliun`
    : `${terbilangChunk(trillions)} Triliun ${terbilangChunk(rem)}`;
}

export const MAX_SPJ_AMOUNT_IDR = 999_999_999_999_999;

/** Mengubah nominal Rupiah bulat menjadi kalimat terbilang Bahasa Indonesia baku. */
export function toTerbilangRupiah(amount: number): string {
  const safe = Number.isFinite(amount)
    ? Math.min(MAX_SPJ_AMOUNT_IDR, Math.max(0, Math.round(amount)))
    : 0;
  if (safe === 0) return 'Nol Rupiah';
  return `${terbilangChunk(safe).replace(/\s+/g, ' ').trim()} Rupiah`;
}

export function formatRupiah(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  return `Rp ${safe.toLocaleString('id-ID')}`;
}
