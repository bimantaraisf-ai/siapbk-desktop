import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  GraduationCap,
  History,
  RotateCcw,
  ShieldAlert,
  Upload,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { Modal, StatusBadge, btnDanger, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import { isStudentActive, suggestNextGradeAndClass } from '../lib/bkLogic';
import type { ClassPromotionPlanInput, DapodikUpsertPreview } from '../db/queries';
import type { DapodikParsePreviewResult } from '../lib/excel';
import type {
  AlumniRestorePreviewItem,
  RestoreAlumniItemInput,
  Student,
  StudentPromotionBatch,
} from '../types/models';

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
  batches,
  onConfirm,
  onRollbackBatch,
}: {
  open: boolean;
  onClose: () => void;
  students: Student[];
  academicYear: string;
  batches: StudentPromotionBatch[];
  onConfirm: (payload: { newAcademicYear?: string; plans: ClassPromotionPlanInput[] }) => Promise<void>;
  onRollbackBatch: (batchId: string) => Promise<void>;
}) {
  const [modalTab, setModalTab] = useState<'wizard' | 'history'>('wizard');
  const [stage, setStage] = useState<1 | 2>(1);
  const [nextAcademicYear, setNextAcademicYear] = useState('');
  const [drafts, setDrafts] = useState<RombelDraftState[]>([]);
  const [confirmWord, setConfirmWord] = useState('');
  const [confirmAck, setConfirmAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  const activeStudents = useMemo(
    () => students.filter((s) => isStudentActive(s)),
    [students],
  );

  const activeBatches = useMemo(
    () => batches.filter((b) => !b.rolledBackAt),
    [batches],
  );

  useEffect(() => {
    if (!open) return;
    setModalTab('wizard');
    setStage(1);
    setConfirmWord('');
    setConfirmAck(false);
    setConfirmRollbackId(null);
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
    const mappingLines: Array<{
      key: string;
      action: RombelDraftState['action'];
      label: string;
      affectedCount: number;
      retainedCount: number;
    }> = [];
    for (const d of drafts) {
      if (d.action === 'keep') {
        retain += d.students.length;
      } else {
        const exc = d.excludedIds.length;
        const affected = Math.max(0, d.students.length - exc);
        retain += exc;
        if (d.action === 'promote') {
          promote += affected;
          if (affected > 0) {
            mappingLines.push({
              key: d.sourceClass,
              action: 'promote',
              label: `${d.sourceClass} → ${d.targetClass.trim() || '(belum diisi)'} (${affected} siswa)`,
              affectedCount: affected,
              retainedCount: exc,
            });
          }
        } else if (d.action === 'graduate') {
          graduate += affected;
          if (affected > 0) {
            mappingLines.push({
              key: d.sourceClass,
              action: 'graduate',
              label: `${d.sourceClass} → Alumni ${d.graduationYear.trim() || ''} (${affected} siswa)`,
              affectedCount: affected,
              retainedCount: exc,
            });
          }
        }
      }
    }
    return { promote, graduate, retain, mappingLines };
  }, [drafts]);

  const duplicatePromotionWarning = useMemo(() => {
    const curYr = academicYear.trim();
    const nextYr = nextAcademicYear.trim();
    return activeBatches.find(
      (b) =>
        b.actionType === 'promote' &&
        ((curYr && b.academicYearBefore === curYr) ||
          (curYr && b.academicYearAfter === curYr) ||
          (nextYr && b.academicYearAfter === nextYr)),
    );
  }, [activeBatches, academicYear, nextAcademicYear]);

  const requiredKeyword = summary.promote === 0 && summary.graduate > 0 ? 'LULUSKAN' : 'NAIKKAN';
  const canConfirmStage2 =
    confirmAck &&
    confirmWord.trim().toUpperCase() === requiredKeyword &&
    summary.promote + summary.graduate > 0;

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

  async function handleRollback(batchId: string) {
    setRollingBackId(batchId);
    try {
      await onRollbackBatch(batchId);
      setConfirmRollbackId(null);
    } finally {
      setRollingBackId(null);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !submitting && !rollingBackId && onClose()}
      title="Kenaikan Kelas, Kelulusan & Riwayat Rollback"
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2.5">
          <div className="inline-flex rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-1">
            <button
              type="button"
              onClick={() => setModalTab('wizard')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                modalTab === 'wizard'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-[#475569] hover:bg-white'
              }`}
            >
              <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Eksekusi Naik Kelas / Kelulusan</span>
            </button>
            <button
              type="button"
              onClick={() => setModalTab('history')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                modalTab === 'history'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-[#475569] hover:bg-white'
              }`}
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Riwayat & Batalkan (Rollback)</span>
              {activeBatches.length > 0 && (
                <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {activeBatches.length}
                </span>
              )}
            </button>
          </div>

          {modalTab === 'wizard' && (
            <span className="text-xs font-medium text-[#64748B]">
              Tahap {stage} dari 2
            </span>
          )}
        </div>

        {modalTab === 'history' ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#475569]">
              Setiap eksekusi Naik Kelas maupun Luluskan Angkatan menyimpan snapshot kondisi awal siswa. Gunakan <strong className="text-[#0F172A]">Batalkan (Rollback)</strong> jika terjadi kesalahan rombel atau kenaikan ganda.
            </div>

            {batches.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#CBD5E1] p-8 text-center text-xs text-[#64748B]">
                Belum ada riwayat batch kenaikan kelas atau kelulusan yang tercatat.
              </div>
            ) : (
              <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
                {batches.map((b) => {
                  const isRolledBack = Boolean(b.rolledBackAt);
                  const isConfirming = confirmRollbackId === b.id;
                  return (
                    <div
                      key={b.id}
                      className={`rounded-xl border p-3.5 text-xs ${
                        isRolledBack
                          ? 'border-[#E2E8F0] bg-slate-50/70 opacity-75'
                          : 'border-[#CBD5E1] bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge tone={b.actionType === 'graduate' ? 'neutral' : 'teal'}>
                              {b.actionType === 'graduate' ? 'Kelulusan' : 'Kenaikan Kelas'}
                            </StatusBadge>
                            <StatusBadge tone={isRolledBack ? 'warning' : 'success'}>
                              {isRolledBack ? 'Sudah Di-Rollback' : 'Aktif'}
                            </StatusBadge>
                            <span className="font-semibold text-[#0F172A] tabular-nums">
                              {b.affectedCount} siswa
                            </span>
                            {(b.academicYearBefore || b.academicYearAfter) && (
                              <span className="text-[#64748B] tabular-nums">
                                TP: {b.academicYearBefore || '-'} → {b.academicYearAfter || '-'}
                              </span>
                            )}
                          </div>
                          <p className="font-medium text-[#334155]">{b.summaryLabel || 'Batch perubahan siswa'}</p>
                          <p className="text-[11px] text-[#64748B] tabular-nums">
                            Dieksekusi: {b.createdAt.slice(0, 19).replace('T', ' ')}
                            {b.rolledBackAt
                              ? ` • Dibatalkan: ${b.rolledBackAt.slice(0, 19).replace('T', ' ')}`
                              : ''}
                          </p>
                        </div>

                        {!isRolledBack && (
                          <div className="flex items-center gap-2">
                            {isConfirming ? (
                              <>
                                <button
                                  type="button"
                                  disabled={Boolean(rollingBackId)}
                                  onClick={() => setConfirmRollbackId(null)}
                                  className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                                >
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(rollingBackId)}
                                  onClick={() => void handleRollback(b.id)}
                                  className={`${btnDanger} px-2.5 py-1.5 text-xs`}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    {rollingBackId === b.id ? 'Memulihkan...' : 'Ya, Rollback Sekarang'}
                                  </span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={Boolean(rollingBackId)}
                                onClick={() => setConfirmRollbackId(b.id)}
                                className={`${btnDanger} px-3 py-1.5 text-xs`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Batalkan (Rollback)</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end border-t border-[#E2E8F0] pt-3">
              <button type="button" onClick={onClose} className={btnSecondary}>
                Tutup
              </button>
            </div>
          </div>
        ) : stage === 1 ? (
          <>
            {duplicatePromotionWarning && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <div>
                  <p className="font-bold">
                    Peringatan Kenaikan Kelas Ganda Terdeteksi
                  </p>
                  <p className="mt-0.5">
                    Tahun Pelajaran <strong>{academicYear}</strong> sudah memiliki riwayat kenaikan kelas aktif pada{' '}
                    <span className="tabular-nums">{duplicatePromotionWarning.createdAt.slice(0, 10)}</span> ({duplicatePromotionWarning.summaryLabel}). Periksa tab <strong>Riwayat & Batalkan (Rollback)</strong> jika ingin membatalkan batch sebelumnya.
                  </p>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
              <p className="font-semibold text-[#0F172A]">Transaksi Atomik & Snapshot Rollback Otomatis</p>
              <p className="mt-0.5 text-[#475569]">
                Setiap perubahan berjalan dalam satu transaksi SQLite dan menyimpan snapshot posisi kelas/status sebelumnya sehingga aman dibatalkan kapan saja.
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
              <div className="max-h-[360px] space-y-2.5 overflow-y-auto pr-1">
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
                          <span>Pengecualian ({d.excludedIds.length})</span>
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
              <button type="button" onClick={onClose} className={btnSecondary}>
                Batal
              </button>
              <button
                type="button"
                disabled={drafts.length === 0 || summary.promote + summary.graduate === 0}
                onClick={() => {
                  setConfirmWord('');
                  setConfirmAck(false);
                  setStage(2);
                }}
                className={btnPrimary}
              >
                <span>Lanjut ke Pratinjau & Konfirmasi</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          <div className="space-y-4">
            {duplicatePromotionWarning && (
              <div className="flex items-start gap-2.5 rounded-xl border border-red-300 bg-red-50 p-3.5 text-xs text-red-950">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                <div>
                  <p className="font-bold">Peringatan Tegas: Potensi Kenaikan Kelas Ganda</p>
                  <p className="mt-0.5">
                    Tahun Pelajaran <strong>{academicYear}</strong> sudah pernah dinaikkan sebelumnya ({duplicatePromotionWarning.summaryLabel}). Pastikan Anda tidak menjalankan kenaikan kelas dua kali berturut-turut untuk angkatan yang sama.
                  </p>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              <p className="text-xs font-semibold text-[#0F172A]">
                Pratinjau Pemetaan Perubahan Rombel & Status ({summary.promote + summary.graduate} siswa terdampak)
              </p>
              <div className="mt-2.5 max-h-48 space-y-1.5 overflow-y-auto">
                {summary.mappingLines.map((line) => (
                  <div
                    key={line.key}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs"
                  >
                    <span className="font-semibold text-[#0F172A]">{line.label}</span>
                    <div className="flex items-center gap-2">
                      {line.retainedCount > 0 && (
                        <span className="text-amber-700 tabular-nums">
                          {line.retainedCount} tinggal kelas
                        </span>
                      )}
                      <StatusBadge tone={line.action === 'graduate' ? 'neutral' : 'teal'}>
                        {line.action === 'graduate' ? 'Lulus' : 'Naik Kelas'}
                      </StatusBadge>
                    </div>
                  </div>
                ))}
              </div>
              {nextAcademicYear.trim() && (
                <p className="mt-2.5 text-xs text-[#475569] tabular-nums">
                  Tahun Pelajaran Aktif: <strong>{academicYear}</strong> → <strong className="text-[#0F766E]">{nextAcademicYear.trim()}</strong>
                </p>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-[#CBD5E1] bg-white p-4 text-xs">
              <label className="flex cursor-pointer items-start gap-2.5 text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={confirmAck}
                  onChange={(e) => setConfirmAck(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                />
                <span>
                  Saya telah memeriksa pemetaan kelas/angkatan di atas dan memahami perubahan dapat di-rollback melalui tab Riwayat jika diperlukan.
                </span>
              </label>

              <div>
                <label htmlFor="promo-confirm-word" className={labelCls}>
                  Ketik <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[#0F766E]">{requiredKeyword}</code> untuk mengaktifkan tombol eksekusi
                </label>
                <input
                  id="promo-confirm-word"
                  className={inputCls}
                  value={confirmWord}
                  onChange={(e) => setConfirmWord(e.target.value)}
                  placeholder={`Ketik ${requiredKeyword}`}
                />
              </div>
            </div>

            <div className="flex justify-between gap-2 border-t border-[#E2E8F0] pt-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStage(1)}
                className={btnSecondary}
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Kembali Ubah Pemetaan</span>
              </button>
              <div className="flex gap-2">
                <button type="button" disabled={submitting} onClick={onClose} className={btnSecondary}>
                  Batal
                </button>
                <button
                  type="button"
                  disabled={submitting || !canConfirmStage2}
                  onClick={() => void handleSubmit()}
                  className={btnPrimary}
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>{submitting ? 'Memproses Transaksi...' : 'Eksekusi Kenaikan & Kelulusan'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function CohortGraduateConfirmModal({
  open,
  onClose,
  cohortYear,
  students,
  academicYear,
  batches,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  cohortYear: string;
  students: Student[];
  academicYear: string;
  batches: StudentPromotionBatch[];
  onConfirm: (graduationYear: string) => Promise<void>;
}) {
  const [gradYear, setGradYear] = useState('');
  const [confirmAck, setConfirmAck] = useState(false);
  const [confirmWord, setConfirmWord] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setGradYear(defaultGradYear(academicYear) || cohortYear);
    setConfirmAck(false);
    setConfirmWord('');
  }, [open, academicYear, cohortYear]);

  const classBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of students) {
      const cls = s.class_name.trim() || 'Tanpa Kelas';
      map.set(cls, (map.get(cls) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], 'id', { numeric: true }));
  }, [students]);

  const duplicateBatchWarning = useMemo(
    () =>
      batches.find(
        (b) =>
          !b.rolledBackAt &&
          b.actionType === 'graduate' &&
          (b.summaryLabel.includes(`Angkatan ${cohortYear}`) || b.academicYearBefore === academicYear),
      ),
    [batches, cohortYear, academicYear],
  );

  const canExecute =
    confirmAck &&
    confirmWord.trim().toUpperCase() === 'LULUSKAN' &&
    students.length > 0 &&
    gradYear.trim().length > 0;

  async function handleSubmit() {
    setSubmitting(true);
    try {
      await onConfirm(gradYear.trim());
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={`Konfirmasi Kelulusan Angkatan ${cohortYear}`}
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        {duplicateBatchWarning && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div>
              <p className="font-bold">Peringatan: Riwayat Kelulusan Sudah Ada</p>
              <p className="mt-0.5">
                Terdapat batch kelulusan aktif sebelumnya ({duplicateBatchWarning.summaryLabel} pada {duplicateBatchWarning.createdAt.slice(0, 10)}). Pastikan Anda memang ingin meluluskan sisa siswa aktif di angkatan ini.
              </p>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
          <p className="font-semibold text-[#0F172A]">
            Pratinjau Pelulusan Angkatan {cohortYear} → Alumni ({students.length} siswa aktif)
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {classBreakdown.map(([cls, cnt]) => (
              <span
                key={cls}
                className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 font-medium text-[#334155] tabular-nums"
              >
                {cls} → Alumni ({cnt} siswa)
              </span>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="cohort-grad-year" className={labelCls}>
            Tahun Lulus yang Dicatat
          </label>
          <input
            id="cohort-grad-year"
            className={`${inputCls} tabular-nums`}
            value={gradYear}
            onChange={(e) => setGradYear(e.target.value)}
            placeholder="2026"
          />
        </div>

        <div className="space-y-3 rounded-xl border border-[#CBD5E1] bg-white p-3.5 text-xs">
          <label className="flex cursor-pointer items-start gap-2.5 text-[#0F172A]">
            <input
              type="checkbox"
              checked={confirmAck}
              onChange={(e) => setConfirmAck(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#0F766E]"
            />
            <span>
              Saya mengonfirmasi pelulusan {students.length} siswa Angkatan {cohortYear}. Snapshot tersimpan otomatis untuk Rollback aman.
            </span>
          </label>

          <div>
            <label htmlFor="cohort-confirm-word" className={labelCls}>
              Ketik <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[#0F766E]">LULUSKAN</code> untuk melanjutkan
            </label>
            <input
              id="cohort-confirm-word"
              className={inputCls}
              value={confirmWord}
              onChange={(e) => setConfirmWord(e.target.value)}
              placeholder="Ketik LULUSKAN"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
          <button type="button" disabled={submitting} onClick={onClose} className={btnSecondary}>
            Batal
          </button>
          <button
            type="button"
            disabled={submitting || !canExecute}
            onClick={() => void handleSubmit()}
            className={btnPrimary}
          >
            <GraduationCap className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Memproses...' : `Luluskan ${students.length} Siswa`}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function AlumniRestoreModal({
  open,
  onClose,
  items,
  activeClasses,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  items: AlumniRestorePreviewItem[];
  activeClasses: string[];
  onConfirm: (payload: RestoreAlumniItemInput[]) => Promise<void>;
}) {
  const [classOverrides, setClassOverrides] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const init: Record<number, string> = {};
    for (const item of items) {
      init[item.studentId] = item.previousClass ?? '';
    }
    setClassOverrides(init);
  }, [open, items]);

  const missingTarget = items.some((it) => !(classOverrides[it.studentId] ?? '').trim());

  async function handleSubmit() {
    setSubmitting(true);
    try {
      await onConfirm(
        items.map((it) => ({
          studentId: it.studentId,
          targetClass: (classOverrides[it.studentId] ?? '').trim(),
          targetGradeLevel:
            (classOverrides[it.studentId] ?? '').trim() === it.previousClass
              ? it.previousGradeLevel ?? undefined
              : undefined,
        })),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={`Pulihkan dari Alumni (${items.length} siswa)`}
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#475569]">
          Siswa yang memiliki riwayat snapshot otomatis diarahkan kembali ke kelas sebelumnya. Jika belum ada snapshot, pilih kelas aktif tujuan agar struktur kelas tetap rapi.
        </div>

        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {items.map((it) => {
            const val = classOverrides[it.studentId] ?? '';
            return (
              <div
                key={it.studentId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-white p-3 text-xs"
              >
                <div className="min-w-[180px] flex-1">
                  <p className="font-semibold text-[#0F172A]">{it.fullName}</p>
                  <p className="mt-0.5 text-[#64748B]">
                    {it.hasSnapshot && it.previousClass
                      ? `Snapshot kelas terakhir: ${it.previousClass}`
                      : `Belum ada snapshot (kelas arsip: ${it.currentClass || '-'})`}
                  </p>
                </div>
                <div className="w-48">
                  <input
                    aria-label={`Kelas tujuan pemulihan ${it.fullName}`}
                    list="alumni-restore-class-options"
                    className={inputCls}
                    value={val}
                    onChange={(e) =>
                      setClassOverrides((prev) => ({
                        ...prev,
                        [it.studentId]: e.target.value,
                      }))
                    }
                    placeholder="Pilih / ketik kelas aktif"
                  />
                </div>
              </div>
            );
          })}
          <datalist id="alumni-restore-class-options">
            {activeClasses.map((cls) => (
              <option key={cls} value={cls} />
            ))}
          </datalist>
        </div>

        <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
          <button type="button" disabled={submitting} onClick={onClose} className={btnSecondary}>
            Batal
          </button>
          <button
            type="button"
            disabled={submitting || items.length === 0 || missingTarget}
            onClick={() => void handleSubmit()}
            className={btnPrimary}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Memulihkan...' : `Pulihkan ${items.length} Siswa ke Aktif`}</span>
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
