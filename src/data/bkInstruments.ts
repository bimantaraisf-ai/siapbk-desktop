export type EducationLevel = 'SMP' | 'SMA' | 'ALL';
export type ServiceDomain = 'Pribadi' | 'Sosial' | 'Belajar' | 'Karier';
export type ServiceComponent =
  | 'Layanan Dasar'
  | 'Layanan Responsif'
  | 'Perencanaan Individual'
  | 'Dukungan Sistem';

export interface AkpdQuestionItem {
  id: string;
  level: EducationLevel;
  domain: ServiceDomain;
  itemNumber: number;
  statement: string;
  skkpdAspect: string;
  defaultRplTopic: string;
  recommendedComponent: ServiceComponent;
  isCritical: boolean;
}

export interface VakQuestionItem {
  id: string;
  style: 'Visual' | 'Auditori' | 'Kinestetik';
  statement: string;
}

export interface RiasecQuestionItem {
  id: string;
  code: 'R' | 'I' | 'A' | 'S' | 'E' | 'C';
  typeName: string;
  statement: string;
}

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

export const AKPD_BANK_SOAL: AkpdQuestionItem[] = [
  // ==================== BIDANG PRIBADI ====================
  {
    id: 'AKPD-P01',
    level: 'ALL',
    domain: 'Pribadi',
    itemNumber: 1,
    statement: 'Saya sering merasa cemas, gelisah, atau mudah marah tanpa sebab yang jelas',
    skkpdAspect: '3. Kematangan Emosi',
    defaultRplTopic: 'Mengelola Emosi dan Stres Remaja Secara Sehat',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-P02',
    level: 'ALL',
    domain: 'Pribadi',
    itemNumber: 2,
    statement: 'Saya merasa kurang percaya diri dengan penampilan atau kemampuan diri sendiri',
    skkpdAspect: '7. Pengembangan Diri',
    defaultRplTopic: 'Membangun Konsep Diri Positif dan Kepercayaan Diri',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-P03',
    level: 'ALL',
    domain: 'Pribadi',
    itemNumber: 3,
    statement: 'Saya belum konsisten menjalankan ibadah wajib sesuai agama yang saya anut',
    skkpdAspect: '1. Landasan Hidup Religius',
    defaultRplTopic: 'Membentuk Kebiasaan Positif dan Kesadaran Spiritual Remaja',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-P04',
    level: 'ALL',
    domain: 'Pribadi',
    itemNumber: 4,
    statement: 'Saya kecanduan bermain game online atau media sosial hingga lupa waktu istirahat',
    skkpdAspect: '2. Landasan Perilaku Etis',
    defaultRplTopic: 'Detoks Digital dan Manajemen Waktu Penggunaan Gawai',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-P05',
    level: 'ALL',
    domain: 'Pribadi',
    itemNumber: 5,
    statement: 'Saya merasa tertekan dengan masalah keluarga di rumah dan tidak tahu harus bercerita ke siapa',
    skkpdAspect: '3. Kematangan Emosi',
    defaultRplTopic: 'Resiliensi Diri Menghadapi Konflik Keluarga',
    recommendedComponent: 'Layanan Responsif',
    isCritical: true,
  },
  {
    id: 'AKPD-P06',
    level: 'ALL',
    domain: 'Pribadi',
    itemNumber: 6,
    statement: 'Saya pernah berpikir untuk menyakiti diri sendiri ketika menghadapi masalah berat',
    skkpdAspect: '3. Kematangan Emosi',
    defaultRplTopic: 'Pertolongan Pertama Psikologis dan Kesehatan Mental Remaja',
    recommendedComponent: 'Layanan Responsif',
    isCritical: true,
  },
  {
    id: 'AKPD-P07',
    level: 'SMA',
    domain: 'Pribadi',
    itemNumber: 7,
    statement: 'Saya kesulitan mengendalikan pengeluaran uang saku dan belum terbiasa menabung',
    skkpdAspect: '8. Perilaku Kewirausahaan / Kemandirian Perilaku Ekonomis',
    defaultRplTopic: 'Literasi Finansial dan Perencanaan Keuangan Pelajar',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },

  // ==================== BIDANG SOSIAL ====================
  {
    id: 'AKPD-S01',
    level: 'ALL',
    domain: 'Sosial',
    itemNumber: 8,
    statement: 'Saya merasa kesulitan bergaul dan belum memiliki teman dekat di kelas',
    skkpdAspect: '10. Kematangan Hubungan dengan Teman Sebaya',
    defaultRplTopic: 'Keterampilan Komunikasi Asertif dan Membangun Pertemanan Sehat',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-S02',
    level: 'ALL',
    domain: 'Sosial',
    itemNumber: 9,
    statement: 'Saya sering menjadi korban ejekan, pengucilan, atau perundungan (bullying) di sekolah maupun media sosial',
    skkpdAspect: '5. Kesadaran Tanggung Jawab Sosial',
    defaultRplTopic: 'Stop Bullying dan Cyberbullying: Membangun Lingkungan Sekolah Aman',
    recommendedComponent: 'Layanan Responsif',
    isCritical: true,
  },
  {
    id: 'AKPD-S03',
    level: 'ALL',
    domain: 'Sosial',
    itemNumber: 10,
    statement: 'Saya sulit menolak ajakan teman meskipun ajakan tersebut melanggar tata tertib sekolah',
    skkpdAspect: '2. Landasan Perilaku Etis',
    defaultRplTopic: 'Menghadapi Tekanan Teman Sebaya (Peer Pressure) dengan Berani Berkata Tidak',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-S04',
    level: 'ALL',
    domain: 'Sosial',
    itemNumber: 11,
    statement: 'Saya kurang memahami etika berkomunikasi yang sopan dengan guru dan orang yang lebih tua',
    skkpdAspect: '5. Kesadaran Tanggung Jawab Sosial',
    defaultRplTopic: 'Etika Pergaulan dan Tata Krama Berkomunikasi di Era Digital',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-S05',
    level: 'SMA',
    domain: 'Sosial',
    itemNumber: 12,
    statement: 'Saya belum memahami batasan pergaulan yang sehat dengan lawan jenis',
    skkpdAspect: '6. Kesadaran Gender',
    defaultRplTopic: 'Pergaulan Sehat Remaja dan Pencegahan Kekerasan Berbasis Gender',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-S06',
    level: 'SMA',
    domain: 'Sosial',
    itemNumber: 13,
    statement: 'Saya tertarik mengetahui kesiapan fisik dan mental sebelum memasuki jenjang kehidupan berkeluarga di masa depan',
    skkpdAspect: '11. Kesiapan Diri untuk Menikah dan Berkeluarga',
    defaultRplTopic: 'Memahami Tanggung Jawab dan Kesiapan Berkeluarga di Masa Dewasa',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },

  // ==================== BIDANG BELAJAR ====================
  {
    id: 'AKPD-B01',
    level: 'ALL',
    domain: 'Belajar',
    itemNumber: 14,
    statement: 'Saya sering menunda-nunda mengerjakan tugas sekolah hingga mendekati batas waktu (prokrastinasi)',
    skkpdAspect: '4. Kematangan Intelektual',
    defaultRplTopic: 'Strategi Mengatasi Prokrastinasi Akademik dan Manajemen Jadwal Belajar',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-B02',
    level: 'ALL',
    domain: 'Belajar',
    itemNumber: 15,
    statement: 'Saya belum mengetahui gaya belajar yang paling sesuai dengan diri saya sehingga materi sulit dipahami',
    skkpdAspect: '4. Kematangan Intelektual',
    defaultRplTopic: 'Mengenali Gaya Belajar (VAK) dan Teknik Mencatat Efektif',
    recommendedComponent: 'Perencanaan Individual',
    isCritical: false,
  },
  {
    id: 'AKPD-B03',
    level: 'ALL',
    domain: 'Belajar',
    itemNumber: 16,
    statement: 'Saya merasa kehilangan motivasi belajar dan sering mengantuk di kelas',
    skkpdAspect: '7. Pengembangan Diri',
    defaultRplTopic: 'Meningkatkan Motivasi Intrinsik dan Fokus Belajar di Kelas',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-B04',
    level: 'ALL',
    domain: 'Belajar',
    itemNumber: 17,
    statement: 'Saya merasa gugup berlebihan dan blank saat menghadapi ujian atau presentasi di depan kelas',
    skkpdAspect: '3. Kematangan Emosi',
    defaultRplTopic: 'Mengatasi Kecemasan Akademik dan Teknik Public Speaking di Kelas',
    recommendedComponent: 'Layanan Dasar',
    isCritical: false,
  },
  {
    id: 'AKPD-B05',
    level: 'ALL',
    domain: 'Belajar',
    itemNumber: 18,
    statement: 'Saya sering membolos atau merasa terpaksa berangkat ke sekolah',
    skkpdAspect: '2. Landasan Perilaku Etis',
    defaultRplTopic: 'Menemukan Makna Sekolah dan Pencegahan Putus Sekolah',
    recommendedComponent: 'Layanan Responsif',
    isCritical: true,
  },

  // ==================== BIDANG KARIER ====================
  {
    id: 'AKPD-K01',
    level: 'SMP',
    domain: 'Karier',
    itemNumber: 19,
    statement: 'Saya masih bingung menentukan pilihan sekolah lanjutan antara SMA, SMK, atau MA',
    skkpdAspect: '9. Wawasan dan Kesiapan Karier',
    defaultRplTopic: 'Eksplorasi Pilihan Studi Lanjut Pasca SMP (SMA vs SMK vs MA)',
    recommendedComponent: 'Perencanaan Individual',
    isCritical: false,
  },
  {
    id: 'AKPD-K02',
    level: 'SMA',
    domain: 'Karier',
    itemNumber: 20,
    statement: 'Saya bingung memilih mata pelajaran pilihan di Fase F yang sesuai dengan rencana jurusan kuliah',
    skkpdAspect: '9. Wawasan dan Kesiapan Karier',
    defaultRplTopic: 'Pemetaan Mata Pelajaran Pilihan Kurikulum Merdeka Berbasis Minat Bakat',
    recommendedComponent: 'Perencanaan Individual',
    isCritical: false,
  },
  {
    id: 'AKPD-K03',
    level: 'SMA',
    domain: 'Karier',
    itemNumber: 21,
    statement: 'Saya belum memiliki gambaran jurusan perguruan tinggi, jalur seleksi (SNBP/SNBT), atau informasi beasiswa',
    skkpdAspect: '9. Wawasan dan Kesiapan Karier',
    defaultRplTopic: 'Strategi Sukses Studi Lanjut: SNBP, SNBT, Kedinasan, dan Beasiswa',
    recommendedComponent: 'Perencanaan Individual',
    isCritical: false,
  },
  {
    id: 'AKPD-K04',
    level: 'SMA',
    domain: 'Karier',
    itemNumber: 22,
    statement: 'Saya berencana langsung bekerja atau berwirausaha setelah lulus tetapi belum tahu cara menyiapkan diri',
    skkpdAspect: '8. Perilaku Kewirausahaan / Kemandirian Perilaku Ekonomis',
    defaultRplTopic: 'Persiapan Memasuki Dunia Kerja (CV, Wawancara) dan Peluang Wirausaha Muda',
    recommendedComponent: 'Perencanaan Individual',
    isCritical: false,
  },
  {
    id: 'AKPD-K05',
    level: 'ALL',
    domain: 'Karier',
    itemNumber: 23,
    statement: 'Pilihan cita-cita saya bertentangan dengan keinginan orang tua',
    skkpdAspect: '9. Wawasan dan Kesiapan Karier',
    defaultRplTopic: 'Menyelaraskan Rencana Karier Pribadi dengan Harapan Orang Tua',
    recommendedComponent: 'Layanan Responsif',
    isCritical: false,
  },
];

