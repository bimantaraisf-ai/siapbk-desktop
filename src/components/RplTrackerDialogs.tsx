import { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Trash2 } from 'lucide-react';
import { Modal, btnDanger, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import type { RplDocument, RplEvaluation, RplTrackerStatus } from '../types/models';

const todayIsoDate = () => new Date().toISOString().slice(0, 10);

function extractRevisionNote(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as Partial<RplEvaluation>;
    return (parsed.revisionNote ?? '').trim();
  } catch {
    return '';
  }
}

export function RplTrackerDialogs({
  scheduleDialogDoc,
  realizeDialogDoc,
  deleteTargetDoc,
  onCloseSchedule,
  onCloseRealize,
  onCloseDelete,
  onApplyTrackerUpdate,
  onConfirmDelete,
}: {
  scheduleDialogDoc: RplDocument | null;
  realizeDialogDoc: RplDocument | null;
  deleteTargetDoc: RplDocument | null;
  onCloseSchedule: () => void;
  onCloseRealize: () => void;
  onCloseDelete: () => void;
  onApplyTrackerUpdate: (
    doc: RplDocument,
    patch: {
      status: RplTrackerStatus;
      tanggalRencana?: string | null;
      waktuMulai?: string | null;
      waktuSelesai?: string | null;
      tanggalRealisasi?: string | null;
      catatanEvaluasi?: string | null;
    },
  ) => Promise<void>;
  onConfirmDelete: (doc: RplDocument) => Promise<void>;
}) {
  const [schedPlanDate, setSchedPlanDate] = useState(todayIsoDate());
  const [schedStartTime, setSchedStartTime] = useState('08:00');
  const [schedEndTime, setSchedEndTime] = useState('08:45');

  const [realizeDate, setRealizeDate] = useState(todayIsoDate());
  const [realizeNote, setRealizeNote] = useState('');

  useEffect(() => {
    if (!scheduleDialogDoc) return;
    setSchedPlanDate((scheduleDialogDoc.tanggal_rencana ?? '').trim() || todayIsoDate());
    setSchedStartTime((scheduleDialogDoc.waktu_mulai ?? '').trim() || '08:00');
    setSchedEndTime((scheduleDialogDoc.waktu_selesai ?? '').trim() || '08:45');
  }, [scheduleDialogDoc]);

  useEffect(() => {
    if (!realizeDialogDoc) return;
    setRealizeDate((realizeDialogDoc.tanggal_realisasi ?? '').trim() || todayIsoDate());
    setRealizeNote(
      (realizeDialogDoc.catatan_evaluasi ?? extractRevisionNote(realizeDialogDoc.evaluation_json)).trim(),
    );
  }, [realizeDialogDoc]);

  return (
    <>
      {/* Dialog Jadwalkan Layanan RPL (Otomatis ke Kalender Internal) */}
      <Modal
        open={Boolean(scheduleDialogDoc)}
        onClose={onCloseSchedule}
        title="Jadwalkan Layanan RPL"
        maxWidthClass="max-w-md"
      >
        {scheduleDialogDoc && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!schedPlanDate.trim()) return;
              const target = scheduleDialogDoc;
              onCloseSchedule();
              await onApplyTrackerUpdate(target, {
                status: 'terjadwal',
                tanggalRencana: schedPlanDate,
                waktuMulai: schedStartTime || null,
                waktuSelesai: schedEndTime || null,
              });
            }}
            className="space-y-4"
          >
            <p className="text-xs leading-relaxed text-[#475569]">
              Jadwal pelaksanaan untuk <strong>{scheduleDialogDoc.topic}</strong> (Kelas{' '}
              <strong>{scheduleDialogDoc.target_class}</strong>) akan otomatis muncul di{' '}
              <strong>Kalender & Agenda BK</strong>.
            </p>
            <div>
              <label htmlFor="modal-sched-date" className={labelCls}>Tanggal Pelaksanaan *</label>
              <input
                id="modal-sched-date"
                type="date"
                required
                className={inputCls}
                value={schedPlanDate}
                onChange={(e) => setSchedPlanDate(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="modal-sched-start" className={labelCls}>Jam Mulai</label>
                <input
                  id="modal-sched-start"
                  type="time"
                  className={inputCls}
                  value={schedStartTime}
                  onChange={(e) => setSchedStartTime(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="modal-sched-end" className={labelCls}>Jam Selesai</label>
                <input
                  id="modal-sched-end"
                  type="time"
                  className={inputCls}
                  value={schedEndTime}
                  onChange={(e) => setSchedEndTime(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onCloseSchedule}
                className={btnSecondary}
              >
                Batal
              </button>
              <button type="submit" className={btnPrimary}>
                <Calendar className="h-4 w-4" aria-hidden="true" />
                <span>Simpan & Sinkron ke Kalender</span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Dialog Ringan Realisasi & Evaluasi (Siap ke Laporan & e-Kinerja) */}
      <Modal
        open={Boolean(realizeDialogDoc)}
        onClose={onCloseRealize}
        title="Catat Realisasi & Evaluasi RPL"
        maxWidthClass="max-w-md"
      >
        {realizeDialogDoc && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const target = realizeDialogDoc;
              onCloseRealize();
              await onApplyTrackerUpdate(target, {
                status: 'terlaksana',
                tanggalRealisasi: realizeDate || todayIsoDate(),
                catatanEvaluasi: realizeNote.trim() || null,
              });
            }}
            className="space-y-4"
          >
            <p className="text-xs leading-relaxed text-[#475569]">
              Catat tanggal pelaksanaan dan ringkasan evaluasi untuk{' '}
              <strong>{realizeDialogDoc.topic}</strong> agar otomatis tercatat pada{' '}
              <strong>Laporan & e-Kinerja</strong>.
            </p>
            <div>
              <label htmlFor="modal-realize-date" className={labelCls}>Tanggal Realisasi</label>
              <input
                id="modal-realize-date"
                type="date"
                className={inputCls}
                value={realizeDate}
                onChange={(e) => setRealizeDate(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="modal-realize-note" className={labelCls}>
                Catatan Evaluasi Singkat (Proses & Hasil, Opsional)
              </label>
              <textarea
                id="modal-realize-note"
                rows={3}
                className={inputCls}
                placeholder="Misal: 90% siswa antusias menyusun jadwal belajar pribadi; 2 siswa ditindaklanjuti konseling individu."
                value={realizeNote}
                onChange={(e) => setRealizeNote(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  const target = realizeDialogDoc;
                  onCloseRealize();
                  await onApplyTrackerUpdate(target, {
                    status: 'terlaksana',
                    tanggalRealisasi: todayIsoDate(),
                  });
                }}
                className={btnSecondary}
              >
                Lewati & Tandai Terlaksana
              </button>
              <button type="submit" className={btnPrimary}>
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>Simpan Realisasi</span>
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Dialog Konfirmasi Hapus RPL */}
      <Modal
        open={Boolean(deleteTargetDoc)}
        onClose={onCloseDelete}
        title="Hapus Dokumen RPL"
        maxWidthClass="max-w-md"
      >
        {deleteTargetDoc && (
          <div className="space-y-4">
            <p className="text-sm text-[#334155]">
              Hapus rencana layanan <strong>{deleteTargetDoc.topic}</strong> untuk kelas{' '}
              <strong>{deleteTargetDoc.target_class}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onCloseDelete} className={btnSecondary}>
                Batal
              </button>
              <button
                type="button"
                onClick={() => void onConfirmDelete(deleteTargetDoc)}
                className={btnDanger}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Ya, Hapus</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
