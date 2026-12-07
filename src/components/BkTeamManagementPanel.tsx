import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Pencil,
  Plus,
  Save,
  UserCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import {
  Card,
  EmptyState,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import type { SqlExecutor } from '../db/client';
import { formatInvokeError } from '../lib/db';
import {
  assignClassCounselor,
  saveBkCounselor,
  setBkCounselorActive,
} from '../db/queries';
import type {
  BkCounselor,
  BkCounselorRole,
  ClassAssignmentMatrixRow,
} from '../types/models';

export function BkTeamManagementPanel({
  db,
  academicYear,
  counselors,
  assignmentMatrix,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  academicYear: string;
  counselors: BkCounselor[];
  assignmentMatrix: ClassAssignmentMatrixRow[];
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nip, setNip] = useState('');
  const [role, setRole] = useState<BkCounselorRole>('guru_bk');
  const [phone, setPhone] = useState('');
  const [savingMember, setSavingMember] = useState(false);
  const [busyAssignClass, setBusyAssignClass] = useState<string | null>(null);
  const [busyToggleId, setBusyToggleId] = useState<string | null>(null);

  const activeCounselors = useMemo(
    () => counselors.filter((c) => c.isActive),
    [counselors],
  );

  const unassignedClasses = useMemo(
    () => assignmentMatrix.filter((row) => !row.counselorId),
    [assignmentMatrix],
  );

  const workloadByCounselor = useMemo(() => {
    const map = new Map<string, { classes: number; students: number }>();
    for (const c of counselors) {
      map.set(c.id, { classes: 0, students: 0 });
    }
    for (const row of assignmentMatrix) {
      if (!row.counselorId) continue;
      const cur = map.get(row.counselorId) ?? { classes: 0, students: 0 };
      cur.classes += 1;
      cur.students += row.studentCount;
      map.set(row.counselorId, cur);
    }
    return map;
  }, [counselors, assignmentMatrix]);

  function resetForm() {
    setEditingId(null);
    setName('');
    setNip('');
    setRole('guru_bk');
    setPhone('');
  }

  function startEdit(c: BkCounselor) {
    setEditingId(c.id);
    setName(c.name);
    setNip(c.nip);
    setRole(c.role === 'koordinator' ? 'koordinator' : 'guru_bk');
    setPhone(c.phone);
  }

  async function handleSaveMember(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      notify('error', 'Nama lengkap Guru BK wajib diisi.');
      return;
    }
    setSavingMember(true);
    try {
      await saveBkCounselor(db, {
        id: editingId,
        name: name.trim(),
        nip: nip.trim(),
        role,
        phone: phone.trim(),
        isActive: true,
      });
      await onReload();
      notify(
        'success',
        editingId ? 'Data anggota Tim BK berhasil diperbarui.' : 'Anggota Guru BK baru ditambahkan.',
      );
      resetForm();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan anggota Tim BK.'));
    } finally {
      setSavingMember(false);
    }
  }

  async function handleToggleActive(c: BkCounselor) {
    setBusyToggleId(c.id);
    try {
      await setBkCounselorActive(db, c.id, !c.isActive);
      await onReload();
      notify(
        'success',
        c.isActive
          ? `${c.name} dinonaktifkan dari penugasan baru.`
          : `${c.name} diaktifkan kembali.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal mengubah status keaktifan Guru BK.'));
    } finally {
      setBusyToggleId(null);
    }
  }

  async function handleAssignClass(className: string, nextCounselorId: string) {
    setBusyAssignClass(className);
    try {
      await assignClassCounselor(db, {
        academicYear,
        className,
        counselorId: nextCounselorId.trim() || null,
      });
      await onReload();
      notify(
        'success',
        nextCounselorId.trim()
          ? `Rombel ${className} berhasil ditetapkan.`
          : `Pengampu rombel ${className} dilepas.`,
      );
    } catch (err) {
      notify('error', formatInvokeError(err, `Gagal menetapkan pengampu rombel ${className}.`));
    } finally {
      setBusyAssignClass(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="p-5 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[#0F172A]">
                {editingId ? 'Edit Anggota Tim BK' : 'Tambah Anggota Tim BK'}
              </h2>
            </div>
            {editingId && (
              <button type="button" onClick={resetForm} className={`${btnSecondary} px-2.5 py-1 text-xs`}>
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Batal</span>
              </button>
            )}
          </div>

          <form onSubmit={handleSaveMember} className="space-y-3.5">
            <div>
              <label htmlFor="bk-member-name" className={labelCls}>
                Nama Lengkap & Gelar
              </label>
              <input
                id="bk-member-name"
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Contoh: Dra. Siti Aminah, M.Pd"
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="bk-member-nip" className={labelCls}>
                  NIP / NUPTK
                </label>
                <input
                  id="bk-member-nip"
                  className={`${inputCls} tabular-nums`}
                  value={nip}
                  onChange={(e) => setNip(e.target.value)}
                  placeholder="Opsional"
                />
              </div>
              <div>
                <label htmlFor="bk-member-role" className={labelCls}>
                  Jabatan dalam Tim BK
                </label>
                <select
                  id="bk-member-role"
                  className={inputCls}
                  value={role}
                  onChange={(e) => setRole(e.target.value as BkCounselorRole)}
                >
                  <option value="guru_bk">Guru BK</option>
                  <option value="koordinator">Koordinator BK</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="bk-member-phone" className={labelCls}>
                No. HP / WhatsApp
              </label>
              <input
                id="bk-member-phone"
                className={`${inputCls} tabular-nums`}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="08xxxxxxxxxx"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button type="submit" disabled={savingMember} className={btnPrimary}>
                {editingId ? (
                  <Save className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Plus className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {savingMember
                    ? 'Menyimpan...'
                    : editingId
                      ? 'Simpan Perubahan'
                      : 'Tambah Anggota BK'}
                </span>
              </button>
            </div>
          </form>
        </Card>

        <Card className="p-5 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">Daftar Anggota Guru BK</h2>
              <p className="text-xs text-[#475569]">
                {activeCounselors.length} Guru BK aktif dari {counselors.length} terdaftar • Tahun Pelajaran {academicYear}
              </p>
            </div>
            <StatusBadge tone="teal">{activeCounselors.length} Aktif</StatusBadge>
          </div>

          {counselors.length === 0 ? (
            <EmptyState
              icon={<Users className="h-6 w-6" />}
              title="Belum Ada Anggota Tim BK"
              description="Tambahkan Koordinator BK dan anggota Guru BK sekolah Anda menggunakan formulir di sebelah kiri."
            />
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {counselors.map((c) => {
                const load = workloadByCounselor.get(c.id) ?? { classes: 0, students: 0 };
                const overRatio = load.students > 150;
                return (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#0F172A]">{c.name}</span>
                        <StatusBadge tone={c.role === 'koordinator' ? 'teal' : 'neutral'}>
                          {c.role === 'koordinator' ? 'Koordinator BK' : 'Guru BK'}
                        </StatusBadge>
                        {!c.isActive && <StatusBadge tone="warning">Nonaktif</StatusBadge>}
                      </div>
                      <p className="text-xs text-[#475569] tabular-nums">
                        {c.nip ? `NIP ${c.nip}` : 'NIP belum diisi'}
                        {c.phone ? ` • ${c.phone}` : ''}
                        {' • '}
                        <span className={overRatio ? 'font-semibold text-[#B45309]' : ''}>
                          {load.classes} rombel ({load.students} siswa)
                        </span>
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => startEdit(c)}
                        className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyToggleId === c.id}
                        onClick={() => void handleToggleActive(c)}
                        className={`${c.isActive ? btnDanger : btnSecondary} px-2.5 py-1.5 text-xs`}
                      >
                        {c.isActive ? (
                          <>
                            <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Nonaktifkan</span>
                          </>
                        ) : (
                          <>
                            <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Aktifkan</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Matriks Pembagian Rombel Asuh (TA {academicYear})
            </h2>
            <p className="text-xs text-[#475569]">
              Setiap rombel hanya dapat diampu oleh satu Guru BK pada tahun pelajaran yang sama agar beban bimbingan tidak tumpang tindih.
            </p>
          </div>
          {unassignedClasses.length > 0 ? (
            <StatusBadge tone="warning" icon={<AlertTriangle className="h-3.5 w-3.5" />}>
              {unassignedClasses.length} Rombel Belum Ada Pengampu
            </StatusBadge>
          ) : (
            <StatusBadge tone="success" icon={<CheckCircle2 className="h-3.5 w-3.5" />}>
              Semua Rombel Sudah Terbagi
            </StatusBadge>
          )}
        </div>

        {unassignedClasses.length > 0 && (
          <div
            role="status"
            className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-xs text-[#B45309]"
          >
            <span className="flex items-center gap-2 font-medium">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Terdapat <strong>{unassignedClasses.length}</strong> rombel aktif yang belum memiliki Guru BK pengampu:{' '}
                {unassignedClasses.map((u) => u.className).join(', ')}.
              </span>
            </span>
          </div>
        )}

        {assignmentMatrix.length === 0 ? (
          <EmptyState
            icon={<Users className="h-6 w-6" />}
            title="Belum Ada Rombel Siswa Aktif"
            description="Tambahkan atau impor data siswa aktif melalui menu Data Siswa untuk mengatur pembagian rombel asuh."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#475569]">
                  <th className="px-3 py-2.5">Rombel / Kelas</th>
                  <th className="px-3 py-2.5">Tingkat</th>
                  <th className="px-3 py-2.5 text-right">Siswa Aktif</th>
                  <th className="px-3 py-2.5">Status Pengampu</th>
                  <th className="px-3 py-2.5">Guru BK Pengampu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {assignmentMatrix.map((row) => {
                  const hasCounselor = Boolean(row.counselorId);
                  return (
                    <tr key={row.className} className="hover:bg-[#F8FAFC]">
                      <td className="px-3 py-2.5 font-semibold text-[#0F172A]">{row.className}</td>
                      <td className="px-3 py-2.5 text-xs text-[#475569]">{row.gradeLevel}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[#0F172A]">
                        {row.studentCount}
                      </td>
                      <td className="px-3 py-2.5">
                        {hasCounselor ? (
                          <StatusBadge tone="success">Terpetakan</StatusBadge>
                        ) : (
                          <StatusBadge tone="warning">Belum Ada Pengampu</StatusBadge>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          aria-label={`Guru BK pengampu rombel ${row.className}`}
                          className={`${inputCls} max-w-xs py-1.5 text-xs`}
                          disabled={busyAssignClass === row.className}
                          value={row.counselorId ?? ''}
                          onChange={(e) => void handleAssignClass(row.className, e.target.value)}
                        >
                          <option value="">-- Belum Ditentukan --</option>
                          {activeCounselors.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.role === 'koordinator' ? 'Koordinator' : 'Guru BK'})
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
