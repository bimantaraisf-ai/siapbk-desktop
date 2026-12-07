import { useMemo, useState } from 'react';
import {
  BookOpen,
  FileDown,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  Card,
  EmptyState,
  Modal,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import { PrintLetterhead } from './PrintLetterhead';
import type { SqlExecutor } from '../db/client';
import {
  deleteBkJournal,
  markRplRealizedAndSyncJournal,
  saveBkJournal,
  syncCounselingToJournal,
} from '../db/queries';
import { saveBinaryFile } from '../lib/files';
import { SERVICE_REPORT_COMPONENTS } from '../lib/bkLogic';
import type { ServiceDomain } from '../data/bkInstruments';
import type {
  BkJournalEntry,
  CounselingRecord,
  RplDocument,
  SchoolSettings,
} from '../types/models';

const todayIso = () => new Date().toISOString().slice(0, 10);

export function BkJournalPanel({
  db,
  settings,
  journals,
  rplDocuments,
  counselingRecords,
  activeCounselorId,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  journals: BkJournalEntry[];
  rplDocuments: RplDocument[];
  counselingRecords: CounselingRecord[];
  activeCounselorId?: string | null;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [monthFilter, setMonthFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [domainFilter, setDomainFilter] = useState<'ALL' | ServiceDomain>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [syncing, setSyncing] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [tanggal, setTanggal] = useState(todayIso());
  const [waktuJp, setWaktuJp] = useState('2 JP x @ 45 Menit');
  const [bidang, setBidang] = useState<ServiceDomain>('Pribadi');
  const [komponen, setKomponen] = useState<string>('Layanan Dasar');
  const [jenisKegiatan, setJenisKegiatan] = useState('');
  const [sasaran, setSasaran] = useState('');
  const [jumlahLaki, setJumlahLaki] = useState(0);
  const [jumlahPerempuan, setJumlahPerempuan] = useState(0);
  const [jumlahPeserta, setJumlahPeserta] = useState(0);
  const [uraian, setUraian] = useState('');
  const [hasilTindakLanjut, setHasilTindakLanjut] = useState('');
  const [saving, setSaving] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return journals.filter((item) => {
      if (monthFilter && !item.tanggal.startsWith(monthFilter)) return false;
      if (startDate && item.tanggal < startDate) return false;
      if (endDate && item.tanggal > endDate) return false;
      if (domainFilter !== 'ALL' && item.bidang_layanan !== domainFilter) return false;
      if (q) {
        const hay = `${item.jenis_kegiatan} ${item.sasaran} ${item.uraian_kegiatan} ${item.hasil_tindak_lanjut} ${item.komponen_layanan}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [journals, monthFilter, startDate, endDate, domainFilter, searchQuery]);

  function openNewModal() {
    setEditingId(undefined);
    setTanggal(todayIso());
    setWaktuJp('2 JP x @ 45 Menit');
    setBidang('Pribadi');
    setKomponen('Layanan Dasar');
    setJenisKegiatan('');
    setSasaran('');
    setJumlahLaki(0);
    setJumlahPerempuan(0);
    setJumlahPeserta(0);
    setUraian('');
    setHasilTindakLanjut('');
    setModalOpen(true);
  }

  function openEditModal(item: BkJournalEntry) {
    setEditingId(item.id);
    setTanggal(item.tanggal);
    setWaktuJp(item.waktu_jp);
    setBidang(item.bidang_layanan);
    setKomponen(item.komponen_layanan);
    setJenisKegiatan(item.jenis_kegiatan);
    setSasaran(item.sasaran);
    setJumlahLaki(item.jumlah_laki);
    setJumlahPerempuan(item.jumlah_perempuan);
    setJumlahPeserta(item.jumlah_peserta);
    setUraian(item.uraian_kegiatan);
    setHasilTindakLanjut(item.hasil_tindak_lanjut);
    setModalOpen(true);
  }

  async function handleSaveJournal(e: React.FormEvent) {
    e.preventDefault();
    if (!jenisKegiatan.trim()) {
      notify('error', 'Jenis kegiatan jurnal wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      await saveBkJournal(db, {
        id: editingId,
        tanggal,
        waktu_jp: waktuJp,
        bidang_layanan: bidang,
        komponen_layanan: komponen,
        jenis_kegiatan: jenisKegiatan,
        sasaran,
        jumlah_peserta: Math.max(jumlahPeserta, jumlahLaki + jumlahPerempuan),
        jumlah_laki: jumlahLaki,
        jumlah_perempuan: jumlahPerempuan,
        uraian_kegiatan: uraian,
        hasil_tindak_lanjut: hasilTindakLanjut,
        source_type: 'manual',
        source_id: null,
        counselor_id: editingId ? undefined : (activeCounselorId ?? null),
      });
      await onReload();
      setModalOpen(false);
      notify('success', editingId ? 'Entri Jurnal BK diperbarui.' : 'Entri Jurnal BK ditambahkan.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncAll() {
    setSyncing(true);
    try {
      const realizedRpls = rplDocuments.filter(
        (r) => r.status === 'terlaksana' || r.status_pelaksanaan === 'Terlaksana',
      );
      for (const rpl of realizedRpls) {
        await markRplRealizedAndSyncJournal(db, { rplId: rpl.id });
      }
      for (const rec of counselingRecords) {
        await syncCounselingToJournal(db, rec.id);
      }
      await onReload();
      notify(
        'success',
        `Sinkronisasi selesai (${realizedRpls.length} RPL terlaksana & ${counselingRecords.length} konseling dicek tanpa duplikasi).`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyinkronkan Jurnal BK.');
    } finally {
      setSyncing(false);
    }
  }

  async function handleExport(format: 'docx' | 'pdf') {
    const periodLabel = monthFilter
      ? `Bulan ${monthFilter}`
      : startDate || endDate
        ? `${startDate || 'Awal'} s.d. ${endDate || 'Sekarang'}`
        : 'Semua Periode';
    const { buildJournalDocxBytes, buildJournalPdfBytes } = await import('../lib/exporters');
    if (format === 'docx') {
      const bytes = await buildJournalDocxBytes(filtered, periodLabel, settings);
      const saved = await saveBinaryFile(`Jurnal_BK_${todayIso()}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', 'Laporan Jurnal BK (.docx) berhasil diekspor.');
    } else {
      const bytes = buildJournalPdfBytes(filtered, periodLabel, settings);
      const saved = await saveBinaryFile(`Jurnal_BK_${todayIso()}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', 'Laporan Jurnal BK (.pdf) berhasil diekspor.');
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Laporan Jurnal Kegiatan Bimbingan & Konseling
            </h2>
            <p className="text-xs text-[#475569]">
              Terhubung otomatis dari RPL Deep Learning terlaksana dan layanan konseling (anti-duplikat), serta mendukung entri harian manual.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleSyncAll()}
              disabled={syncing}
              className={btnSecondary}
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{syncing ? 'Menyinkronkan...' : 'Sinkronkan RPL & Konseling'}</span>
            </button>
            <button type="button" onClick={openNewModal} className={btnPrimary}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Jurnal Manual</span>
            </button>
            <button type="button" onClick={() => setPrintOpen(true)} className={btnSecondary}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Pratinjau Cetak</span>
            </button>
            <button type="button" onClick={() => void handleExport('docx')} className={btnSecondary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>.DOCX</span>
            </button>
            <button type="button" onClick={() => void handleExport('pdf')} className={btnSecondary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>.PDF</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 border-t border-[#E2E8F0] pt-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="j-month" className={labelCls}>Filter Bulan</label>
            <input
              id="j-month"
              type="month"
              className={inputCls}
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="j-start" className={labelCls}>Dari Tanggal</label>
            <input
              id="j-start"
              type="date"
              className={inputCls}
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="j-end" className={labelCls}>Sampai Tanggal</label>
            <input
              id="j-end"
              type="date"
              className={inputCls}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="j-domain" className={labelCls}>Bidang Layanan</label>
            <select
              id="j-domain"
              className={inputCls}
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value as 'ALL' | ServiceDomain)}
            >
              <option value="ALL">Semua Bidang</option>
              <option value="Pribadi">Pribadi</option>
              <option value="Sosial">Sosial</option>
              <option value="Belajar">Belajar</option>
              <option value="Karier">Karier</option>
            </select>
          </div>
          <div>
            <label htmlFor="j-search" className={labelCls}>Cari Kata Kunci</label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-[#64748B]" aria-hidden="true" />
              <input
                id="j-search"
                className={`${inputCls} pl-8`}
                placeholder="Topik, kelas, uraian..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<BookOpen className="h-6 w-6" />}
              title="Belum Ada Catatan Jurnal BK"
              description="Tandai RPL Deep Learning sebagai Terlaksana, catat sesi konseling, atau klik Tambah Jurnal Manual."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]">
                <tr>
                  <th className="px-3 py-3">Tanggal & JP</th>
                  <th className="px-3 py-3">Bidang / Komponen</th>
                  <th className="px-3 py-3">Kegiatan & Sasaran</th>
                  <th className="px-3 py-3 text-right">Peserta (L/P)</th>
                  <th className="px-3 py-3">Uraian & Tindak Lanjut</th>
                  <th className="px-3 py-3">Sumber</th>
                  <th className="px-3 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filtered.map((item) => (
                  <tr key={item.id} className="align-top hover:bg-slate-50">
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <p className="font-semibold text-[#0F172A] tabular-nums">{item.tanggal}</p>
                      <p className="text-[11px] text-[#64748B]">{item.waktu_jp || '-'}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge tone="teal">{item.bidang_layanan}</StatusBadge>
                      <p className="mt-1 text-[11px] text-[#475569]">{item.komponen_layanan}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-[#0F172A]">{item.jenis_kegiatan}</p>
                      <p className="text-[11px] text-[#64748B]">Sasaran: {item.sasaran || '-'}</p>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                      <p className="font-bold text-[#0F172A]">{item.jumlah_peserta} siswa</p>
                      <p className="text-[11px] text-[#64748B]">
                        L: {item.jumlah_laki} • P: {item.jumlah_perempuan}
                      </p>
                    </td>
                    <td className="max-w-xs px-3 py-2.5">
                      <p className="text-[#334155]">{item.uraian_kegiatan || '-'}</p>
                      {item.hasil_tindak_lanjut && (
                        <p className="mt-1 text-[11px] font-medium text-[#0F766E]">
                          Tindak lanjut: {item.hasil_tindak_lanjut}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <StatusBadge
                        tone={
                          item.source_type === 'rpl'
                            ? 'success'
                            : item.source_type === 'counseling'
                              ? 'warning'
                              : item.source_type === 'home_visit' || item.source_type === 'case_conference'
                                ? 'teal'
                                : 'neutral'
                        }
                      >
                        {item.source_type === 'rpl'
                          ? 'RPL'
                          : item.source_type === 'counseling'
                            ? 'Konseling'
                            : item.source_type === 'home_visit'
                              ? 'Home Visit'
                              : item.source_type === 'case_conference'
                                ? 'Konferensi Kasus'
                                : 'Manual'}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          aria-label={`Edit jurnal ${item.jenis_kegiatan}`}
                          className={`${btnSecondary} p-1.5`}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteBkJournal(db, item.id);
                            await onReload();
                            notify('info', 'Entri Jurnal BK dihapus.');
                          }}
                          aria-label={`Hapus jurnal ${item.jenis_kegiatan}`}
                          className={`${btnDanger} p-1.5`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? 'Edit Entri Jurnal BK' : 'Tambah Entri Jurnal BK Manual'}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveJournal} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="jm-tgl" className={labelCls}>Tanggal *</label>
              <input
                id="jm-tgl"
                type="date"
                required
                className={inputCls}
                value={tanggal}
                onChange={(e) => setTanggal(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="jm-jp" className={labelCls}>Waktu / JP</label>
              <input
                id="jm-jp"
                className={inputCls}
                value={waktuJp}
                onChange={(e) => setWaktuJp(e.target.value)}
                placeholder="2 JP x @ 45 Menit"
              />
            </div>
            <div>
              <label htmlFor="jm-bidang" className={labelCls}>Bidang Layanan</label>
              <select
                id="jm-bidang"
                className={inputCls}
                value={bidang}
                onChange={(e) => setBidang(e.target.value as ServiceDomain)}
              >
                <option value="Pribadi">Pribadi</option>
                <option value="Sosial">Sosial</option>
                <option value="Belajar">Belajar</option>
                <option value="Karier">Karier</option>
              </select>
            </div>
            <div>
              <label htmlFor="jm-komp" className={labelCls}>Komponen Layanan</label>
              <select
                id="jm-komp"
                className={inputCls}
                value={komponen}
                onChange={(e) => setKomponen(e.target.value)}
              >
                {SERVICE_REPORT_COMPONENTS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="jm-jenis" className={labelCls}>Jenis Kegiatan / Topik *</label>
              <input
                id="jm-jenis"
                required
                className={inputCls}
                value={jenisKegiatan}
                onChange={(e) => setJenisKegiatan(e.target.value)}
                placeholder="Misal: Konsultasi Wali Kelas XII / Bimbingan Kelompok"
              />
            </div>
            <div>
              <label htmlFor="jm-sasaran" className={labelCls}>Sasaran</label>
              <input
                id="jm-sasaran"
                className={inputCls}
                value={sasaran}
                onChange={(e) => setSasaran(e.target.value)}
                placeholder="Misal: XII-A / Orang Tua Siswa"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="jm-l" className={labelCls}>Jml L</label>
                <input
                  id="jm-l"
                  type="number"
                  min={0}
                  className={inputCls}
                  value={jumlahLaki}
                  onChange={(e) => {
                    const l = Math.max(0, Number(e.target.value) || 0);
                    setJumlahLaki(l);
                    setJumlahPeserta(l + jumlahPerempuan);
                  }}
                />
              </div>
              <div>
                <label htmlFor="jm-p" className={labelCls}>Jml P</label>
                <input
                  id="jm-p"
                  type="number"
                  min={0}
                  className={inputCls}
                  value={jumlahPerempuan}
                  onChange={(e) => {
                    const p = Math.max(0, Number(e.target.value) || 0);
                    setJumlahPerempuan(p);
                    setJumlahPeserta(jumlahLaki + p);
                  }}
                />
              </div>
              <div>
                <label htmlFor="jm-tot" className={labelCls}>Total</label>
                <input
                  id="jm-tot"
                  type="number"
                  min={0}
                  className={inputCls}
                  value={jumlahPeserta}
                  onChange={(e) => setJumlahPeserta(Math.max(0, Number(e.target.value) || 0))}
                />
              </div>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="jm-uraian" className={labelCls}>Uraian Kegiatan</label>
              <textarea
                id="jm-uraian"
                rows={3}
                className={inputCls}
                value={uraian}
                onChange={(e) => setUraian(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="jm-hasil" className={labelCls}>Hasil & Tindak Lanjut</label>
              <textarea
                id="jm-hasil"
                rows={2}
                className={inputCls}
                value={hasilTindakLanjut}
                onChange={(e) => setHasilTindakLanjut(e.target.value)}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondary}>
              Batal
            </button>
            <button type="submit" disabled={saving} className={btnPrimary}>
              <span>{saving ? 'Menyimpan...' : 'Simpan Jurnal'}</span>
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title="Pratinjau Cetak — Jurnal Kegiatan BK"
        maxWidthClass="max-w-4xl"
      >
        <div className="space-y-4">
          <div className="flex justify-end print:hidden">
            <button type="button" onClick={() => window.print()} className={btnPrimary}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Cetak Langsung</span>
            </button>
          </div>
          <article className="rounded-xl border border-[#CBD5E1] bg-white p-6 text-xs text-[#0F172A] print:border-0 print:p-0">
            <PrintLetterhead settings={settings} compact />
            <div className="mb-3 text-center">
              <h1 className="text-sm font-bold uppercase underline">JURNAL KEGIATAN BIMBINGAN DAN KONSELING</h1>
              <p className="text-[11px] text-[#475569]">
                Periode: {monthFilter || (startDate || endDate ? `${startDate || 'Awal'} s.d. ${endDate || 'Sekarang'}` : 'Semua Periode')}
              </p>
            </div>
            <table className="w-full border-collapse border border-[#334155] text-[11px]">
              <thead className="bg-[#F8FAFC]">
                <tr>
                  <th className="border border-[#334155] p-1.5 text-left">Tanggal / JP</th>
                  <th className="border border-[#334155] p-1.5 text-left">Bidang / Komponen</th>
                  <th className="border border-[#334155] p-1.5 text-left">Kegiatan &amp; Sasaran</th>
                  <th className="border border-[#334155] p-1.5 text-right">Peserta</th>
                  <th className="border border-[#334155] p-1.5 text-left">Uraian &amp; Tindak Lanjut</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td className="border border-[#334155] p-1.5 align-top">{item.tanggal} ({item.waktu_jp || '-'})</td>
                    <td className="border border-[#334155] p-1.5 align-top">{item.bidang_layanan} / {item.komponen_layanan}</td>
                    <td className="border border-[#334155] p-1.5 align-top font-medium">{item.jenis_kegiatan} ({item.sasaran || '-'})</td>
                    <td className="border border-[#334155] p-1.5 text-right align-top tabular-nums">{item.jumlah_peserta}</td>
                    <td className="border border-[#334155] p-1.5 align-top">{item.uraian_kegiatan} {item.hasil_tindak_lanjut ? `— ${item.hasil_tindak_lanjut}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </div>
      </Modal>
    </div>
  );
}
