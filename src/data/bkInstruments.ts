import {
  AKPD_BANK_ITEMS,
  AKPD_PACKAGES,
  inferAkpdPackageKey,
  normalizeAkpdJenjang,
  type AkpdBankItem,
  type AkpdJenjang,
  type AkpdPackageKey,
  type AkpdPackageMeta,
  type AkpdTingkat,
} from './akpdBank';

export type SchoolEducationLevel = 'SMP' | 'SMA' | 'MA' | 'SMK';
export type EducationLevel = SchoolEducationLevel | 'ALL';
export type ServiceDomain = 'Pribadi' | 'Sosial' | 'Belajar' | 'Karier';
export type ServiceComponent =
  | 'Layanan Dasar'
  | 'Layanan Responsif'
  | 'Perencanaan Individual'
  | 'Dukungan Sistem';

export interface AkpdQuestionItem {
  id: string;
  packageKey: AkpdPackageKey;
  level: EducationLevel;
  gradeLevel: AkpdTingkat;
  domain: ServiceDomain;
  itemNumber: number;
  statement: string;
  skkpdAspect: string;
  defaultRplTopic: string;
  recommendedComponent: ServiceComponent;
  isCritical: boolean;
}

export {
  AKPD_BANK_ITEMS,
  AKPD_PACKAGES,
  inferAkpdPackageKey,
  normalizeAkpdJenjang,
  type AkpdBankItem,
  type AkpdJenjang,
  type AkpdPackageKey,
  type AkpdPackageMeta,
  type AkpdTingkat,
};

export const SKKPD_ASPECTS = [
  '1. Landasan Hidup Religius',
  '2. Landasan Perilaku Etis',
  '3. Kematangan Emosi',
  '4. Kematangan Intelektual',
  '5. Kesadaran Tanggung Jawab Sosial',
  '6. Kesadaran Gender',
  '7. Pengembangan Diri',
  '8. Perilaku Kewirausahaan / Kemandirian Perilaku Ekonomis',
  '9. Wawasan dan Kesiapan Karier',
  '10. Kematangan Hubungan dengan Teman Sebaya',
  '11. Kesiapan Diri untuk Menikah dan Berkeluarga',
] as const;

export const AKPD_BANK_SOAL: AkpdQuestionItem[] = AKPD_BANK_ITEMS;

// ==================== KONSTANTA BYOI / LJD & AUM PTSDL ====================
export type ByoiInstrumentType = 'VAK' | 'RIASEC' | 'DCM' | 'AUM_PTSDL';
export type AumDomainCode = 'P' | 'T' | 'S' | 'D' | 'L';
export type AumScaleCode = 'J' | 'K' | 'S' | 'U' | 'SL';

export const BYOI_COPYRIGHT_NOTICE =
  'SI Guru BK tidak menyematkan teks butir soal instrumen berhak cipta (VAK, RIASEC, DCM, dan AUM PTSDL). Masukkan atau unggah bank soal/kunci milik sekolah Anda sendiri, gunakan Mode Lembar Jawab Cepat (nomor tanpa teks soal) jika siswa membaca dari lembar cetak/proyektor, atau impor/input langsung hasil skor pemetaan.';

export const VAK_STYLE_DOMAINS = [
  { code: 'Visual', label: 'Visual (V)' },
  { code: 'Auditori', label: 'Auditori (A)' },
  { code: 'Kinestetik', label: 'Kinestetik (K)' },
] as const;

export const VAK_RECOMMENDATIONS: Record<'Visual' | 'Auditori' | 'Kinestetik', string> = {
  Visual: 'Gunakan mind-mapping, stabilo warna-warni, rangkuman tabel, dan video pembelajaran visual.',
  Auditori: 'Rekam ringkasan materi, belajar berkelompok dengan tanya-jawab lisan, dan dengarkan podcast edukasi.',
  Kinestetik: 'Terapkan teknik Pomodoro (belajar 25 menit diselingi gerak 5 menit), buat alat peraga, dan perbanyak latihan praktik.',
};

