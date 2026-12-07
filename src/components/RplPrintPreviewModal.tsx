import { Printer } from 'lucide-react';
import { Modal, btnPrimary, btnSecondary } from './ui';
import { parseDimensiProfilLulusan } from '../lib/bkLogic';
import { DIMENSI_PROFIL_LULUSAN, type RplDocument, type SchoolSettings } from '../types/models';

export function RplPrintPreviewModal({
  open,
  rpl,
  settings,
  onClose,
  onExportPdf,
}: {
  open: boolean;
  rpl: RplDocument | null;
  settings: SchoolSettings;
  onClose: () => void;
  onExportPdf: () => void;
}) {
  if (!rpl) return null;
  const selectedDimensi = new Set(parseDimensiProfilLulusan(rpl.dimensi_profil_lulusan));
  const satuan = (rpl.satuan_pendidikan ?? '').trim() || settings.school_name;
  const kelasSem = (rpl.kelas_semester ?? '').trim() || `${rpl.target_class} / ${rpl.semester}`;
  const komponen = (rpl.komponen_pop ?? '').trim() || rpl.service_component;
  const tanggal =
    (rpl.tanggal_pelaksanaan ?? '').trim() ||
    (rpl.tanggal_realisasi ?? '').trim() ||
    (rpl.tanggal_rencana ?? '').trim() ||
    '-';

  return (
    <Modal open={open} onClose={onClose} title="Pratinjau Cetak RPL Deep Learning" maxWidthClass="max-w-4xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
          <button type="button" onClick={onExportPdf} className={btnSecondary}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Simpan Sebagai .PDF</span>
          </button>
          <button type="button" onClick={() => window.print()} className={btnPrimary}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Cetak Langsung</span>
          </button>
        </div>

        <article className="rounded-xl border border-[#CBD5E1] bg-white p-6 text-[#0F172A] shadow-xs print:border-0 print:p-0 print:shadow-none">
          <div className="text-center">
            <p className="text-sm font-bold uppercase tracking-wide">
              RENCANA PELAKSANAAN LAYANAN BIMBINGAN KONSELING
            </p>
            <p className="text-xs font-bold uppercase">PENDEKATAN DEEP LEARNING</p>
            <p className="text-xs font-bold uppercase">{satuan}</p>
            <p className="text-xs font-bold uppercase">TAHUN PELAJARAN {rpl.academic_year}</p>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-1 border-b border-[#0F172A] pb-3 text-xs sm:grid-cols-2">
            <div><span className="font-semibold">Nama Satuan Pendidikan:</span> {satuan}</div>
            <div><span className="font-semibold">Kelas / Semester:</span> {kelasSem}</div>
            <div><span className="font-semibold">Komponen / Bidang:</span> {komponen} / {rpl.service_domain}</div>
            <div><span className="font-semibold">Materi / Topik Layanan:</span> {rpl.topic}</div>
            <div><span className="font-semibold">Jenis Layanan:</span> {rpl.jenis_layanan || 'Bimbingan Klasikal'}</div>
            <div><span className="font-semibold">Alokasi Waktu / Tanggal:</span> {rpl.alokasi_waktu || '2 JP x @ 45 Menit'} ({tanggal})</div>
          </div>

          <table className="mt-3 w-full border-collapse border border-[#334155] text-xs">
            <tbody>
              <tr>
                <td className="w-44 border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Identifikasi Layanan</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.identifikasi_layanan || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Dimensi Profil Lulusan</td>
                <td className="border border-[#334155] p-2">
                  <ol className="space-y-0.5">
                    {DIMENSI_PROFIL_LULUSAN.map((dim, i) => (
                      <li key={dim}>
                        {i + 1}. {dim} {selectedDimensi.has(dim) ? <strong className="ml-1 text-[#0F766E]">√</strong> : ''}
                      </li>
                    ))}
                  </ol>
                </td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Capaian Layanan</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.capaian_layanan || rpl.skkpd_goal || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Topik Layanan</td>
                <td className="border border-[#334155] p-2 font-medium">{rpl.topic}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Tujuan Layanan</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">
                  <p className="font-semibold">• Tujuan Umum</p>
                  <p className="mb-2">{rpl.tujuan_umum || rpl.purpose || '-'}</p>
                  {rpl.tujuan_khusus && (
                    <>
                      <p className="font-semibold">• Tujuan Khusus</p>
                      <p>{rpl.tujuan_khusus}</p>
                    </>
                  )}
                </td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Praktik Pedagogis</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.praktik_pedagogis || rpl.method || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Mitra Layanan</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.mitra_layanan || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Lingkungan Belajar</td>
                <td className="border border-[#334155] p-2 space-y-0.5">
                  <p>• <strong>Ruang Fisik:</strong> {rpl.lingkungan_ruang_fisik || '-'}</p>
                  <p>• <strong>Ruang Virtual:</strong> {rpl.lingkungan_ruang_virtual || '-'}</p>
                  <p>• <strong>Budaya Belajar:</strong> {rpl.lingkungan_budaya_belajar || '-'}</p>
                </td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Pemanfaatan Digital</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.pemanfaatan_digital || '-'}</td>
              </tr>
              <tr>
                <td colSpan={2} className="border border-[#334155] bg-[#F1F5F9] p-2 font-bold">
                  Langkah – langkah Layanan (Sintaks Deep Learning)
                </td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">A. Awal<br /><span className="font-normal text-[11px]">(Berkesadaran, Bergembira)</span></td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.kegiatan_awal || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">B. Inti — Memahami<br /><span className="font-normal text-[11px]">(Berkesadaran, Bermakna)</span></td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.inti_memahami || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">B. Inti — Mengaplikasi<br /><span className="font-normal text-[11px]">(Bermakna, Bergembira)</span></td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.inti_mengaplikasi || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">B. Inti — Merefleksi<br /><span className="font-normal text-[11px]">(Berkesadaran, Bermakna)</span></td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.inti_merefleksi || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">C. Penutup<br /><span className="font-normal text-[11px]">(Berkesadaran)</span></td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.kegiatan_penutup || '-'}</td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Asesmen Layanan</td>
                <td className="border border-[#334155] p-2 space-y-1.5 whitespace-pre-line">
                  <p><strong>Asesmen Proses:</strong> {rpl.asesmen_proses || '-'}</p>
                  <p><strong>Asesmen Hasil:</strong> {rpl.asesmen_hasil || '-'}</p>
                </td>
              </tr>
              <tr>
                <td className="border border-[#334155] bg-[#F8FAFC] p-2 font-semibold align-top">Catatan & Tindak Lanjut</td>
                <td className="border border-[#334155] p-2 whitespace-pre-line">{rpl.catatan_tindak_lanjut || rpl.catatan_evaluasi || '-'}</td>
              </tr>
            </tbody>
          </table>

          <div className="mt-8 grid grid-cols-2 gap-8 text-xs">
            <div>
              <p>Mengetahui,</p>
              <p className="font-bold">Kepala Sekolah</p>
              <div className="h-14" />
              <p className="font-bold underline">{settings.principal_name || '....................................'}</p>
              <p>NIP. {settings.principal_nip || '-'}</p>
            </div>
            <div>
              <p>{new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
              <p className="font-bold">Guru Bimbingan dan Konseling</p>
              <div className="h-14" />
              <p className="font-bold underline">{settings.counselor_name || '....................................'}</p>
              <p>NIP. {settings.counselor_nip || '-'}</p>
            </div>
          </div>
        </article>
      </div>
    </Modal>
  );
}
