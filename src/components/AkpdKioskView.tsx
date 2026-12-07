import { useMemo, useState } from 'react';
import { CheckCircle2, Lock, Monitor, ShieldCheck } from 'lucide-react';
import { Modal, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import { buildDuplicateNameClassSet, formatStudentOptionLabel, isStudentActive } from '../lib/bkLogic';
import { verifyPin } from '../lib/security';
import type { AkpdQuestionRow, Student } from '../types/models';

export function AkpdKioskView({
  schoolName,
  academicYear,
  packageLabel,
  pinHash,
  students,
  questions,
  onSubmitStudent,
  onExit,
}: {
  schoolName: string;
  academicYear: string;
  packageLabel?: string;
  pinHash: string;
  students: Student[];
  questions: AkpdQuestionRow[];
  onSubmitStudent: (studentId: number, answerIds: string[]) => Promise<void>;
  onExit: () => void;
}) {
  const activeStudents = useMemo(
    () => students.filter((s) => isStudentActive(s)),
    [students],
  );
  const classes = useMemo(
    () => Array.from(new Set(activeStudents.map((s) => s.class_name))).sort((a, b) => a.localeCompare(b)),
    [activeStudents],
  );

  const [selectedClass, setSelectedClass] = useState(classes[0] ?? '');
  const [studentId, setStudentId] = useState<number>(0);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submittedNotice, setSubmittedNotice] = useState('');

  const [exitModalOpen, setExitModalOpen] = useState(false);
  const [exitPin, setExitPin] = useState('');
  const [exitError, setExitError] = useState('');

  const classStudents = useMemo(
    () => activeStudents.filter((s) => s.class_name === selectedClass),
    [activeStudents, selectedClass],
  );
  const dupNameClassSet = useMemo(
    () => buildDuplicateNameClassSet(activeStudents),
    [activeStudents],
  );

  const domains: Array<'Pribadi' | 'Sosial' | 'Belajar' | 'Karier'> = [
    'Pribadi',
    'Sosial',
    'Belajar',
    'Karier',
  ];

  function toggleQuestion(id: string) {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!studentId) return;
    setSubmitting(true);
    try {
      await onSubmitStudent(studentId, checkedIds);
      setStudentId(0);
      setCheckedIds([]);
      setSubmittedNotice('Terima kasih! Jawaban kamu telah tersimpan secara rahasia. Silakan lanjutkan siswa berikutnya.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExitConfirm(e: React.FormEvent) {
    e.preventDefault();
    setExitError('');
    if (pinHash) {
      const ok = await verifyPin(exitPin, pinHash);
      if (!ok) {
        setExitError('PIN Guru BK salah.');
        return;
      }
    }
    setExitModalOpen(false);
    onExit();
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] bg-[#0F766E] px-6 py-4 text-white">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-white/15 p-2">
            <Monitor className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base font-bold">
              Mode Kios Pengisian AKPD — {schoolName}
            </h1>
            <p className="text-xs text-teal-100">
              {packageLabel ? `${packageLabel} • ` : ''}Tahun Ajaran {academicYear} • Jawaban dijamin rahasia sesuai Kode Etik BK
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setExitPin('');
            setExitError('');
            setExitModalOpen(true);
          }}
          className="inline-flex items-center gap-2 rounded-lg border border-white/30 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20"
        >
          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Keluar Mode Kios (Guru BK)</span>
        </button>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 p-6">
        {submittedNotice && (
          <div
            role="status"
            className="flex items-center gap-3 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] p-4 text-sm font-medium text-[#065F46]"
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{submittedNotice}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          <section className="rounded-xl border border-[#E2E8F0] bg-white p-5 shadow-xs">
            <h2 className="text-sm font-semibold text-[#0F172A]">Langkah 1: Pilih Kelas & Nama Kamu</h2>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="kiosk-class" className={labelCls}>Kelas</label>
                <select
                  id="kiosk-class"
                  className={inputCls}
                  value={selectedClass}
                  onChange={(e) => {
                    setSelectedClass(e.target.value);
                    setStudentId(0);
                    setSubmittedNotice('');
                  }}
                >
                  {classes.length === 0 && <option value="">Belum ada data siswa</option>}
                  {classes.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="kiosk-student" className={labelCls}>Nama Siswa *</label>
                <select
                  id="kiosk-student"
                  required
                  className={inputCls}
                  value={studentId}
                  onChange={(e) => {
                    setStudentId(Number(e.target.value));
                    setSubmittedNotice('');
                  }}
                >
                  <option value={0}>-- Pilih nama kamu --</option>
                  {classStudents.map((st) => (
                    <option key={st.id} value={st.id}>
                      {formatStudentOptionLabel(st, dupNameClassSet, { includeClass: false })}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          <section className="space-y-4">
            <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-4 py-3 text-xs text-[#0F766E]">
              <strong>Petunjuk:</strong> Beri tanda centang (✓) hanya pada pernyataan yang sesuai dengan kondisi atau masalah yang kamu rasakan saat ini. ({checkedIds.length} butir dipilih)
            </div>

            {domains.map((domain) => {
              const items = questions.filter((q) => q.domain === domain);
              if (items.length === 0) return null;
              return (
                <div key={domain} className="rounded-xl border border-[#E2E8F0] bg-white p-5 shadow-xs">
                  <h3 className="mb-3 text-sm font-bold text-[#0F766E]">Bidang {domain}</h3>
                  <div className="space-y-2.5">
                    {items.map((q) => {
                      const checked = checkedIds.includes(q.id);
                      return (
                        <label
                          key={q.id}
                          className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition ${
                            checked
                              ? 'border-[#0F766E] bg-[#F0FDFA]'
                              : 'border-[#E2E8F0] hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleQuestion(q.id)}
                            className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                          />
                          <span className="text-sm text-[#0F172A]">
                            <span className="mr-1.5 font-mono text-xs text-[#64748B]">{q.item_number}.</span>
                            {q.statement}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </section>

          <div className="flex justify-end">
            <button type="submit" disabled={!studentId || submitting} className={`${btnPrimary} px-6 py-3 text-base`}>
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              <span>{submitting ? 'Menyimpan...' : 'Kirim Jawaban & Lanjut Siswa Berikutnya'}</span>
            </button>
          </div>
        </form>
      </main>

      <Modal
        open={exitModalOpen}
        onClose={() => setExitModalOpen(false)}
        title="Keluar dari Mode Kios AKPD"
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleExitConfirm} className="space-y-4">
          <p className="text-xs text-[#475569]">
            {pinHash
              ? 'Masukkan PIN 6 digit Guru BK untuk kembali ke halaman kerja konselor.'
              : 'Konfirmasi bahwa Guru BK mengakhiri sesi Mode Kios siswa.'}
          </p>
          {pinHash && (
            <div>
              <label htmlFor="kiosk-exit-pin" className={labelCls}>PIN Guru BK</label>
              <input
                id="kiosk-exit-pin"
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                className={`${inputCls} text-center tracking-[0.3em] tabular-nums`}
                value={exitPin}
                onChange={(e) => setExitPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••••"
              />
            </div>
          )}
          {exitError && (
            <p role="alert" className="text-xs font-medium text-[#DC2626]">
              {exitError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setExitModalOpen(false)} className={btnSecondary}>
              Batal
            </button>
            <button type="submit" className={btnPrimary}>
              Keluar Mode Kios
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
