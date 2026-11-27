# Product Requirements Document (PRD): SI Guru BK — Sistem Informasi Guru BK (Windows Native)

## 1. Ringkasan & Visi Produk
**SI Guru BK (Sistem Informasi Guru BK)** adalah aplikasi kerja *all-in-one* berbasis **Windows Native** yang **100% gratis, berjalan luring (*offline-first*), ringan, dan tanpa biaya server**. Aplikasi ini dirancang untuk mengotomatisasi administrasi Bimbingan dan Konseling (BK) sesuai standar **POP BK**, **SKKPD**, **Kurikulum Merdeka**, dan **e-Kinerja BKN**, sekaligus melindungi kerahasiaan data konseli secara lokal sesuai **Kode Etik Bimbingan dan Konseling Indonesia**.

## 2. Prinsip Arsitektur & Standar Keamanan
1. **Offline-First & Zero Cost:** Seluruh database, kalkulasi instrumen asesmen, grafik sosiogram, dan pembuatan file Word/PDF berjalan 100% di perangkat lokal menggunakan SQLite tanpa koneksi internet maupun langganan cloud.
2. **Proteksi Asas Kerahasiaan:** Dilengkapi layar kunci PIN 6 digit (SHA-256), penguncian otomatis saat komputer ditinggal (*idle auto-lock*), pintasan kunci cepat (`Ctrl + L`), dan ekspor cadangan terenkripsi.
3. **Siap Lintas Platform (Windows -> Android):** Dibangun menggunakan **Tauri v2** (Rust + React + TypeScript) sehingga skema SQLite dan logika inti dapat dikompilasi ulang menjadi aplikasi Android pendamping pada fase berikutnya.

---

## 3. Ruang Lingkup Fitur Lengkap (7 Modul Terpadu)

### Modul 1: Identitas Sekolah, Profil Konselor & Brankas Keamanan
* **1.1 Pengaturan Kop Sekolah & Data Pejabat:** Input Logo Sekolah, Instansi/Dinas, Nama Sekolah, NPSN, Alamat, Kontak, Nama & NIP Kepala Sekolah, Koordinator BK, serta daftar Guru BK beserta kelas binaannya. Data ini otomatis terpasang di seluruh kop surat resmi, RPL, dan laporan.
* **1.2 Keamanan Berlapis (PIN & Panic Lock):** Autentikasi PIN lokal saat aplikasi dibuka, penguncian otomatis setelah idle (3/5/10 menit), dan pintasan keyboard `Ctrl + L` untuk mengunci layar seketika saat ada orang lain mendekati meja kerja Guru BK.
* **1.3 Backup, Restore & Paket Sinkronisasi:** Ekspor seluruh database SQLite dan lampiran lokal menjadi satu file cadangan terenkripsi (`.sigurubk`) untuk disimpan di flashdisk/Google Drive pribadi atau dipindahkan ke perangkat lain.

