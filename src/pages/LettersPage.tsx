import { useEffect, useMemo, useState } from 'react';
import {
  FileDown,
  FileSignature,
  Mail,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  CaseDocumentsPanel,
  type PrefillCaseDocRequest,
} from '../components/CaseDocumentsPanel';
import {
  Card,
  EmptyState,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import { createGeneratedLetter, deleteGeneratedLetter } from '../db/queries';
import {
  LETTER_TYPE_OPTIONS,
  buildDuplicateNameClassSet,
  formatOfficialLetterNumber,
  formatStudentOptionLabel,
  generateLetterDefaults,
  isStudentActive,
} from '../lib/bkLogic';
import { saveBinaryFile } from '../lib/files';
import type {
  BkCaseDocument,
  GeneratedLetter,
  LetterContentPayload,
  OfficialLetterType,
  SchoolSettings,
  Student,
} from '../types/models';

const todayIso = () => new Date().toISOString().slice(0, 10);

type LettersTab = 'pop_bk' | 'general_letters';

export function LettersPage({
  db,
  settings,
  students,
  generatedLetters,
  caseDocuments,
  prefillCaseDoc,
  onClearPrefillCaseDoc,
  activeCounselorId,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  generatedLetters: GeneratedLetter[];
  caseDocuments: BkCaseDocument[];
  prefillCaseDoc?: PrefillCaseDocRequest | null;
  onClearPrefillCaseDoc?: () => void;
  activeCounselorId?: string | null;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<LettersTab>('pop_bk');
  const [letterType, setLetterType] = useState<OfficialLetterType>('PANGGILAN_ORTU');
  const [studentId, setStudentId] = useState<number>(0);
  const [issueDate, setIssueDate] = useState(todayIso());
  const [letterNumber, setLetterNumber] = useState('');
  const [content, setContent] = useState<LetterContentPayload>(() =>
    generateLetterDefaults({
      type: 'PANGGILAN_ORTU',
      student: null,
      settings,
      issueDate: todayIso(),
    }),
  );
  const [saving, setSaving] = useState(false);

  const activeStudents = useMemo(() => students.filter((s) => isStudentActive(s)), [students]);
  const duplicateNameClassSet = useMemo(() => buildDuplicateNameClassSet(students), [students]);
  const studentById = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const selectedStudent = useMemo(
    () => (studentId ? studentById.get(studentId) ?? null : null),
    [studentId, studentById],
  );

  const nextCounter = (settings.letter_counter ?? 0) + 1;

  useEffect(() => {
    if (prefillCaseDoc) setTab('pop_bk');
  }, [prefillCaseDoc]);

  useEffect(() => {
    setLetterNumber(formatOfficialLetterNumber(nextCounter, letterType, issueDate));
  }, [nextCounter, letterType, issueDate]);

  useEffect(() => {
    setContent(
      generateLetterDefaults({
        type: letterType,
        student: selectedStudent,
        settings,
        issueDate,
      }),
    );
  }, [letterType, selectedStudent, issueDate, settings.school_name, settings.counselor_name]);

  async function handleSaveLetter(e: React.FormEvent) {
    e.preventDefault();
    if (!letterNumber.trim() || !content.title.trim()) {
      notify('error', 'Nomor surat dan judul surat wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      await createGeneratedLetter(db, {
        letter_number: letterNumber.trim(),
        letter_type: letterType,
        student_id: studentId || null,
        issue_date: issueDate,
        content_json: JSON.stringify(content),
        nextCounter,
      });
      await onReload();
      notify('success', `Surat resmi nomor ${letterNumber} diterbitkan & tersimpan ke arsip surat.`);
    } finally {
      setSaving(false);
    }
  }

  async function exportLetter(
    format: 'docx' | 'pdf',
    payload: { letterNumber: string; issueDate: string; content: LetterContentPayload },
  ) {
    const safeNum = payload.letterNumber.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const { buildLetterDocxBytes, buildLetterPdfBytes } = await import('../lib/exporters');
    if (format === 'docx') {
      const bytes = await buildLetterDocxBytes(payload, settings);
      const saved = await saveBinaryFile(`Surat_BK_${safeNum}.docx`, bytes, {
        name: 'Microsoft Word Document',
        extensions: ['docx'],
      });
      if (saved) notify('success', 'Surat resmi (.docx) berhasil diekspor.');
    } else {
      const bytes = buildLetterPdfBytes(payload, settings);
      const saved = await saveBinaryFile(`Surat_BK_${safeNum}.pdf`, bytes, {
        name: 'Dokumen PDF',
        extensions: ['pdf'],
      });
      if (saved) notify('success', 'Surat resmi (.pdf) berhasil diekspor.');
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Tata Persuratan & Dokumen Legalitas BK"
        subtitle="Paket 4 Dokumen Wajib Kasus POP BK (Home Visit, Konferensi Kasus, Informed Consent, Referral) & Surat Dinas Resmi."
        actions={
          <StatusBadge tone="teal" icon={<FileSignature className="h-3 w-3" />}>
            Arsip POP BK: <strong className="tabular-nums">{caseDocuments.length}</strong> • Surat Umum:{' '}
            <strong className="tabular-nums">{generatedLetters.length}</strong>
          </StatusBadge>
        }
      />

      <nav aria-label="Submenu Persuratan BK" className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setTab('pop_bk')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === 'pop_bk'
              ? 'bg-[#0F766E] text-white shadow-xs'
              : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          <span>4 Dokumen Kasus & Legalitas POP BK ({caseDocuments.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('general_letters')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === 'general_letters'
              ? 'bg-[#0F766E] text-white shadow-xs'
              : 'border border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
          }`}
        >
          <Mail className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Surat Dinas Umum ({generatedLetters.length})</span>
        </button>
      </nav>

      {tab === 'pop_bk' && (
        <CaseDocumentsPanel
          db={db}
          settings={settings}
          students={students}
          caseDocuments={caseDocuments}
          prefillCaseDoc={prefillCaseDoc}
          onClearPrefill={onClearPrefillCaseDoc}
          activeCounselorId={activeCounselorId}
          onReload={onReload}
          notify={notify}
        />
      )}

      {tab === 'general_letters' && (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Form Generator */}
        <form onSubmit={handleSaveLetter} className="space-y-4 xl:col-span-5">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#0F172A]">Konfigurasi Surat</h2>
              <button
                type="button"
                onClick={() =>
                  setContent(
                    generateLetterDefaults({
                      type: letterType,
                      student: selectedStudent,
                      settings,
                      issueDate,
                    }),
                  )
                }
                className={`${btnSecondary} px-2.5 py-1 text-xs`}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset Draf</span>
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="lt-type" className={labelCls}>Jenis Surat Resmi (6 Format)</label>
                <select
                  id="lt-type"
                  className={inputCls}
                  value={letterType}
                  onChange={(e) => setLetterType(e.target.value as OfficialLetterType)}
                >
                  {LETTER_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.type} value={opt.type}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[#64748B]">
                  {LETTER_TYPE_OPTIONS.find((o) => o.type === letterType)?.description}
                </p>
              </div>

              <div>
                <label htmlFor="lt-student" className={labelCls}>Siswa Terkait (Auto-Isi Identitas)</label>
                <select
                  id="lt-student"
                  className={inputCls}
                  value={studentId}
                  onChange={(e) => setStudentId(Number(e.target.value))}
                >
                  <option value={0}>-- Pilih siswa (atau isi manual) --</option>
                  {activeStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatStudentOptionLabel(s, duplicateNameClassSet)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="lt-num" className={labelCls}>Nomor Surat Otomatis</label>
                  <input
                    id="lt-num"
                    required
                    className={`${inputCls} tabular-nums`}
                    value={letterNumber}
                    onChange={(e) => setLetterNumber(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="lt-date" className={labelCls}>Tanggal Terbit</label>
                  <input
                    id="lt-date"
                    type="date"
                    required
                    className={inputCls}
                    value={issueDate}
                    onChange={(e) => setIssueDate(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="lt-subj" className={labelCls}>Perihal</label>
                <input
                  id="lt-subj"
                  className={inputCls}
                  value={content.subject}
                  onChange={(e) => setContent({ ...content, subject: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="lt-rec" className={labelCls}>Tujuan / Kepada Yth.</label>
                <textarea
                  id="lt-rec"
                  rows={2}
                  className={inputCls}
                  value={content.recipientLine}
                  onChange={(e) => setContent({ ...content, recipientLine: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="lt-open" className={labelCls}>Paragraf Pembuka</label>
                <textarea
                  id="lt-open"
                  rows={2}
                  className={inputCls}
                  value={content.opening}
                  onChange={(e) => setContent({ ...content, opening: e.target.value })}
                />
              </div>

              <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <p className="text-xs font-semibold text-[#334155]">Rincian Data Surat</p>
                {content.details.map((d, idx) => (
                  <div key={`${d.label}-${idx}`} className="grid grid-cols-5 gap-2">
                    <input
                      aria-label={`Label rincian ${idx + 1}`}
                      className={`${inputCls} col-span-2 py-1.5 text-xs`}
                      value={d.label}
                      onChange={(e) =>
                        setContent({
                          ...content,
                          details: content.details.map((item, i) =>
                            i === idx ? { ...item, label: e.target.value } : item,
                          ),
                        })
                      }
                    />
                    <input
                      aria-label={`Isi rincian ${idx + 1}`}
                      className={`${inputCls} col-span-3 py-1.5 text-xs`}
                      value={d.value}
                      onChange={(e) =>
                        setContent({
                          ...content,
                          details: content.details.map((item, i) =>
                            i === idx ? { ...item, value: e.target.value } : item,
                          ),
                        })
                      }
                    />
                  </div>
                ))}
              </div>

              <div>
                <label htmlFor="lt-body" className={labelCls}>Isi / Klausul Tambahan</label>
                <textarea
                  id="lt-body"
                  rows={3}
                  className={inputCls}
                  value={content.bodyParagraphs.join('\n\n')}
                  onChange={(e) =>
                    setContent({
                      ...content,
                      bodyParagraphs: e.target.value.split(/\n{2,}/).filter(Boolean),
                    })
                  }
                />
              </div>

              <div>
                <label htmlFor="lt-close" className={labelCls}>Penutup</label>
                <textarea
                  id="lt-close"
                  rows={2}
                  className={inputCls}
                  value={content.closing}
                  onChange={(e) => setContent({ ...content, closing: e.target.value })}
                />
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <button type="submit" disabled={saving} className={`${btnPrimary} flex-1`}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{saving ? 'Menyimpan...' : 'Simpan & Terbitkan Nomor'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => exportLetter('docx', { letterNumber, issueDate, content })}
                  className={btnSecondary}
                >
                  <FileDown className="h-4 w-4" aria-hidden="true" />
                  <span>.DOCX</span>
                </button>
                <button
                  type="button"
                  onClick={() => exportLetter('pdf', { letterNumber, issueDate, content })}
                  className={btnSecondary}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>.PDF</span>
                </button>
              </div>
            </div>
          </Card>
        </form>

        {/* Pratinjau Surat Resmi + Arsip */}
        <div className="space-y-6 xl:col-span-7">
          <Card className="p-6">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#475569]">Pratinjau Kertas Surat Dinas (A4)</h2>
              <StatusBadge tone="neutral">Kop Sekolah Otomatis</StatusBadge>
            </div>
            <div className="rounded-xl border border-[#CBD5E1] bg-white p-6 text-xs leading-relaxed text-[#0F172A] shadow-inner">
              {/* Kop Surat */}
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

              <div className="mt-4 text-center">
                <p className="text-sm font-bold underline">{content.title}</p>
                <p className="mt-0.5 text-[11px] text-[#475569] tabular-nums">
                  Nomor: {letterNumber} • Perihal: {content.subject}
                </p>
              </div>

              <p className="mt-4 whitespace-pre-line">{content.recipientLine}</p>
              <p className="mt-3">{content.opening}</p>

              {content.details.length > 0 && (
                <table className="mt-3 w-full border-collapse">
                  <tbody>
                    {content.details.map((d, idx) => (
                      <tr key={`${d.label}-${idx}`}>
                        <td className="w-44 py-0.5 font-semibold align-top">{d.label}</td>
                        <td className="py-0.5 align-top">: {d.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div className="mt-3 space-y-2">
                {content.bodyParagraphs.map((p, idx) => (
                  <p key={idx}>{p}</p>
                ))}
                <p>{content.closing}</p>
              </div>

              <div className="mt-8 grid grid-cols-2 gap-6">
                <div>
                  <p>Mengetahui,</p>
                  <p className="font-semibold">Kepala Sekolah</p>
                  <p className="mt-10 font-bold underline">
                    {settings.principal_name || '.........................'}
                  </p>
                  <p className="text-[11px] tabular-nums">NIP. {settings.principal_nip || '-'}</p>
                </div>
                <div>
                  <p>{content.includeRecipientSignature ? 'Menyetujui,' : 'Ditetapkan di Sekolah,'}</p>
                  <p className="font-semibold">
                    {content.includeRecipientSignature
                      ? (content.recipientSignatureLabel ?? 'Konseli / Orang Tua Wali')
                      : 'Guru BK / Konselor'}
                  </p>
                  <p className="mt-10 font-bold underline">
                    {content.includeRecipientSignature
                      ? '.........................'
                      : (settings.counselor_name || '.........................')}
                  </p>
                  {!content.includeRecipientSignature && (
                    <p className="text-[11px] tabular-nums">NIP. {settings.counselor_nip || '-'}</p>
                  )}
                </div>
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <h2 className="text-base font-semibold text-[#0F172A]">
              Arsip Surat Resmi Terbit ({generatedLetters.length})
            </h2>
            {generatedLetters.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={<Mail className="h-6 w-6" />}
                  title="Belum Ada Surat Diterbitkan"
                  description="Klik 'Simpan & Terbitkan Nomor' untuk mencatat nomor surat berurutan ke arsip resmi BK."
                />
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-[#E2E8F0]">
                {generatedLetters.map((item) => {
                  const st = item.student_id ? studentById.get(item.student_id) : null;
                  let parsedContent: LetterContentPayload | null = null;
                  try {
                    parsedContent = JSON.parse(item.content_json) as LetterContentPayload;
                  } catch {
                    parsedContent = null;
                  }
                  const typeLabel =
                    LETTER_TYPE_OPTIONS.find((o) => o.type === item.letter_type)?.label ??
                    item.letter_type;
                  return (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#0F766E] tabular-nums">
                            {item.letter_number}
                          </span>
                          <StatusBadge tone="neutral">{typeLabel}</StatusBadge>
                        </div>
                        <p className="mt-0.5 text-[#334155]">
                          {item.issue_date} {st ? `• Siswa: ${formatStudentOptionLabel(st, duplicateNameClassSet)}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {parsedContent && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                exportLetter('docx', {
                                  letterNumber: item.letter_number,
                                  issueDate: item.issue_date,
                                  content: parsedContent!,
                                })
                              }
                              className={`${btnSecondary} px-2.5 py-1 text-[11px]`}
                            >
                              .DOCX
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                exportLetter('pdf', {
                                  letterNumber: item.letter_number,
                                  issueDate: item.issue_date,
                                  content: parsedContent!,
                                })
                              }
                              className={`${btnSecondary} px-2.5 py-1 text-[11px]`}
                            >
                              .PDF
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.confirm(`Hapus arsip surat ${item.letter_number}?`)) return;
                            await deleteGeneratedLetter(db, item.id);
                            await onReload();
                          }}
                          aria-label={`Hapus surat ${item.letter_number}`}
                          className={`${btnDanger} p-1.5`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
      )}
    </div>
  );
}