// ==================== INSTRUMEN GAYA BELAJAR (VAK) ====================
export const VAK_QUESTIONS: VakQuestionItem[] = [
  { id: 'VAK-1', style: 'Visual', statement: 'Saya lebih mudah mengingat materi jika membaca catatan berwarna, diagram, atau peta konsep.' },
  { id: 'VAK-2', style: 'Auditori', statement: 'Saya lebih cepat paham ketika mendengarkan penjelasan guru atau berdiskusi dengan teman.' },
  { id: 'VAK-3', style: 'Kinestetik', statement: 'Saya lebih mudah mengerti jika langsung mempraktikkan atau melakukan simulasi gerakan.' },
  { id: 'VAK-4', style: 'Visual', statement: 'Saat belajar, saya terganggu jika meja belajar berantakan atau terlalu banyak gerakan di sekitar.' },
  { id: 'VAK-5', style: 'Auditori', statement: 'Saya sering membaca materi dengan suara pelan atau mengulanginya secara lisan agar hafal.' },
  { id: 'VAK-6', style: 'Kinestetik', statement: 'Saya sulit duduk diam terlalu lama dan sering menggerakkan tangan/kaki saat berpikir.' },
  { id: 'VAK-7', style: 'Visual', statement: 'Saya mudah mengingat wajah seseorang, tetapi sering lupa namanya.' },
  { id: 'VAK-8', style: 'Auditori', statement: 'Saya mudah mengingat nama seseorang atau lirik lagu, tetapi sering lupa wajahnya.' },
  { id: 'VAK-9', style: 'Kinestetik', statement: 'Saya paling menyukai pelajaran olahraga, praktikum laboratorium, atau bengkel kerja.' },
];

