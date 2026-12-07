import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  Eye,
  FileDown,
  FileText,
  Home,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { CaseDocumentPrintModal } from './CaseDocumentPrintModal';
import {
  Card,
  EmptyState,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import type { SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import {
  deleteBkCaseDocument,
  nextBkCaseDocumentNumber,
  saveBkCaseDocument,
} from '../db/queries';
import {
  CASE_DOC_TYPE_OPTIONS,
  buildCaseDocSummary,
  buildDuplicateNameClassSet,
  createDefaultCaseDocPayload,
  formatStudentOptionLabel,
  isStudentActive,
  parseCaseDocPayload,
} from '../lib/bkLogic';
import { saveBinaryFile } from '../lib/files';
import type {
  BkCaseDocType,
  BkCaseDocument,
  CaseConferenceDocPayload,
  HomeVisitDocPayload,
  InformedConsentDocPayload,
  ReferralDocPayload,
  SchoolSettings,
  Student,
} from '../types/models';

const todayIso = () => new Date().toISOString().slice(0, 10);

const REFERRAL_PRESETS = [
  'Psikolog Klinis',
  'Psikiater',
  'Puskesmas',
  'Dokter',
  'UPTD PPA / P2TP2A',
] as const;

export interface PrefillCaseDocRequest {
  docType: BkCaseDocType;
  studentId?: number;
}

export function CaseDocumentsPanel({
  db,
  settings,
  students,
  caseDocuments,
  prefillCaseDoc,
  onClearPrefill,
  activeCounselorId,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  caseDocuments: BkCaseDocument[];
  prefillCaseDoc?: PrefillCaseDocRequest | null;
  onClearPrefill?: () => void;
  activeCounselorId?: string | null;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [docType, setDocType] = useState<BkCaseDocType>('home_visit');
  const [studentId, setStudentId] = useState<number>(0);
  const [documentNumber, setDocumentNumber] = useState('');
  const [eventDate, setEventDate] = useState(todayIso());
  const [eventTime, setEventTime] = useState('09.00 WIB');
  const [location, setLocation] = useState('');
  const [syncToJournal, setSyncToJournal] = useState(true);
  const [saving, setSaving] = useState(false);

  const [hvPayload, setHvPayload] = useState<HomeVisitDocPayload>(
    () => createDefaultCaseDocPayload('home_visit', null, settings) as HomeVisitDocPayload,
  );
  const [ccPayload, setCcPayload] = useState<CaseConferenceDocPayload>(
    () => createDefaultCaseDocPayload('case_conference', null, settings) as CaseConferenceDocPayload,
  );
  const [icPayload, setIcPayload] = useState<InformedConsentDocPayload>(
    () => createDefaultCaseDocPayload('informed_consent', null, settings) as InformedConsentDocPayload,
  );
  const [rfPayload, setRfPayload] = useState<ReferralDocPayload>(
    () => createDefaultCaseDocPayload('referral', null, settings) as ReferralDocPayload,
  );

  const [filterType, setFilterType] = useState<'ALL' | BkCaseDocType>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [previewDoc, setPreviewDoc] = useState<BkCaseDocument | null>(null);

  const studentById = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const duplicateNameClassSet = useMemo(() => buildDuplicateNameClassSet(students), [students]);
  const selectableStudents = useMemo(
    () =>
      students.filter(
        (s) => isStudentActive(s) || (studentId > 0 && s.id === studentId),
      ),
    [students, studentId],
  );
  const selectedStudent = useMemo(
    () => (studentId > 0 ? (studentById.get(studentId) ?? null) : null),
    [studentId, studentById],
  );

  const fetchNextNumber = async (targetType: BkCaseDocType, targetDate: string) => {
    try {
      const nextNum = await nextBkCaseDocumentNumber(db, targetType, targetDate);
      setDocumentNumber(nextNum);
    } catch {
      // Abaikan jika nomor belum tersedia sementara.
    }
  };

  useEffect(() => {
    if (editingId !== null) return;
    void fetchNextNumber(docType, eventDate);
  }, [docType, eventDate, caseDocuments.length, editingId]);

  useEffect(() => {
    if (editingId !== null || !settings.counselor_name) return;
    setHvPayload((prev) => ({ ...prev, counselorName: settings.counselor_name }));
    setIcPayload((prev) => ({ ...prev, counselorName: settings.counselor_name }));
    setRfPayload((prev) => ({ ...prev, counselorName: settings.counselor_name }));
    setCcPayload((prev) => ({ ...prev, chairperson: settings.counselor_name }));
  }, [settings.counselor_name, editingId]);

  useEffect(() => {
    if (!prefillCaseDoc) return;
    setEditingId(null);
    setDocType(prefillCaseDoc.docType);
    const sid = prefillCaseDoc.studentId ?? 0;
    setStudentId(sid);
    const st = sid ? (studentById.get(sid) ?? null) : null;
    applyStudentToPayloads(prefillCaseDoc.docType, st);
    onClearPrefill?.();
  }, [prefillCaseDoc, studentById, onClearPrefill]);

  function applyStudentToPayloads(targetType: BkCaseDocType, st: Student | null) {
    const snap = {
      studentName: st?.full_name ?? '',
      studentNisn: st?.nisn ?? '',
      studentClass: st?.class_name ?? '',
      studentAddress: st?.address ?? '',
      parentName: st?.parent_name ?? '',
    };
    setHvPayload((prev) => ({
      ...prev,
      ...snap,
      familyMet: st?.parent_name || prev.familyMet,
    }));
    setCcPayload((prev) => ({
      ...prev,
      ...snap,
    }));
    setIcPayload((prev) => ({
      ...prev,
      ...snap,
      parentPhone: st?.parent_phone || prev.parentPhone,
    }));
    setRfPayload((prev) => ({
      ...prev,
      ...snap,
    }));
    if (targetType === 'home_visit') {
      setLocation(st?.address || '');
    } else if (targetType === 'case_conference' || targetType === 'informed_consent') {
      setLocation(`Ruang BK ${settings.school_name}`);
    } else {
      setLocation('');
    }
  }

  function handleSelectStudent(nextId: number) {
    setStudentId(nextId);
    const st = nextId > 0 ? (studentById.get(nextId) ?? null) : null;
    applyStudentToPayloads(docType, st);
  }

  function handleSwitchDocType(nextType: BkCaseDocType) {
    if (editingId !== null) {
      setEditingId(null);
    }
    setDocType(nextType);
    applyStudentToPayloads(nextType, selectedStudent);
    setSyncToJournal(nextType === 'home_visit' || nextType === 'case_conference');
  }

  function resetFormToNew() {
    setEditingId(null);
    setDocumentNumber('');
    setEventDate(todayIso());
    setEventTime('09.00 WIB');
    setHvPayload(createDefaultCaseDocPayload('home_visit', selectedStudent, settings) as HomeVisitDocPayload);
    setCcPayload(createDefaultCaseDocPayload('case_conference', selectedStudent, settings) as CaseConferenceDocPayload);
    setIcPayload(createDefaultCaseDocPayload('informed_consent', selectedStudent, settings) as InformedConsentDocPayload);
    setRfPayload(createDefaultCaseDocPayload('referral', selectedStudent, settings) as ReferralDocPayload);
    applyStudentToPayloads(docType, selectedStudent);
    setSyncToJournal(docType === 'home_visit' || docType === 'case_conference');
    void fetchNextNumber(docType, todayIso());
  }

  function getActivePayload() {
    if (docType === 'home_visit') return hvPayload;
    if (docType === 'case_conference') return ccPayload;
    if (docType === 'informed_consent') return icPayload;
    return rfPayload;
  }

  function buildCurrentDraftEntry(): BkCaseDocument {
    const payload = getActivePayload();
    return {
      id: editingId ?? 0,
      doc_type: docType,
      document_number: documentNumber.trim() || 'DRAFT',
      student_id: studentId > 0 ? studentId : null,
      event_date: eventDate,
      event_time: eventTime.trim(),
      location: location.trim(),
      payload_json: JSON.stringify(payload),
      summary: buildCaseDocSummary(docType, payload, selectedStudent),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  }

  function handleEditDocument(doc: BkCaseDocument) {
    setEditingId(doc.id);
    setDocType(doc.doc_type);
    setStudentId(doc.student_id ?? 0);
    setDocumentNumber(doc.document_number);
    setEventDate(doc.event_date || todayIso());
    setEventTime(doc.event_time || '');
    setLocation(doc.location || '');
    const st = doc.student_id ? (studentById.get(doc.student_id) ?? null) : null;
    if (doc.doc_type === 'home_visit') {
      setHvPayload(
        parseCaseDocPayload(
          doc.payload_json,
          createDefaultCaseDocPayload('home_visit', st, settings) as HomeVisitDocPayload,
        ),
      );
      setSyncToJournal(true);
    } else if (doc.doc_type === 'case_conference') {
      setCcPayload(
        parseCaseDocPayload(
          doc.payload_json,
          createDefaultCaseDocPayload('case_conference', st, settings) as CaseConferenceDocPayload,
        ),
      );
      setSyncToJournal(true);
    } else if (doc.doc_type === 'informed_consent') {
      setIcPayload(
        parseCaseDocPayload(
          doc.payload_json,
          createDefaultCaseDocPayload('informed_consent', st, settings) as InformedConsentDocPayload,
        ),
      );
      setSyncToJournal(false);
    } else {
      setRfPayload(
        parseCaseDocPayload(
          doc.payload_json,
          createDefaultCaseDocPayload('referral', st, settings) as ReferralDocPayload,
        ),
      );
      setSyncToJournal(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const payload = getActivePayload();
    if (!payload.studentName.trim() && studentId <= 0) {
      notify('error', 'Pilih siswa atau isi nama konseli terlebih dahulu.');
      return;
    }
    setSaving(true);
    try {
      const res = await saveBkCaseDocument(db, {
        id: editingId,
        doc_type: docType,
        document_number: documentNumber.trim() || undefined,
        student_id: studentId > 0 ? studentId : null,
        event_date: eventDate,
        event_time: eventTime.trim(),
        location: location.trim(),
        payload_json: JSON.stringify(payload),
        summary: buildCaseDocSummary(docType, payload, selectedStudent),
        counselor_id: editingId ? undefined : (activeCounselorId ?? null),
        sync_to_journal:
          (docType === 'home_visit' || docType === 'case_conference') && syncToJournal,
      });
      await onReload();
      setEditingId(res.document.id);
      setDocumentNumber(res.document.document_number);
      notify(
        'success',
        res.journalEntry
          ? `Dokumen ${res.document.document_number} tersimpan & dicatat otomatis ke Jurnal BK.`
          : `Dokumen ${res.document.document_number} berhasil disimpan.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan dokumen kasus POP BK.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleExport(format: 'pdf' | 'docx', entry: BkCaseDocument) {
    const safeNum = (entry.document_number || entry.doc_type).replace(/[^a-zA-Z0-9_-]+/g, '_');
    const { buildCaseDocumentDocxBytes, buildCaseDocumentPdfBytes } = await import('../lib/exporters');
    if (format === 'docx') {
      const bytes = await buildCaseDocumentDocxBytes(entry, settings);
      const saved = await saveBinaryFile(`Dokumen_POPBK_${safeNum}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', `Dokumen ${entry.document_number} (.docx) berhasil diekspor.`);
    } else {
      const bytes = buildCaseDocumentPdfBytes(entry, settings);
      const saved = await saveBinaryFile(`Dokumen_POPBK_${safeNum}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', `Dokumen ${entry.document_number} (.pdf) berhasil diekspor.`);
    }
  }

  const filteredDocuments = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return caseDocuments.filter((doc) => {
      if (filterType !== 'ALL' && doc.doc_type !== filterType) return false;
      if (!q) return true;
      const st = doc.student_id ? studentById.get(doc.student_id) : null;
      return (
        doc.document_number.toLowerCase().includes(q) ||
        doc.summary.toLowerCase().includes(q) ||
        (st?.full_name ?? '').toLowerCase().includes(q) ||
        (st?.class_name ?? '').toLowerCase().includes(q)
      );
    });
  }, [caseDocuments, filterType, searchTerm, studentById]);

  const countsByType = useMemo(() => {
    const counts: Record<BkCaseDocType, number> = {
      home_visit: 0,
      case_conference: 0,
      informed_consent: 0,
      referral: 0,
    };
    for (const d of caseDocuments) {
      if (d.doc_type in counts) counts[d.doc_type] += 1;
    }
    return counts;
  }, [caseDocuments]);

  const activePayload = getActivePayload();
  const typeIcons: Record<BkCaseDocType, typeof Home> = {
    home_visit: Home,
    case_conference: Users,
    informed_consent: ShieldCheck,
    referral: Share2,
  };

  return (
    <div className="space-y-5">
      {/* Selector 4 Dokumen Wajib POP BK */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {CASE_DOC_TYPE_OPTIONS.map((opt) => {
          const Icon = typeIcons[opt.type];
          const active = docType === opt.type;
          return (
            <button
              key={opt.type}
              type="button"
              onClick={() => handleSwitchDocType(opt.type)}
              className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                active
                  ? 'border-[#0F766E] bg-[#F0FDFA] shadow-xs'
                  : 'border-[#E2E8F0] bg-white hover:border-[#CBD5E1] hover:bg-slate-50'
              }`}
            >
              <div
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                  active ? 'bg-[#0F766E] text-white' : 'bg-slate-100 text-[#475569]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className={`text-xs font-semibold ${active ? 'text-[#0F766E]' : 'text-[#0F172A]'}`}>
                    {opt.shortLabel}
                  </p>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#475569] tabular-nums ring-1 ring-[#E2E8F0]">
                    {countsByType[opt.type]}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[#64748B]">
                  {opt.description}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Form Dokumen POP BK */}
        <form onSubmit={handleSave} className="space-y-4 xl:col-span-6">
          <Card className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {CASE_DOC_TYPE_OPTIONS.find((o) => o.type === docType)?.label}
                </h2>
                <p className="text-xs text-[#64748B]">
                  {editingId ? 'Mode Edit Dokumen Tersimpan' : 'Buat Dokumen Baru • Penomoran Otomatis Anti-Bentrok'}
                </p>
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={resetFormToNew}
                  className={`${btnSecondary} px-2.5 py-1 text-xs`}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Buat Baru</span>
                </button>
              )}
            </div>

            <div className="space-y-3.5">
              {/* Identitas Siswa Auto-Fill */}
              <div>
                <label htmlFor="cd-student" className={labelCls}>
                  Pilih Siswa / Konseli (Auto-Isi Identitas)
                </label>
                <select
                  id="cd-student"
                  className={inputCls}
                  value={studentId}
                  onChange={(e) => handleSelectStudent(Number(e.target.value))}
                >
                  <option value={0}>-- Pilih siswa (atau isi manual di bawah) --</option>
                  {selectableStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatStudentOptionLabel(s, duplicateNameClassSet)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="cd-st-name" className={labelCls}>Nama Siswa *</label>
                  <input
                    id="cd-st-name"
                    required
                    className={`${inputCls} py-1.5 text-xs`}
                    value={activePayload.studentName}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (docType === 'home_visit') setHvPayload({ ...hvPayload, studentName: v });
                      else if (docType === 'case_conference') setCcPayload({ ...ccPayload, studentName: v });
                      else if (docType === 'informed_consent') setIcPayload({ ...icPayload, studentName: v });
                      else setRfPayload({ ...rfPayload, studentName: v });
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="cd-st-nisn" className={labelCls}>NISN</label>
                    <input
                      id="cd-st-nisn"
                      className={`${inputCls} py-1.5 text-xs tabular-nums`}
                      value={activePayload.studentNisn}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (docType === 'home_visit') setHvPayload({ ...hvPayload, studentNisn: v });
                        else if (docType === 'case_conference') setCcPayload({ ...ccPayload, studentNisn: v });
                        else if (docType === 'informed_consent') setIcPayload({ ...icPayload, studentNisn: v });
                        else setRfPayload({ ...rfPayload, studentNisn: v });
                      }}
                    />
                  </div>
                  <div>
                    <label htmlFor="cd-st-cls" className={labelCls}>Kelas/Rombel</label>
                    <input
                      id="cd-st-cls"
                      className={`${inputCls} py-1.5 text-xs`}
                      value={activePayload.studentClass}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (docType === 'home_visit') setHvPayload({ ...hvPayload, studentClass: v });
                        else if (docType === 'case_conference') setCcPayload({ ...ccPayload, studentClass: v });
                        else if (docType === 'informed_consent') setIcPayload({ ...icPayload, studentClass: v });
                        else setRfPayload({ ...rfPayload, studentClass: v });
                      }}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="cd-st-parent" className={labelCls}>Nama Orang Tua / Wali</label>
                  <input
                    id="cd-st-parent"
                    className={`${inputCls} py-1.5 text-xs`}
                    value={activePayload.parentName}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (docType === 'home_visit') setHvPayload({ ...hvPayload, parentName: v });
                      else if (docType === 'case_conference') setCcPayload({ ...ccPayload, parentName: v });
                      else if (docType === 'informed_consent') setIcPayload({ ...icPayload, parentName: v });
                      else setRfPayload({ ...rfPayload, parentName: v });
                    }}
                  />
                </div>
                <div>
                  <label htmlFor="cd-st-addr" className={labelCls}>Alamat Siswa</label>
                  <input
                    id="cd-st-addr"
                    className={`${inputCls} py-1.5 text-xs`}
                    value={activePayload.studentAddress}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (docType === 'home_visit') setHvPayload({ ...hvPayload, studentAddress: v });
                      else if (docType === 'case_conference') setCcPayload({ ...ccPayload, studentAddress: v });
                      else if (docType === 'informed_consent') setIcPayload({ ...icPayload, studentAddress: v });
                      else setRfPayload({ ...rfPayload, studentAddress: v });
                    }}
                  />
                </div>
              </div>

              {/* Nomor Surat, Tanggal, Waktu, Lokasi */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                <div className="sm:col-span-6">
                  <label htmlFor="cd-num" className={labelCls}>Nomor Surat Otomatis (Dapat Diedit)</label>
                  <div className="flex gap-1.5">
                    <input
                      id="cd-num"
                      required
                      className={`${inputCls} tabular-nums`}
                      value={documentNumber}
                      onChange={(e) => setDocumentNumber(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => void fetchNextNumber(docType, eventDate)}
                      title="Generate nomor otomatis terbaru"
                      aria-label="Generate nomor otomatis terbaru"
                      className={`${btnSecondary} shrink-0 px-2.5`}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor="cd-date" className={labelCls}>Tanggal</label>
                  <input
                    id="cd-date"
                    type="date"
                    required
                    className={inputCls}
                    value={eventDate}
                    onChange={(e) => setEventDate(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor="cd-time" className={labelCls}>Waktu</label>
                  <input
                    id="cd-time"
                    className={inputCls}
                    placeholder="09.00 WIB"
                    value={eventTime}
                    onChange={(e) => setEventTime(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="cd-loc" className={labelCls}>Lokasi Pelaksanaan</label>
                <input
                  id="cd-loc"
                  className={inputCls}
                  placeholder="Alamat rumah siswa / Ruang BK / Instansi tujuan"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
              </div>

              {/* === FORM 1: BERITA ACARA HOME VISIT === */}
              {docType === 'home_visit' && (
                <div className="space-y-3 border-t border-[#E2E8F0] pt-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label htmlFor="hv-counselor" className={labelCls}>Petugas BK Pelaksana *</label>
                      <input
                        id="hv-counselor"
                        required
                        className={inputCls}
                        value={hvPayload.counselorName}
                        onChange={(e) => setHvPayload({ ...hvPayload, counselorName: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="hv-co" className={labelCls}>Pendamping (Wali Kelas / Lainnya)</label>
                      <input
                        id="hv-co"
                        className={inputCls}
                        placeholder="Opsional"
                        value={hvPayload.coCounselorName}
                        onChange={(e) => setHvPayload({ ...hvPayload, coCounselorName: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="hv-fam" className={labelCls}>Pihak Keluarga yang Ditemui *</label>
                      <input
                        id="hv-fam"
                        required
                        className={inputCls}
                        value={hvPayload.familyMet}
                        onChange={(e) => setHvPayload({ ...hvPayload, familyMet: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="hv-rel" className={labelCls}>Hubungan dengan Siswa</label>
                      <input
                        id="hv-rel"
                        className={inputCls}
                        placeholder="Ayah / Ibu / Wali"
                        value={hvPayload.familyRelation}
                        onChange={(e) => setHvPayload({ ...hvPayload, familyRelation: e.target.value })}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="hv-purpose" className={labelCls}>Tujuan Kunjungan Rumah *</label>
                    <textarea
                      id="hv-purpose"
                      required
                      rows={2}
                      className={inputCls}
                      placeholder="Contoh: Klarifikasi absensi berulang dan koordinasi dukungan belajar di rumah"
                      value={hvPayload.purpose}
                      onChange={(e) => setHvPayload({ ...hvPayload, purpose: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="hv-find" className={labelCls}>Hasil Temuan / Observasi Lingkungan Keluarga *</label>
                    <textarea
                      id="hv-find"
                      required
                      rows={3}
                      className={inputCls}
                      value={hvPayload.familyEnvironmentFindings}
                      onChange={(e) =>
                        setHvPayload({ ...hvPayload, familyEnvironmentFindings: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <label htmlFor="hv-agr" className={labelCls}>Kesepakatan & Rencana Tindak Lanjut Bersama Orang Tua *</label>
                    <textarea
                      id="hv-agr"
                      required
                      rows={2}
                      className={inputCls}
                      value={hvPayload.agreementPlan}
                      onChange={(e) => setHvPayload({ ...hvPayload, agreementPlan: e.target.value })}
                    />
                  </div>
                </div>
              )}

              {/* === FORM 2: BERITA ACARA KONFERENSI KASUS === */}
              {docType === 'case_conference' && (
                <div className="space-y-3 border-t border-[#E2E8F0] pt-3">
                  <div
                    role="note"
                    className="flex items-start gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">Peringatan Etika Asas Kerahasiaan BK</p>
                      <p className="mt-0.5 leading-relaxed">
                        Tuliskan deskripsi umum permasalahan secara profesional dan proporsional tanpa
                        membuka rahasia pribadi konseli yang tidak relevan kepada forum konferensi.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cc-chair" className={labelCls}>Pimpinan Konferensi *</label>
                      <input
                        id="cc-chair"
                        required
                        className={inputCls}
                        value={ccPayload.chairperson}
                        onChange={(e) => setCcPayload({ ...ccPayload, chairperson: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="cc-note" className={labelCls}>Notulis *</label>
                      <input
                        id="cc-note"
                        required
                        className={inputCls}
                        value={ccPayload.notetaker}
                        onChange={(e) => setCcPayload({ ...ccPayload, notetaker: e.target.value })}
                      />
                    </div>
                  </div>

                  <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#334155]">
                        Daftar Peserta Konferensi ({ccPayload.participants.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCcPayload({
                            ...ccPayload,
                            participants: [...ccPayload.participants, { name: '', role: '' }],
                          })
                        }
                        className={`${btnSecondary} px-2.5 py-1 text-xs`}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Tambah Peserta</span>
                      </button>
                    </div>
                    {ccPayload.participants.map((pt, idx) => (
                      <div key={idx} className="grid grid-cols-11 gap-2">
                        <input
                          aria-label={`Nama peserta ${idx + 1}`}
                          placeholder="Nama lengkap"
                          className={`${inputCls} col-span-5 py-1.5 text-xs`}
                          value={pt.name}
                          onChange={(e) =>
                            setCcPayload({
                              ...ccPayload,
                              participants: ccPayload.participants.map((item, i) =>
                                i === idx ? { ...item, name: e.target.value } : item,
                              ),
                            })
                          }
                        />
                        <input
                          aria-label={`Jabatan atau peran peserta ${idx + 1}`}
                          placeholder="Wali Kelas / Wakasek / Guru Mapel / Ortu"
                          className={`${inputCls} col-span-5 py-1.5 text-xs`}
                          value={pt.role}
                          onChange={(e) =>
                            setCcPayload({
                              ...ccPayload,
                              participants: ccPayload.participants.map((item, i) =>
                                i === idx ? { ...item, role: e.target.value } : item,
                              ),
                            })
                          }
                        />
                        <button
                          type="button"
                          disabled={ccPayload.participants.length <= 1}
                          onClick={() =>
                            setCcPayload({
                              ...ccPayload,
                              participants: ccPayload.participants.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label={`Hapus peserta ${idx + 1}`}
                          className={`${btnDanger} col-span-1 px-0 py-1.5`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div>
                    <label htmlFor="cc-prob" className={labelCls}>Deskripsi Umum Permasalahan (Terjaga Kerahasiaannya) *</label>
                    <textarea
                      id="cc-prob"
                      required
                      rows={2}
                      className={inputCls}
                      value={ccPayload.problemDescription}
                      onChange={(e) => setCcPayload({ ...ccPayload, problemDescription: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="cc-inp" className={labelCls}>Masukan & Pandangan Peserta *</label>
                    <textarea
                      id="cc-inp"
                      required
                      rows={2}
                      className={inputCls}
                      value={ccPayload.participantInputs}
                      onChange={(e) => setCcPayload({ ...ccPayload, participantInputs: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="cc-dec" className={labelCls}>Keputusan & Rekomendasi Bersama *</label>
                    <textarea
                      id="cc-dec"
                      required
                      rows={2}
                      className={inputCls}
                      value={ccPayload.jointDecision}
                      onChange={(e) => setCcPayload({ ...ccPayload, jointDecision: e.target.value })}
                    />
                  </div>
                </div>
              )}

              {/* === FORM 3: INFORMED CONSENT === */}
              {docType === 'informed_consent' && (
                <div className="space-y-3 border-t border-[#E2E8F0] pt-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label htmlFor="ic-rel" className={labelCls}>Hubungan Wali</label>
                      <input
                        id="ic-rel"
                        className={inputCls}
                        value={icPayload.parentRelation}
                        onChange={(e) => setIcPayload({ ...icPayload, parentRelation: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="ic-phone" className={labelCls}>No. Kontak Wali</label>
                      <input
                        id="ic-phone"
                        className={inputCls}
                        value={icPayload.parentPhone}
                        onChange={(e) => setIcPayload({ ...icPayload, parentPhone: e.target.value })}
                      />
                    </div>
                    <div>
                      <label htmlFor="ic-coun" className={labelCls}>Guru BK / Konselor *</label>
                      <input
                        id="ic-coun"
                        required
                        className={inputCls}
                        value={icPayload.counselorName}
                        onChange={(e) => setIcPayload({ ...icPayload, counselorName: e.target.value })}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="ic-scope" className={labelCls}>Ruang Lingkup Layanan *</label>
                    <input
                      id="ic-scope"
                      required
                      className={inputCls}
                      value={icPayload.serviceScope}
                      onChange={(e) => setIcPayload({ ...icPayload, serviceScope: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="ic-rights" className={labelCls}>Pernyataan Pemahaman Hak Konseli *</label>
                    <textarea
                      id="ic-rights"
                      required
                      rows={2}
                      className={inputCls}
                      value={icPayload.rightsStatement}
                      onChange={(e) => setIcPayload({ ...icPayload, rightsStatement: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="ic-conf" className={labelCls}>Klausul Asas Kerahasiaan & Batas Pengecualian *</label>
                    <textarea
                      id="ic-conf"
                      required
                      rows={3}
                      className={inputCls}
                      value={icPayload.confidentialityClause}
                      onChange={(e) => setIcPayload({ ...icPayload, confidentialityClause: e.target.value })}
                    />
                  </div>
                  <div>
                    <span className={labelCls}>Status Persetujuan Konseli & Orang Tua/Wali</span>
                    <div className="grid grid-cols-2 gap-2.5">
                      {(['Setuju', 'Tidak Setuju'] as const).map((st) => {
                        const selected = icPayload.consentStatus === st;
                        return (
                          <label
                            key={st}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                              selected
                                ? st === 'Setuju'
                                  ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E]'
                                  : 'border-[#DC2626] bg-[#FEF2F2] text-[#B91C1C]'
                                : 'border-[#E2E8F0] bg-white text-[#475569]'
                            }`}
                          >
                            <input
                              type="radio"
                              name="ic-consent-status"
                              checked={selected}
                              onChange={() => setIcPayload({ ...icPayload, consentStatus: st })}
                            />
                            <span>{st}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label htmlFor="ic-notes" className={labelCls}>Catatan Tambahan (Opsional)</label>
                    <input
                      id="ic-notes"
                      className={inputCls}
                      value={icPayload.notes}
                      onChange={(e) => setIcPayload({ ...icPayload, notes: e.target.value })}
                    />
                  </div>
                </div>
              )}

              {/* === FORM 4: SURAT ALIH TANGAN KASUS (REFERRAL) === */}
              {docType === 'referral' && (
                <div className="space-y-3 border-t border-[#E2E8F0] pt-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label htmlFor="rf-agency" className={labelCls}>Pihak / Instansi Ahli Tujuan Rujukan *</label>
                      <input
                        id="rf-agency"
                        list="rf-agency-presets"
                        required
                        className={inputCls}
                        value={rfPayload.targetAgency}
                        onChange={(e) => setRfPayload({ ...rfPayload, targetAgency: e.target.value })}
                      />
                      <datalist id="rf-agency-presets">
                        {REFERRAL_PRESETS.map((p) => (
                          <option key={p} value={p} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label htmlFor="rf-rec" className={labelCls}>Nama / Alamat Instansi Penerima</label>
                      <input
                        id="rf-rec"
                        className={inputCls}
                        placeholder="Contoh: Poli Psikologi RSUD / Puskesmas"
                        value={rfPayload.targetRecipientName}
                        onChange={(e) => setRfPayload({ ...rfPayload, targetRecipientName: e.target.value })}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="rf-need" className={labelCls}>Deskripsi Kebutuhan Rujukan *</label>
                    <textarea
                      id="rf-need"
                      required
                      rows={2}
                      className={inputCls}
                      value={rfPayload.referralNeedDescription}
                      onChange={(e) => setRfPayload({ ...rfPayload, referralNeedDescription: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="rf-prior" className={labelCls}>Layanan BK yang Telah Dilaksanakan Sebelumnya *</label>
                    <textarea
                      id="rf-prior"
                      required
                      rows={2}
                      className={inputCls}
                      value={rfPayload.priorBkServices}
                      onChange={(e) => setRfPayload({ ...rfPayload, priorBkServices: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="rf-att" className={labelCls}>Berkas / Catatan yang Dilampirkan</label>
                    <input
                      id="rf-att"
                      className={inputCls}
                      value={rfPayload.attachedDocuments}
                      onChange={(e) => setRfPayload({ ...rfPayload, attachedDocuments: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#0F172A]">
                      <input
                        type="checkbox"
                        checked={rfPayload.parentConsentConfirmed}
                        onChange={(e) =>
                          setRfPayload({ ...rfPayload, parentConsentConfirmed: e.target.checked })
                        }
                      />
                      <span>Orang Tua / Wali menyetujui proses alih tangan kasus (referral)</span>
                    </label>
                    <input
                      aria-label="Catatan persetujuan orang tua"
                      className={`${inputCls} py-1.5 text-xs`}
                      placeholder="Keterangan persetujuan orang tua/wali"
                      value={rfPayload.parentConsentNote}
                      onChange={(e) => setRfPayload({ ...rfPayload, parentConsentNote: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="rf-coun" className={labelCls}>Guru BK / Konselor Pengirim *</label>
                    <input
                      id="rf-coun"
                      required
                      className={inputCls}
                      value={rfPayload.counselorName}
                      onChange={(e) => setRfPayload({ ...rfPayload, counselorName: e.target.value })}
                    />
                  </div>
                </div>
              )}

              {/* Opsi Sinkronisasi Otomatis ke Jurnal BK */}
              {(docType === 'home_visit' || docType === 'case_conference') && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-3 text-xs text-[#0F766E]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={syncToJournal}
                    onChange={(e) => setSyncToJournal(e.target.checked)}
                  />
                  <span>
                    <strong>Catat otomatis ke Laporan Jurnal BK</strong>
                    <span className="mt-0.5 block text-[11px] text-[#0F766E]/80">
                      Menyinkronkan kegiatan ini ke Jurnal BK tanpa duplikasi saat dokumen disimpan atau diperbarui.
                    </span>
                  </span>
                </label>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                <button type="submit" disabled={saving} className={`${btnPrimary} flex-1`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {saving ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan Dokumen POP BK'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(buildCurrentDraftEntry())}
                  className={btnSecondary}
                >
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  <span>Pratinjau Cetak</span>
                </button>
              </div>
            </div>
          </Card>
        </form>

        {/* Arsip Dokumen Kasus POP BK */}
        <div className="space-y-4 xl:col-span-6">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#0F172A]">
                Arsip Dokumen Kasus POP BK ({filteredDocuments.length})
              </h2>
              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-[#64748B]" aria-hidden="true" />
                <input
                  aria-label="Cari arsip dokumen POP BK"
                  placeholder="Cari nomor / siswa..."
                  className={`${inputCls} py-1.5 pl-8 text-xs`}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5">
              {(
                [
                  ['ALL', 'Semua'],
                  ['home_visit', 'Home Visit'],
                  ['case_conference', 'Konferensi Kasus'],
                  ['informed_consent', 'Informed Consent'],
                  ['referral', 'Referral'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilterType(key)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                    filterType === key
                      ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E]'
                      : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {filteredDocuments.length === 0 ? (
              <div className="mt-5">
                <EmptyState
                  icon={<ClipboardList className="h-6 w-6" />}
                  title="Belum Ada Dokumen Kasus POP BK"
                  description="Isi formulir di samping untuk menerbitkan Berita Acara Home Visit, Konferensi Kasus, Informed Consent, atau Referral."
                />
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-[#E2E8F0]">
                {filteredDocuments.map((doc) => {
                  const st = doc.student_id ? studentById.get(doc.student_id) : null;
                  const opt = CASE_DOC_TYPE_OPTIONS.find((o) => o.type === doc.doc_type);
                  const isConsent = doc.doc_type === 'informed_consent';
                  const consentStatus = isConsent
                    ? parseCaseDocPayload(
                        doc.payload_json,
                        createDefaultCaseDocPayload('informed_consent', st ?? null, settings) as InformedConsentDocPayload,
                      ).consentStatus
                    : null;

                  return (
                    <li key={doc.id} className="space-y-2 py-3.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-[#0F766E] tabular-nums">
                              {doc.document_number}
                            </span>
                            <StatusBadge tone={doc.doc_type === 'case_conference' ? 'warning' : 'neutral'}>
                              {opt?.shortLabel ?? doc.doc_type}
                            </StatusBadge>
                            {consentStatus && (
                              <StatusBadge
                                tone={consentStatus === 'Setuju' ? 'success' : 'danger'}
                                icon={<CheckCircle2 className="h-3 w-3" />}
                              >
                                {consentStatus}
                              </StatusBadge>
                            )}
                          </div>
                          <p className="mt-1 text-xs font-medium text-[#0F172A]">
                            {doc.summary || opt?.label}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                            {doc.event_date}
                            {doc.event_time ? ` • ${doc.event_time}` : ''}
                            {doc.location ? ` • ${doc.location}` : ''}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            className={`${btnSecondary} px-2.5 py-1 text-[11px]`}
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Pratinjau</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleExport('pdf', doc)}
                            className={`${btnSecondary} px-2 py-1 text-[11px]`}
                          >
                            <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>.PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleExport('docx', doc)}
                            className={`${btnSecondary} px-2 py-1 text-[11px]`}
                          >
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>.DOCX</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditDocument(doc)}
                            aria-label={`Edit dokumen ${doc.document_number}`}
                            className={`${btnSecondary} p-1.5`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`Hapus dokumen ${doc.document_number}?`)) return;
                              await deleteBkCaseDocument(db, doc.id);
                              if (editingId === doc.id) resetFormToNew();
                              await onReload();
                              notify('info', `Dokumen ${doc.document_number} dihapus.`);
                            }}
                            aria-label={`Hapus dokumen ${doc.document_number}`}
                            className={`${btnDanger} p-1.5`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <CaseDocumentPrintModal
        open={Boolean(previewDoc)}
        docEntry={previewDoc}
        settings={settings}
        onClose={() => setPreviewDoc(null)}
        onExportPdf={(entry) => void handleExport('pdf', entry)}
        onExportDocx={(entry) => void handleExport('docx', entry)}
      />
    </div>
  );
}
