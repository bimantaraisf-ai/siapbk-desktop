import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  FolderLock,
  Heart,
  Info,
  RefreshCw,
  ShieldCheck,
  SunMoon,
} from 'lucide-react';
import {
  Card,
  SectionHeader,
  StatusBadge,
  btnPrimary,
  btnSecondary,
} from '../components/ui';
import { isTauriRuntime, type DbStatus, type SqlExecutor } from '../db/client';
import { updateHideDonationPref } from '../db/queries';
import { exportLocalBackup } from '../lib/backup';
import type { AppTheme } from '../lib/theme';
import type { NavKey, SchoolSettings } from '../types/models';

export function AboutPage({
  db,
  dbStatus,
  settings,
  theme,
  onChangeTheme,
  onSettingsChanged,
  onNavigate,
  notify,
  focusDonation = false,
}: {
  db: SqlExecutor;
  dbStatus: DbStatus | null;
  settings: SchoolSettings;
  theme: AppTheme;
  onChangeTheme: (next: AppTheme) => void;
  onSettingsChanged: () => Promise<void>;
  onNavigate: (tab: NavKey) => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
  focusDonation?: boolean;
}) {
  const tauriMode = isTauriRuntime();
  const appVersion = dbStatus?.appVersion || '0.1.0';
  const schemaVersion = dbStatus?.schemaVersion || 5;
  const dbDir = dbStatus?.dbDir || 'Folder Data Aplikasi Pengguna';
  const hideSidebarDonation = (settings.hide_sidebar_donation ?? 0) === 1;

  const [backingUp, setBackingUp] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [togglingHide, setTogglingHide] = useState(false);

  async function handleQuickBackupBeforeUpdate() {
    if (!tauriMode) {
      onNavigate('pengaturan');
      notify('info', 'Pada mode peramban web, silakan ekspor berkas cadangan aman melalui menu Pengaturan.');
      return;
    }
    const dateTag = new Date().toISOString().slice(0, 10);
    const targetPath = await save({
      defaultPath: `sigurubk-backup-praupdate-${dateTag}.sigurubk`,
      filters: [{ name: 'Cadangan Terenkripsi SI Guru BK', extensions: ['sigurubk'] }],
    });
    if (!targetPath) return;
    setBackingUp(true);
    try {
      await exportLocalBackup(targetPath);
      notify('success', 'Cadangan pra-update (.sigurubk) berhasil dibuat. Aplikasi siap diperbarui dengan aman.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal membuat cadangan pra-update.');
    } finally {
      setBackingUp(false);
    }
  }

  async function handleToggleHideDonation(hidden: boolean) {
    setTogglingHide(true);
    try {
      await updateHideDonationPref(db, hidden);
      await onSettingsChanged();
      notify(
        'info',
        hidden
          ? 'Tombol Donasi di sisi kiri disembunyikan. Bagian Donasi tetap tersedia di halaman Tentang Aplikasi.'
          : 'Tombol Donasi di sisi kiri ditampilkan kembali.',
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan preferensi tampilan.');
    } finally {
      setTogglingHide(false);
    }
  }

  function handleCopySupportNote() {
    const text = `Dukungan Pengembangan SI Guru BK v${appVersion} — ${settings.school_name}`;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedNote(true);
      notify('success', 'Informasi referensi dukungan berhasil disalin.');
      setTimeout(() => setCopiedNote(false), 1800);
    });
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Tentang Aplikasi, Pembaruan Aman & Donasi"
        subtitle="Informasi versi resmi SI Guru BK, pemisahan penyimpanan data saat update, serta informasi pengembang dan dukungan sukarela."
        actions={
          <button
            type="button"
            onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            className={btnSecondary}
          >
            <SunMoon className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <span>Tema: {theme === 'dark' ? 'Gelap' : 'Terang'}</span>
          </button>
        }
      />

      {/* Info Aplikasi & Pengembang */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0F766E] text-white">
                <Info className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#0F172A]">SI Guru BK</h2>
                <p className="text-xs text-[#475569]">Sistem Informasi Guru Bimbingan & Konseling</p>
              </div>
            </div>
            <StatusBadge tone="teal">Versi Resmi v{appVersion}</StatusBadge>
          </div>

          <dl className="mt-4 space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Nomor Versi Aplikasi:</dt>
              <dd className="font-semibold text-[#0F172A] tabular-nums">v{appVersion}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Versi Struktur Data:</dt>
              <dd className="font-semibold text-[#0F172A] tabular-nums">Struktur v{schemaVersion} (Terkunci Aman)</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Pengembang:</dt>
              <dd className="font-semibold text-[#0F172A]">Tim Pengembang SI Guru BK</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-[#64748B]">Sistem Keamanan:</dt>
              <dd className="font-semibold text-[#0F766E]">Bekerja Tanpa Internet • Kunci Keamanan Ganda</dd>
            </div>
            <div className="pt-1">
              <dt className="text-[#64748B]">Lokasi Data Pengguna (Terpisah dari Installer):</dt>
              <dd className="mt-1 break-all rounded border border-[#E2E8F0] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#0F172A]">
                {dbDir}
              </dd>
            </div>
          </dl>
        </Card>

        {/* Panduan Update Aman Tanpa Menghapus Data */}
        <Card className="p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FolderLock className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
              <h2 className="text-base font-bold text-[#0F172A]">Update Aplikasi Tanpa Hapus Data</h2>
            </div>
            <StatusBadge tone="success">Data Aman</StatusBadge>
          </div>

          <p className="mt-2.5 text-xs leading-relaxed text-[#475569]">
            Berkas data terlindungi (<code className="font-mono">sigurubk.db</code> &{' '}
            <code className="font-mono">sigurubk.salt</code>) disimpan di folder data pengguna terpisah dari folder instalasi program. Memasang versi baru tidak menghapus data siswa, asesmen, konseling, kotak masalah, atau pengaturan.
          </p>

          <ol className="mt-3 space-y-1.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
            <li>1. Klik <strong>Cadangkan Sebelum Pembaruan</strong> di bawah untuk menyimpan salinan aman <code className="font-mono">.sigurubk</code>.</li>
            <li>2. Tutup jendela aplikasi SI Guru BK sepenuhnya sebelum menjalankan pemasang versi terbaru.</li>
            <li>3. Jalankan pemasang pembaruan seperti biasa — folder data pengguna tetap utuh.</li>
            <li>4. Buka aplikasi baru dan masukkan PIN 6 digit; penyesuaian struktur tabel terbaru berjalan otomatis dan aman.</li>
          </ol>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={backingUp}
              onClick={() => void handleQuickBackupBeforeUpdate()}
              className={btnPrimary}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{backingUp ? 'Membuat Cadangan...' : 'Cadangkan Sebelum Pembaruan'}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('pengaturan')}
              className={btnSecondary}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Buka Cadangan & Google Drive</span>
            </button>
          </div>
        </Card>
      </div>

      {/* Bagian Donasi Developer */}
      <Card
        className={`p-5 ${focusDonation ? 'ring-2 ring-[#0F766E]/40' : ''}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#FEF2F2] text-[#DC2626]">
                <Heart className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#0F172A]">Donasi Developer & Dukungan Sukarela</h2>
                <p className="text-xs text-[#475569]">
                  Gratis digunakan oleh seluruh Guru BK tanpa iklan, tanpa langganan wajib, dan seluruh fitur tetap terbuka.
                </p>
              </div>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-[#334155]">
              Apabila <strong>SI Guru BK</strong> bermanfaat membantu administrasi layanan BK, asesmen AKPD/Sosiometri, dan pelaporan di sekolah Anda, Anda dapat memberikan dukungan sukarela bagi pengembangan serta pemeliharaan versi Windows berikutnya.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={handleCopySupportNote} className={btnSecondary}>
              {copiedNote ? (
                <Check className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{copiedNote ? 'Info Disalin' : 'Salin Info Versi & Dukungan'}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs text-[#334155]">
            <ShieldCheck className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
            <span>
              Preferensi tombol cepat <strong>Donasi</strong> di sidebar kiri (halaman Tentang Aplikasi ini tetap selalu memiliki bagian Donasi):
            </span>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#0F172A]">
            <input
              type="checkbox"
              disabled={togglingHide}
              checked={hideSidebarDonation}
              onChange={(e) => void handleToggleHideDonation(e.target.checked)}
              className="h-4 w-4 accent-[#0F766E]"
            />
            <span>Sembunyikan tombol Donasi di sisi kiri</span>
          </label>
        </div>

        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => onNavigate('pengaturan')}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline"
          >
            <span>Kelola keamanan, tema, dan cadangan selengkapnya di Pengaturan</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </Card>
    </div>
  );
}