### Modul 2: Manajemen Siswa Binaan & Sistem Peringatan Dini (Siswa 360°)
* **2.1 1-Click Impor Data Dapodik / Excel:** Mengimpor ratusan data siswa dari file `.xlsx` / `.csv` (NISN, Nama, L/P, Kelas, TTL, Alamat, Nama Ayah/Ibu/Wali, No. WhatsApp Ortu, Status KIP/Kondisi Keluarga). Tersedia tombol unduh template Excel standar.
* **2.2 Profil Siswa 360°:** Tampilan satu layar yang merangkum biodata siswa, kondisi sosial-ekonomi keluarga, hasil seluruh asesmen (AKPD, Sosiometri, Gaya Belajar, Minat Karier), riwayat konseling, catatan kehadiran/pelanggaran/prestasi, dan riwayat *home visit*.
* **2.3 Early Warning System (Deteksi Dini Siswa Rawan):** Otomatis menandai siswa prioritas pendampingan apabila memenuhi indikator risiko (misal: alpa >= 3 kali berturut-turut, terdeteksi *isolated*/*rejected* di Sosiometri, memilih butir krisis pada AKPD, atau poin pelanggaran melewati ambang batas).
* **2.4 Pintasan Komunikasi WhatsApp Orang Tua:** Tombol buka WhatsApp Desktop / `wa.me` langsung ke nomor orang tua lengkap dengan pilihan draf pesan sopan (konfirmasi kehadiran, apresiasi positif, atau undangan konsultasi).

### Modul 3: Pusat Asesmen & Diagnostik Non-Tes Otomatis
* **3.1 Kalkulator AKPD (Asesmen Kebutuhan Peserta Didik):**
  * Bank soal bawaan jenjang SMP dan SMA/SMK untuk 4 Bidang Layanan (**Pribadi, Sosial, Belajar, Karier**) yang sudah dipetakan ke aspek **SKKPD**.
  * Mendukung 3 metode pengisian: (a) Input manual, (b) Impor massal hasil Excel/Google Form, (c) **Mode Kios Komputer BK** (layar terkunci khusus pengisian bergantian oleh siswa di ruang BK/Lab).
  * Otomatis menghitung persentase masalah per butir, mengurutkan topik prioritas kelas, dan menampilkan profil masalah individu siswa.
* **3.2 Generator Sosiometri & Sosiogram Interaktif:**
  * Input data pilihan teman per kelas (kriteria: teman duduk, kerja kelompok, atau teman curhat).
  * Otomatis menghitung indeks pemilihan sosial, mengelompokkan siswa **Bintang (*Star*)**, **Terabaikan (*Neglected*)**, **Terisolir (*Isolated*)**, dan **Ditolak (*Rejected*)**, serta menggambar grafik jejaring **Sosiogram** interaktif untuk deteksi dini perundungan (*bullying*).
* **3.3 Asesmen Gaya Belajar (VAK) & Minat Karier (RIASEC Holland):**
  * Kuesioner cepat untuk membantu siswa menentukan strategi belajar efektif, pemilihan mata pelajaran pilihan (Fase F SMA), serta arah studi lanjut/karier (SMK/SMA).
* **3.4 Daftar Cek Masalah (DCM) / Skrining 10 Bidang Masalah:**
  * Pemetaan cepat masalah siswa pada aspek kesehatan, ekonomi keluarga, hubungan muda-mudi, moral/agama, dan pemanfaatan waktu luang.

### Modul 4: Perencanaan Program & Auto-Generator RPL (Kurikulum Merdeka)
* **4.1 Auto-Generator Prota & Promes BK:** Menarik topik masalah tertinggi dari analisis AKPD kelas dan mendistribusikannya otomatis ke matriks Program Tahunan (Prota) dan Program Semester (Promes) pada 4 komponen layanan (Layanan Dasar, Layanan Responsif, Perencanaan Individual, Dukungan Sistem).
* **4.2 Generator RPL 1-Klik + LKPD & Evaluasi:**
  * Memilih topik prioritas dari AKPD -> sistem otomatis menyusun struktur **RPL Kurikulum Merdeka** (Komponen & Bidang Layanan, Sasaran Kelas, Capaian Layanan/SKKPD, Tujuan Layanan, Metode/Teknik, Media, Langkah Kegiatan Pendahuluan–Inti–Penutup, draf **LKPD**, serta **Instrumen Evaluasi Proses & Evaluasi Hasil**).
  * **Ekspor Langsung ke `.docx` (Word) dan `.pdf`** siap edit dan cetak.

### Modul 5: Layanan Konseling, Buku Tamu & Manajemen Kasus
* **5.1 Rekam Konseling Individu & Kelompok:** Pencatatan sesi layanan terstruktur (Identitas konseli, tanggal, pertemuan ke-, sumber rujukan, deskripsi gejala/masalah, analisis diagnosis, pendekatan/teknik konseling seperti SFBC, CBT, *Person-Centered*, *Reality Therapy*, *Behavior*, kesepakatan/komitmen hasil, dan rencana tindak lanjut).
* **5.2 Kotak Masalah & Pengajuan Konseling Digital (Mode Kios):** Halaman khusus bagi siswa yang datang ke ruang BK untuk menuliskan curhat atau mengajukan permohonan jadwal konseling secara rahasia tanpa harus antre bicara di depan siswa lain.
* **5.3 Buku Kendali Perilaku (Pelanggaran & Apresiasi):** Pencatatan poin pelanggaran tata tertib sekaligus catatan perilaku positif/prestasi siswa agar rekam jejak siswa berimbang.
* **5.4 Log Kunjungan Rumah (*Home Visit*) & Konferensi Kasus:** Form pencatatan hasil kunjungan rumah (pihak ditemui, kondisi lingkungan keluarga, temuan, kesepakatan), notula konferensi kasus bersama wali kelas/guru mapel, dan lampiran foto dokumentasi lokal.
* **5.5 Buku Tamu Ruang BK & Log Konsultasi:** Pencatatan kunjungan orang tua, wali kelas, atau tamu eksternal beserta pokok konsultasi dan tindak lanjutnya.
* **5.6 Kalender Agenda & Pengingat Tindak Lanjut:** Jadwal harian layanan BK dan daftar otomatis konseli yang harus menjalani sesi *follow-up*.

### Modul 6: Tata Persuratan Resmi BK Otomatis (Siap Cetak DOCX & PDF)
Generator surat resmi ber-kop sekolah dengan penomoran surat otomatis berurutan sesuai tata naskah dinas:
1. **Surat Panggilan Orang Tua / Wali Siswa**
2. **Lembar Persetujuan Konseling (*Informed Consent*)**
3. **Surat Tugas & Berita Acara Kunjungan Rumah (*Home Visit*)**
4. **Surat Undangan Konferensi Kasus** (untuk Wali Kelas, Waka Kesiswaan, Guru Mapel)
5. **Surat Pengantar Alih Tangan Kasus (*Referral*)** ke Psikolog / Puskesmas / Instansi Perlindungan Anak
6. **Surat Keterangan / Rekomendasi Siswa** (untuk keperluan Beasiswa, SNBP, atau Seleksi Kerja)

### Modul 7: Pelaporan, Statistik & Rekap Bukti Dukung e-Kinerja BKN
* **7.1 Kalkulator Ekuivalensi Beban Kerja (24 JP):** Menghitung otomatis pemenuhan jam kerja Guru BK berdasarkan rasio jumlah siswa binaan (150 siswa = 24 JP) beserta rekapitulasi pelaksanaan layanan mingguan.
* **7.2 Laporan Pelaksanaan Program (Lapelprog) Bulanan & Semesteran:** Rekap statistik seluruh jenis layanan (Bimbingan Klasikal, Bimbingan Kelompok, Konseling Individu, Konseling Kelompok, Konsultasi, Mediasi, Advokasi, *Home Visit*, Konferensi Kasus) dalam bentuk tabel dan grafik siap ekspor ke **`.docx` / `.pdf`** lengkap dengan kolom pengesahan Kepala Sekolah.

---

## 4. Arsitektur Teknis & Tech Stack
* **Desktop Framework:** Tauri v2 (Rust backend + WebView2 Windows) — ukuran installer ringan (~8 MB) dan siap dikompilasi ke Android di masa depan.
* **Frontend:** React 19 + TypeScript + Vite
* **UI & Styling:** Tailwind CSS + shadcn/ui + Lucide React Icons
* **Visualisasi Grafik & Sosiogram:** Recharts (grafik batang/radar AKPD) + SVG/Canvas interaktif untuk grafik jejaring Sosiogram.
* **Database Lokal:** SQLite via `@tauri-apps/plugin-sql` (file `sigurubk.db` tersimpan di direktori AppData lokal pengguna).
* **Pemroses File & Dokumen Luring:**
  * `@tauri-apps/plugin-dialog` & `@tauri-apps/plugin-fs` (dialog simpan/buka file native Windows).
  * `xlsx` (SheetJS) untuk impor Dapodik/Excel dan ekspor rekap spreadsheet.
  * `docx` untuk membangun dokumen Microsoft Word (`.docx`) asli (RPL, Prota, Promes, Surat Resmi, Laporan).
  * `jspdf` + `jspdf-autotable` untuk ekspor cepat ke PDF.

---

## 5. Skema Database SQLite Lokal (`sigurubk.db`)
1. `school_settings`: `id`, `school_name`, `npsn`, `address`, `phone_email`, `logo_base64`, `principal_name`, `principal_nip`, `coordinator_name`, `counselor_name`, `counselor_nip`, `pin_hash`, `auto_lock_minutes`, `letter_counter`.
2. `students`: `id`, `nisn`, `full_name`, `gender`, `class_name`, `grade_level`, `birth_place_date`, `address`, `parent_name`, `parent_phone`, `family_condition`, `is_kip`, `risk_flag`, `status`.
3. `akpd_questions`: `id`, `level` (SMP/SMA), `domain` (Pribadi/Sosial/Belajar/Karier), `item_number`, `statement`, `skkpd_aspect`, `default_rpl_topic`, `is_critical`.
4. `akpd_responses`: `id`, `academic_year`, `student_id`, `answers_json`, `score_pribadi`, `score_sosial`, `score_belajar`, `score_karier`, `submitted_at`.
5. `sociometry_sessions`: `id`, `academic_year`, `class_name`, `criteria_question`, `max_choices`, `choices_json`, `created_at`.
6. `other_assessments`: `id`, `student_id`, `assessment_type` (VAK/RIASEC/DCM), `result_summary`, `detail_json`, `taken_at`.
7. `rpl_documents`: `id`, `academic_year`, `semester`, `target_class`, `service_component`, `service_domain`, `topic`, `skkpd_goal`, `method`, `media`, `steps_json`, `lkpd_text`, `evaluation_json`, `created_at`.
8. `counseling_records`: `id`, `student_id`, `session_date`, `session_number`, `service_type` (Individu/Kelompok/Konsultasi/Mediasi), `referral_source`, `symptoms`, `diagnosis`, `counseling_approach`, `summary`, `follow_up_plan`, `next_session_date`.
9. `student_inbox`: `id`, `student_name`, `class_name`, `category`, `message`, `preferred_time`, `status` (Baru/Dijadwalkan/Selesai), `created_at`.
10. `behavior_logs`: `id`, `student_id`, `log_date`, `category` (Pelanggaran/Prestasi), `description`, `points`, `action_taken`.
11. `home_visits`: `id`, `student_id`, `visit_date`, `attendees`, `family_condition`, `findings`, `agreement`, `photo_path`.
12. `guest_book`: `id`, `visit_date`, `visitor_name`, `visitor_role` (Orang Tua/Wali Kelas/Guru Mapel/Tamu), `related_student_id`, `purpose`, `follow_up`.
13. `generated_letters`: `id`, `letter_number`, `letter_type`, `student_id`, `issue_date`, `content_json`.

---

## 6. Desain Antarmuka (UX) & Navigasi
* **Palet Warna Tenang & Profesional:** Hijau Sage / Teal (`#0F766E`) dipadukan dengan latar bersih (`#F8FAFC`) dan kartu putih (`#FFFFFF`) agar nyaman digunakan mengetik laporan dalam durasi lama.
* **Navigasi Sidebar Kiri (8 Menu Utama):**
  1. `Beranda` (Jadwal hari ini, daftar siswa *Early Warning*, antrean Kotak Masalah, statistik ringkas)
  2. `Data Siswa` (Direktori kelas, impor Excel, Profil Siswa 360°)
  3. `Asesmen` (Kalkulator AKPD + Mode Kios, Sosiometri & Sosiogram, VAK/RIASEC/DCM)
  4. `Program & RPL` (Auto-Prota/Promes, Generator RPL + LKPD ke Word/PDF)
  5. `Layanan & Kasus` (Rekam Konseling, Buku Perilaku, *Home Visit*, Buku Tamu)
  6. `Persuratan` (6 jenis surat resmi otomatis ber-kop sekolah)
  7. `Laporan & e-Kinerja` (Lapelprog Bulanan/Semesteran, Kalkulator Ekuivalensi 24 JP)
  8. `Pengaturan & Keamanan` (Kop Sekolah, PIN & Auto-Lock, Backup `.sigurubk`)