import { FileDown, Printer, ShieldAlert } from 'lucide-react';
import { Modal, StatusBadge, btnPrimary, btnSecondary } from './ui';
import {
  CASE_DOC_TYPE_OPTIONS,
  createDefaultCaseDocPayload,
  formatDateId,
  parseCaseDocPayload,
} from '../lib/bkLogic';
import type {
  BkCaseDocument,
  CaseConferenceDocPayload,
  HomeVisitDocPayload,
  InformedConsentDocPayload,
  ReferralDocPayload,
  SchoolSettings,
} from '../types/models';

export function CaseDocumentPrintModal({
  open,
  docEntry,
  settings,
  onClose,
  onExportPdf,
  onExportDocx,
}: {
  open: boolean;
  docEntry: BkCaseDocument | null;
  settings: SchoolSettings;
  onClose: () => void;
  onExportPdf: (entry: BkCaseDocument) => void;
  onExportDocx: (entry: BkCaseDocument) => void;
}) {
  if (!docEntry) return null;

  const dateLabel = formatDateId(docEntry.event_date || new Date().toISOString().slice(0, 10));
  const timeLoc = [docEntry.event_time, docEntry.location].filter(Boolean).join(' • ') || '-';
  const opt = CASE_DOC_TYPE_OPTIONS.find((o) => o.type === docEntry.doc_type);

  const hv =
    docEntry.doc_type === 'home_visit'
      ? parseCaseDocPayload(
          docEntry.payload_json,
          createDefaultCaseDocPayload('home_visit', null, settings) as HomeVisitDocPayload,
        )
      : null;
  const cc =
    docEntry.doc_type === 'case_conference'
      ? parseCaseDocPayload(
          docEntry.payload_json,
          createDefaultCaseDocPayload('case_conference', null, settings) as CaseConferenceDocPayload,
        )
      : null;
  const ic =
    docEntry.doc_type === 'informed_consent'
      ? parseCaseDocPayload(
          docEntry.payload_json,
          createDefaultCaseDocPayload('informed_consent', null, settings) as InformedConsentDocPayload,
        )
      : null;
  const rf =
    docEntry.doc_type === 'referral'
      ? parseCaseDocPayload(
          docEntry.payload_json,
          createDefaultCaseDocPayload('referral', null, settings) as ReferralDocPayload,
        )
      : null;

  const title =
    docEntry.doc_type === 'home_visit'
      ? 'BERITA ACARA KUNJUNGAN RUMAH (HOME VISIT)'
      : docEntry.doc_type === 'case_conference'
        ? 'BERITA ACARA KONFERENSI KASUS (RAHASIA)'
        : docEntry.doc_type === 'informed_consent'
          ? 'SURAT PERSETUJUAN KONSELING (INFORMED CONSENT)'
          : 'SURAT ALIH TANGAN KASUS (REFERRAL)';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Pratinjau Cetak — ${opt?.shortLabel ?? 'Dokumen POP BK'}`}
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <StatusBadge tone="teal">Siap Cetak A4 (1–2 Halaman)</StatusBadge>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => onExportDocx(docEntry)} className={btnSecondary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>Simpan .DOCX</span>
            </button>
            <button type="button" onClick={() => onExportPdf(docEntry)} className={btnSecondary}>
              <FileDown className="h-4 w-4" aria-hidden="true" />
              <span>Simpan .PDF</span>
            </button>
            <button type="button" onClick={() => window.print()} className={btnPrimary}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Cetak Langsung</span>
            </button>
          </div>
        </div>

        <article className="print-sheet rounded-xl border border-[#CBD5E1] bg-white p-7 text-xs leading-relaxed text-[#0F172A] shadow-xs print:border-0 print:p-0 print:shadow-none">
          {/* Kop Surat Sekolah */}
          <div className="flex items-center gap-4 border-b-2 border-[#0F172A] pb-3">
            {settings.logo_base64 ? (
              <img
                src={settings.logo_base64}
                alt="Logo sekolah"
                className="h-14 w-14 shrink-0 object-contain"
              />
            ) : (
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded border border-dashed border-slate-300 text-[10px] text-slate-400">
                Logo
              </div>
            )}
            <div className="flex-1 text-center">
              {settings.department_name && (
                <p className="text-[11px] font-bold uppercase">{settings.department_name}</p>
              )}
              <p className="text-sm font-bold uppercase">{settings.school_name}</p>
              <p className="text-[10px] text-[#475569]">
                {[settings.npsn ? `NPSN: ${settings.npsn}` : '', settings.address, settings.phone_email]
                  .filter(Boolean)
                  .join(' • ') || 'Unit Bimbingan dan Konseling'}
              </p>
            </div>
          </div>

          {/* Judul & Nomor Resmi */}
          <div className="mt-4 text-center">
            <p className="text-sm font-bold underline">{title}</p>
            <p className="mt-0.5 text-[11px] text-[#475569] tabular-nums">
              Nomor: <strong>{docEntry.document_number || '-'}</strong> • Tanggal: {dateLabel}
            </p>
          </div>

          {/* Klausul Kerahasiaan Khusus Konferensi Kasus */}
          {cc && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[11px] text-[#991B1B]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                <strong>DOKUMEN RAHASIA — ASAS KERAHASIAAN BK:</strong> Seluruh informasi dalam Berita
                Acara Konferensi Kasus ini bersifat rahasia jabatan sesuai Kode Etik Profesi Bimbingan
                dan Konseling dan hanya digunakan untuk kepentingan pendampingan peserta didik.
              </p>
            </div>
          )}

          {/* Isi Spesifik per Jenis Dokumen */}
          {hv && (
            <>
              <p className="mt-4">
                Pada tanggal <strong>{dateLabel}</strong>
                {docEntry.event_time ? ` pukul ${docEntry.event_time}` : ''}, bertempat di{' '}
                <strong>{docEntry.location || hv.studentAddress || '-'}</strong>, telah dilaksanakan
                Kunjungan Rumah (Home Visit) oleh Unit Bimbingan dan Konseling {settings.school_name}:
              </p>
              <table className="mt-3 w-full border-collapse border border-[#334155]">
                <tbody>
                  <tr>
                    <td className="w-48 border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Nama Siswa / Kelas</td>
                    <td className="border border-[#334155] p-2">{hv.studentName || '-'} ({hv.studentClass || '-'})</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">NISN / Alamat</td>
                    <td className="border border-[#334155] p-2">{hv.studentNisn || '-'} / {hv.studentAddress || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Petugas BK Pelaksana</td>
                    <td className="border border-[#334155] p-2">
                      {hv.counselorName || settings.counselor_name || '-'}
                      {hv.coCounselorName ? ` (Pendamping: ${hv.coCounselorName})` : ''}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Keluarga yang Ditemui</td>
                    <td className="border border-[#334155] p-2">
                      {hv.familyMet || hv.parentName || '-'} ({hv.familyRelation || 'Orang Tua/Wali'})
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Tujuan Kunjungan</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{hv.purpose || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Temuan / Observasi Keluarga</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{hv.familyEnvironmentFindings || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Kesepakatan & Tindak Lanjut</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{hv.agreementPlan || '-'}</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-8 grid grid-cols-3 gap-6">
                <div>
                  <p>Mengetahui,</p>
                  <p className="font-semibold">Kepala Sekolah</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{settings.principal_name || '.........................'}</p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.principal_nip || '-'}</p>
                </div>
                <div>
                  <p>Orang Tua / Wali Siswa,</p>
                  <p className="font-semibold">{hv.familyRelation || 'Orang Tua / Wali'}</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{hv.familyMet || hv.parentName || '.........................'}</p>
                </div>
                <div>
                  <p>{dateLabel}</p>
                  <p className="font-semibold">Guru BK Pelaksana</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{hv.counselorName || settings.counselor_name || '.........................'}</p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.counselor_nip || '-'}</p>
                </div>
              </div>
            </>
          )}

          {cc && (
            <>
              <p className="mt-4">
                Pada tanggal <strong>{dateLabel}</strong> ({timeLoc}), telah dilaksanakan forum terbatas
                Konferensi Kasus di {settings.school_name} dengan rincian berikut:
              </p>
              <table className="mt-3 w-full border-collapse border border-[#334155]">
                <tbody>
                  <tr>
                    <td className="w-48 border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Identitas Konseli / Siswa</td>
                    <td className="border border-[#334155] p-2">
                      {cc.studentName || '-'} (Kelas {cc.studentClass || '-'}) • NISN {cc.studentNisn || '-'}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Pimpinan & Notulis</td>
                    <td className="border border-[#334155] p-2">
                      Pimpinan: {cc.chairperson || '-'} • Notulis: {cc.notetaker || '-'}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Deskripsi Umum Permasalahan</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{cc.problemDescription || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Masukan / Pandangan Peserta</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{cc.participantInputs || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Keputusan & Rekomendasi Bersama</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{cc.jointDecision || '-'}</td>
                  </tr>
                </tbody>
              </table>

              <p className="mt-4 font-semibold">Daftar Peserta & Tanda Tangan Konferensi Kasus:</p>
              <table className="mt-1.5 w-full border-collapse border border-[#334155]">
                <thead className="bg-[#F8FAFC]">
                  <tr>
                    <th className="w-10 border border-[#334155] p-1.5 text-center">No</th>
                    <th className="border border-[#334155] p-1.5 text-left">Nama Peserta</th>
                    <th className="border border-[#334155] p-1.5 text-left">Jabatan / Peran</th>
                    <th className="w-40 border border-[#334155] p-1.5 text-left">Tanda Tangan</th>
                  </tr>
                </thead>
                <tbody>
                  {(cc.participants ?? []).map((pt, idx) => (
                    <tr key={`${pt.name}-${idx}`}>
                      <td className="border border-[#334155] p-2 text-center tabular-nums">{idx + 1}</td>
                      <td className="border border-[#334155] p-2">{pt.name || '-'}</td>
                      <td className="border border-[#334155] p-2">{pt.role || '-'}</td>
                      <td className="border border-[#334155] p-2 text-[#64748B]">{idx + 1}. ........................</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="mt-7 grid grid-cols-3 gap-6">
                <div>
                  <p>Mengetahui,</p>
                  <p className="font-semibold">Kepala Sekolah</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{settings.principal_name || '.........................'}</p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.principal_nip || '-'}</p>
                </div>
                <div>
                  <p>Notulis,</p>
                  <p className="font-semibold">Sekretaris Forum</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{cc.notetaker || '.........................'}</p>
                </div>
                <div>
                  <p>{dateLabel}</p>
                  <p className="font-semibold">Pimpinan Konferensi</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{cc.chairperson || settings.counselor_name || '.........................'}</p>
                </div>
              </div>
            </>
          )}

          {ic && (
            <>
              <p className="mt-4">
                Berdasarkan asas kesukarelaan, kerahasiaan, dan Kode Etik Profesi Bimbingan dan
                Konseling di {settings.school_name}, kami yang bertanda tangan di bawah ini menyatakan:
              </p>
              <table className="mt-3 w-full border-collapse border border-[#334155]">
                <tbody>
                  <tr>
                    <td className="w-48 border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Nama Konseli / Siswa</td>
                    <td className="border border-[#334155] p-2">{ic.studentName || '-'} (Kelas {ic.studentClass || '-'})</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">NISN / Alamat</td>
                    <td className="border border-[#334155] p-2">{ic.studentNisn || '-'} / {ic.studentAddress || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Orang Tua / Wali</td>
                    <td className="border border-[#334155] p-2">
                      {ic.parentName || '-'} ({ic.parentRelation || 'Orang Tua/Wali'})
                      {ic.parentPhone ? ` • ${ic.parentPhone}` : ''}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Konselor Pendamping</td>
                    <td className="border border-[#334155] p-2">{ic.counselorName || settings.counselor_name || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Ruang Lingkup Layanan</td>
                    <td className="border border-[#334155] p-2">{ic.serviceScope || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Status Persetujuan</td>
                    <td className="border border-[#334155] p-2 font-bold">
                      {ic.consentStatus === 'Tidak Setuju' ? 'TIDAK SETUJU' : 'SETUJU MENGIKUTI LAYANAN KONSELING'}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-3 space-y-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <p><strong>1. Pernyataan Pemahaman Hak Konseli:</strong> {ic.rightsStatement || '-'}</p>
                <p><strong>2. Asas Kerahasiaan & Batas Pengecualian:</strong> {ic.confidentialityClause || '-'}</p>
                {ic.notes && <p><strong>3. Catatan Tambahan:</strong> {ic.notes}</p>}
              </div>
              <p className="mt-3">
                Demikian surat persetujuan konseling ini dibuat dengan sadar dan tanpa paksaan dari pihak mana pun.
              </p>
              <div className="mt-8 grid grid-cols-3 gap-6">
                <div>
                  <p>Menyetujui,</p>
                  <p className="font-semibold">Konseli / Siswa</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{ic.studentName || '.........................'}</p>
                </div>
                <div>
                  <p>Mengetahui & Menyetujui,</p>
                  <p className="font-semibold">{ic.parentRelation || 'Orang Tua / Wali'}</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{ic.parentName || '.........................'}</p>
                </div>
                <div>
                  <p>{dateLabel}</p>
                  <p className="font-semibold">Guru BK / Konselor</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{ic.counselorName || settings.counselor_name || '.........................'}</p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.counselor_nip || '-'}</p>
                </div>
              </div>
            </>
          )}

          {rf && (
            <>
              <div className="mt-4">
                <p>Kepada Yth.</p>
                <p className="font-bold">
                  {rf.targetAgency || 'Instansi / Ahli Tujuan Rujukan'}
                  {rf.targetRecipientName ? ` — ${rf.targetRecipientName}` : ''}
                </p>
                <p>di Tempat</p>
              </div>
              <p className="mt-3">
                Dengan hormat, Unit Bimbingan dan Konseling {settings.school_name} mengajukan alih tangan
                kasus (referral) untuk penanganan ahli lebih lanjut bagi peserta didik berikut:
              </p>
              <table className="mt-3 w-full border-collapse border border-[#334155]">
                <tbody>
                  <tr>
                    <td className="w-48 border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Nama Siswa / Kelas</td>
                    <td className="border border-[#334155] p-2">{rf.studentName || '-'} ({rf.studentClass || '-'})</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">NISN / Alamat</td>
                    <td className="border border-[#334155] p-2">{rf.studentNisn || '-'} / {rf.studentAddress || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Orang Tua / Wali</td>
                    <td className="border border-[#334155] p-2">{rf.parentName || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Deskripsi Kebutuhan Rujukan</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{rf.referralNeedDescription || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Layanan BK Sebelumnya</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{rf.priorBkServices || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Berkas / Catatan Dilampirkan</td>
                    <td className="border border-[#334155] p-2 whitespace-pre-line">{rf.attachedDocuments || '-'}</td>
                  </tr>
                  <tr>
                    <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold">Persetujuan Orang Tua / Wali</td>
                    <td className="border border-[#334155] p-2">
                      {rf.parentConsentConfirmed ? 'Disetujui' : 'Menunggu Konfirmasi'}{' '}
                      {rf.parentConsentNote ? `— ${rf.parentConsentNote}` : ''}
                    </td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-3">
                Demikian surat alih tangan kasus ini disampaikan. Atas kerja sama profesional Bapak/Ibu
                demi kepentingan terbaik peserta didik, kami ucapkan terima kasih.
              </p>
              <div className="mt-8 grid grid-cols-3 gap-6">
                <div>
                  <p>Mengetahui,</p>
                  <p className="font-semibold">Kepala Sekolah</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{settings.principal_name || '.........................'}</p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.principal_nip || '-'}</p>
                </div>
                <div>
                  <p>Menyetujui,</p>
                  <p className="font-semibold">Orang Tua / Wali Siswa</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{rf.parentName || '.........................'}</p>
                </div>
                <div>
                  <p>{dateLabel}</p>
                  <p className="font-semibold">Guru BK / Konselor</p>
                  <div className="h-12" />
                  <p className="font-bold underline">{rf.counselorName || settings.counselor_name || '.........................'}</p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.counselor_nip || '-'}</p>
                </div>
              </div>
            </>
          )}
        </article>
      </div>
    </Modal>
  );
}