export const RIASEC_CAREER_MAP: Record<'R' | 'I' | 'A' | 'S' | 'E' | 'C', { title: string; majors: string }> = {
  R: { title: 'Realistic (Doers)', majors: 'Teknik Mesin, Teknik Elektro, Teknik Sipil, Agronomi, Otomotif, Kehutanan' },
  I: { title: 'Investigative (Thinkers)', majors: 'Kedokteran, Farmasi, Ilmu Komputer/IT, Matematika, Statistika, Biologi, Kimia' },
  A: { title: 'Artistic (Creators)', majors: 'DKV, Arsitektur, Seni Musik/Tari, Sastra, Ilmu Komunikasi, Perfilman' },
  S: { title: 'Social (Helpers)', majors: 'Bimbingan dan Konseling, Psikologi, Pendidikan Guru, Keperawatan, Kesejahteraan Sosial' },
  E: { title: 'Enterprising (Persuaders)', majors: 'Manajemen Bisnis, Ilmu Hukum, Hubungan Internasional, Pemasaran, Kewirausahaan' },
  C: { title: 'Conventional (Organizers)', majors: 'Akuntansi, Perbankan, Administrasi Publik/Perkantoran, Sistem Informasi, Aktuaria' },
};

export const DCM_DEFAULT_DOMAINS = [
  '1. Kesehatan',
  '2. Keadaan Kehidupan Ekonomi',
  '3. Kehidupan Keluarga',
  '4. Agama dan Moral',
  '5. Diri Pribadi',
  '6. Hubungan Sosial dan Berorganisasi',
  '7. Kebiasaan Belajar dan Tugas Sekolah',
  '8. Penyesuaian terhadap Sekolah dan Kurikulum',
  '9. Masa Depan, Karier, dan Pekerjaan',
  '10. Penggunaan Waktu Senggang dan Hobi',
  '11. Muda-mudi dan Asmara',
] as const;

export const AUM_PTSDL_DOMAINS: { code: AumDomainCode; label: string; description: string }[] = [
  { code: 'P', label: 'Prasyarat Penguasaan Materi (P)', description: 'Kesiapan konsep dasar & pengetahuan prasyarat mata pelajaran' },
  { code: 'T', label: 'Keterampilan Belajar (T)', description: 'Teknik membaca, mencatat, mengerjakan tugas, dan menghadapi ujian' },
  { code: 'S', label: 'Sarana Belajar (S)', description: 'Ketersediaan buku, alat tulis, perangkat belajar, dan ruang belajar' },
  { code: 'D', label: 'Diri Pribadi (D)', description: 'Minat, motivasi, kesehatan, konsentrasi, dan kemandirian belajar' },
  { code: 'L', label: 'Lingkungan Belajar & Sosio-Emosional (L)', description: 'Suasana belajar di rumah/sekolah dan dukungan sosial' },
];

export const AUM_PTSDL_SCALE: {
  code: AumScaleCode;
  label: string;
  rawValue: number;
}[] = [
  { code: 'J', label: 'Jarang', rawValue: 0 },
  { code: 'K', label: 'Kadang-kadang', rawValue: 1 },
  { code: 'S', label: 'Sering', rawValue: 2 },
  { code: 'U', label: 'Umumnya', rawValue: 3 },
  { code: 'SL', label: 'Selalu', rawValue: 4 },
];

export const AUM_PTSDL_DEFAULT_OPEN_QUESTIONS = [
  'Pertanyaan Terbuka 1 (Hal atau mata pelajaran yang paling membuat saya kesulitan dalam belajar)',
  'Pertanyaan Terbuka 2 (Kebiasaan atau kondisi pribadi/lingkungan yang memengaruhi belajar saya)',
  'Pertanyaan Terbuka 3 (Harapan bantuan atau layanan bimbingan belajar dari Guru BK)',
] as const;

export const SOCIOMETRY_CRITERIA_PRESETS = [
  'Pilih teman sekelas yang paling nyaman diajak belajar atau mengerjakan tugas kelompok bersama.',
  'Pilih teman sekelas yang paling Anda percaya untuk diajak berdiskusi atau bercerita.',
  'Pilih teman sekelas yang menurut Anda dapat menjadi anggota tim kerja yang kompak.',
] as const;

