import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Eye,
  MessageCircle,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { WHATSAPP_TEMPLATES } from '../data/bkInstruments';
import {
  Card,
  EmptyState,
  Modal,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import type { SqlExecutor } from '../db/client';
import {
  deleteStudent,
  getStudent360Detail,
  importStudentsBatch,
  saveStudent,
} from '../db/queries';
import { buildWhatsAppUrl, fillWhatsAppTemplate } from '../lib/bkLogic';
import { buildStudentTemplateXlsxBytes, parseStudentsSpreadsheet } from '../lib/excel';
import { openExternalUrl, pickAndReadBinaryFile, saveBinaryFile } from '../lib/files';
import type { EarlyWarningItem, SchoolSettings, Student } from '../types/models';

const EMPTY_FORM: Omit<Student, 'id' | 'created_at'> = {
  nisn: '',
  full_name: '',
  gender: 'L',
  class_name: '',
  grade_level: '',
  birth_place_date: '',
  address: '',
  parent_name: '',
  parent_phone: '',
  family_condition: '',
  is_kip: 0,
  risk_flag: 0,
  status: 'Aktif',
};

export function StudentsPage({
  db,
  settings,
  students,
  warnings,
  selectedStudentId,
  onClearSelectedStudent,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  students: Student[];
  warnings: EarlyWarningItem[];
  selectedStudentId: number | null;
  onClearSelectedStudent: () => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('ALL');
  const [onlyEws, setOnlyEws] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [form, setForm] = useState<Omit<Student, 'id' | 'created_at'>>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [detail360, setDetail360] = useState<Awaited<ReturnType<typeof getStudent360Detail>> | null>(null);
  const [waStudent, setWaStudent] = useState<Student | null>(null);
  const [waTemplateId, setWaTemplateId] = useState(WHATSAPP_TEMPLATES[0].id);
  const [waDate, setWaDate] = useState('Senin, 1 Desember 2026');
  const [waTime, setWaTime] = useState('09.00');
  const [waText, setWaText] = useState('');

  const warningByStudent = useMemo(
    () => new Map(warnings.map((w) => [w.student.id, w])),
    [warnings],
  );

  const classes = useMemo(
    () => Array.from(new Set(students.map((s) => s.class_name))).sort((a, b) => a.localeCompare(b)),
    [students],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      if (classFilter !== 'ALL' && s.class_name !== classFilter) return false;
      if (onlyEws && !warningByStudent.has(s.id)) return false;
      if (!q) return true;
      return (
        s.full_name.toLowerCase().includes(q) ||
        s.nisn.toLowerCase().includes(q) ||
        s.class_name.toLowerCase().includes(q) ||
        s.parent_name.toLowerCase().includes(q)
      );
    });
  }, [students, classFilter, onlyEws, search, warningByStudent]);

  useEffect(() => {
    if (selectedStudentId) {
      openProfile360(selectedStudentId);
      onClearSelectedStudent();
    }
  }, [selectedStudentId]);

  useEffect(() => {
    if (!waStudent) return;
    const tpl = WHATSAPP_TEMPLATES.find((t) => t.id === waTemplateId) ?? WHATSAPP_TEMPLATES[0];
    setWaText(
      fillWhatsAppTemplate(tpl.template, {
        nama_ortu: waStudent.parent_name || 'Orang Tua/Wali',
        nama_siswa: waStudent.full_name,
        kelas: waStudent.class_name,
        nama_sekolah: settings.school_name,
        hari_tanggal: waDate,
        jam: waTime,
      }),
    );
  }, [waStudent, waTemplateId, waDate, waTime, settings.school_name]);

  async function openProfile360(studentId: number) {
    try {
      const data = await getStudent360Detail(db, studentId);
      setDetail360(data);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal memuat Profil Siswa 360°.');
    }
  }

  async function handleDownloadTemplate() {
    const bytes = buildStudentTemplateXlsxBytes();
    const path = await saveBinaryFile('Template_Impor_Siswa_SI_Guru_BK.xlsx', bytes, {
      name: 'Excel Workbook',
      extensions: ['xlsx'],
    });
    if (path) notify('success', 'Template Excel berhasil diunduh.');
  }

  async function handleImportExcel() {
    try {
      const picked = await pickAndReadBinaryFile({
        name: 'Spreadsheet Dapodik / Excel',
        extensions: ['xlsx', 'xls', 'csv'],
      });
      if (!picked) return;
      const rows = parseStudentsSpreadsheet(picked.data);
      if (rows.length === 0) {
        notify('error', 'Tidak ditemukan kolom Nama & Kelas yang valid di berkas tersebut.');
        return;
      }
      const res = await importStudentsBatch(db, rows);
      await onReload();
      notify(
        'success',
        `Impor selesai: ${res.inserted} siswa ditambahkan, ${res.updated} diperbarui, ${res.skipped} dilewati.`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mengimpor file spreadsheet.');
    }
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.full_name.trim() || !form.class_name.trim()) {
      notify('error', 'Nama Lengkap dan Kelas wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      await saveStudent(db, { ...form, id: editingId });
      await onReload();
      setFormOpen(false);
      notify('success', editingId ? 'Data siswa berhasil diperbarui.' : 'Siswa baru berhasil ditambahkan.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan data siswa (cek duplikat NISN).');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(student: Student) {
    if (!window.confirm(`Hapus data siswa "${student.full_name}" beserta seluruh rekam asesmennya?`)) return;
    await deleteStudent(db, student.id);
    await onReload();
    notify('info', `Data siswa "${student.full_name}" telah dihapus.`);
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Data Siswa Binaan & Profil 360°"
        subtitle="Modul 2 — Impor Dapodik/Excel 1-klik, Early Warning System otomatis, dan pintasan WhatsApp orang tua."
        actions={
          <>
            <button type="button" onClick={handleDownloadTemplate} className={btnSecondary}>
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Template Excel</span>
            </button>
            <button type="button" onClick={handleImportExcel} className={btnSecondary}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Impor Dapodik / Excel</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingId(undefined);
                setForm(EMPTY_FORM);
                setFormOpen(true);
              }}
              className={btnPrimary}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Siswa</span>
            </button>
          </>
        }
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              aria-label="Cari siswa"
              className={`${inputCls} pl-9`}
              placeholder="Cari nama, NISN, kelas, atau nama orang tua..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            aria-label="Filter kelas"
            className={`${inputCls} w-auto min-w-[150px]`}
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
          >
            <option value="ALL">Semua Kelas ({students.length})</option>
            {classes.map((cls) => (
              <option key={cls} value={cls}>
                Kelas {cls}
              </option>
            ))}
          </select>

          <button
            type="button"
            aria-pressed={onlyEws}
            onClick={() => setOnlyEws((v) => !v)}
            className={onlyEws ? btnDanger : btnSecondary}
          >
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <span>Early Warning ({warnings.length})</span>
          </button>
        </div>
      </Card>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="h-6 w-6" />}
          title="Belum Ada Data Siswa yang Ditampilkan"
          description="Tambahkan siswa secara manual atau impor daftar siswa sekaligus dari file Excel/CSV Dapodik."
          action={
            <button type="button" onClick={handleImportExcel} className={btnPrimary}>
              Impor Excel / Dapodik
            </button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#475569]">
                <tr>
                  <th className="px-4 py-3">Siswa & NISN</th>
                  <th className="px-4 py-3">Kelas</th>
                  <th className="px-4 py-3">Orang Tua & WA</th>
                  <th className="px-4 py-3">Status & EWS</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filtered.map((s) => {
                  const warn = warningByStudent.get(s.id);
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-[#0F172A]">{s.full_name}</p>
                        <p className="text-xs text-[#64748B] tabular-nums">
                          {s.nisn ? `NISN ${s.nisn}` : 'Tanpa NISN'} • {s.gender === 'P' ? 'Perempuan' : 'Laki-laki'}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-[#0F172A]">
                          {s.class_name}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-xs font-medium text-[#0F172A]">{s.parent_name || '-'}</p>
                        <p className="text-xs text-[#475569] tabular-nums">{s.parent_phone || 'Belum ada nomor'}</p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {warn ? (
                            <StatusBadge
                              tone={warn.severity === 'high' ? 'danger' : 'warning'}
                              icon={<AlertTriangle className="h-3 w-3" />}
                            >
                              {warn.severity === 'high' ? 'EWS Tinggi' : 'EWS Pantau'}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="success">{s.status}</StatusBadge>
                          )}
                          {s.is_kip === 1 && <StatusBadge tone="teal">KIP</StatusBadge>}
                        </div>
                        {warn && (
                          <p className="mt-1 max-w-xs text-[11px] text-[#B91C1C]">
                            {warn.reasons[0]}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openProfile360(s.id)}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                            title="Buka Profil Siswa 360°"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>360°</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setWaStudent(s)}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs text-[#047857]`}
                            aria-label={`Kirim WhatsApp ke orang tua ${s.full_name}`}
                            title="WhatsApp Orang Tua"
                          >
                            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(s.id);
                              setForm({
                                nisn: s.nisn,
                                full_name: s.full_name,
                                gender: s.gender,
                                class_name: s.class_name,
                                grade_level: s.grade_level,
                                birth_place_date: s.birth_place_date,
                                address: s.address,
                                parent_name: s.parent_name,
                                parent_phone: s.parent_phone,
                                family_condition: s.family_condition,
                                is_kip: s.is_kip,
                                risk_flag: s.risk_flag,
                                status: s.status,
                              });
                              setFormOpen(true);
                            }}
                            aria-label={`Edit ${s.full_name}`}
                            className={`${btnSecondary} px-2.5 py-1.5 text-xs`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(s)}
                            aria-label={`Hapus ${s.full_name}`}
                            className={`${btnDanger} px-2.5 py-1.5 text-xs`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Modal Tambah / Edit Siswa */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingId ? 'Edit Data Siswa Binaan' : 'Tambah Siswa Binaan Baru'}
      >
        <form onSubmit={handleSaveForm} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="st-name" className={labelCls}>Nama Lengkap *</label>
              <input
                id="st-name"
                required
                className={inputCls}
                value={form.full_name}
                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-nisn" className={labelCls}>NISN</label>
              <input
                id="st-nisn"
                className={`${inputCls} tabular-nums`}
                value={form.nisn}
                onChange={(e) => setForm({ ...form, nisn: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-class" className={labelCls}>Kelas / Rombel *</label>
              <input
                id="st-class"
                required
                className={inputCls}
                placeholder="Misal: X-A / VIII-B"
                value={form.class_name}
                onChange={(e) => setForm({ ...form, class_name: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="st-gender" className={labelCls}>L/P</label>
                <select
                  id="st-gender"
                  className={inputCls}
                  value={form.gender}
                  onChange={(e) => setForm({ ...form, gender: e.target.value as 'L' | 'P' })}
                >
                  <option value="L">Laki-laki</option>
                  <option value="P">Perempuan</option>
                </select>
              </div>
              <div>
                <label htmlFor="st-status" className={labelCls}>Status</label>
                <select
                  id="st-status"
                  className={inputCls}
                  value={form.status}
                  onChange={(e) =>
                    setForm({ ...form, status: e.target.value as 'Aktif' | 'Lulus' | 'Pindah' })
                  }
                >
                  <option value="Aktif">Aktif</option>
                  <option value="Lulus">Lulus</option>
                  <option value="Pindah">Pindah</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="st-ttl" className={labelCls}>Tempat, Tanggal Lahir</label>
              <input
                id="st-ttl"
                className={inputCls}
                value={form.birth_place_date}
                onChange={(e) => setForm({ ...form, birth_place_date: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-ortu" className={labelCls}>Nama Orang Tua / Wali</label>
              <input
                id="st-ortu"
                className={inputCls}
                value={form.parent_name}
                onChange={(e) => setForm({ ...form, parent_name: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-wa" className={labelCls}>No. WhatsApp Ortu</label>
              <input
                id="st-wa"
                className={`${inputCls} tabular-nums`}
                placeholder="0812xxxxxxxx"
                value={form.parent_phone}
                onChange={(e) => setForm({ ...form, parent_phone: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="st-addr" className={labelCls}>Alamat Rumah</label>
              <input
                id="st-addr"
                className={inputCls}
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="st-fam" className={labelCls}>Kondisi Sosial-Ekonomi / Keluarga</label>
              <input
                id="st-fam"
                className={inputCls}
                placeholder="Misal: Tinggal dengan nenek / Orang tua buruh harian"
                value={form.family_condition}
                onChange={(e) => setForm({ ...form, family_condition: e.target.value })}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
              <input
                type="checkbox"
                checked={form.is_kip === 1}
                onChange={(e) => setForm({ ...form, is_kip: e.target.checked ? 1 : 0 })}
                className="h-4 w-4 accent-[#0F766E]"
              />
              <span>Penerima KIP / Bantuan Sosial</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#B91C1C]">
              <input
                type="checkbox"
                checked={form.risk_flag === 1}
                onChange={(e) => setForm({ ...form, risk_flag: e.target.checked ? 1 : 0 })}
                className="h-4 w-4 accent-[#DC2626]"
              />
              <span>Tandai Prioritas Early Warning (Manual)</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className={btnSecondary}>
              Batal
            </button>
            <button type="submit" disabled={saving} className={btnPrimary}>
              {saving ? 'Menyimpan...' : 'Simpan Data Siswa'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Profil Siswa 360° */}
      <Modal
        open={Boolean(detail360?.student)}
        onClose={() => setDetail360(null)}
        title={`Profil Siswa 360° — ${detail360?.student?.full_name ?? ''}`}
        maxWidthClass="max-w-3xl"
      >
        {detail360?.student && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 sm:grid-cols-2">
              <div>
                <p className="text-xs text-[#64748B]">Identitas Akademik</p>
                <p className="font-semibold text-[#0F172A]">
                  {detail360.student.full_name} ({detail360.student.class_name})
                </p>
                <p className="text-xs text-[#475569] tabular-nums">
                  NISN: {detail360.student.nisn || '-'} • {detail360.student.birth_place_date || 'TTL belum diisi'}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Keluarga & Kontak Orang Tua</p>
                <p className="font-semibold text-[#0F172A]">
                  {detail360.student.parent_name || '-'} ({detail360.student.parent_phone || '-'})
                </p>
                <p className="text-xs text-[#475569]">
                  {detail360.student.family_condition || 'Tidak ada catatan khusus'}
                  {detail360.student.is_kip === 1 ? ' • Penerima KIP' : ''}
                </p>
              </div>
            </div>

            {warningByStudent.get(detail360.student.id) && (
              <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
                <p className="font-semibold">Status Early Warning Aktif:</p>
                <p className="mt-1">{warningByStudent.get(detail360.student.id)!.reasons.join(' • ')}</p>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-[#E2E8F0] p-3.5">
                <h3 className="text-sm font-semibold text-[#0F172A]">Rekam AKPD</h3>
                {detail360.akpdResponses.length === 0 ? (
                  <p className="mt-2 text-xs text-[#64748B]">Belum mengisi kuesioner AKPD.</p>
                ) : (
                  <div className="mt-2 space-y-2 text-xs">
                    {detail360.akpdResponses.map((r) => (
                      <div key={r.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                        <p className="font-semibold text-[#0F766E]">Tahun {r.academic_year}</p>
                        <p className="mt-1 text-[#334155] tabular-nums">
                          Pribadi: {r.score_pribadi} • Sosial: {r.score_sosial} • Belajar: {r.score_belajar} • Karier: {r.score_karier}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[#E2E8F0] p-3.5">
                <h3 className="text-sm font-semibold text-[#0F172A]">Gaya Belajar (VAK), RIASEC, DCM & AUM PTSDL</h3>
                {detail360.otherAssessments.length === 0 ? (
                  <p className="mt-2 text-xs text-[#64748B]">Belum ada hasil VAK, RIASEC, DCM, atau AUM PTSDL.</p>
                ) : (
                  <ul className="mt-2 space-y-2 text-xs">
                    {detail360.otherAssessments.map((a) => (
                      <li key={a.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                        <span className="font-semibold text-[#0F766E]">{a.assessment_type}:</span>{' '}
                        <span className="text-[#0F172A]">{a.result_summary}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border border-[#E2E8F0] p-3.5">
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Riwayat Konseling ({detail360.counselingRecords.length}) & Home Visit ({detail360.homeVisits.length})
                </h3>
                {detail360.counselingRecords.length === 0 && detail360.homeVisits.length === 0 ? (
                  <p className="mt-2 text-xs text-[#64748B]">Belum ada riwayat sesi konseling atau Home Visit.</p>
                ) : (
                  <div className="mt-2 max-h-48 space-y-2 overflow-y-auto text-xs">
                    {detail360.counselingRecords.map((rec) => (
                      <div key={`c-${rec.id}`} className="rounded-lg bg-[#F8FAFC] p-2.5">
                        <p className="font-semibold text-[#0F766E]">
                          Konseling {rec.service_type} #{rec.session_number} • {rec.session_date}
                        </p>
                        {rec.counseling_approach && (
                          <p className="text-[11px] text-[#475569]">{rec.counseling_approach}</p>
                        )}
                        <p className="mt-0.5 text-[#0F172A]">{rec.summary || rec.symptoms || '-'}</p>
                        {rec.next_session_date && (
                          <p className="mt-0.5 text-[11px] text-[#0F766E]">
                            Tindak lanjut: {rec.next_session_date} ({rec.follow_up_plan || 'Sesi lanjutan'})
                          </p>
                        )}
                      </div>
                    ))}
                    {detail360.homeVisits.map((hv) => (
                      <div key={`hv-${hv.id}`} className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                        <p className="font-semibold text-[#0F172A]">Home Visit • {hv.visit_date}</p>
                        <p className="text-[11px] text-[#475569]">Ditemui: {hv.attendees || '-'}</p>
                        <p className="mt-0.5 text-[#0F172A]">{hv.findings || hv.agreement || '-'}</p>
                        {hv.photo_path && (
                          <img
                            src={hv.photo_path}
                            alt="Foto Home Visit"
                            className="mt-1.5 h-16 w-20 rounded border object-cover"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[#E2E8F0] p-3.5">
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  Catatan Perilaku & Prestasi ({detail360.behaviorLogs.length})
                </h3>
                {detail360.behaviorLogs.length === 0 ? (
                  <p className="mt-2 text-xs text-[#64748B]">Belum ada catatan pelanggaran atau prestasi.</p>
                ) : (
                  <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto text-xs">
                    {detail360.behaviorLogs.map((log) => (
                      <li key={log.id} className="rounded-lg bg-[#F8FAFC] p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0F172A]">
                            {log.category} • {log.log_date}
                          </span>
                          <span
                            className={`font-bold tabular-nums ${
                              log.category === 'Pelanggaran' ? 'text-[#DC2626]' : 'text-[#059669]'
                            }`}
                          >
                            {log.category === 'Pelanggaran'
                              ? `-${Math.abs(log.points)}`
                              : `+${Math.abs(log.points)}`}{' '}
                            poin
                          </span>
                        </div>
                        <p className="mt-0.5 text-[#334155]">{log.description}</p>
                        {log.action_taken && (
                          <p className="text-[11px] text-[#64748B]">Tindak lanjut: {log.action_taken}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal WhatsApp Orang Tua */}
      <Modal
        open={Boolean(waStudent)}
        onClose={() => setWaStudent(null)}
        title={`Kirim Pesan WhatsApp — Ortu ${waStudent?.full_name ?? ''}`}
      >
        {waStudent && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-3">
                <label htmlFor="wa-tpl" className={labelCls}>Pilih Template Pesan Sopan</label>
                <select
                  id="wa-tpl"
                  className={inputCls}
                  value={waTemplateId}
                  onChange={(e) => setWaTemplateId(e.target.value)}
                >
                  {WHATSAPP_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="wa-date" className={labelCls}>Hari & Tanggal (jika undangan)</label>
                <input
                  id="wa-date"
                  className={inputCls}
                  value={waDate}
                  onChange={(e) => setWaDate(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="wa-time" className={labelCls}>Jam (WIB)</label>
                <input
                  id="wa-time"
                  className={inputCls}
                  value={waTime}
                  onChange={(e) => setWaTime(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label htmlFor="wa-msg" className={labelCls}>Pratinjau Pesan (dapat diedit)</label>
              <textarea
                id="wa-msg"
                rows={5}
                className={inputCls}
                value={waText}
                onChange={(e) => setWaText(e.target.value)}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[#475569] tabular-nums">
                Tujuan: {waStudent.parent_phone || 'Nomor belum tercatat (akan memilih kontak di WA)'}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(waText);
                    notify('info', 'Teks pesan disalin ke clipboard.');
                  }}
                  className={btnSecondary}
                >
                  Salin Teks
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await openExternalUrl(buildWhatsAppUrl(waStudent.parent_phone, waText));
                    setWaStudent(null);
                  }}
                  className={btnPrimary}
                >
                  <MessageCircle className="h-4 w-4" aria-hidden="true" />
                  <span>Buka WhatsApp</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
