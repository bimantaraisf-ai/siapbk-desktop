import { useState } from 'react';
import { CheckCircle2, Lock, MessageSquareHeart, Send } from 'lucide-react';
import { Modal, btnPrimary, btnSecondary, inputCls, labelCls } from './ui';
import { verifyPin } from '../lib/security';

export function InboxKioskView({
  schoolName,
  pinHash,
  classes,
  onSubmitMessage,
  onExit,
}: {
  schoolName: string;
  pinHash: string;
  classes: string[];
  onSubmitMessage: (payload: {
    student_name: string;
    class_name: string;
    category: string;
    message: string;
    preferred_time: string;
  }) => Promise<void>;
  onExit: () => void;
}) {
  const [studentName, setStudentName] = useState('');
  const [className, setClassName] = useState(classes[0] ?? '');
  const [category, setCategory] = useState('Curhat / Masalah Pribadi');
  const [preferredTime, setPreferredTime] = useState('Jam Istirahat / Sepulang Sekolah');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentDone, setSentDone] = useState(false);

  const [exitOpen, setExitOpen] = useState(false);
  const [exitPin, setExitPin] = useState('');
  const [exitErr, setExitErr] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!studentName.trim() || !className.trim() || !message.trim()) return;
    setSubmitting(true);
    try {
      await onSubmitMessage({
        student_name: studentName.trim(),
        class_name: className.trim(),
        category,
        message: message.trim(),
        preferred_time: preferredTime.trim(),
      });
      setStudentName('');
      setMessage('');
      setSentDone(true);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmExit(e: React.FormEvent) {
    e.preventDefault();
    setExitErr('');
    if (pinHash) {
      const ok = await verifyPin(exitPin, pinHash);
      if (!ok) {
        setExitErr('PIN Guru BK tidak sesuai.');
        return;
      }
    }
    setExitOpen(false);
    onExit();
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] bg-[#0F766E] px-6 py-4 text-white">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-white/15 p-2">
            <MessageSquareHeart className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base font-bold">Kotak Masalah & Pengajuan Konseling — {schoolName}</h1>
            <p className="text-xs text-teal-100">
              Mode Kios Rahasia • Pesan hanya dapat dibaca oleh Guru BK
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setExitPin('');
            setExitErr('');
            setExitOpen(true);
          }}
          className="inline-flex items-center gap-2 rounded-lg border border-white/30 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20"
        >
          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Keluar Mode Kios (Guru BK)</span>
        </button>
      </header>

      <main className="mx-auto max-w-2xl p-6">
        {sentDone && (
          <div
            role="status"
            className="mb-5 flex items-center gap-3 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] p-4 text-sm font-medium text-[#065F46]"
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>
              Pesan & permohonan konselingmu berhasil dikirim secara rahasia. Guru BK akan menghubungimu sesuai waktu yang kamu pilih.
            </span>
          </div>
        )}

        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-xs">
          <h2 className="text-base font-bold text-[#0F172A]">Tulis Cerita atau Ajukan Jadwal Konseling</h2>
          <p className="mt-1 text-xs text-[#475569]">
            Kamu boleh menggunakan nama lengkap atau inisial yang mudah dikenali Guru BK beserta kelasmu.
          </p>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="kiosk-inbox-name" className={labelCls}>Nama / Inisial Siswa *</label>
                <input
                  id="kiosk-inbox-name"
                  required
                  className={inputCls}
                  placeholder="Nama lengkap atau inisial"
                  value={studentName}
                  onChange={(e) => {
                    setStudentName(e.target.value);
                    if (sentDone) setSentDone(false);
                  }}
                />
              </div>
              <div>
                <label htmlFor="kiosk-inbox-class" className={labelCls}>Kelas *</label>
                {classes.length > 0 ? (
                  <select
                    id="kiosk-inbox-class"
                    required
                    className={inputCls}
                    value={className}
                    onChange={(e) => setClassName(e.target.value)}
                  >
                    {classes.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="kiosk-inbox-class"
                    required
                    className={inputCls}
                    placeholder="Contoh: X-A"
                    value={className}
                    onChange={(e) => setClassName(e.target.value)}
                  />
                )}
              </div>
              <div>
                <label htmlFor="kiosk-inbox-cat" className={labelCls}>Topik / Kategori</label>
                <select
                  id="kiosk-inbox-cat"
                  className={inputCls}
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <option value="Curhat / Masalah Pribadi">Curhat / Masalah Pribadi</option>
                  <option value="Pertemanan / Perundungan (Bullying)">Pertemanan / Perundungan (Bullying)</option>
                  <option value="Kesulitan Belajar">Kesulitan Belajar</option>
                  <option value="Karier / Jurusan / Studi Lanjut">Karier / Jurusan / Studi Lanjut</option>
                  <option value="Keluarga">Keluarga</option>
                </select>
              </div>
              <div>
                <label htmlFor="kiosk-inbox-time" className={labelCls}>Waktu Konseling yang Diinginkan</label>
                <input
                  id="kiosk-inbox-time"
                  className={inputCls}
                  value={preferredTime}
                  onChange={(e) => setPreferredTime(e.target.value)}
                  placeholder="Misal: Istirahat ke-2 / Pulang sekolah"
                />
              </div>
            </div>

            <div>
              <label htmlFor="kiosk-inbox-msg" className={labelCls}>Cerita / Keluhan / Permohonan Jadwal *</label>
              <textarea
                id="kiosk-inbox-msg"
                required
                rows={5}
                className={inputCls}
                placeholder="Ceritakan hal yang ingin kamu diskusikan dengan Guru BK secara aman dan rahasia..."
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (sentDone) setSentDone(false);
                }}
              />
            </div>

            <div className="flex justify-end">
              <button type="submit" disabled={submitting} className={`${btnPrimary} px-5 py-2.5`}>
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Mengirim...' : 'Kirim ke Ruang BK'}</span>
              </button>
            </div>
          </form>
        </section>
      </main>

      <Modal
        open={exitOpen}
        onClose={() => setExitOpen(false)}
        title="Keluar dari Mode Kios Kotak Masalah"
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleConfirmExit} className="space-y-4">
          <p className="text-xs text-[#475569]">
            {pinHash
              ? 'Masukkan PIN 6 digit Guru BK untuk kembali ke halaman kerja.'
              : 'Konfirmasi bahwa Guru BK mengakhiri sesi Kotak Masalah siswa.'}
          </p>
          {pinHash && (
            <div>
              <label htmlFor="inbox-exit-pin" className={labelCls}>PIN Guru BK</label>
              <input
                id="inbox-exit-pin"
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
          {exitErr && (
            <p role="alert" className="text-xs font-medium text-[#DC2626]">
              {exitErr}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setExitOpen(false)} className={btnSecondary}>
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
