import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  ClipboardCheck,
  FileText,
  Inbox,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { Card, EmptyState, SectionHeader, StatusBadge, btnPrimary, btnSecondary } from '../components/ui';
import {
  buildDuplicateNameClassSet,
  formatStudentOptionLabel,
  getStudentIdentityBadge,
  normalizeClassToken,
  normalizeStudentNameToken,
} from '../lib/bkLogic';
import type {
  CounselingRecord,
  EarlyWarningItem,
  NavKey,
  SchoolSettings,
  Student,
  StudentInboxItem,
} from '../types/models';

export function BerandaPage({
  settings,
  students,
  totalStudents,
  classCount,
  akpdCount,
  rplCount,
  warnings,
  attendanceEarlyWarningCount = 0,
  counselingRecords,
  studentInbox,
  onNavigate,
  onOpenStudent,
}: {
  settings: SchoolSettings;
  students: Student[];
  totalStudents: number;
  classCount: number;
  akpdCount: number;
  rplCount: number;
  warnings: EarlyWarningItem[];
  attendanceEarlyWarningCount?: number;
  counselingRecords: CounselingRecord[];
  studentInbox: StudentInboxItem[];
  onNavigate: (tab: NavKey) => void;
  onOpenStudent: (studentId: number) => void;
}) {
  const highCount = warnings.filter((w) => w.severity === 'high').length;
  const today = new Date().toISOString().slice(0, 10);
  const studentById = new Map(students.map((s) => [s.id, s]));
  const duplicateNameClassSet = buildDuplicateNameClassSet(students);

  const followUpSchedule = counselingRecords
    .filter((r) => Boolean(r.next_session_date))
    .slice()
    .sort((a, b) => a.next_session_date.localeCompare(b.next_session_date));
  const dueTodayCount = followUpSchedule.filter((r) => r.next_session_date <= today).length;
  const newInboxItems = studentInbox.filter((i) => i.status === 'Baru');

  return (
    <div className="space-y-6">
      <SectionHeader
        title={`Selamat Datang, ${settings.counselor_name || 'Guru BK'}`}
        subtitle={`${settings.school_name} (${settings.education_level})${settings.npsn ? ` • NPSN ${settings.npsn}` : ''} • Ringkasan operasional harian layanan BK`}
        actions={
          <>
            <button type="button" onClick={() => onNavigate('asesmen')} className={btnSecondary}>
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              <span>Input AKPD / Sosiometri</span>
            </button>
            <button type="button" onClick={() => onNavigate('program')} className={btnPrimary}>
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>Buat RPL 1-Klik</span>
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#475569]">Siswa Binaan Aktif</span>
            <Users className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">{totalStudents}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {classCount} rombel • {akpdCount} AKPD • {rplCount} RPL
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#475569]">Prioritas Early Warning</span>
            <ShieldAlert className="h-4 w-4 text-[#DC2626]" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">{warnings.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {highCount} siswa butuh perhatian segera
            {attendanceEarlyWarningCount > 0 && (
              <>
                {' '}
                •{' '}
                <button
                  type="button"
                  onClick={() => onNavigate('absensi')}
                  className="font-semibold text-[#DC2626] hover:underline"
                >
                  {attendanceEarlyWarningCount} Absensi/Poin
                </button>
              </>
            )}
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#475569]">Kotak Masalah Baru</span>
            <Inbox className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">{newInboxItems.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            Dari total {studentInbox.length} pengajuan siswa
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#475569]">Jadwal Tindak Lanjut</span>
            <CalendarClock className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#0F172A] tabular-nums">{followUpSchedule.length}</p>
          <p className="mt-1 text-xs text-[#64748B]">
            {dueTodayCount} sesi jatuh tempo hari ini / lewat
          </p>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Early Warning Terbaru */}
        <Card className="p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                Deteksi Dini Siswa Prioritas (Early Warning System)
              </h2>
              <p className="text-xs text-[#475569]">
                Otomatis dari butir krisis AKPD, status Sosiometri, poin pelanggaran perilaku, dan penandaan manual.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('siswa')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] hover:underline"
            >
              <span>Kelola Siswa</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {warnings.length === 0 ? (
            <EmptyState
              icon={<ShieldAlert className="h-6 w-6" />}
              title="Belum Ada Siswa Terdeteksi Rawan"
              description="Impor data siswa Dapodik atau isi instrumen AKPD / Sosiometri / Buku Perilaku untuk mengaktifkan deteksi dini."
              action={
                <button type="button" onClick={() => onNavigate('siswa')} className={btnSecondary}>
                  Buka Data Siswa
                </button>
              }
            />
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {warnings.slice(0, 6).map((item) => (
                <li key={item.student.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[#0F172A]">{item.student.full_name}</span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-[#334155]">
                        {item.student.class_name}
                      </span>
                      {duplicateNameClassSet.has(
                        `${normalizeStudentNameToken(item.student.full_name)}|${normalizeClassToken(item.student.class_name)}`,
                      ) && (
                        <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 tabular-nums">
                          {getStudentIdentityBadge(item.student, true)}
                        </span>
                      )}
                      <StatusBadge
                        tone={item.severity === 'high' ? 'danger' : 'warning'}
                        icon={<AlertTriangle className="h-3 w-3" />}
                      >
                        {item.severity === 'high' ? 'Prioritas Tinggi' : 'Perlu Pantauan'}
                      </StatusBadge>
                    </div>
                    <p className="mt-1 text-xs text-[#475569]">{item.reasons.join(' • ')}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenStudent(item.student.id)}
                    className={btnSecondary}
                  >
                    Lihat Profil 360°
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Tindak Lanjut Konseling & Kotak Masalah Baru */}
        <div className="space-y-6">
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">Jadwal Tindak Lanjut Konseling</h2>
              <button
                type="button"
                onClick={() => onNavigate('layanan')}
                className="text-xs font-semibold text-[#0F766E] hover:underline"
              >
                Buka Layanan
              </button>
            </div>
            {followUpSchedule.length === 0 ? (
              <p className="text-xs text-[#64748B]">Belum ada agenda sesi konseling lanjutan.</p>
            ) : (
              <ul className="space-y-2.5 text-xs">
                {followUpSchedule.slice(0, 4).map((rec) => {
                  const st = studentById.get(rec.student_id);
                  const isDue = rec.next_session_date <= today;
                  return (
                    <li key={rec.id} className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#0F172A]">
                          {st ? formatStudentOptionLabel(st, duplicateNameClassSet) : 'Siswa (-)'}
                        </span>
                        <StatusBadge tone={isDue ? 'danger' : 'teal'}>{rec.next_session_date}</StatusBadge>
                      </div>
                      <p className="mt-1 text-[#475569]">
                        {rec.follow_up_plan || rec.summary || 'Tindak lanjut konseling'}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">Pesan Baru Kotak Masalah</h2>
              <button
                type="button"
                onClick={() => onNavigate('layanan')}
                className="text-xs font-semibold text-[#0F766E] hover:underline"
              >
                Kelola Antrean
              </button>
            </div>
            {newInboxItems.length === 0 ? (
              <p className="text-xs text-[#64748B]">Tidak ada pesan baru dari siswa di Kotak Masalah.</p>
            ) : (
              <ul className="space-y-2.5 text-xs">
                {newInboxItems.slice(0, 4).map((item) => (
                  <li key={item.id} className="rounded-lg border border-[#FECACA] bg-[#FEF2F2]/60 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F172A]">
                        {item.student_name} ({item.class_name})
                        {(item.nisn || item.nis)
                          ? ` • ${item.nisn ? `NISN ${item.nisn}` : `NIS ${item.nis}`}`
                          : ''}
                      </span>
                      <StatusBadge tone="danger">Baru</StatusBadge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[#475569]">{item.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