// ==================== PENDEKATAN & TEKNIK KONSELING ====================
export const COUNSELING_APPROACHES = [
  {
    name: 'SFBC (Solution-Focused Brief Counseling)',
    techniques: ['Miracle Question (Pertanyaan Keajaiban)', 'Scaling Question (Pertanyaan Berskala 1-10)', 'Exception Question (Mencari Pengecualian Masalah)', 'Compliment & Tugas Rumah'],
  },
  {
    name: 'CBT (Cognitive Behavioral Therapy)',
    techniques: ['Cognitive Restructuring (Restrukturisasi Kognitif)', 'ABCDE Model (Ellis)', 'Thought Record (Jurnal Pikiran Otomatis)', 'Desensitisasi Sistematis'],
  },
  {
    name: 'Person-Centered Counseling (Carl Rogers)',
    techniques: ['Empati Mendalam', 'Unconditional Positive Regard', 'Refleksi Perasaan & Isi', 'Klarifikasi Pengalaman Diri'],
  },
  {
    name: 'Reality Therapy (WDEP System - Glasser)',
    techniques: ['Wants (Eksplorasi Keinginan)', 'Doing (Evaluasi Perilaku Saat Ini)', 'Self-Evaluation (Evaluasi Diri)', 'Planning (Rencana Tindakan Spesifik)'],
  },
  {
    name: 'Behavioral Counseling',
    techniques: ['Kontrak Perilaku (Behavior Contract)', 'Token Economy', 'Assertive Training (Latihan Asertif)', 'Modeling & Role Play'],
  },
];

// ==================== TEMPLATE PESAN WHATSAPP ORANG TUA ====================
export const WHATSAPP_TEMPLATES = [
  {
    id: 'WA-UNDANGAN',
    label: 'Undangan Konsultasi Orang Tua',
    template:
      'Assalamualaikum Wr. Wb. Yth. Bapak/Ibu {nama_ortu}, wali murid dari ananda {nama_siswa} kelas {kelas}. Melalui pesan ini kami dari Guru BK {nama_sekolah} bermaksud mengundang Bapak/Ibu untuk hadir berdiskusi/konsultasi mengenai perkembangan belajar ananda pada hari {hari_tanggal} pukul {jam} WIB di Ruang BK. Atas perhatian dan kerja sama Bapak/Ibu kami ucapkan terima kasih.',
  },
  {
    id: 'WA-APRESIASI',
    label: 'Apresiasi Perkembangan Positif Siswa',
    template:
      'Assalamualaikum Wr. Wb. Yth. Bapak/Ibu {nama_ortu}. Kami dari tim BK {nama_sekolah} ingin menyampaikan apresiasi atas perkembangan positif dan prestasi ananda {nama_siswa} ({kelas}) di sekolah akhir-akhir ini. Mohon terus didampingi dan didukung di rumah. Terima kasih.',
  },
  {
    id: 'WA-KONFIRMASI',
    label: 'Konfirmasi Kehadiran Siswa',
    template:
      'Assalamualaikum Wr. Wb. Yth. Bapak/Ibu {nama_ortu}, mohon izin mengonfirmasi perihal kehadiran ananda {nama_siswa} ({kelas}) yang hari ini belum tampak mengikuti kegiatan pembelajaran di sekolah. Mohon informasinya apakah ananda sedang sakit atau ada keperluan keluarga. Terima kasih.',
  },
  {
    id: 'WA-HOMEVISIT',
    label: 'Pemberitahuan Kunjungan Rumah (Home Visit)',
    template:
      'Assalamualaikum Wr. Wb. Yth. Bapak/Ibu {nama_ortu}. Dalam rangka menjalin silaturahmi dan sinergi pendampingan ananda {nama_siswa} ({kelas}), kami dari Guru BK {nama_sekolah} berencana melakukan kunjungan rumah (Home Visit) pada {hari_tanggal} sekitar pukul {jam} WIB. Mohon konfirmasi kesediaan waktu Bapak/Ibu. Terima kasih.',
  },
];
