import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, KeyRound, Lock, Play, ShieldCheck } from 'lucide-react';
import { formatInvokeError } from '../db/client';
import { isValidPinFormat } from '../lib/security';
import { btnDanger, btnPrimary, btnSecondary, inputCls } from './ui';

export type PinScreenMode = 'setup' | 'unlock' | 'migrate_pin';

function computePinBackoffSeconds(failures: number): number {
  if (failures < 5) return 0;
  return Math.min(300, 15 * 2 ** (failures - 5));
}

export function PinLockScreen({
  mode = 'unlock',
  schoolName,
  needsMigration = false,
  onSubmitPin,
  onResetVault,
  onEnterDemoMode,
}: {
  mode?: PinScreenMode;
  schoolName: string;
  needsMigration?: boolean;
  onSubmitPin: (pin: string) => Promise<void>;
  onResetVault?: () => Promise<void>;
  onEnterDemoMode?: () => Promise<void>;
}) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownSecs, setCooldownSecs] = useState(0);
  const [showResetPanel, setShowResetPanel] = useState(false);
  const [resetAck, setResetAck] = useState(false);
  const [resetPhrase, setResetPhrase] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPin('');
    setConfirmPin('');
    setError('');
    setShowResetPanel(false);
    setResetAck(false);
    setResetPhrase('');
    inputRef.current?.focus();
  }, [mode]);

  useEffect(() => {
    if (cooldownSecs <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSecs((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSecs]);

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
    if (cooldownSecs > 0) return;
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
      setFailedAttempts(0);
      setCooldownSecs(0);
      setPin('');
      setConfirmPin('');
    } catch (err) {
      if (mode !== 'setup') {
        const nextFailures = failedAttempts + 1;
        setFailedAttempts(nextFailures);
        const waitSecs = computePinBackoffSeconds(nextFailures);
        if (waitSecs > 0) {
          setCooldownSecs(waitSecs);
        }
      }
      setError(
        formatInvokeError(err, 'PIN tidak sesuai atau gagal membuka kunci brankas data.'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResetVaultConfirm() {
    if (!onResetVault || !resetAck || resetPhrase.trim().toUpperCase() !== 'RESET') return;
    setResetBusy(true);
    setError('');
    try {
      await onResetVault();
      setFailedAttempts(0);
      setCooldownSecs(0);
      setShowResetPanel(false);
      setResetAck(false);
      setResetPhrase('');
    } catch (err) {
      setError(formatInvokeError(err, 'Gagal mereset brankas data lokal.'));
    } finally {
      setResetBusy(false);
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
                disabled={busy || cooldownSecs > 0}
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

          {cooldownSecs > 0 && (
            <p
              role="status"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"
            >
              Terlalu banyak percobaan PIN salah ({failedAttempts}x). Tunggu{' '}
              <span className="font-bold tabular-nums">{cooldownSecs}</span> detik sebelum mencoba lagi.
            </p>
          )}

          {error && (
            <p id="unlock-pin-error" role="alert" className="text-xs font-medium text-[#DC2626]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || cooldownSecs > 0}
            className={`${btnPrimary} w-full py-2.5`}
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{cooldownSecs > 0 ? `Tunggu ${cooldownSecs} dtk...` : submitLabel}</span>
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

        {onEnterDemoMode && (
          <div className="mt-4 border-t border-slate-200 pt-3">
            <button
              type="button"
              onClick={() => void onEnterDemoMode()}
              disabled={busy || resetBusy}
              className={`${btnSecondary} w-full py-2 text-xs`}
            >
              <Play className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              <span>Coba Mode Demo (Presentasi Tanpa Mengubah Brankas Asli)</span>
            </button>
          </div>
        )}

        {mode !== 'setup' && onResetVault && (
          <div className="mt-4 border-t border-slate-200 pt-3 text-center">
            <button
              type="button"
              onClick={() => {
                setShowResetPanel((prev) => !prev);
                setResetAck(false);
                setResetPhrase('');
              }}
              className="text-xs font-medium text-[#64748B] underline-offset-2 hover:text-[#DC2626] hover:underline"
            >
              {showResetPanel ? 'Tutup Opsi Reset Brankas' : 'Lupa PIN / Reset Brankas?'}
            </button>

            {showResetPanel && (
              <div className="mt-3 space-y-3 rounded-xl border border-red-200 bg-red-50/70 p-3.5 text-left text-xs text-[#0F172A]">
                <div className="flex items-start gap-2 text-[#991B1B]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="leading-relaxed">
                    <strong>Peringatan:</strong> Reset brankas akan{' '}
                    <strong>menghapus permanen</strong> berkas{' '}
                    <code className="font-mono">sigurubk.db</code> dan{' '}
                    <code className="font-mono">sigurubk.salt</code> lokal di komputer ini. Data
                    tidak dapat dipulihkan kecuali Anda memiliki berkas cadangan{' '}
                    <code className="font-mono">.sigurubk</code>.
                  </p>
                </div>
                <label className="flex cursor-pointer items-start gap-2 text-[#334155]">
                  <input
                    type="checkbox"
                    checked={resetAck}
                    onChange={(e) => setResetAck(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#DC2626] focus:ring-[#DC2626]"
                  />
                  <span>Saya memahami seluruh data lokal akan dihapus permanen.</span>
                </label>
                <div>
                  <label htmlFor="reset-vault-phrase" className="mb-1 block font-semibold text-[#334155]">
                    Ketik <span className="font-mono text-[#DC2626]">RESET</span> untuk konfirmasi:
                  </label>
                  <input
                    id="reset-vault-phrase"
                    type="text"
                    value={resetPhrase}
                    onChange={(e) => setResetPhrase(e.target.value)}
                    placeholder="RESET"
                    className={`${inputCls} text-xs`}
                  />
                </div>
                <button
                  type="button"
                  disabled={resetBusy || !resetAck || resetPhrase.trim().toUpperCase() !== 'RESET'}
                  onClick={() => void handleResetVaultConfirm()}
                  className={`${btnDanger} w-full py-2 text-xs`}
                >
                  {resetBusy ? 'Menghapus Brankas...' : 'Hapus Permanen & Reset Brankas'}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
