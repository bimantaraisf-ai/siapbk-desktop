import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  GraduationCap,
  Upload,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { Modal, StatusBadge, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import { isStudentActive, suggestNextGradeAndClass } from '../lib/bkLogic';
import type { ClassPromotionPlanInput, DapodikUpsertPreview } from '../db/queries';
import type { DapodikParsePreviewResult } from '../lib/excel';
import type { Student } from '../types/models';

interface RombelDraftState {
  sourceClass: string;
  students: Student[];
  action: 'promote' | 'graduate' | 'keep';
  targetClass: string;
  targetGradeLevel: string;
  graduationYear: string;
  excludedIds: number[];
  expanded: boolean;
}

function suggestNextAcademicYear(current: string): string {
  const m = current.trim().match(/^(\d{4})\s*\/\s*(\d{4})$/);
  if (!m) return current.trim();
  const y1 = Number(m[1]) + 1;
  const y2 = Number(m[2]) + 1;
  return `${y1}/${y2}`;
}

function defaultGradYear(academicYear: string): string {
  const m = academicYear.trim().match(/^\d{4}\s*\/\s*(\d{4})$/);
  if (m) return m[1];
  return String(new Date().getFullYear());
}

export function PromotionWizardModal({
  open,
  onClose,
  students,
  academicYear,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  students: Student[];
  academicYear: string;
  onConfirm: (payload: { newAcademicYear?: string; plans: ClassPromotionPlanInput[] }) => Promise<void>;
}) {
  const [nextAcademicYear, setNextAcademicYear] = useState('');
  const [drafts, setDrafts] = useState<RombelDraftState[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const activeStudents = useMemo(
    () => students.filter((s) => isStudentActive(s)),
    [students],
  );

  useEffect(() => {
    if (!open) return;
    setNextAcademicYear(suggestNextAcademicYear(academicYear));
    const gradYr = defaultGradYear(academicYear);
    const byClass = new Map<string, Student[]>();
    for (const st of activeStudents) {
      const cls = st.class_name.trim() || 'Tanpa Rombel';
      const arr = byClass.get(cls) ?? [];
      arr.push(st);
      byClass.set(cls, arr);
    }
    const sortedClasses = Array.from(byClass.entries()).sort((a, b) =>
      a[0].localeCompare(b[0], 'id', { numeric: true }),
    );
    setDrafts(
      sortedClasses.map(([cls, list]) => {
        const suggestion = suggestNextGradeAndClass(cls, list[0]?.grade_level);
        return {
          sourceClass: cls,
          students: list.slice().sort((a, b) => a.full_name.localeCompare(b.full_name, 'id')),
          action: suggestion.isTerminalGrade ? 'graduate' : 'promote',
          targetClass: suggestion.nextClass,
          targetGradeLevel: suggestion.nextGrade,
          graduationYear: gradYr,
          excludedIds: [],
          expanded: false,
        };
      }),
    );
  }, [open, activeStudents, academicYear]);

  const summary = useMemo(() => {
    let promote = 0;
    let graduate = 0;
    let retain = 0;
    for (const d of drafts) {
      if (d.action === 'keep') {
        retain += d.students.length;
      } else {
        const exc = d.excludedIds.length;
        const affected = Math.max(0, d.students.length - exc);
        retain += exc;
        if (d.action === 'promote') promote += affected;
        else if (d.action === 'graduate') graduate += affected;
      }
    }
    return { promote, graduate, retain };
  }, [drafts]);

  function updateDraft(idx: number, patch: Partial<RombelDraftState>) {
    setDrafts((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  function toggleExcluded(idx: number, studentId: number) {
    setDrafts((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const exists = item.excludedIds.includes(studentId);
        return {
          ...item,
          excludedIds: exists
            ? item.excludedIds.filter((id) => id !== studentId)
            : [...item.excludedIds, studentId],
        };
      }),
    );
  }

  async function handleSubmit() {
    setSubmitting(true);
    try {
      const plans: ClassPromotionPlanInput[] = drafts.map((d) => ({
        sourceClass: d.sourceClass,
        action: d.action,
        targetClass: d.action === 'promote' ? d.targetClass.trim() : undefined,
        targetGradeLevel: d.action === 'promote' ? d.targetGradeLevel.trim() : undefined,
        graduationYear: d.action === 'graduate' ? d.graduationYear.trim() : undefined,
        excludedStudentIds: d.excludedIds,
      }));
      await onConfirm({
        newAcademicYear: nextAcademicYear.trim() || undefined,
        plans,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title="Wizard Kenaikan Kelas & Kelulusan Massal"
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
          <p className="font-semibold text-[#0F172A]">Transaksi Atomik & Riwayat Konseling Utuh</p>
          <p className="mt-0.5 text-[#475569]">
            Kenaikan rombel & pelulusan Alumni memperbarui baris siswa secara langsung dalam satu transaksi sehingga seluruh rekam AKPD, konseling, kasus, dan jurnal BK tetap terhubung tanpa duplikasi.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label htmlFor="wizard-academic-year" className={labelCls}>
              Perbarui Tahun Pelajaran Aktif
            </label>
            <input
              id="wizard-academic-year"
              className={`${inputCls} tabular-nums`}
              value={nextAcademicYear}
              onChange={(e) => setNextAcademicYear(e.target.value)}
              placeholder="2026/2027"
            />
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2">
            <p className="text-[11px] text-emerald-800">Naik Kelas</p>
            <p className="text-lg font-bold text-emerald-900 tabular-nums">{summary.promote} siswa</p>
          </div>
          <div className="rounded-xl border border-teal-200 bg-teal-50/60 px-3 py-2">
            <p className="text-[11px] text-[#0F766E]">Lulus (Alumni) / Bertahan</p>
            <p className="text-lg font-bold text-[#0F172A] tabular-nums">
              {summary.graduate} <span className="text-xs font-medium text-[#64748B]">/ {summary.retain}</span>
            </p>
          </div>
        </div>

        {drafts.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] p-6 text-center text-sm text-[#64748B]">
            Belum ada siswa aktif yang terdaftar untuk diproses.
          </div>
        ) : (
          <div className="max-h-[400px] space-y-2.5 overflow-y-auto pr-1">
            {drafts.map((d, idx) => (
              <div
                key={d.sourceClass}
                className="rounded-xl border border-[#E2E8F0] bg-white p-3.5"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-[140px]">
                    <p className="text-sm font-bold text-[#0F172A]">Rombel {d.sourceClass}</p>
                    <p className="text-xs text-[#64748B] tabular-nums">
                      {d.students.length} siswa aktif
                      {d.excludedIds.length > 0 && d.action !== 'keep' && (
                        <span className="ml-1 font-semibold text-amber-700">
                          • {d.excludedIds.length} tinggal kelas
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="min-w-[200px] flex-1">
                    <select
                      aria-label={`Aksi untuk rombel ${d.sourceClass}`}
                      className={inputCls}
                      value={d.action}
                      onChange={(e) =>
                        updateDraft(idx, {
                          action: e.target.value as RombelDraftState['action'],
                        })
                      }
                    >
                      <option value="promote">Naik ke Rombel Tujuan</option>
                      <option value="graduate">Luluskan sebagai Alumni</option>
                      <option value="keep">Pertahankan / Tidak Berubah</option>
                    </select>
                  </div>

                  {d.action === 'promote' && (
                    <div className="flex min-w-[210px] items-center gap-2">
                      <ArrowRight className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      <input
                        aria-label={`Rombel tujuan ${d.sourceClass}`}
                        className={inputCls}
                        value={d.targetClass}
                        onChange={(e) => {
                          const val = e.target.value;
                          const gMatch = val.trim().match(/^(XII|XI|X|IX|VIII|VII|12|11|10|[1-9])/i);
                          updateDraft(idx, {
                            targetClass: val,
                            targetGradeLevel: gMatch ? gMatch[1].toUpperCase() : d.targetGradeLevel,
                          });
                        }}
                        placeholder="Misal: XI-A"
                      />
                    </div>
                  )}

                  {d.action === 'graduate' && (
                    <div className="flex min-w-[170px] items-center gap-2">
                      <GraduationCap className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      <input
                        aria-label={`Tahun lulus ${d.sourceClass}`}
                        className={`${inputCls} tabular-nums`}
                        value={d.graduationYear}
                        onChange={(e) => updateDraft(idx, { graduationYear: e.target.value })}
                        placeholder="Tahun Lulus (2026)"
                      />
                    </div>
                  )}

                  {d.action !== 'keep' && (
                    <button
                      type="button"
                      onClick={() => updateDraft(idx, { expanded: !d.expanded })}
                      className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                    >
                      <span>
                        Pengecualian ({d.excludedIds.length})
                      </span>
                      {d.expanded ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>

                {d.expanded && d.action !== 'keep' && (
                  <div className="mt-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <p className="mb-2 text-xs font-semibold text-[#334155]">
                      Centang siswa yang dikecualikan (Tinggal Kelas / Tetap di {d.sourceClass}):
                    </p>
                    <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 md:grid-cols-3">
                      {d.students.map((st) => {
                        const checked = d.excludedIds.includes(st.id);
                        return (
                          <label
                            key={st.id}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              checked
                                ? 'border-amber-300 bg-amber-50 text-amber-900'
                                : 'border-[#E2E8F0] bg-white text-[#334155]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleExcluded(idx, st.id)}
                              className="h-3.5 w-3.5 accent-[#0F766E]"
                            />
                            <span className="truncate font-medium">{st.full_name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
          <button type="button" disabled={submitting} onClick={onClose} className={btnSecondary}>
            Batal
          </button>
          <button
            type="button"
            disabled={submitting || drafts.length === 0}
            onClick={() => void handleSubmit()}
            className={btnPrimary}
          >
            <GraduationCap className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Memproses Transaksi...' : 'Terapkan Kenaikan & Kelulusan'}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function DapodikImportPreviewModal({
  open,
  onClose,
  fileName,
  parseResult,
  upsertPreview,
  onConfirmImport,
}: {
  open: boolean;
  onClose: () => void;
  fileName: string;
  parseResult: DapodikParsePreviewResult | null;
  upsertPreview: DapodikUpsertPreview | null;
  onConfirmImport: () => Promise<void>;
}) {
  const [importing, setImporting] = useState(false);

  if (!parseResult || !upsertPreview) return null;

  async function handleConfirm() {
    setImporting(true);
    try {
      await onConfirmImport();
    } finally {
      setImporting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !importing && onClose()}
      title={`Pratinjau Smart Impor Dapodik — ${fileName}`}
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5 text-xs text-[#475569]">
          <span>
            Header tabel otomatis terdeteksi pada <strong className="text-[#0F172A]">baris ke-{parseResult.headerRowNumber || 1}</strong> (memindai hingga 15 baris awal kop Dapodik).
          </span>
          <StatusBadge tone="teal">Upsert Berbasis NISN</StatusBadge>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-800">
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Siswa Baru</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-emerald-900 tabular-nums">
              {upsertPreview.newRows.length}
            </p>
          </div>
          <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#0F766E]">
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Diperbarui (NISN Cocok)</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-[#0F172A] tabular-nums">
              {upsertPreview.updateMatches.length}
            </p>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Baris Dilewati</span>
            </div>
            <p className="mt-1 text-2xl font-bold text-amber-900 tabular-nums">
              {parseResult.skippedRows.length}
            </p>
          </div>
        </div>

        {upsertPreview.updateMatches.length > 0 && (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-3">
            <p className="mb-2 text-xs font-semibold text-[#0F172A]">
              Daftar Siswa yang Akan Diperbarui Identitas & Rombelnya ({upsertPreview.updateMatches.length}):
            </p>
            <div className="max-h-36 space-y-1 overflow-y-auto text-xs text-[#334155]">
              {upsertPreview.updateMatches.slice(0, 50).map((m, i) => (
                <div
                  key={`${m.existing.id}-${i}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#F8FAFC] px-2.5 py-1.5"
                >
                  <span>
                    <strong className="text-[#0F172A]">{m.incoming.full_name}</strong>{' '}
                    <span className="text-[#64748B] tabular-nums">(NISN {m.incoming.nisn})</span>
                  </span>
                  <span className="text-[#0F766E]">
                    {m.existing.class_name} → {m.incoming.class_name}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {parseResult.skippedRows.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3">
            <p className="mb-2 text-xs font-semibold text-amber-900">
              Baris Dilewati Karena Data Wajib Kosong ({parseResult.skippedRows.length}):
            </p>
            <div className="max-h-36 space-y-1 overflow-y-auto text-xs text-amber-900">
              {parseResult.skippedRows.slice(0, 50).map((r) => (
                <div key={r.rowNumber} className="flex items-center justify-between gap-2 rounded bg-white/80 px-2.5 py-1">
                  <span>
                    Baris {r.rowNumber}: {r.name || '(tanpa nama)'}
                    {r.nisn ? ` • NISN ${r.nisn}` : ''}
                  </span>
                  <span className="font-medium text-amber-700">{r.reason}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
          <button type="button" disabled={importing} onClick={onClose} className={btnSecondary}>
            Batal
          </button>
          <button
            type="button"
            disabled={importing || parseResult.rows.length === 0}
            onClick={() => void handleConfirm()}
            className={btnPrimary}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>
              {importing
                ? 'Menyimpan...'
                : `Impor ${parseResult.rows.length} Siswa Valid`}
            </span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