export const VAK_RECOMMENDATIONS: Record<'Visual' | 'Auditori' | 'Kinestetik', string> = {
  Visual: 'Gunakan mind-mapping, stabilo warna-warni, rangkuman tabel, dan video pembelajaran visual.',
  Auditori: 'Rekam ringkasan materi, belajar berkelompok dengan tanya-jawab lisan, dan dengarkan podcast edukasi.',
  Kinestetik: 'Terapkan teknik Pomodoro (belajar 25 menit diselingi gerak 5 menit), buat alat peraga, dan perbanyak latihan praktik.',
};

// ==================== INSTRUMEN MINAT KARIER (RIASEC HOLLAND) ====================
export const RIASEC_QUESTIONS: RiasecQuestionItem[] = [
  { id: 'R1', code: 'R', typeName: 'Realistic (Praktis/Teknis)', statement: 'Saya suka merakit, memperbaiki alat elektronik, mesin, atau bekerja di luar ruangan.' },
  { id: 'R2', code: 'R', typeName: 'Realistic (Praktis/Teknis)', statement: 'Saya lebih senang bekerja menggunakan peralatan nyata daripada bekerja di balik meja.' },
  { id: 'I1', code: 'I', typeName: 'Investigative (Analitis/Sains)', statement: 'Saya senang memecahkan teka-teki logika, melakukan eksperimen sains, atau menganalisis data.' },
  { id: 'I2', code: 'I', typeName: 'Investigative (Analitis/Sains)', statement: 'Saya tertarik mencari tahu penyebab mendalam di balik suatu fenomena alam atau teknologi.' },
  { id: 'A1', code: 'A', typeName: 'Artistic (Kreatif/Seni)', statement: 'Saya senang menggambar, desain grafis, menulis cerita, bermusik, atau membuat konten kreatif.' },
  { id: 'A2', code: 'A', typeName: 'Artistic (Kreatif/Seni)', statement: 'Saya menyukai kebebasan berekspresi tanpa terikat aturan kerja yang terlalu kaku.' },
  { id: 'S1', code: 'S', typeName: 'Social (Sosial/Membantu)', statement: 'Saya senang mengajar, melatih, mendengarkan curhat teman, atau terlibat kegiatan relawan.' },
  { id: 'S2', code: 'S', typeName: 'Social (Sosial/Membantu)', statement: 'Saya merasa puas ketika bisa membantu orang lain menyelesaikan masalahnya.' },
  { id: 'E1', code: 'E', typeName: 'Enterprising (Kepemimpinan/Bisnis)', statement: 'Saya suka memimpin kelompok, bernegosiasi, berjualan, atau merancang ide bisnis.' },
  { id: 'E2', code: 'E', typeName: 'Enterprising (Kepemimpinan/Bisnis)', statement: 'Saya percaya diri meyakinkan orang lain dalam presentasi atau organisasi sekolah.' },
  { id: 'C1', code: 'C', typeName: 'Conventional (Administratif/Terstruktur)', statement: 'Saya senang menyusun jadwal, mengelola pembukuan keuangan, dan merapikan arsip data.' },
  { id: 'C2', code: 'C', typeName: 'Conventional (Administratif/Terstruktur)', statement: 'Saya teliti terhadap angka, aturan prosedur, dan detail pekerjaan administratif.' },
];

export const RIASEC_CAREER_MAP: Record<'R' | 'I' | 'A' | 'S' | 'E' | 'C', { title: string; majors: string }> = {
  R: { title: 'Realistic (Doers)', majors: 'Teknik Mesin, Teknik Elektro, Teknik Sipil, Agronomi, Otomotif, Kehutanan' },
  I: { title: 'Investigative (Thinkers)', majors: 'Kedokteran, Farmasi, Ilmu Komputer/IT, Matematika, Statistika, Biologi, Kimia' },
  A: { title: 'Artistic (Creators)', majors: 'DKV, Arsitektur, Seni Musik/Tari, Sastra, Ilmu Komunikasi, Perfilman' },
  S: { title: 'Social (Helpers)', majors: 'Bimbingan dan Konseling, Psikologi, Pendidikan Guru, Keperawatan, Kesejahteraan Sosial' },
  E: { title: 'Enterprising (Persuaders)', majors: 'Manajemen Bisnis, Ilmu Hukum, Hubungan Internasional, Pemasaran, Kewirausahaan' },
  C: { title: 'Conventional (Organizers)', majors: 'Akuntansi, Perbankan, Administrasi Publik/Perkantoran, Sistem Informasi, Aktuaria' },
};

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