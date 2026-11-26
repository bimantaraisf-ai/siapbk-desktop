import { useEffect, useState } from 'react';
import {
  Building2,
  Download,
  KeyRound,
  Lock,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  Card,
  Modal,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import { changeDbPin, isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  exportAllTables,
  restoreAllTables,
  updatePinHash,
  updateSchoolSettings,
  type BackupSnapshot,
} from '../db/queries';
import {
  imageFileToPngDataUrl,
  pickAndReadTextFile,
  saveTextFile,
} from '../lib/files';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  hashPin,
  isValidPinFormat,
  verifyPin,
} from '../lib/security';
import type { CounselorEntry, SchoolSettings } from '../types/models';

export function SettingsPage({
  db,
  settings,
  onSettingsChanged,
  onLockNow,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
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

  // Modal backup / restore terenkripsi
  const [backupMode, setBackupMode] = useState<'export' | 'restore' | null>(null);
  const [backupPassword, setBackupPassword] = useState('');
  const [restoreText, setRestoreText] = useState('');
  const [restoreFileName, setRestoreFileName] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);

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
      notify('error', err instanceof Error ? err.message : 'Gagal memproses gambar logo.');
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
      notify('success', 'Identitas sekolah & pengaturan kop berhasil disimpan ke SQLite.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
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
          ? 'PIN & kunci enkripsi SQLCipher berhasil diperbarui.'
          : 'PIN keamanan 6 digit berhasil diperbarui.',
      );
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Gagal memperbarui PIN.');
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

  async function startRestorePicker() {
    const picked = await pickAndReadTextFile({ name: 'Cadangan SiapBK', extensions: ['siapbk'] });
    if (!picked) return;
    setRestoreFileName(picked.name);
    setRestoreText(picked.text);
    setBackupPassword('');
    setBackupMode('restore');
  }

  async function handleBackupSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBackupBusy(true);
    try {
      if (backupMode === 'export') {
        const snapshot = await exportAllTables(db);
        const encrypted = await encryptBackupPayload(snapshot, backupPassword);
        const dateTag = new Date().toISOString().slice(0, 10);
        const saved = await saveTextFile(`siapbk-backup-${dateTag}.siapbk`, encrypted, {
          name: 'Cadangan Terenkripsi SiapBK',
          extensions: ['siapbk'],
        });
        if (saved) {
          notify('success', `Cadangan terenkripsi berhasil disimpan (${saved}).`);
          setBackupMode(null);
          setBackupPassword('');
        }
      } else if (backupMode === 'restore') {
        const snapshot = await decryptBackupPayload<BackupSnapshot>(restoreText, backupPassword);
        await restoreAllTables(db, snapshot);
        await onSettingsChanged();
        notify('success', 'Database berhasil dipulihkan dari file .siapbk.');
        setBackupMode(null);
        setBackupPassword('');
        setRestoreText('');
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Proses cadangan gagal.');
    } finally {
      setBackupBusy(false);
    }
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
                  Format PNG/JPG/SVG (otomatis dikonversi ke PNG ukuran ringkas untuk SQLite & dokumen).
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
                      setForm({ ...form, education_level: e.target.value as 'SMP' | 'SMA' })
                    }
                  >
                    <option value="SMP">SMP / MTs</option>
                    <option value="SMA">SMA / SMK / MA</option>
                  </select>
                </div>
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
                ? 'Melindungi enkripsi penuh database SQLCipher (Argon2id) & kerahasiaan konseli, auto-lock saat idle, dan pintasan '
                : 'Melindungi asas kerahasiaan konseli dengan hash SHA-256 lokal, auto-lock saat idle, dan pintasan '}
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
            <h2 className="text-base font-semibold text-[#0F172A]">1.3 Backup & Restore (.siapbk)</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#475569]">
              Ekspor seluruh database SQLite lokal menjadi satu berkas terenkripsi AES-256-GCM untuk disimpan di flashdisk atau dipindah ke komputer lain.
            </p>
            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setBackupPassword('');
                  setBackupMode('export');
                }}
                className={btnPrimary}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Ekspor Cadangan Terenkripsi (.siapbk)</span>
              </button>
              <button type="button" onClick={startRestorePicker} className={btnSecondary}>
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Pulihkan dari Berkas .siapbk</span>
              </button>
            </div>
          </Card>
        </div>
      </div>

      <Modal
        open={backupMode !== null}
        onClose={() => setBackupMode(null)}
        title={backupMode === 'export' ? 'Buat Kata Sandi Cadangan (.siapbk)' : `Pulihkan Cadangan (${restoreFileName})`}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleBackupSubmit} className="space-y-4">
          <p className="text-xs leading-relaxed text-[#475569]">
            {backupMode === 'export'
              ? 'Berkas cadangan akan dienkripsi menggunakan AES-256-GCM. Simpan kata sandi ini dengan aman karena tidak dapat dipulihkan jika lupa.'
              : 'Memulihkan cadangan akan mengganti seluruh data saat ini dengan isi berkas .siapbk yang dipilih. Masukkan kata sandi pembuka berkas.'}
          </p>
          <div>
            <label htmlFor="backup-pass" className={labelCls}>Kata Sandi Enkripsi (min. 4 karakter)</label>
            <input
              id="backup-pass"
              type="password"
              required
              minLength={4}
              className={inputCls}
              value={backupPassword}
              onChange={(e) => setBackupPassword(e.target.value)}
              placeholder="Masukkan kata sandi cadangan..."
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setBackupMode(null)} className={btnSecondary}>
              Batal
            </button>
            <button type="submit" disabled={backupBusy} className={btnPrimary}>
              {backupBusy
                ? 'Memproses...'
                : backupMode === 'export'
                  ? 'Enkripsi & Simpan'
                  : 'Dekripsi & Pulihkan'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
