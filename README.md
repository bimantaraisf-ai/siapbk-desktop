# SI Guru BK — Sistem Informasi Guru BK

Aplikasi desktop untuk membantu Guru Bimbingan dan Konseling (BK) mengelola administrasi konseli, asesmen, program layanan, agenda kegiatan, dan pertukaran data secara terstruktur dengan penyimpanan lokal di perangkat.

## Fitur Utama

* **Brankas Kerahasiaan BK (PIN 6 Digit & Penyimpanan Lokal):** Mengamankan akses data konseli menggunakan PIN 6 digit dengan penyimpanan basis data lokal (`sigurubk.db`) dan *salt* (`sigurubk.salt`) di direktori data aplikasi pengguna, lengkap dengan migrasi skema otomatis.
* **Manajemen Data Siswa & Layanan BK:** Pengelolaan data siswa/konseli, catatan layanan serta kasus, dan dukungan alur kerja administrasi BK harian.
* **Asesmen & 5 Variasi Diagram AKPD:** Visualisasi hasil asesmen kebutuhan peserta didik (AKPD) melalui beberapa variasi diagram (seperti Top 10 Masalah, Porsi POP BK & RPL, Profil Antar Kelas Bar/Radar, Heatmap Matriks, dan Peringkat Siswa).
* **Tracker Progres Program & RPL:** Pemantauan status dan progres program serta Rencana Pelaksanaan Layanan (RPL), termasuk transisi status *Terjadwal* dan *Terlaksana*.
* **Kalender Internal & Sinkronisasi Jadwal:** Pengelolaan agenda BK dalam tampilan bulan, minggu, dan daftar agenda, mendukung ekspor/sinkronisasi jadwal (`.ics` / Google Calendar) serta pertukaran data antarperangkat di jaringan lokal.
* **Auto-Update Terverifikasi:** Pemeriksaan pembaruan rilis otomatis melalui manifes `latest.json` dan verifikasi tanda tangan kriptografi `minisign` pada aset GitHub Releases.

## Teknologi & Struktur Proyek

* **Frontend & Web:** React, TypeScript, Vite, dan Tailwind CSS
* **Desktop Runtime:** Tauri v2 (Rust) dengan penyimpanan lokal SQLite
* **Struktur Direktori Utama:**
  * `src/` — Komponen antarmuka, halaman modul BK, dan logika *client*
  * `src-tauri/` — Konfigurasi Tauri (`tauri.conf.json`), `Cargo.toml`, dan kode backend Rust (`src/db.rs`, migrasi skema)
  * `latest.json` — Manifes pembaruan rilis untuk *updater* Tauri

## Menjalankan Proyek Secara Lokal

### Prasyarat
* **Node.js** (LTS) dan **npm**
* **Rust** (`rustc` dan `cargo`) serta *toolchain* bawaan Tauri di Windows

### Langkah Menjalankan

1. **Pasang dependensi frontend:**
   ```bash
   npm install
$readme = Get-Clipboard -Raw
   [System.IO.File]::WriteAllText("$PWD\README.md", $readme, [System.Text.UTF8Encoding]::new($false))
   git status -s README.md
