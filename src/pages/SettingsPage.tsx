import { useEffect, useState } from 'react';
import {
  Building2,
  FolderLock,
  Heart,
  Info,
  KeyRound,
  Lock,
  Moon,
  Plus,
  Save,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { BackupRestoreCard } from '../components/BackupRestoreCard';
import {
  Card,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import { changeDbPin, isTauriRuntime, type DbStatus, type SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import { updateHideDonationPref, updatePinHash, updateSchoolSettings } from '../db/queries';
import { imageFileToPngDataUrl } from '../lib/files';
import { hashPin, isValidPinFormat, verifyPin } from '../lib/security';
import type { SchoolEducationLevel } from '../data/bkInstruments';
import type { AppTheme } from '../lib/theme';
import type { CounselorEntry, NavKey, SchoolSettings } from '../types/models';

export function SettingsPage({
  db,
  dbStatus,
  settings,
  theme = 'light',
  onChangeTheme,
  onNavigate,
  onSettingsChanged,
  onLockNow,
  notify,
}: {
  db: SqlExecutor;
  dbStatus?: DbStatus | null;
  settings: SchoolSettings;
  theme?: AppTheme;
  onChangeTheme?: (next: AppTheme) => void;
  onNavigate?: (tab: NavKey) => void;
  onSettingsChanged: () => Promise<void>;
  onLockNow: () => void;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [form, setForm] = useState({
    department_name: settings.department_name,
    school_name: settings.school_name,
    npsn: settings.npsn,
    education_level: settings.education_level,
    address: settings.address,
    phone_email: settings.phone_email,
    logo_base64: settings.logo_base64,
    principal_name: settings.principal_name,
    principal_nip: settings.principal_nip,
    coordinator_name: settings.coordinator_name,
    counselor_name: settings.counselor_name,
    counselor_nip: settings.counselor_nip,
    auto_lock_minutes: settings.auto_lock_minutes,
    confirm_student_delete: settings.confirm_student_delete ?? 1,
    hide_sidebar_donation: settings.hide_sidebar_donation ?? 0,
    active_academic_year: settings.active_academic_year ?? '2025/2026',
  });

  const [counselors, setCounselors] = useState<CounselorEntry[]>(() => {
    try {
      return JSON.parse(settings.counselors_json || '[]') as CounselorEntry[];
    } catch {
      return [];
    }
  });
  const [saving, setSaving] = useState(false);

  // State brankas PIN
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinError, setPinError] = useState('');

  useEffect(() => {
    setForm({
      department_name: settings.department_name,
      school_name: settings.school_name,
      npsn: settings.npsn,
      education_level: settings.education_level,
      address: settings.address,
      phone_email: settings.phone_email,
      logo_base64: settings.logo_base64,
      principal_name: settings.principal_name,
      principal_nip: settings.principal_nip,
      coordinator_name: settings.coordinator_name,
      counselor_name: settings.counselor_name,
      counselor_nip: settings.counselor_nip,
      auto_lock_minutes: settings.auto_lock_minutes,
      confirm_student_delete: settings.confirm_student_delete ?? 1,
      hide_sidebar_donation: settings.hide_sidebar_donation ?? 0,
      active_academic_year: settings.active_academic_year ?? '2025/2026',
    });
    try {
      setCounselors(JSON.parse(settings.counselors_json || '[]') as CounselorEntry[]);
    } catch {
      setCounselors([]);
    }
  }, [settings]);

  async function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const pngDataUrl = await imageFileToPngDataUrl(file);
      setForm((prev) => ({ ...prev, logo_base64: pngDataUrl }));
      notify('info', 'Logo sekolah siap disimpan. Klik "Simpan Identitas Sekolah".');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal memproses gambar logo.'));
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!form.school_name.trim()) {
      notify('error', 'Nama sekolah wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      await updateSchoolSettings(db, {
        ...form,
        counselors_json: JSON.stringify(counselors.filter((c) => c.name.trim())),
      });
      await onSettingsChanged();
      notify('success', 'Identitas sekolah & pengaturan kop berhasil disimpan.');
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan pengaturan.'));
    } finally {
      setSaving(false);
    }
  }

  const tauriEncrypted = isTauriRuntime();
  const hasActivePin = tauriEncrypted || Boolean(settings.pin_hash);

  async function handleSavePin(e: React.FormEvent) {
    e.preventDefault();
    setPinError('');
    if (!isValidPinFormat(newPin)) {
      setPinError('PIN baru harus tepat 6 digit angka.');
      return;
    }
    if (newPin !== confirmPin) {
      setPinError('Konfirmasi PIN tidak cocok.');
      return;
    }
    try {
      if (tauriEncrypted) {
        if (!isValidPinFormat(currentPin)) {
          setPinError('Masukkan 6 digit PIN saat ini.');
          return;
        }
        await changeDbPin(currentPin, newPin);
      } else {
        if (settings.pin_hash) {
          const ok = await verifyPin(currentPin, settings.pin_hash);
          if (!ok) {
            setPinError('PIN lama tidak sesuai.');
            return;
          }
        }
        const hashed = await hashPin(newPin);
        await updatePinHash(db, hashed);
      }
      await onSettingsChanged();
      setCurrentPin('');
      setNewPin('');
      setConfirmPin('');
      notify(
        'success',
        tauriEncrypted
          ? 'PIN & kunci brankas data berhasil diperbarui.'
          : 'PIN keamanan 6 digit berhasil diperbarui.',
      );
    } catch (err) {
      setPinError(formatInvokeError(err, 'Gagal memperbarui PIN.'));
    }
  }

  async function handleDisablePin() {
    if (tauriEncrypted) return;
    setPinError('');
    if (settings.pin_hash) {
      const ok = await verifyPin(currentPin, settings.pin_hash);
      if (!ok) {
        setPinError('Masukkan PIN lama terlebih dahulu untuk menonaktifkan kunci.');
        return;
      }
    }
    await updatePinHash(db, '');
    await onSettingsChanged();
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
    notify('info', 'Kunci PIN dinonaktifkan.');
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Pengaturan Sekolah, Konselor & Brankas Keamanan"
        subtitle="Modul 1 — Data kop otomatis terpasang pada RPL, Prota/Promes, dan seluruh dokumen resmi."
        actions={
          hasActivePin ? (
            <button type="button" onClick={onLockNow} className={btnSecondary}>
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>Kunci Layar (Ctrl+L)</span>
            </button>
          ) : null
        }
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <form onSubmit={handleSaveSettings} className="space-y-6 xl:col-span-2">
          <Card className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#0F172A]">1.1 Identitas Kop Sekolah & Pejabat</h2>
              </div>
              <StatusBadge tone="teal">Otomatis di Kop Word & PDF</StatusBadge>
            </div>

            <div className="mb-5 flex flex-wrap items-center gap-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
              {form.logo_base64 ? (
                <img
                  src={form.logo_base64}
                  alt="Logo sekolah"
                  className="h-16 w-16 rounded-lg border border-[#E2E8F0] bg-white object-contain p-1"
                />
              ) : (
                <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-[#CBD5E1] bg-white text-xs text-[#64748B]">
                  Tanpa Logo
                </div>
              )}
              <div className="flex-1">
                <p className="text-sm font-semibold text-[#0F172A]">Logo Sekolah / Instansi</p>
                <p className="text-xs text-[#475569]">
                  Format PNG/JPG/SVG (otomatis disesuaikan ukurannya untuk aplikasi & dokumen cetak).
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <label className={`${btnSecondary} cursor-pointer text-xs`}>
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Pilih File Logo</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      onChange={handleLogoChange}
                      className="sr-only"
                    />
                  </label>
                  {form.logo_base64 && (
                    <button
                      type="button"
                      onClick={() => setForm((p) => ({ ...p, logo_base64: '' }))}
                      className="text-xs font-medium text-[#DC2626] hover:underline"
                    >
                      Hapus Logo
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="dept-name" className={labelCls}>Instansi / Dinas Pendidikan</label>
                <input
                  id="dept-name"
                  className={inputCls}
                  value={form.department_name}
                  onChange={(e) => setForm({ ...form, department_name: e.target.value })}
                  placeholder="Contoh: Pemerintah Provinsi DIY — Dinas Pendidikan, Pemuda dan Olahraga"
                />
              </div>

              <div>
                <label htmlFor="school-name" className={labelCls}>Nama Sekolah *</label>
                <input
                  id="school-name"
                  required
                  className={inputCls}
                  value={form.school_name}
                  onChange={(e) => setForm({ ...form, school_name: e.target.value })}
                  placeholder="SMA Negeri 1 ..."
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="npsn" className={labelCls}>NPSN</label>
                  <input
                    id="npsn"
                    className={`${inputCls} tabular-nums`}
                    value={form.npsn}
                    onChange={(e) => setForm({ ...form, npsn: e.target.value })}
                    placeholder="2040xxxx"
                  />
                </div>
                <div>
                  <label htmlFor="edu-level" className={labelCls}>Jenjang</label>
                  <select
                    id="edu-level"
                    className={inputCls}
                    value={form.education_level}
                    onChange={(e) =>
                      setForm({ ...form, education_level: e.target.value as SchoolEducationLevel })
                    }
                  >
                    <option value="SMP">SMP / MTs</option>
                    <option value="SMA">SMA</option>
                    <option value="MA">MA (Madrasah Aliyah)</option>
                    <option value="SMK">SMK / MAK</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="active-academic-year" className={labelCls}>Tahun Pelajaran Aktif</label>
                <input
                  id="active-academic-year"
                  className={`${inputCls} tabular-nums`}
                  value={form.active_academic_year}
                  onChange={(e) => setForm({ ...form, active_academic_year: e.target.value })}
                  placeholder="2025/2026"
                />
              </div>

              <div>
                <label htmlFor="school-addr" className={labelCls}>Alamat Sekolah</label>
                <input
                  id="school-addr"
                  className={inputCls}
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  placeholder="Jl. Pendidikan No. 1, Kab./Kota"
                />
              </div>

              <div>
                <label htmlFor="school-contact" className={labelCls}>Telepon / Email / Laman</label>
                <input
                  id="school-contact"
                  className={inputCls}
                  value={form.phone_email}
                  onChange={(e) => setForm({ ...form, phone_email: e.target.value })}
                  placeholder="(0274) 512345 • bk@sekolah.sch.id"
                />
              </div>

              <div>
                <label htmlFor="principal-name" className={labelCls}>Nama Kepala Sekolah</label>
                <input
                  id="principal-name"
                  className={inputCls}
                  value={form.principal_name}
                  onChange={(e) => setForm({ ...form, principal_name: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="principal-nip" className={labelCls}>NIP Kepala Sekolah</label>
                <input
                  id="principal-nip"
                  className={`${inputCls} tabular-nums`}
                  value={form.principal_nip}
                  onChange={(e) => setForm({ ...form, principal_nip: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="coord-name" className={labelCls}>Koordinator BK</label>
                <input
                  id="coord-name"
                  className={inputCls}
                  value={form.coordinator_name}
                  onChange={(e) => setForm({ ...form, coordinator_name: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="lock-minutes" className={labelCls}>Kunci Otomatis Saat Idle</label>
                <select
                  id="lock-minutes"
                  className={inputCls}
                  value={form.auto_lock_minutes}
                  onChange={(e) => setForm({ ...form, auto_lock_minutes: Number(e.target.value) })}
                >
                  <option value={0}>Nonaktif</option>
                  <option value={3}>3 Menit</option>
                  <option value={5}>5 Menit</option>
                  <option value={10}>10 Menit</option>
                </select>
              </div>

              <div>
                <label htmlFor="counselor-name" className={labelCls}>Nama Guru BK Utama (Pengguna Aktif)</label>
                <input
                  id="counselor-name"
                  className={inputCls}
                  value={form.counselor_name}
                  onChange={(e) => setForm({ ...form, counselor_name: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="counselor-nip" className={labelCls}>NIP Guru BK Utama</label>
                <input
                  id="counselor-nip"
                  className={`${inputCls} tabular-nums`}
                  value={form.counselor_nip}
                  onChange={(e) => setForm({ ...form, counselor_nip: e.target.value })}
                />
              </div>

              <div className="sm:col-span-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5">
                <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-[#0F172A]">
                  <input
                    type="checkbox"
                    checked={(form.confirm_student_delete ?? 1) === 1}
                    onChange={(e) =>
                      setForm({ ...form, confirm_student_delete: e.target.checked ? 1 : 0 })
                    }
                    className="h-4 w-4 accent-[#0F766E]"
                  />
                  <span>
                    Tampilkan dialog konfirmasi sebelum menghapus data siswa (nonaktifkan jika ingin langsung menghapus)
                  </span>
                </label>
              </div>
            </div>

            <div className="mt-6 border-t border-[#E2E8F0] pt-4">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">Daftar Guru BK & Kelas Binaan</h3>
                  <p className="text-xs text-[#475569]">Opsional untuk pembagian rombel binaan tim BK sekolah.</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setCounselors((prev) => [
                      ...prev,
                      { id: String(Date.now()), name: '', nip: '', classes: '' },
                    ])
                  }
                  className={btnSecondary}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tambah Guru BK</span>
                </button>
              </div>

              {counselors.length > 0 && (
                <div className="space-y-2">
                  {counselors.map((item, idx) => (
                    <div key={item.id} className="grid grid-cols-1 gap-2 rounded-lg border border-[#E2E8F0] p-2.5 sm:grid-cols-12">
                      <input
                        aria-label={`Nama Guru BK ${idx + 1}`}
                        className={`${inputCls} sm:col-span-4`}
                        placeholder="Nama Lengkap & Gelar"
                        value={item.name}
                        onChange={(e) =>
                          setCounselors((prev) =>
                            prev.map((c) => (c.id === item.id ? { ...c, name: e.target.value } : c)),
                          )
                        }
                      />
                      <input
                        aria-label={`NIP Guru BK ${idx + 1}`}
                        className={`${inputCls} tabular-nums sm:col-span-3`}
                        placeholder="NIP / NUPTK"
                        value={item.nip}
                        onChange={(e) =>
                          setCounselors((prev) =>
                            prev.map((c) => (c.id === item.id ? { ...c, nip: e.target.value } : c)),
                          )
                        }
                      />
                      <input
                        aria-label={`Kelas Binaan ${idx + 1}`}
                        className={`${inputCls} sm:col-span-4`}
                        placeholder="Kelas Binaan (mis. X-A, X-B, X-C)"
                        value={item.classes}
                        onChange={(e) =>
                          setCounselors((prev) =>
                            prev.map((c) => (c.id === item.id ? { ...c, classes: e.target.value } : c)),
                          )
                        }
                      />
                      <button
                        type="button"
                        onClick={() => setCounselors((prev) => prev.filter((c) => c.id !== item.id))}
                        aria-label={`Hapus Guru BK ${idx + 1}`}
                        className="flex items-center justify-center rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-2 text-[#B91C1C] hover:bg-[#FEE2E2] sm:col-span-1"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end">
              <button type="submit" disabled={saving} className={btnPrimary}>
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{saving ? 'Menyimpan...' : 'Simpan Identitas Sekolah'}</span>
              </button>
            </div>
          </Card>
        </form>

        <div className="space-y-6">
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#0F172A]">1.2 PIN Keamanan & Panic Lock</h2>
              </div>
              <StatusBadge tone={hasActivePin ? 'success' : 'warning'}>
                {tauriEncrypted ? 'Enkripsi Aktif' : hasActivePin ? 'PIN Aktif' : 'Belum Diatur'}
              </StatusBadge>
            </div>
            <p className="text-xs leading-relaxed text-[#475569]">
              {tauriEncrypted
                ? 'Melindungi brankas data & kerahasiaan konseli, kunci otomatis saat tidak digunakan, dan pintasan '
                : 'Melindungi asas kerahasiaan konseli dengan PIN keamanan, kunci otomatis saat tidak digunakan, dan pintasan '}
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 font-mono">Ctrl+L</kbd>.
            </p>

            <form onSubmit={handleSavePin} className="mt-4 space-y-3">
              {hasActivePin && (
                <div>
                  <label htmlFor="old-pin" className={labelCls}>PIN Saat Ini</label>
                  <input
                    id="old-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    className={`${inputCls} tabular-nums`}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6 digit PIN lama"
                  />
                </div>
              )}
              <div>
                <label htmlFor="new-pin" className={labelCls}>PIN Baru (6 Digit Angka)</label>
                <input
                  id="new-pin"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  className={`${inputCls} tabular-nums`}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Contoh: 123456"
                />
              </div>
              <div>
                <label htmlFor="confirm-pin" className={labelCls}>Konfirmasi PIN Baru</label>
                <input
                  id="confirm-pin"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  className={`${inputCls} tabular-nums`}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Ulangi 6 digit PIN"
                />
              </div>
              {pinError && (
                <p role="alert" className="text-xs font-medium text-[#DC2626]">
                  {pinError}
                </p>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                <button type="submit" className={`${btnPrimary} flex-1`}>
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>{hasActivePin ? 'Ubah PIN' : 'Aktifkan PIN'}</span>
                </button>
                {!tauriEncrypted && settings.pin_hash && (
                  <button type="button" onClick={handleDisablePin} className={btnDanger}>
                    Nonaktifkan
                  </button>
                )}
              </div>
            </form>
          </Card>

          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {theme === 'dark' ? (
                  <Moon className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
                ) : (
                  <Sun className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
                )}
                <h2 className="text-base font-semibold text-[#0F172A]">1.3 Tampilan Tema & Antarmuka</h2>
              </div>
              <StatusBadge tone="teal">{theme === 'dark' ? 'Gelap' : 'Terang'}</StatusBadge>
            </div>

            {onChangeTheme && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onChangeTheme('light')}
                  className={theme === 'light' ? btnPrimary : btnSecondary}
                >
                  <Sun className="h-4 w-4" aria-hidden="true" />
                  <span>Tema Terang</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeTheme('dark')}
                  className={theme === 'dark' ? btnPrimary : btnSecondary}
                >
                  <Moon className="h-4 w-4" aria-hidden="true" />
                  <span>Tema Gelap</span>
                </button>
              </div>
            )}

            <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs text-[#334155]">
              <input
                type="checkbox"
                checked={form.hide_sidebar_donation === 1}
                onChange={async (e) => {
                  const hidden = e.target.checked;
                  setForm((p) => ({ ...p, hide_sidebar_donation: hidden ? 1 : 0 }));
                  await updateHideDonationPref(db, hidden);
                  await onSettingsChanged();
                  notify(
                    'info',
                    hidden
                      ? 'Tombol Donasi di sisi kiri disembunyikan (tetap ada di menu Tentang Aplikasi).'
                      : 'Tombol Donasi di sisi kiri ditampilkan kembali.',
                  );
                }}
                className="mt-0.5 h-4 w-4 accent-[#0F766E]"
              />
              <span>
                Sembunyikan tombol <strong>Donasi</strong> di sidebar kiri (informasi donasi tetap dapat diakses melalui halaman Tentang Aplikasi).
              </span>
            </label>
          </Card>

          <Card className="p-5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderLock className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#0F172A]">Pembaruan Aman & Penyimpanan Data</h2>
              </div>
              <StatusBadge tone="success">
                v{dbStatus?.appVersion ?? '0.1.0'} • Struktur v{dbStatus?.schemaVersion ?? 5}
              </StatusBadge>
            </div>
            <p className="text-xs leading-relaxed text-[#475569]">
              Data dan preferensi aplikasi tersimpan terpisah di folder data pengguna ({dbStatus?.dbDir || 'AppData'}), sehingga pembaruan aplikasi tidak menghapus data. Buat cadangan sebelum memperbarui aplikasi pada kartu di bawah.
            </p>
            {onNavigate && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => onNavigate('tentang')} className={btnSecondary}>
                  <Info className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tentang Aplikasi & Panduan Update</span>
                </button>
                <button type="button" onClick={() => onNavigate('tentang')} className={btnSecondary}>
                  <Heart className="h-3.5 w-3.5 text-[#DC2626]" aria-hidden="true" />
                  <span>Info Developer & Donasi</span>
                </button>
              </div>
            )}
          </Card>
        </div>
      </div>

      <BackupRestoreCard db={db} onRestored={onSettingsChanged} notify={notify} />
    </div>
  );
}
