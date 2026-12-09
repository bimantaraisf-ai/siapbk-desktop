import { useEffect, useState } from 'react';
import { FileText, Pencil, Plus, Printer, Receipt, Trash2 } from 'lucide-react';
import {
  Card,
  EmptyState,
  Modal,
  StatusBadge,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import { PrintLetterhead } from './PrintLetterhead';
import type { SqlExecutor } from '../db/client';
import { deleteSpjDocument, listSpjDocuments, saveSpjDocument } from '../db/queries';
import { MAX_SPJ_AMOUNT_IDR, formatRupiah, toTerbilangRupiah } from '../lib/terbilang';
import type { SchoolSettings, SpjDocType, SpjDocument } from '../types/models';

const todayIso = () => new Date().toISOString().slice(0, 10);

export function SpjReceiptPanel({
  db,
  settings,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [docs, setDocs] = useState<SpjDocument[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [docType, setDocType] = useState<SpjDocType>('kuitansi');
  const [docNumber, setDocNumber] = useState('');
  const [docDate, setDocDate] = useState(todayIso);
  const [schoolName, setSchoolName] = useState(settings.school_name || '');
  const [treasurerName, setTreasurerName] = useState('');
  const [treasurerNip, setTreasurerNip] = useState('');
  const [principalName, setPrincipalName] = useState(settings.principal_name || '');
  const [principalNip, setPrincipalNip] = useState(settings.principal_nip || '');
  const [packageDescription, setPackageDescription] = useState(
    'Pengadaan & Lisensi Tahunan Perangkat Lunak Administrasi Layanan Bimbingan & Konseling (SI Guru BK Desktop)',
  );
  const [amountIdr, setAmountIdr] = useState<number>(1500000);
  const [amountWordsManual, setAmountWordsManual] = useState('');
  const [vendorName, setVendorName] = useState('Mitra Penyedia Resmi SI Guru BK');
  const [notes, setNotes] = useState('Pembayaran Administrasi Layanan BK (RKAS BOSP)');
  const [saving, setSaving] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<SpjDocument | null>(null);

  async function reload() {
    const list = await listSpjDocuments(db);
    setDocs(list);
  }

  useEffect(() => {
    void reload().catch(() => {});
  }, [db]);

  useEffect(() => {
    if (!editingId) {
      setSchoolName((prev) => prev || settings.school_name || '');
      setPrincipalName((prev) => prev || settings.principal_name || '');
      setPrincipalNip((prev) => prev || settings.principal_nip || '');
    }
  }, [settings, editingId]);

  const autoTerbilang = toTerbilangRupiah(amountIdr);

  function resetForm() {
    setEditingId(null);
    setDocType('kuitansi');
    setDocNumber('');
    setDocDate(todayIso());
    setSchoolName(settings.school_name || '');
    setTreasurerName('');
    setTreasurerNip('');
    setPrincipalName(settings.principal_name || '');
    setPrincipalNip(settings.principal_nip || '');
    setPackageDescription(
      'Pengadaan & Lisensi Tahunan Perangkat Lunak Administrasi Layanan Bimbingan & Konseling (SI Guru BK Desktop)',
    );
    setAmountIdr(1500000);
    setAmountWordsManual('');
    setVendorName('Mitra Penyedia Resmi SI Guru BK');
    setNotes('Pembayaran Administrasi Layanan BK (RKAS BOSP)');
  }

  function loadForEdit(doc: SpjDocument) {
    setEditingId(doc.id);
    setDocType(doc.docType === 'invoice' ? 'invoice' : 'kuitansi');
    setDocNumber(doc.docNumber);
    setDocDate(doc.docDate);
    setSchoolName(doc.schoolName);
    setTreasurerName(doc.treasurerName);
    setTreasurerNip(doc.treasurerNip);
    setPrincipalName(doc.principalName);
    setPrincipalNip(doc.principalNip);
    setPackageDescription(doc.packageDescription);
    setAmountIdr(doc.amountIdr);
    setAmountWordsManual(doc.amountWords);
    setVendorName(doc.vendorName);
    setNotes(doc.notes);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!schoolName.trim() || !packageDescription.trim() || amountIdr <= 0 || amountIdr > MAX_SPJ_AMOUNT_IDR) {
      notify('error', 'Nama sekolah, uraian pembayaran, dan nominal (1 s.d. 999 Triliun) wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveSpjDocument(db, {
        id: editingId,
        docType,
        docNumber,
        docDate,
        schoolName,
        treasurerName,
        treasurerNip,
        principalName,
        principalNip,
        packageDescription,
        amountIdr,
        amountWords: amountWordsManual.trim(),
        vendorName,
        notes,
      });
      await reload();
      setPreviewDoc(saved);
      resetForm();
      notify('success', 'Dokumen SPJ BOS berhasil disimpan dan siap dicetak.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan dokumen SPJ BOS.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(doc: SpjDocument) {
    try {
      await deleteSpjDocument(db, doc.id);
      if (editingId === doc.id) resetForm();
      await reload();
      notify('success', `Dokumen ${doc.docNumber} dihapus.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menghapus dokumen SPJ.');
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
      <Card className="p-5 xl:col-span-2">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Generator Invoice &amp; Kuitansi SPJ BOS
            </h2>
            <p className="text-xs text-[#475569]">
              Buat bukti dukung pengadaan aplikasi BK untuk RKAS/SPJ BOSP lengkap dengan terbilang otomatis, kolom materai, dan tanda tangan Bendahara serta Kepala Sekolah.
            </p>
          </div>
          {editingId && (
            <button type="button" onClick={resetForm} className={btnSecondary}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Buat Baru</span>
            </button>
          )}
        </div>

        <form onSubmit={handleSave} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="spj-type" className={labelCls}>Jenis Dokumen</label>
            <select
              id="spj-type"
              className={inputCls}
              value={docType}
              onChange={(e) => setDocType(e.target.value as SpjDocType)}
            >
              <option value="kuitansi">Kuitansi Pembayaran SPJ BOS</option>
              <option value="invoice">Invoice / Tagihan Pengadaan</option>
            </select>
          </div>
          <div>
            <label htmlFor="spj-number" className={labelCls}>Nomor Dokumen (opsional: otomatis)</label>
            <input
              id="spj-number"
              className={inputCls}
              value={docNumber}
              onChange={(e) => setDocNumber(e.target.value)}
              placeholder="Kosongkan untuk penomoran otomatis"
            />
          </div>
          <div>
            <label htmlFor="spj-date" className={labelCls}>Tanggal Dokumen</label>
            <input
              id="spj-date"
              type="date"
              className={inputCls}
              value={docDate}
              onChange={(e) => setDocDate(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="spj-amount" className={labelCls}>Nominal (Rp)</label>
            <input
              id="spj-amount"
              type="number"
              min={1000}
              max={MAX_SPJ_AMOUNT_IDR}
              step={1000}
              required
              className={inputCls}
              value={amountIdr}
              onChange={(e) =>
                setAmountIdr(Math.min(MAX_SPJ_AMOUNT_IDR, Math.max(0, Number(e.target.value) || 0)))
              }
            />
          </div>
          <div className="sm:col-span-2 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] px-3 py-2 text-xs text-[#0F766E]">
            <span className="font-semibold">Terbilang Otomatis:</span>{' '}
            <span className="italic">{amountWordsManual.trim() || autoTerbilang}</span>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="spj-words" className={labelCls}>Koreksi Terbilang (opsional)</label>
            <input
              id="spj-words"
              className={inputCls}
              value={amountWordsManual}
              onChange={(e) => setAmountWordsManual(e.target.value)}
              placeholder={autoTerbilang}
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="spj-desc" className={labelCls}>Uraian Pembayaran / Nama Paket *</label>
            <textarea
              id="spj-desc"
              rows={2}
              required
              className={inputCls}
              value={packageDescription}
              onChange={(e) => setPackageDescription(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="spj-school" className={labelCls}>Sekolah / Instansi Pembayar *</label>
            <input
              id="spj-school"
              required
              className={inputCls}
              value={schoolName}
              onChange={(e) => setSchoolName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="spj-vendor" className={labelCls}>Nama Penyedia / Penerima</label>
            <input
              id="spj-vendor"
              className={inputCls}
              value={vendorName}
              onChange={(e) => setVendorName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="spj-bendahara" className={labelCls}>Nama Bendahara BOS</label>
            <input
              id="spj-bendahara"
              className={inputCls}
              value={treasurerName}
              onChange={(e) => setTreasurerName(e.target.value)}
              placeholder="Nama lengkap Bendahara BOS"
            />
          </div>
          <div>
            <label htmlFor="spj-bendahara-nip" className={labelCls}>NIP Bendahara BOS</label>
            <input
              id="spj-bendahara-nip"
              className={inputCls}
              value={treasurerNip}
              onChange={(e) => setTreasurerNip(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="spj-ks" className={labelCls}>Nama Kepala Sekolah</label>
            <input
              id="spj-ks"
              className={inputCls}
              value={principalName}
              onChange={(e) => setPrincipalName(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="spj-ks-nip" className={labelCls}>NIP Kepala Sekolah</label>
            <input
              id="spj-ks-nip"
              className={inputCls}
              value={principalNip}
              onChange={(e) => setPrincipalNip(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="spj-notes" className={labelCls}>Catatan / Kode Rekening RKAS</label>
            <input
              id="spj-notes"
              className={inputCls}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <button type="submit" disabled={saving} className={btnPrimary}>
              <Receipt className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Menyimpan...' : editingId ? 'Perbarui & Pratinjau Cetak' : 'Simpan & Cetak SPJ'}</span>
            </button>
          </div>
        </form>
      </Card>

      <Card className="p-5">
        <h3 className="text-sm font-semibold text-[#0F172A]">Riwayat Dokumen SPJ BOS</h3>
        <p className="mt-0.5 text-xs text-[#64748B]">
          Klik cetak untuk membuka pratinjau Kuitansi/Invoice resmi.
        </p>
        <div className="mt-4 space-y-2.5">
          {docs.length === 0 ? (
            <EmptyState
              icon={<FileText className="h-6 w-6" />}
              title="Belum Ada Dokumen SPJ"
              description="Simpan Invoice atau Kuitansi SPJ BOS pertama di formulir sebelah kiri."
            />
          ) : (
            docs.map((doc) => (
              <div
                key={doc.id}
                className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <StatusBadge tone={doc.docType === 'kuitansi' ? 'teal' : 'warning'}>
                      {doc.docType === 'kuitansi' ? 'Kuitansi BOS' : 'Invoice'}
                    </StatusBadge>
                    <p className="mt-1 font-semibold text-[#0F172A]">{doc.docNumber}</p>
                    <p className="text-[11px] text-[#64748B] tabular-nums">
                      {doc.docDate} • {formatRupiah(doc.amountIdr)}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(doc)}
                      className="rounded-lg border border-[#CBD5E1] bg-white p-1.5 text-[#0F766E] hover:bg-teal-50"
                      title="Pratinjau & Cetak"
                    >
                      <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => loadForEdit(doc)}
                      className="rounded-lg border border-[#CBD5E1] bg-white p-1.5 text-[#334155] hover:bg-slate-100"
                      title="Edit"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(doc)}
                      className="rounded-lg border border-red-200 bg-white p-1.5 text-red-700 hover:bg-red-50"
                      title="Hapus"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[11px] text-[#475569]">
                  {doc.packageDescription}
                </p>
              </div>
            ))
          )}
        </div>
      </Card>

      <Modal
        open={Boolean(previewDoc)}
        onClose={() => setPreviewDoc(null)}
        title={previewDoc?.docType === 'invoice' ? 'Pratinjau Invoice Pengadaan' : 'Pratinjau Kuitansi SPJ BOS'}
        maxWidthClass="max-w-4xl"
      >
        {previewDoc && (
          <div className="space-y-4">
            <div className="flex items-center justify-end gap-2 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className={btnPrimary}
              >
                <Printer className="h-4 w-4" aria-hidden="true" />
                <span>Cetak / Simpan PDF</span>
              </button>
            </div>
            <article className="rounded-xl border border-[#CBD5E1] bg-white p-7 text-xs leading-relaxed text-[#0F172A] print:border-0 print:p-0">
              <PrintLetterhead settings={settings} />
              <div className="text-center">
                <h1 className="text-sm font-extrabold uppercase tracking-wider underline">
                  {previewDoc.docType === 'invoice'
                    ? 'INVOICE / TAGIHAN PENGADAAN'
                    : 'KUITANSI PEMBAYARAN (SPJ DANA BOSP)'}
                </h1>
                <p className="mt-0.5 text-xs font-semibold">Nomor: {previewDoc.docNumber}</p>
              </div>

              <table className="mt-5 w-full border-collapse text-xs">
                <tbody>
                  <tr>
                    <td className="w-44 py-2 font-semibold align-top">
                      {previewDoc.docType === 'invoice' ? 'Ditagihkan Kepada' : 'Sudah Terima Dari'}
                    </td>
                    <td className="w-4 py-2 align-top">:</td>
                    <td className="py-2 font-medium">
                      Bendahara Dana BOSP / Kepala {previewDoc.schoolName}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 font-semibold align-top">Uang Sejumlah</td>
                    <td className="py-2 align-top">:</td>
                    <td className="py-2">
                      <span className="inline-block rounded border border-[#334155] bg-[#F8FAFC] px-3 py-1 font-bold italic">
                        ## {previewDoc.amountWords || toTerbilangRupiah(previewDoc.amountIdr)} ##
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 font-semibold align-top">Untuk Pembayaran</td>
                    <td className="py-2 align-top">:</td>
                    <td className="py-2 whitespace-pre-line">{previewDoc.packageDescription}</td>
                  </tr>
                  {previewDoc.notes && (
                    <tr>
                      <td className="py-2 font-semibold align-top">Keterangan / RKAS</td>
                      <td className="py-2 align-top">:</td>
                      <td className="py-2">{previewDoc.notes}</td>
                    </tr>
                  )}
                </tbody>
              </table>

              <div className="mt-4 flex items-center justify-between border-y border-[#334155] py-3">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wide">Jumlah Nominal:</span>{' '}
                  <span className="ml-2 inline-block rounded border-2 border-[#0F172A] bg-[#F8FAFC] px-4 py-1 text-sm font-extrabold tabular-nums">
                    {formatRupiah(previewDoc.amountIdr)},-
                  </span>
                </div>
                <div className="text-right text-[11px] text-[#334155]">
                  Tanggal: <span className="font-semibold text-[#0F172A]">{previewDoc.docDate}</span>
                </div>
              </div>

              <div className="mt-8 grid grid-cols-3 gap-6 text-center text-xs">
                <div>
                  <p>Mengetahui / Menyetujui,</p>
                  <p className="font-semibold">Kepala Sekolah</p>
                  <div className="h-16" />
                  <p className="font-bold underline">{previewDoc.principalName || '..........................'}</p>
                  <p className="text-[11px]">NIP. {previewDoc.principalNip || '-'}</p>
                </div>
                <div>
                  <p>Lunas Dibayar Tanggal {previewDoc.docDate}</p>
                  <p className="font-semibold">Bendahara BOS</p>
                  <div className="h-16" />
                  <p className="font-bold underline">{previewDoc.treasurerName || '..........................'}</p>
                  <p className="text-[11px]">NIP. {previewDoc.treasurerNip || '-'}</p>
                </div>
                <div>
                  <p>Yang Menerima,</p>
                  <p className="font-semibold">Penyedia / Pihak Kedua</p>
                  <div className="my-2 flex h-12 items-center justify-center">
                    <span className="rounded border border-dashed border-slate-400 px-3 py-1 text-[10px] text-slate-500">
                      Materai Rp10.000
                    </span>
                  </div>
                  <p className="font-bold underline">{previewDoc.vendorName || '..........................'}</p>
                  <p className="text-[11px]">Tanda Tangan &amp; Stempel</p>
                </div>
              </div>
            </article>
          </div>
        )}
      </Modal>
    </div>
  );
}
