import { useEffect, useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import { COUNSELING_APPROACHES } from '../data/bkInstruments';
import { Card, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import type { SqlExecutor } from '../db/client';
import { saveCounselingRecord, syncCounselingToJournal } from '../db/queries';
import { formatStudentOptionLabel } from '../lib/bkLogic';
import type {
  CounselingRecord,
  CounselingServiceType,
  Student,
} from '../types/models';

const todayIso = () => new Date().toISOString().slice(0, 10);

export type CounselingDraft =
  | { kind: 'edit'; record: CounselingRecord; nonce: number }
  | {
      kind: 'prefill';
      studentId?: number;
      serviceType?: CounselingServiceType;
      referral?: string;
      symptoms?: string;
      nextDate?: string;
      nonce: number;
    };

export function CounselingFormCard({
  db,
  activeStudents,
  duplicateNameClassSet,
  counselingRecords,
  draft,
  onClearDraft,
  activeCounselorId,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  activeStudents: Student[];
  duplicateNameClassSet: Set<string>;
  counselingRecords: CounselingRecord[];
  draft: CounselingDraft | null;
  onClearDraft: () => void;
  activeCounselorId?: string | null;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [editingCounselingId, setEditingCounselingId] = useState<number | undefined>(undefined);
  const [cStudentId, setCStudentId] = useState<number>(0);
  const [cDate, setCDate] = useState(todayIso());
  const [cSessionNum, setCSessionNum] = useState(1);
  const [cServiceType, setCServiceType] = useState<CounselingServiceType>('Individu');
  const [cReferral, setCReferral] = useState('Datang Sendiri');
  const [cSymptoms, setCSymptoms] = useState('');
  const [cDiagnosis, setCDiagnosis] = useState('');
  const [cApproach, setCApproach] = useState(COUNSELING_APPROACHES[0].name);
  const [cTechnique, setCTechnique] = useState('');
  const [cSummary, setCSummary] = useState('');
  const [cFollowUp, setCFollowUp] = useState('');
  const [cNextDate, setCNextDate] = useState('');
  const [savingCounseling, setSavingCounseling] = useState(false);

  const selectedApproachObj = useMemo(
    () => COUNSELING_APPROACHES.find((a) => a.name === cApproach) ?? COUNSELING_APPROACHES[0],
    [cApproach],
  );

  function resetCounselingForm() {
    setEditingCounselingId(undefined);
    setCStudentId(0);
    setCDate(todayIso());
    setCSessionNum(1);
    setCServiceType('Individu');
    setCReferral('Datang Sendiri');
    setCSymptoms('');
    setCDiagnosis('');
    setCApproach(COUNSELING_APPROACHES[0].name);
    setCTechnique('');
    setCSummary('');
    setCFollowUp('');
    setCNextDate('');
  }

  function handlePickCounselingStudent(studentId: number) {
    setCStudentId(studentId);
    if (!editingCounselingId && studentId > 0) {
      const prevCount = counselingRecords.filter((r) => r.student_id === studentId).length;
      setCSessionNum(prevCount + 1);
    }
  }

  useEffect(() => {
    if (!draft) return;
    if (draft.kind === 'edit') {
      const rec = draft.record;
      setEditingCounselingId(rec.id);
      setCStudentId(rec.student_id);
      setCDate(rec.session_date);
      setCSessionNum(rec.session_number);
      setCServiceType(rec.service_type);
      setCReferral(rec.referral_source);
      setCSymptoms(rec.symptoms);
      setCDiagnosis(rec.diagnosis);
      const [baseAp, techPart] = rec.counseling_approach.split(' — Teknik: ');
      setCApproach(baseAp || COUNSELING_APPROACHES[0].name);
      setCTechnique(techPart ?? '');
      setCSummary(rec.summary);
      setCFollowUp(rec.follow_up_plan);
      setCNextDate(rec.next_session_date);
    } else {
      resetCounselingForm();
      if (draft.studentId && draft.studentId > 0) {
        setCStudentId(draft.studentId);
        const prevCount = counselingRecords.filter((r) => r.student_id === draft.studentId).length;
        setCSessionNum(prevCount + 1);
      }
      if (draft.serviceType) setCServiceType(draft.serviceType);
      if (draft.referral !== undefined) setCReferral(draft.referral);
      if (draft.symptoms !== undefined) setCSymptoms(draft.symptoms);
      if (draft.nextDate !== undefined) setCNextDate(draft.nextDate);
    }
    onClearDraft();
  }, [draft, counselingRecords, onClearDraft]);

  async function handleSaveCounseling(e: React.FormEvent) {
    e.preventDefault();
    if (!cStudentId) {
      notify('error', 'Pilih siswa konseli terlebih dahulu.');
      return;
    }
    setSavingCounseling(true);
    try {
      const approachValue = cTechnique ? `${cApproach} — Teknik: ${cTechnique}` : cApproach;
      const savedId = await saveCounselingRecord(db, {
        id: editingCounselingId,
        student_id: cStudentId,
        session_date: cDate,
        session_number: cSessionNum,
        service_type: cServiceType,
        referral_source: cReferral,
        symptoms: cSymptoms,
        diagnosis: cDiagnosis,
        counseling_approach: approachValue,
        summary: cSummary,
        follow_up_plan: cFollowUp,
        next_session_date: cNextDate,
        counselor_id: editingCounselingId ? undefined : (activeCounselorId ?? null),
      });
      if (savedId > 0) {
        await syncCounselingToJournal(db, savedId);
      }
      await onReload();
      resetCounselingForm();
      notify('success', 'Rekam sesi konseling tersimpan rahasia & otomatis masuk ke Jurnal BK.');
    } finally {
      setSavingCounseling(false);
    }
  }

  return (
    <Card className="p-5 xl:col-span-2">
      <h2 className="text-base font-semibold text-[#0F172A]">
        {editingCounselingId ? 'Edit Rekam Konseling' : 'Catat Sesi Layanan Konseling'}
      </h2>
      <form onSubmit={handleSaveCounseling} className="mt-4 space-y-3">
        <div>
          <label htmlFor="c-student" className={labelCls}>Konseli / Siswa *</label>
          <select
            id="c-student"
            required
            className={inputCls}
            value={cStudentId}
            onChange={(e) => handlePickCounselingStudent(Number(e.target.value))}
          >
            <option value={0}>-- Pilih siswa --</option>
            {activeStudents.map((s) => (
              <option key={s.id} value={s.id}>
                {formatStudentOptionLabel(s, duplicateNameClassSet)}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label htmlFor="c-date" className={labelCls}>Tanggal Sesi</label>
            <input
              id="c-date"
              type="date"
              required
              className={inputCls}
              value={cDate}
              onChange={(e) => setCDate(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="c-num" className={labelCls}>Sesi Ke-</label>
            <input
              id="c-num"
              type="number"
              min={1}
              className={`${inputCls} tabular-nums`}
              value={cSessionNum}
              onChange={(e) => setCSessionNum(Math.max(1, Number(e.target.value) || 1))}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="c-type" className={labelCls}>Jenis Layanan</label>
            <select
              id="c-type"
              className={inputCls}
              value={cServiceType}
              onChange={(e) => setCServiceType(e.target.value as CounselingServiceType)}
            >
              <option value="Individu">Konseling Individu</option>
              <option value="Kelompok">Konseling Kelompok</option>
              <option value="Konsultasi">Konsultasi</option>
              <option value="Mediasi">Mediasi</option>
              <option value="Advokasi">Advokasi</option>
            </select>
          </div>
          <div>
            <label htmlFor="c-ref" className={labelCls}>Sumber Rujukan</label>
            <input
              id="c-ref"
              className={inputCls}
              value={cReferral}
              onChange={(e) => setCReferral(e.target.value)}
              placeholder="Datang Sendiri / Wali Kelas"
            />
          </div>
        </div>

        <div>
          <label htmlFor="c-sym" className={labelCls}>Deskripsi Gejala / Masalah</label>
          <textarea
            id="c-sym"
            rows={2}
            className={inputCls}
            value={cSymptoms}
            onChange={(e) => setCSymptoms(e.target.value)}
            placeholder="Keluhan yang disampaikan konseli..."
          />
        </div>

        <div>
          <label htmlFor="c-diag" className={labelCls}>Analisis Diagnosis</label>
          <input
            id="c-diag"
            className={inputCls}
            value={cDiagnosis}
            onChange={(e) => setCDiagnosis(e.target.value)}
            placeholder="Akar penyebab & faktor pemicu..."
          />
        </div>

        <div>
          <label htmlFor="c-approach" className={labelCls}>Pendekatan Konseling (BK Instruments)</label>
          <select
            id="c-approach"
            className={inputCls}
            value={cApproach}
            onChange={(e) => {
              setCApproach(e.target.value);
              setCTechnique('');
            }}
          >
            {COUNSELING_APPROACHES.map((ap) => (
              <option key={ap.name} value={ap.name}>
                {ap.name}
              </option>
            ))}
          </select>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {selectedApproachObj.techniques.map((tech) => (
              <button
                key={tech}
                type="button"
                onClick={() => setCTechnique((cur) => (cur === tech ? '' : tech))}
                className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                  cTechnique === tech
                    ? 'border-[#0F766E] bg-[#0F766E] text-white'
                    : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#334155] hover:bg-slate-100'
                }`}
              >
                {tech}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="c-sum" className={labelCls}>Kesepakatan / Komitmen Hasil</label>
          <textarea
            id="c-sum"
            rows={2}
            className={inputCls}
            value={cSummary}
            onChange={(e) => setCSummary(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label htmlFor="c-plan" className={labelCls}>Rencana Tindak Lanjut</label>
            <input
              id="c-plan"
              className={inputCls}
              value={cFollowUp}
              onChange={(e) => setCFollowUp(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="c-next" className={labelCls}>Jadwal Sesi Berikutnya</label>
            <input
              id="c-next"
              type="date"
              className={inputCls}
              value={cNextDate}
              onChange={(e) => setCNextDate(e.target.value)}
            />
          </div>
        </div>

        <div className="flex gap-2 pt-1">
          {editingCounselingId && (
            <button type="button" onClick={resetCounselingForm} className={btnSecondary}>
              Batal Edit
            </button>
          )}
          <button type="submit" disabled={savingCounseling} className={`${btnPrimary} flex-1`}>
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{savingCounseling ? 'Menyimpan...' : 'Simpan Rekam Konseling'}</span>
          </button>
        </div>
      </form>
    </Card>
  );
}
