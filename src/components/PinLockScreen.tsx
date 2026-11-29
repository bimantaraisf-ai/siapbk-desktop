import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { formatInvokeError } from '../db/client';
import { isValidPinFormat } from '../lib/security';
import { btnPrimary, inputCls } from './ui';

export type PinScreenMode = 'setup' | 'unlock' | 'migrate_pin';

export function PinLockScreen({
  mode = 'unlock',
  schoolName,
  needsMigration = false,
  onSubmitPin,
}: {
  mode?: PinScreenMode;
  schoolName: string;
  needsMigration?: boolean;
  onSubmitPin: (pin: string) => Promise<void>;
}) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPin('');
    setConfirmPin('');
    setError('');
    inputRef.current?.focus();
  }, [mode]);

  const title =
    mode === 'setup'
      ? 'Atur PIN Brankas SI Guru BK'
      : mode === 'migrate_pin'
        ? 'Verifikasi PIN & Aktifkan Pengamanan'
        : 'Brankas Kerahasiaan BK';

  const subtitle =
    mode === 'setup'
      ? needsMigration
        ? 'Data lama ditemukan tanpa PIN. Buat PIN 6 digit untuk mengunci dan melindungi seluruh data konseli secara otomatis tanpa menghapus data lama.'
        : 'Buat PIN 6 digit untuk mengunci dan melindungi seluruh data bimbingan konseling di komputer ini.'
      : mode === 'migrate_pin'
        ? `${schoolName || 'SI Guru BK — Sistem Informasi Guru BK'} — Masukkan PIN 6 digit lama Anda untuk memverifikasi identitas dan melindungi data secara aman.`
        : `${schoolName || 'SI Guru BK — Sistem Informasi Guru BK'} — Masukkan PIN 6 digit untuk membuka kunci dan mengakses data konseli.`;

  const submitLabel =
    mode === 'setup'
      ? busy
        ? 'Menyiapkan Pengamanan Data...'
        : 'Buat PIN & Lindungi Data'
      : mode === 'migrate_pin'
        ? busy
          ? 'Memverifikasi & Melindungi...'
          : 'Verifikasi & Lindungi Data'
        : busy
          ? 'Membuka Brankas...'
          : 'Buka Aplikasi';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const cleanPin = pin.trim();
    if (!isValidPinFormat(cleanPin)) {
      setError('PIN harus terdiri dari tepat 6 digit angka.');
      return;
    }
    if (mode === 'setup' && cleanPin !== confirmPin.trim()) {
      setError('Konfirmasi PIN tidak cocok.');
      return;
    }

    setBusy(true);
    try {
      await onSubmitPin(cleanPin);
      setPin('');
      setConfirmPin('');
    } catch (err) {
      setError(
        formatInvokeError(err, 'PIN tidak sesuai atau gagal membuka kunci brankas data.'),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
      <section className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-8 shadow-xl">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F0FDFA] text-[#0F766E] ring-1 ring-[#99F6E4]">
          {mode === 'setup' ? (
            <KeyRound className="h-7 w-7" aria-hidden="true" />
          ) : (
            <Lock className="h-7 w-7" aria-hidden="true" />
          )}
        </div>
        <h1 className="text-center text-xl font-bold text-[#0F172A]">{title}</h1>
        <p className="mt-1.5 text-center text-sm leading-relaxed text-[#475569]">{subtitle}</p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="unlock-pin" className="mb-1.5 block text-xs font-semibold text-[#334155]">
              {mode === 'setup' ? 'Buat PIN Baru (6 Digit)' : 'PIN Keamanan (6 Digit)'}
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                id="unlock-pin"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={6}
                autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError('');
                }}
                placeholder="••••••"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'unlock-pin-error' : undefined}
                className={`${inputCls} pr-10 text-center text-lg tracking-[0.4em] tabular-nums`}
              />
              <button
                type="button"
                onClick={() => setShowPin((s) => !s)}
                aria-label={showPin ? 'Sembunyikan PIN' : 'Tampilkan PIN'}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-[#475569] hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-[#0F766E] focus-visible:outline-none"
              >
                {showPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {mode === 'setup' && (
            <div>
              <label htmlFor="setup-confirm-pin" className="mb-1.5 block text-xs font-semibold text-[#334155]">
                Konfirmasi PIN (6 Digit)
              </label>
              <input
                id="setup-confirm-pin"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={6}
                autoComplete="new-password"
                value={confirmPin}
                onChange={(e) => {
                  setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError('');
                }}
                placeholder="••••••"
                aria-invalid={Boolean(error)}
                className={`${inputCls} text-center text-lg tracking-[0.4em] tabular-nums`}
              />
            </div>
          )}

          {error && (
            <p id="unlock-pin-error" role="alert" className="text-xs font-medium text-[#DC2626]">
              {error}
            </p>
          )}

          <button type="submit" disabled={busy} className={`${btnPrimary} w-full py-2.5`}>
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{submitLabel}</span>
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-[#64748B]">
          {mode === 'setup' ? (
            'Simpan PIN dengan aman. Tanpa PIN dan berkas kunci pengaman (sigurubk.salt), berkas data yang dikunci tidak dapat dibuka kembali.'
          ) : (
            <>
              Pintasan kunci cepat kapan saja:{' '}
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">
                Ctrl + L
              </kbd>
            </>
          )}
        </p>
      </section>
    </main>
  );
}
