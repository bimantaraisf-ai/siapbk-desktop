import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { verifyPin } from '../lib/security';
import { btnPrimary, inputCls } from './ui';

export function PinLockScreen({
  schoolName,
  pinHash,
  onUnlock,
}: {
  schoolName: string;
  pinHash: string;
  onUnlock: () => void;
}) {
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setChecking(true);
    try {
      const ok = await verifyPin(pin.trim(), pinHash);
      if (ok) {
        setPin('');
        onUnlock();
      } else {
        setError('PIN tidak sesuai. Periksa kembali 6 digit PIN Guru BK Anda.');
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
      <section className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-8 shadow-xl">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F0FDFA] text-[#0F766E] ring-1 ring-[#99F6E4]">
          <Lock className="h-7 w-7" aria-hidden="true" />
        </div>
        <h1 className="text-center text-xl font-bold text-[#0F172A]">Brankas Kerahasiaan BK</h1>
        <p className="mt-1.5 text-center text-sm text-[#475569]">
          {schoolName || 'SiapBK Desktop'} — Masukkan PIN 6 digit untuk membuka data konseli.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="unlock-pin" className="mb-1.5 block text-xs font-semibold text-[#334155]">
              PIN Keamanan (6 Digit)
            </label>
            <div className="relative">
              <input
                ref={inputRef}
                id="unlock-pin"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={6}
                autoComplete="current-password"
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
            {error && (
              <p id="unlock-pin-error" role="alert" className="mt-1.5 text-xs font-medium text-[#DC2626]">
                {error}
              </p>
            )}
          </div>

          <button type="submit" disabled={checking} className={`${btnPrimary} w-full py-2.5`}>
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{checking ? 'Memverifikasi...' : 'Buka Aplikasi'}</span>
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-[#64748B]">
          Pintasan kunci cepat kapan saja: <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">Ctrl + L</kbd>
        </p>
      </section>
    </main>
  );
}
