import {
  AlignmentType,
  BorderStyle,
  Document,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  CASE_DOC_TYPE_OPTIONS,
  composeBirthPlaceDate,
  createDefaultCaseDocPayload,
  formatAkpdSummaryLines,
  formatDateId,
  parseCaseDocPayload,
  parseDimensiProfilLulusan,
  resolvePrimaryParentContact,
  summarizeStudentAkpdResponse,
  type LapelprogReport,
  type ProtaPromesEntry,
  type StudentAkpdSummary,
  type Workload24JpResult,
} from './bkLogic';
import {
  DIMENSI_PROFIL_LULUSAN,
  type AkpdQuestionRow,
  type AkpdResponse,
  type BkCaseDocument,
  type BkEvaluationEntry,
  type BkJournalEntry,
  type CaseConferenceDocPayload,
  type HomeVisitDocPayload,
  type InformedConsentDocPayload,
  type LetterContentPayload,
  type ReferralDocPayload,
  type RplDocument,
  type RplEvaluation,
  type RplSteps,
  type SchoolSettings,
  type ServiceActivityReport,
  type Student360Detail,
} from '../types/models';

function dataUrlToUint8Array(dataUrl: string): Uint8Array | null {
  if (!dataUrl || !dataUrl.includes(',')) return null;
  try {
    const base64 = dataUrl.split(',')[1];
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

const SAFE_EXPORT_IMAGE_RE = /^data:image\/(png|jpeg);base64,/i;

function parseSafeExportLogo(dataUrl?: string | null): {
  dataUrl: string;
  docxType: 'png' | 'jpg';
  pdfFormat: 'PNG' | 'JPEG';
} | null {
  const clean = (dataUrl ?? '').trim();
  const m = clean.match(SAFE_EXPORT_IMAGE_RE);
  if (!m) return null;
  const isJpeg = m[1].toLowerCase() === 'jpeg';
  return {
    dataUrl: clean,
    docxType: isJpeg ? 'jpg' : 'png',
    pdfFormat: isJpeg ? 'JPEG' : 'PNG',
  };
}

function makeLogoCellDocx(
  logo: ReturnType<typeof parseSafeExportLogo>,
  borders: {
    top: { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; color: string };
    bottom: { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; color: string };
    left: { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; color: string };
    right: { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; color: string };
  },
): TableCell {
  const bytes = logo ? dataUrlToUint8Array(logo.dataUrl) : null;
  return new TableCell({
    width: { size: 15, type: WidthType.PERCENTAGE },
    borders,
    children:
      logo && bytes
        ? [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [
                new ImageRun({
                  type: logo.docxType,
                  data: bytes,
                  transformation: { width: 56, height: 56 },
                }),
              ],
            }),
          ]
        : [new Paragraph('')],
  });
}

function makeKopHeaderDocx(settings: SchoolSettings): (Paragraph | Table)[] {
  const leftLogo = parseSafeExportLogo(settings.logo_left_data_url);
  const rightLogo = parseSafeExportLogo(settings.logo_right_data_url || settings.logo_base64);
  const line1 = (settings.institution_header_line1 ?? '').trim();
  const line2 =
    (settings.institution_header_line2 ?? '').trim() || (settings.department_name ?? '').trim();
  const contactLine =
    [
      (settings.school_phone ?? '').trim() ? `Telp. ${settings.school_phone?.trim()}` : '',
      (settings.school_email ?? '').trim() ? `Email: ${settings.school_email?.trim()}` : '',
      (settings.school_website ?? '').trim(),
    ]
      .filter(Boolean)
      .join(' • ') || (settings.phone_email ?? '').trim();
  const headerTextParagraphs = [
    ...(line1
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: line1.toUpperCase(), size: 20, bold: true })],
          }),
        ]
      : []),
    ...(line2
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: line2.toUpperCase(), size: 20, bold: true })],
          }),
        ]
      : []),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: settings.school_name.toUpperCase(), size: 26, bold: true })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new TextRun({
          text: [
            settings.npsn ? `NPSN: ${settings.npsn}` : '',
            settings.address,
            contactLine,
          ]
            .filter(Boolean)
            .join(' • ') || 'Unit Bimbingan dan Konseling',
          size: 18,
        }),
      ],
    }),
  ];

  const noBorder = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.DOUBLE, size: 12, color: '0F172A' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };

  const kopTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          makeLogoCellDocx(leftLogo, noBorder),
          new TableCell({
            width: { size: 70, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: headerTextParagraphs,
          }),
          makeLogoCellDocx(rightLogo, noBorder),
        ],
      }),
    ],
  });

  return [kopTable, new Paragraph({ text: '', spacing: { after: 160 } })];
}

function makeSignatureDocx(settings: SchoolSettings): Table {
  const noBorder = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };
  const today = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: 50, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: [
              new Paragraph({ children: [new TextRun({ text: 'Mengetahui,', size: 21 })] }),
              new Paragraph({ children: [new TextRun({ text: 'Kepala Sekolah', size: 21, bold: true })] }),
              new Paragraph({ text: '', spacing: { after: 560 } }),
              new Paragraph({
                children: [new TextRun({ text: settings.principal_name || '....................................', bold: true, underline: {}, size: 21 })],
              }),
              new Paragraph({
                children: [new TextRun({ text: `NIP. ${settings.principal_nip || '-'}`, size: 19 })],
              }),
            ],
          }),
          new TableCell({
            width: { size: 50, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: [
              new Paragraph({ children: [new TextRun({ text: `Ditetapkan pada ${today}`, size: 21 })] }),
              new Paragraph({ children: [new TextRun({ text: 'Guru BK / Konselor', size: 21, bold: true })] }),
              new Paragraph({ text: '', spacing: { after: 560 } }),
              new Paragraph({
                children: [new TextRun({ text: settings.counselor_name || '....................................', bold: true, underline: {}, size: 21 })],
              }),
              new Paragraph({
                children: [new TextRun({ text: `NIP. ${settings.counselor_nip || '-'}`, size: 19 })],
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function drawKopPdf(doc: jsPDF, settings: SchoolSettings): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const leftLogo = parseSafeExportLogo(settings.logo_left_data_url);
  const rightLogo = parseSafeExportLogo(settings.logo_right_data_url || settings.logo_base64);
  if (leftLogo) {
    try {
      doc.addImage(leftLogo.dataUrl, leftLogo.pdfFormat, 16, 12, 18, 18);
    } catch {
      // Lewati logo kiri jika gambar tidak valid agar PDF tetap terbuat.
    }
  }
  if (rightLogo) {
    try {
      doc.addImage(rightLogo.dataUrl, rightLogo.pdfFormat, pageWidth - 34, 12, 18, 18);
    } catch {
      // Lewati logo kanan jika gambar tidak valid agar PDF tetap terbuat.
    }
  }
  const centerX = pageWidth / 2;
  let y = 14;
  const line1 = (settings.institution_header_line1 ?? '').trim();
  const line2 =
    (settings.institution_header_line2 ?? '').trim() || (settings.department_name ?? '').trim();
  if (line1) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(line1.toUpperCase(), centerX, y, { align: 'center' });
    y += 4.5;
  }
  if (line2) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(line2.toUpperCase(), centerX, y, { align: 'center' });
    y += 5;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(settings.school_name.toUpperCase(), centerX, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const contactLine =
    [
      (settings.school_phone ?? '').trim() ? `Telp. ${settings.school_phone?.trim()}` : '',
      (settings.school_email ?? '').trim() ? `Email: ${settings.school_email?.trim()}` : '',
      (settings.school_website ?? '').trim(),
    ]
      .filter(Boolean)
      .join(' • ') || (settings.phone_email ?? '').trim();
  const sub =
    [settings.npsn ? `NPSN: ${settings.npsn}` : '', settings.address, contactLine]
      .filter(Boolean)
      .join(' • ') || 'Unit Bimbingan dan Konseling';
  doc.text(sub, centerX, y, { align: 'center', maxWidth: pageWidth - 80 });
  y += 7;
  doc.setLineWidth(0.7);
  doc.line(14, y, pageWidth - 14, y);
  doc.setLineWidth(0.25);
  doc.line(14, y + 1.2, pageWidth - 14, y + 1.2);
  return y + 8;
}

function extractRplDeepLearningView(rpl: RplDocument, settings: SchoolSettings) {
  const steps = JSON.parse(rpl.steps_json || '{}') as Partial<RplSteps>;
  const evaluation = JSON.parse(rpl.evaluation_json || '{}') as Partial<RplEvaluation>;
  const selectedDimensi = new Set(parseDimensiProfilLulusan(rpl.dimensi_profil_lulusan));
  const satuanPendidikan = (rpl.satuan_pendidikan ?? '').trim() || settings.school_name;
  const kelasSemester = (rpl.kelas_semester ?? '').trim() || `${rpl.target_class} / ${rpl.semester}`;
  const komponen = (rpl.komponen_pop ?? '').trim() || rpl.service_component;
  const jenisLayanan = (rpl.jenis_layanan ?? '').trim() || 'Bimbingan Klasikal';
  const alokasiWaktu = (rpl.alokasi_waktu ?? '').trim() || steps.durasi || '2 JP x @ 45 Menit';
  const tanggalPelaksanaan =
    (rpl.tanggal_pelaksanaan ?? '').trim() ||
    (rpl.tanggal_realisasi ?? '').trim() ||
    (rpl.tanggal_rencana ?? '').trim() ||
    '-';
  const statusPelaksanaan =
    rpl.status_pelaksanaan === 'Terlaksana' || rpl.status === 'terlaksana' ? 'Terlaksana' : 'Rencana';

  const tujuanUmum = (rpl.tujuan_umum ?? '').trim() || rpl.purpose || '-';
  const tujuanKhusus = (rpl.tujuan_khusus ?? '').trim();
  const praktikPedagogis =
    (rpl.praktik_pedagogis ?? '').trim() ||
    [rpl.method, rpl.media ? `Media: ${rpl.media}` : ''].filter(Boolean).join('. ') ||
    '-';
  const lingkunganLines = [
    rpl.lingkungan_ruang_fisik ? `• Ruang Fisik: ${rpl.lingkungan_ruang_fisik}` : '',
    rpl.lingkungan_ruang_virtual ? `• Ruang Virtual: ${rpl.lingkungan_ruang_virtual}` : '',
    rpl.lingkungan_budaya_belajar ? `• Budaya Belajar: ${rpl.lingkungan_budaya_belajar}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    satuanPendidikan,
    kelasSemester,
    komponen,
    jenisLayanan,
    alokasiWaktu,
    tanggalPelaksanaan,
    statusPelaksanaan,
    identifikasi: (rpl.identifikasi_layanan ?? '').trim() || '-',
    selectedDimensi,
    capaian: (rpl.capaian_layanan ?? '').trim() || rpl.skkpd_goal || '-',
    topik: rpl.topic || '-',
    tujuanText: tujuanKhusus
      ? `Tujuan Umum:\n${tujuanUmum}\n\nTujuan Khusus:\n${tujuanKhusus}`
      : `Tujuan Umum:\n${tujuanUmum}`,
    praktikPedagogis,
    mitra: (rpl.mitra_layanan ?? '').trim() || '-',
    lingkungan: lingkunganLines || '-',
    pemanfaatanDigital: (rpl.pemanfaatan_digital ?? '').trim() || '-',
    kegiatanAwal: (rpl.kegiatan_awal ?? '').trim() || steps.apersepsi || '-',
    intiMemahami: (rpl.inti_memahami ?? '').trim() || steps.inti || '-',
    intiMengaplikasi: (rpl.inti_mengaplikasi ?? '').trim() || '-',
    intiMerefleksi: (rpl.inti_merefleksi ?? '').trim() || '-',
    kegiatanPenutup: (rpl.kegiatan_penutup ?? '').trim() || steps.penutup || '-',
    asesmenProses: (rpl.asesmen_proses ?? '').trim() || evaluation.proses || '-',
    asesmenHasil: (rpl.asesmen_hasil ?? '').trim() || evaluation.hasil || '-',
    catatanTindakLanjut:
      (rpl.catatan_tindak_lanjut ?? '').trim() ||
      (rpl.catatan_evaluasi ?? '').trim() ||
      evaluation.revisionNote ||
      '-',
  };
}

export async function buildRplDocxBytes(
  rpl: RplDocument,
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const v = extractRplDeepLearningView(rpl, settings);
  const dimensiText = DIMENSI_PROFIL_LULUSAN.map(
    (d, i) => `${i + 1}. ${d}${v.selectedDimensi.has(d) ? ' √' : ''}`,
  ).join('\n');

  const row = (label: string, value: string) =>
    new TableRow({
      children: [
        new TableCell({
          width: { size: 28, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 19 })] })],
        }),
        new TableCell({
          width: { size: 72, type: WidthType.PERCENTAGE },
          children: value
            .split('\n')
            .map((line) => new Paragraph({ children: [new TextRun({ text: line, size: 19 })] })),
        }),
      ],
    });

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({
                text: 'RENCANA PELAKSANAAN LAYANAN BIMBINGAN KONSELING',
                bold: true,
                size: 24,
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: 'PENDEKATAN DEEP LEARNING', bold: true, size: 22 })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 160 },
            children: [
              new TextRun({
                text: `${v.satuanPendidikan.toUpperCase()} • TAHUN PELAJARAN ${rpl.academic_year}`,
                bold: true,
                size: 20,
              }),
            ],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              row('Nama Satuan Pendidikan', v.satuanPendidikan),
              row('Kelas / Semester', v.kelasSemester),
              row('Komponen / Bidang', `${v.komponen} / Bidang ${rpl.service_domain}`),
              row('Materi / Topik Layanan', v.topik),
              row('Jenis Layanan', v.jenisLayanan),
              row('Alokasi Waktu', v.alokasiWaktu),
              row('Tanggal / Status', `${v.tanggalPelaksanaan} (${v.statusPelaksanaan})`),
              row('Identifikasi Layanan', v.identifikasi),
              row('Dimensi Profil Lulusan', dimensiText),
              row('Capaian Layanan', v.capaian),
              row('Tujuan Layanan', v.tujuanText),
              row('Praktik Pedagogis', v.praktikPedagogis),
              row('Mitra Layanan', v.mitra),
              row('Lingkungan Belajar', v.lingkungan),
              row('Pemanfaatan Digital', v.pemanfaatanDigital),
              row('Langkah A. Awal\n(Berkesadaran, Bergembira)', v.kegiatanAwal),
              row('Langkah B. Inti — Memahami\n(Berkesadaran, Bermakna)', v.intiMemahami),
              row('Langkah B. Inti — Mengaplikasi\n(Bermakna, Bergembira)', v.intiMengaplikasi),
              row('Langkah B. Inti — Merefleksi\n(Berkesadaran, Bermakna)', v.intiMerefleksi),
              row('Langkah C. Penutup\n(Berkesadaran)', v.kegiatanPenutup),
              row('Asesmen Proses', v.asesmenProses),
              row('Asesmen Hasil', v.asesmenHasil),
              row('Catatan & Tindak Lanjut', v.catatanTindakLanjut),
            ],
          }),
          ...(rpl.lkpd_text.trim()
            ? [
                new Paragraph({ text: '', spacing: { after: 180 } }),
                new Paragraph({
                  spacing: { after: 80 },
                  children: [new TextRun({ text: 'LAMPIRAN: LEMBAR KERJA PESERTA DIDIK (LKPD)', bold: true, size: 21 })],
                }),
                ...rpl.lkpd_text
                  .split('\n')
                  .map((line) => new Paragraph({ children: [new TextRun({ text: line, size: 19 })] })),
              ]
            : []),
          new Paragraph({ text: '', spacing: { after: 240 } }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });

  const buf = await Packer.toArrayBuffer(doc);
  return new Uint8Array(buf);
}

function drawSignaturePdf(
  doc: jsPDF,
  startY: number,
  settings: SchoolSettings,
  options?: { rightLabel?: string; rightName?: string; rightNip?: string },
) {
  let sigY = startY + 12;
  if (sigY > 250) {
    doc.addPage();
    sigY = 24;
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text('Mengetahui,\nKepala Sekolah', 20, sigY);
  doc.text(options?.rightLabel ?? 'Guru BK / Konselor', 135, sigY);
  doc.setFont('helvetica', 'bold');
  doc.text(settings.principal_name || '.........................', 20, sigY + 22);
  doc.text(options?.rightName ?? (settings.counselor_name || '.........................'), 135, sigY + 22);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`NIP. ${settings.principal_nip || '-'}`, 20, sigY + 27);
  doc.text(options?.rightNip ?? `NIP. ${settings.counselor_nip || '-'}`, 135, sigY + 27);
}

export function buildRplPdfBytes(rpl: RplDocument, settings: SchoolSettings): Uint8Array {
  const v = extractRplDeepLearningView(rpl, settings);
  const dimensiText = DIMENSI_PROFIL_LULUSAN.map(
    (d, i) => `${i + 1}. ${d}${v.selectedDimensi.has(d) ? ' [v]' : ''}`,
  ).join('\n');

  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('RENCANA PELAKSANAAN LAYANAN BIMBINGAN KONSELING', pageWidth / 2, y, { align: 'center' });
  y += 4.5;
  doc.setFontSize(10);
  doc.text('PENDEKATAN DEEP LEARNING', pageWidth / 2, y, { align: 'center' });
  y += 4.5;
  doc.setFontSize(9.5);
  doc.text(
    `${v.satuanPendidikan.toUpperCase()} • TAHUN PELAJARAN ${rpl.academic_year}`,
    pageWidth / 2,
    y,
    { align: 'center' },
  );
  y += 5;

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14 },
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2.2, textColor: [15, 23, 42], overflow: 'linebreak', valign: 'top' },
    columnStyles: { 0: { cellWidth: 48, fontStyle: 'bold', fillColor: [241, 245, 249] } },
    body: [
      ['Nama Satuan Pendidikan', v.satuanPendidikan],
      ['Kelas / Semester', v.kelasSemester],
      ['Komponen / Bidang', `${v.komponen} / Bidang ${rpl.service_domain}`],
      ['Topik / Jenis Layanan', `${v.topik} (${v.jenisLayanan})`],
      ['Alokasi Waktu / Tanggal', `${v.alokasiWaktu} | ${v.tanggalPelaksanaan} (${v.statusPelaksanaan})`],
      ['Identifikasi Layanan', v.identifikasi],
      ['Dimensi Profil Lulusan', dimensiText],
      ['Capaian Layanan', v.capaian],
      ['Tujuan Layanan', v.tujuanText],
      ['Praktik Pedagogis', v.praktikPedagogis],
      ['Mitra Layanan', v.mitra],
      ['Lingkungan Belajar', v.lingkungan],
      ['Pemanfaatan Digital', v.pemanfaatanDigital],
      ['A. Awal\n(Berkesadaran, Bergembira)', v.kegiatanAwal],
      ['B. Inti — Memahami\n(Berkesadaran, Bermakna)', v.intiMemahami],
      ['B. Inti — Mengaplikasi\n(Bermakna, Bergembira)', v.intiMengaplikasi],
      ['B. Inti — Merefleksi\n(Berkesadaran, Bermakna)', v.intiMerefleksi],
      ['C. Penutup\n(Berkesadaran)', v.kegiatanPenutup],
      ['Asesmen Proses', v.asesmenProses],
      ['Asesmen Hasil', v.asesmenHasil],
      ['Catatan & Tindak Lanjut', v.catatanTindakLanjut],
      ...(rpl.lkpd_text.trim() ? [['Lampiran LKPD', rpl.lkpd_text]] : []),
    ],
  });

  const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 220;
  drawSignaturePdf(doc, lastY, settings);

  return new Uint8Array(doc.output('arraybuffer'));
}

export async function buildProtaDocxBytes(
  entries: ProtaPromesEntry[],
  meta: { academicYear: string; targetClass: string },
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const headerCells = ['No', 'Komponen Layanan', 'Bidang', 'Topik / Program Layanan', 'Semester & Bulan', 'Sasaran'].map(
    (h) =>
      new TableCell({
        children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 19 })] })],
      }),
  );

  const dataRows = entries.map(
    (item, idx) =>
      new TableRow({
        children: [
          String(idx + 1),
          item.component,
          item.domain,
          `${item.topic} (${item.skkpdAspect})`,
          `${item.semester} — ${item.month}`,
          item.targetGroup,
        ].map(
          (val) =>
            new TableCell({
              children: [new Paragraph({ children: [new TextRun({ text: val, size: 18 })] })],
            }),
        ),
      }),
  );

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [
              new TextRun({
                text: `PROGRAM TAHUNAN & SEMESTER BK (${meta.academicYear} — ${meta.targetClass})`,
                bold: true,
                size: 23,
              }),
            ],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [new TableRow({ children: headerCells }), ...dataRows],
          }),
          new Paragraph({ text: '', spacing: { after: 280 } }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });

  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

export function buildProtaPdfBytes(
  entries: ProtaPromesEntry[],
  meta: { academicYear: string; targetClass: string },
  settings: SchoolSettings,
): Uint8Array {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(
    `PROGRAM TAHUNAN & SEMESTER BK — ${meta.academicYear} (${meta.targetClass})`,
    doc.internal.pageSize.getWidth() / 2,
    y,
    { align: 'center' },
  );
  y += 6;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 9 },
    styles: { fontSize: 8.5, cellPadding: 2.2 },
    head: [['No', 'Komponen', 'Bidang', 'Topik & SKKPD', 'Semester / Bulan', 'Sasaran', 'Urgensi AKPD']],
    body: entries.map((e, idx) => [
      String(idx + 1),
      e.component,
      e.domain,
      `${e.topic}\n(${e.skkpdAspect})`,
      `${e.semester} — ${e.month}`,
      e.targetGroup,
      e.priorityPercentage > 0 ? `${e.priorityPercentage}%${e.isCritical ? ' (Krisis)' : ''}` : 'Rutin',
    ]),
  });

  return new Uint8Array(doc.output('arraybuffer'));
}

// ==================== MODUL 6: EKSPOR SURAT RESMI ====================

export async function buildLetterDocxBytes(
  params: {
    letterNumber: string;
    issueDate: string;
    content: LetterContentPayload;
  },
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const { letterNumber, content } = params;
  const noBorder = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };

  const detailRows = content.details.map(
    (d) =>
      new TableRow({
        children: [
          new TableCell({
            width: { size: 32, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: [new Paragraph({ children: [new TextRun({ text: d.label, bold: true, size: 21 })] })],
          }),
          new TableCell({
            width: { size: 68, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: [new Paragraph({ children: [new TextRun({ text: `: ${d.value}`, size: 21 })] })],
          }),
        ],
      }),
  );

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: content.title, bold: true, underline: {}, size: 24 })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 180 },
            children: [new TextRun({ text: `Nomor: ${letterNumber} • Perihal: ${content.subject}`, size: 20 })],
          }),
          ...content.recipientLine
            .split('\n')
            .map((line) => new Paragraph({ children: [new TextRun({ text: line, size: 21 })] })),
          new Paragraph({ text: '', spacing: { after: 100 } }),
          new Paragraph({
            spacing: { after: 120 },
            children: [new TextRun({ text: content.opening, size: 21 })],
          }),
          ...(detailRows.length > 0
            ? [
                new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  rows: detailRows,
                }),
              ]
            : []),
          new Paragraph({ text: '', spacing: { after: 100 } }),
          ...content.bodyParagraphs.map(
            (p) =>
              new Paragraph({
                spacing: { after: 100 },
                children: [new TextRun({ text: p, size: 21 })],
              }),
          ),
          new Paragraph({
            spacing: { after: 240 },
            children: [new TextRun({ text: content.closing, size: 21 })],
          }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });

  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

export function buildLetterPdfBytes(
  params: {
    letterNumber: string;
    issueDate: string;
    content: LetterContentPayload;
  },
  settings: SchoolSettings,
): Uint8Array {
  const { letterNumber, content } = params;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text(content.title, pageWidth / 2, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Nomor: ${letterNumber} | Perihal: ${content.subject}`, pageWidth / 2, y, { align: 'center' });
  y += 9;

  for (const line of content.recipientLine.split('\n')) {
    doc.text(line, 18, y);
    y += 5;
  }
  y += 3;

  const openLines = doc.splitTextToSize(content.opening, pageWidth - 36) as string[];
  doc.text(openLines, 18, y);
  y += openLines.length * 5 + 3;

  if (content.details.length > 0) {
    autoTable(doc, {
      startY: y,
      theme: 'plain',
      styles: { fontSize: 9.5, cellPadding: 1.5, textColor: [15, 23, 42] },
      columnStyles: { 0: { cellWidth: 50, fontStyle: 'bold' } },
      body: content.details.map((d) => [d.label, `: ${d.value}`]),
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 6;
  }

  for (const p of [...content.bodyParagraphs, content.closing]) {
    const lines = doc.splitTextToSize(p, pageWidth - 36) as string[];
    doc.text(lines, 18, y);
    y += lines.length * 5 + 3;
  }

  drawSignaturePdf(doc, y, settings, {
    rightLabel: content.includeRecipientSignature
      ? (content.recipientSignatureLabel ?? 'Konseli / Orang Tua Wali')
      : 'Guru BK / Konselor',
    rightName: content.includeRecipientSignature ? '.........................' : settings.counselor_name,
    rightNip: content.includeRecipientSignature ? ' ' : `NIP. ${settings.counselor_nip || '-'}`,
  });

  return new Uint8Array(doc.output('arraybuffer'));
}

// ==================== MODUL 7: EKSPOR LAPELPROG E-KINERJA ====================

export async function buildLapelprogDocxBytes(
  report: LapelprogReport,
  workload: Workload24JpResult,
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const headerCells = ['No', 'Jenis Layanan BK', 'Jumlah Kegiatan', 'Sumber Data'].map(
    (h) =>
      new TableCell({
        children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 19 })] })],
      }),
  );

  const rows = report.categories.map(
    (cat, idx) =>
      new TableRow({
        children: [String(idx + 1), cat.serviceName, String(cat.count), cat.sourceModule].map(
          (val) =>
            new TableCell({
              children: [new Paragraph({ children: [new TextRun({ text: val, size: 19 })] })],
            }),
        ),
      }),
  );

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({
                text: 'LAPORAN PELAKSANAAN PROGRAM BIMBINGAN DAN KONSELING (LAPELPROG)',
                bold: true,
                size: 23,
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [
              new TextRun({
                text: `Periode: ${report.periodLabel} • Ekuivalensi Beban Kerja: ${workload.equivalentJp} JP (${workload.activeStudentsCount} siswa binaan)`,
                size: 20,
              }),
            ],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [new TableRow({ children: headerCells }), ...rows],
          }),
          new Paragraph({
            spacing: { before: 140, after: 220 },
            children: [
              new TextRun({
                text: `Total Realisasi Layanan Periode Ini: ${report.totalActivities} kegiatan. Status e-Kinerja 24 JP: ${workload.status} — ${workload.statusNote}`,
                size: 20,
              }),
            ],
          }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });

  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

export function buildLapelprogPdfBytes(
  report: LapelprogReport,
  workload: Workload24JpResult,
  settings: SchoolSettings,
): Uint8Array {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('LAPORAN PELAKSANAAN PROGRAM (LAPELPROG) & BUKTI e-KINERJA BKN', pageWidth / 2, y, {
    align: 'center',
  });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Periode: ${report.periodLabel} | Siswa Binaan: ${workload.activeStudentsCount} (${workload.equivalentJp} JP — ${workload.status})`,
    pageWidth / 2,
    y,
    { align: 'center' },
  );
  y += 6;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 9 },
    styles: { fontSize: 9, cellPadding: 2.3 },
    head: [['No', 'Jenis Layanan BK', 'Realisasi', 'Sumber Modul']],
    body: [
      ...report.categories.map((c, idx) => [String(idx + 1), c.serviceName, String(c.count), c.sourceModule]),
      ['', 'TOTAL REALISASI LAYANAN', String(report.totalActivities), 'Terverifikasi Lokal'],
    ],
  });

  const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 200;
  drawSignaturePdf(doc, lastY, settings);

  return new Uint8Array(doc.output('arraybuffer'));
}

const PDF_DOMAIN_BAR_COLOR: Record<string, [number, number, number]> = {
  Pribadi: [15, 118, 110],
  Sosial: [29, 78, 216],
  Belajar: [180, 83, 9],
  Karier: [109, 40, 217],
};

function drawAkpdDomainBarChartPdf(
  doc: jsPDF,
  startY: number,
  akpd: AkpdResponse,
  summary: StudentAkpdSummary,
): number {
  const margin = 14;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const contentWidth = pageWidth - margin * 2;
  const boxHeight = 47;

  let y = startY;
  if (y + boxHeight > pageHeight - 18) {
    doc.addPage();
    y = 20;
  }

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, y, contentWidth, boxHeight, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Komposisi Kebutuhan 4 Bidang AKPD (${akpd.academic_year}${akpd.package_key ? ` • ${akpd.package_key}` : ''})`,
    margin + 4,
    y + 5.8,
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const topHint =
    summary.topDomains.length > 0 ? ` • Prioritas: ${summary.topDomains.join(', ')}` : '';
  doc.text(`Total: ${summary.totalScore} butir${topHint}`, margin + contentWidth - 4, y + 5.8, {
    align: 'right',
  });

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.25);
  doc.line(margin + 3, y + 8.5, margin + contentWidth - 3, y + 8.5);

  const trackX = margin + 28;
  const trackW = 94;
  const trackH = 4.2;

  summary.domains.forEach((d, idx) => {
    const rowY = y + 14 + idx * 7.2;
    const barY = rowY - 3.2;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(d.domain, margin + 4, rowY);

    doc.setFillColor(226, 232, 240);
    doc.roundedRect(trackX, barY, trackW, trackH, 1, 1, 'F');

    if (d.sharePercent > 0 || d.score > 0) {
      const fillW = Math.max(2, (trackW * d.sharePercent) / 100);
      const rgb = PDF_DOMAIN_BAR_COLOR[d.domain] ?? [15, 118, 110];
      doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      doc.roundedRect(trackX, barY, Math.min(trackW, fillW), trackH, 1, 1, 'F');
    }

    doc.setFont('helvetica', d.isTop ? 'bold' : 'normal');
    doc.setFontSize(8);
    if (d.isTop) {
      doc.setTextColor(15, 23, 42);
    } else {
      doc.setTextColor(51, 65, 85);
    }
    doc.text(
      `${d.score} butir (${d.sharePercent}%)${d.isTop ? ' [Prioritas]' : ''}`,
      margin + contentWidth - 4,
      rowY,
      { align: 'right' },
    );
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Persentase menunjukkan komposisi kebutuhan siswa di antara 4 bidang layanan BK.',
    margin + 4,
    y + 43,
  );

  doc.setTextColor(15, 23, 42);
  doc.setDrawColor(15, 23, 42);
  return y + boxHeight;
}

export function buildStudentReportPdfBytes(
  detail: Student360Detail,
  settings: SchoolSettings,
  akpdQuestions: AkpdQuestionRow[] = [],
): Uint8Array {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const st = detail.student;
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text('LAPORAN PROFIL & PERKEMBANGAN PESERTA DIDIK (360°)', pageWidth / 2, y, {
    align: 'center',
  });
  y += 6;

  const contact = resolvePrimaryParentContact(st);
  const ttlText = composeBirthPlaceDate(st?.birth_place, st?.birth_date, st?.birth_place_date);
  const idLabel = [st?.nisn ? `NISN ${st.nisn}` : '', st?.nis ? `NIS ${st.nis}` : '']
    .filter(Boolean)
    .join(' • ');

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14 },
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 9 },
    styles: { fontSize: 9, cellPadding: 2.2, textColor: [15, 23, 42], overflow: 'linebreak' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 0: { cellWidth: 52, fontStyle: 'bold' }, 1: { cellWidth: 130 } },
    head: [['Identitas & Keluarga Siswa', 'Keterangan']],
    body: [
      ['Nama Lengkap / Identitas', `${st?.full_name ?? '-'}${idLabel ? ` (${idLabel})` : ''}`],
      ['Kelas / Tingkat / Angkatan', `${st?.class_name ?? '-'} / ${st?.grade_level || '-'} / Angkatan ${st?.cohort_year || '-'}`],
      ['Tempat, Tanggal Lahir & L/P', `${ttlText || '-'} (${st?.gender ?? '-'})`],
      ['Alamat & Tinggal Bersama', `${st?.address || '-'}${st?.living_with ? ` (${st.living_with})` : ''}`],
      ['Ayah/Wali & WhatsApp', `${contact.fatherName || '-'} (${contact.fatherWa || '-'})`],
      ...(contact.motherName || contact.motherWa
        ? [['Ibu & WhatsApp', `${contact.motherName || '-'} (${contact.motherWa || '-'})`]]
        : []),
      ['Status Ortu / KIP / Kondisi', `${st?.parent_status || '-'} • ${st?.is_kip ? 'Penerima KIP' : 'Non-KIP'}${st?.family_condition ? ` • ${st.family_condition}` : ''}`],
    ],
  });

  const latestAkpd = detail.akpdResponses[0];
  let nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 30) + 5;

  const assessmentRows: string[][] = [];
  if (latestAkpd) {
    const akpdSummary = summarizeStudentAkpdResponse(latestAkpd, akpdQuestions);
    nextY = drawAkpdDomainBarChartPdf(doc, nextY, latestAkpd, akpdSummary) + 5;
    const summaryLines = formatAkpdSummaryLines(akpdSummary, {
      maxItemsPerDomain: 2,
      maxStatementChars: 64,
    });
    const compactScores = akpdSummary.domains
      .map((d) => `${d.domain}: ${d.score}`)
      .join('\n');
    assessmentRows.push([
      `AKPD (${latestAkpd.academic_year}${latestAkpd.package_key ? ` • ${latestAkpd.package_key}` : ''})`,
      `Tgl: ${latestAkpd.submitted_at.slice(0, 10)}\nTotal: ${akpdSummary.totalScore} butir\n${compactScores}`,
      summaryLines.join('\n'),
    ]);
  }
  for (const item of detail.otherAssessments) {
    assessmentRows.push([item.assessment_type, item.taken_at.slice(0, 10), item.result_summary]);
  }
  if (assessmentRows.length === 0) {
    assessmentRows.push(['Asesmen BK', '-', 'Belum ada data asesmen tersimpan']);
  }

  if (nextY > pageHeight - 36) {
    doc.addPage();
    nextY = 20;
  }

  autoTable(doc, {
    startY: nextY,
    margin: { left: 14, right: 14 },
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 9 },
    styles: { fontSize: 8.5, cellPadding: 2.3, textColor: [15, 23, 42], overflow: 'linebreak', valign: 'top' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 38, fontStyle: 'bold' },
      1: { cellWidth: 38 },
      2: { cellWidth: 106 },
    },
    head: [['Instrumen Asesmen', 'Tanggal / Skor', 'Ringkasan per Bidang & Butir Prioritas']],
    body: assessmentRows,
  });

  nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? nextY + 24) + 5;
  if (nextY > pageHeight - 36) {
    doc.addPage();
    nextY = 20;
  }

  const serviceRows: string[][] = [
    ...detail.counselingRecords.map((c) => [
      `Konseling ${c.service_type}`,
      c.session_date,
      `${c.summary || c.symptoms || '-'}${c.follow_up_plan ? `\nTindak Lanjut: ${c.follow_up_plan}` : ''}`,
    ]),
    ...detail.homeVisits.map((h) => [
      'Home Visit',
      h.visit_date,
      `Temuan: ${h.findings || '-'}\nKesepakatan: ${h.agreement || '-'}`,
    ]),
    ...detail.generatedLetters.map((l) => [
      `Surat (${l.letter_type.replace(/_/g, ' ')})`,
      l.issue_date,
      `Nomor: ${l.letter_number}`,
    ]),
    ...detail.behaviorLogs.map((b) => [
      `Perilaku (${b.category})`,
      b.log_date,
      `${b.description} (${b.points > 0 ? `+${b.points}` : b.points} poin)${b.action_taken ? ` — ${b.action_taken}` : ''}`,
    ]),
  ];
  if (serviceRows.length === 0) {
    serviceRows.push(['Riwayat Layanan BK', '-', 'Belum ada catatan layanan, pemanggilan orang tua, atau perilaku.']);
  }

  autoTable(doc, {
    startY: nextY,
    margin: { left: 14, right: 14 },
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 9 },
    styles: { fontSize: 8.5, cellPadding: 2.3, textColor: [15, 23, 42], overflow: 'linebreak', valign: 'top' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 38, fontStyle: 'bold' },
      1: { cellWidth: 26 },
      2: { cellWidth: 118 },
    },
    head: [['Jenis Catatan / Layanan', 'Tanggal', 'Uraian & Tindak Lanjut']],
    body: serviceRows,
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 220;
  drawSignaturePdf(doc, finalY, settings, {
    rightLabel: 'Guru BK / Konselor Sekolah',
  });

  return new Uint8Array(doc.output('arraybuffer'));
}

// ==================== JURNAL BK, LAPORAN KEGIATAN & EVALUASI BK ====================

export async function buildJournalDocxBytes(
  entries: BkJournalEntry[],
  periodLabel: string,
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const headers = ['No', 'Tanggal / JP', 'Bidang & Komponen', 'Jenis Kegiatan & Sasaran', 'Peserta', 'Uraian & Tindak Lanjut'].map(
    (h) =>
      new TableCell({
        children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 18 })] })],
      }),
  );
  const rows = entries.map(
    (item, idx) =>
      new TableRow({
        children: [
          String(idx + 1),
          `${item.tanggal}\n${item.waktu_jp || '-'}`,
          `${item.bidang_layanan}\n(${item.komponen_layanan})`,
          `${item.jenis_kegiatan}\nSasaran: ${item.sasaran || '-'}`,
          `${item.jumlah_peserta} (L:${item.jumlah_laki}, P:${item.jumlah_perempuan})`,
          `${item.uraian_kegiatan || '-'}\nTindak lanjut: ${item.hasil_tindak_lanjut || '-'}`,
        ].map(
          (txt) =>
            new TableCell({
              children: txt
                .split('\n')
                .map((l) => new Paragraph({ children: [new TextRun({ text: l, size: 17 })] })),
            }),
        ),
      }),
  );

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: 'LAPORAN JURNAL KEGIATAN BIMBINGAN DAN KONSELING', bold: true, size: 23 })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [new TextRun({ text: `Periode: ${periodLabel} • Total: ${entries.length} kegiatan`, size: 19 })],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [new TableRow({ children: headers }), ...rows],
          }),
          new Paragraph({ text: '', spacing: { after: 220 } }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

export function buildJournalPdfBytes(
  entries: BkJournalEntry[],
  periodLabel: string,
  settings: SchoolSettings,
): Uint8Array {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('LAPORAN JURNAL KEGIATAN BIMBINGAN DAN KONSELING', pageWidth / 2, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Periode: ${periodLabel} | Total Kegiatan: ${entries.length}`, pageWidth / 2, y, { align: 'center' });
  y += 6;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8, cellPadding: 2, overflow: 'linebreak', valign: 'top' },
    head: [['No', 'Tanggal & JP', 'Bidang / Komponen', 'Jenis Kegiatan & Sasaran', 'Peserta (L/P)', 'Uraian & Tindak Lanjut']],
    body: entries.map((e, i) => [
      String(i + 1),
      `${e.tanggal}\n${e.waktu_jp || '-'}`,
      `${e.bidang_layanan}\n${e.komponen_layanan}`,
      `${e.jenis_kegiatan}\nSasaran: ${e.sasaran || '-'}`,
      `${e.jumlah_peserta} (${e.jumlah_laki}/${e.jumlah_perempuan})`,
      `${e.uraian_kegiatan || '-'}\nHasil: ${e.hasil_tindak_lanjut || '-'}`,
    ]),
  });

  const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 150;
  drawSignaturePdf(doc, lastY, settings);
  return new Uint8Array(doc.output('arraybuffer'));
}

export async function buildServiceReportDocxBytes(
  report: ServiceActivityReport,
  opts: { kendala: string; solusi: string },
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const makeTable = (title: string, rows: ServiceActivityReport['byBidang']) => {
    const hdr = [title, 'Target', 'Realisasi', 'Siswa L', 'Siswa P', 'Total Siswa', 'Ketercapaian'].map(
      (h) =>
        new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 18 })] })],
        }),
    );
    const body = rows.map(
      (b) =>
        new TableRow({
          children: [
            b.label,
            String(b.target),
            String(b.realisasi),
            String(b.siswaLaki),
            String(b.siswaPerempuan),
            String(b.siswaTotal),
            `${b.persentase}%`,
          ].map(
            (v) =>
              new TableCell({
                children: [new Paragraph({ children: [new TextRun({ text: v, size: 18 })] })],
              }),
          ),
        }),
    );
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [new TableRow({ children: hdr }), ...body],
    });
  };

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: 'LAPORAN KEGIATAN PELAYANAN BIMBINGAN DAN KONSELING', bold: true, size: 23 })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [
              new TextRun({
                text: `Periode: ${report.periodLabel} • Total Layanan: ${report.totalRealisasi}/${report.totalTarget} (${report.overallPersentase}%) • Siswa Terlayani: ${report.totalSiswa} (L:${report.totalSiswaLaki}, P:${report.totalSiswaPerempuan})`,
                size: 19,
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 60 },
            children: [new TextRun({ text: 'A. Rekapitulasi per Bidang Layanan', bold: true, size: 20 })],
          }),
          makeTable('Bidang Layanan', report.byBidang),
          new Paragraph({
            spacing: { before: 140, after: 60 },
            children: [new TextRun({ text: 'B. Rekapitulasi per Komponen Layanan', bold: true, size: 20 })],
          }),
          makeTable('Komponen Layanan', report.byKomponen),
          new Paragraph({
            spacing: { before: 140, after: 40 },
            children: [new TextRun({ text: `Kendala Pelaksanaan: ${opts.kendala || '-'}`, size: 19 })],
          }),
          new Paragraph({
            spacing: { after: 200 },
            children: [new TextRun({ text: `Solusi / Tindak Lanjut: ${opts.solusi || '-'}`, size: 19 })],
          }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

export function buildServiceReportPdfBytes(
  report: ServiceActivityReport,
  opts: { kendala: string; solusi: string },
  settings: SchoolSettings,
): Uint8Array {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('LAPORAN KEGIATAN PELAYANAN BIMBINGAN DAN KONSELING', pageWidth / 2, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(
    `Periode: ${report.periodLabel} | Ketercapaian: ${report.totalRealisasi}/${report.totalTarget} (${report.overallPersentase}%) | Terlayani: ${report.totalSiswa} (L:${report.totalSiswaLaki}, P:${report.totalSiswaPerempuan})`,
    pageWidth / 2,
    y,
    { align: 'center' },
  );
  y += 6;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8.5, cellPadding: 2.2 },
    head: [['Bidang Layanan', 'Target', 'Realisasi', 'L', 'P', 'Total Siswa', 'Capaian']],
    body: report.byBidang.map((b) => [
      b.label,
      String(b.target),
      String(b.realisasi),
      String(b.siswaLaki),
      String(b.siswaPerempuan),
      String(b.siswaTotal),
      `${b.persentase}%`,
    ]),
  });

  let nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 30) + 6;

  autoTable(doc, {
    startY: nextY,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8.5, cellPadding: 2.2 },
    head: [['Komponen Layanan', 'Target', 'Realisasi', 'L', 'P', 'Total Siswa', 'Capaian']],
    body: report.byKomponen.map((b) => [
      b.label,
      String(b.target),
      String(b.realisasi),
      String(b.siswaLaki),
      String(b.siswaPerempuan),
      String(b.siswaTotal),
      `${b.persentase}%`,
    ]),
  });

  nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? nextY + 30) + 6;
  autoTable(doc, {
    startY: nextY,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2.3 },
    columnStyles: { 0: { cellWidth: 46, fontStyle: 'bold', fillColor: [241, 245, 249] } },
    body: [
      ['Kendala Pelaksanaan', opts.kendala || '-'],
      ['Solusi & Tindak Lanjut', opts.solusi || '-'],
    ],
  });

  const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 220;
  drawSignaturePdf(doc, lastY, settings);
  return new Uint8Array(doc.output('arraybuffer'));
}

export async function buildEvaluationDocxBytes(
  evaluations: BkEvaluationEntry[],
  periodLabel: string,
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const headers = ['No', 'Tanggal / Program', 'Bidang / Komponen', 'Evaluasi Proses', 'Evaluasi Hasil (UCA)', 'Analisis & Rekomendasi'].map(
    (h) =>
      new TableCell({
        children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 18 })] })],
      }),
  );
  const rows = evaluations.map(
    (ev, idx) =>
      new TableRow({
        children: [
          String(idx + 1),
          `${ev.tanggal_evaluasi}\n${ev.judul_program}\nSasaran: ${ev.sasaran || '-'}`,
          `${ev.bidang_layanan}\n${ev.komponen_layanan}`,
          `Capaian Proses: ${ev.proses_persentase}%\nWaktu: ${ev.proses_kesesuaian_waktu}/4 | Media: ${ev.proses_kesesuaian_media}/4 | Antusiasme: ${ev.proses_antusiasme_siswa}/4\n${ev.proses_catatan || ''}`,
          `Ketuntasan: ${ev.hasil_ketuntasan_pct}% (${ev.hasil_kategori})\nU:${ev.hasil_understanding_pct}% C:${ev.hasil_comfortable_pct}% A:${ev.hasil_action_pct}%\n${ev.hasil_catatan || ''}`,
          `Analisis: ${ev.analisis_hasil || '-'}\nRekomendasi: ${ev.rekomendasi_tindak_lanjut || '-'}`,
        ].map(
          (txt) =>
            new TableCell({
              children: txt
                .split('\n')
                .map((l) => new Paragraph({ children: [new TextRun({ text: l, size: 17 })] })),
            }),
        ),
      }),
  );

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: 'LAPORAN EVALUASI PELAKSANAAN BIMBINGAN DAN KONSELING', bold: true, size: 23 })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [new TextRun({ text: `Periode: ${periodLabel} • Total Evaluasi: ${evaluations.length}`, size: 19 })],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [new TableRow({ children: headers }), ...rows],
          }),
          new Paragraph({ text: '', spacing: { after: 220 } }),
          makeSignatureDocx(settings),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toArrayBuffer(doc));
}

export function buildEvaluationPdfBytes(
  evaluations: BkEvaluationEntry[],
  periodLabel: string,
  settings: SchoolSettings,
): Uint8Array {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('LAPORAN EVALUASI PELAKSANAAN BIMBINGAN DAN KONSELING', pageWidth / 2, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Periode: ${periodLabel} | Total Laporan Evaluasi: ${evaluations.length}`, pageWidth / 2, y, { align: 'center' });
  y += 6;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8.5 },
    styles: { fontSize: 8, cellPadding: 2, overflow: 'linebreak', valign: 'top' },
    head: [['No', 'Program & Tanggal', 'Bidang / Komponen', 'Evaluasi Proses', 'Evaluasi Hasil (UCA)', 'Analisis & Rekomendasi']],
    body: evaluations.map((ev, i) => [
      String(i + 1),
      `${ev.judul_program}\n${ev.tanggal_evaluasi} (${ev.sasaran || '-'})`,
      `${ev.bidang_layanan}\n${ev.komponen_layanan}`,
      `Proses: ${ev.proses_persentase}%\nW:${ev.proses_kesesuaian_waktu}/4 M:${ev.proses_kesesuaian_media}/4 A:${ev.proses_antusiasme_siswa}/4\n${ev.proses_catatan || ''}`,
      `${ev.hasil_ketuntasan_pct}% (${ev.hasil_kategori})\nU:${ev.hasil_understanding_pct}% C:${ev.hasil_comfortable_pct}% A:${ev.hasil_action_pct}%`,
      `Analisis: ${ev.analisis_hasil || '-'}\nTindak Lanjut: ${ev.rekomendasi_tindak_lanjut || '-'}`,
    ]),
  });

  const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 150;
  drawSignaturePdf(doc, lastY, settings);
  return new Uint8Array(doc.output('arraybuffer'));
}

// ==================== EKSPOR 4 DOKUMEN KASUS & LEGALITAS POP BK ====================

interface CaseDocRenderSection {
  title: string;
  confidentialityNote?: string;
  intro: string;
  rows: Array<[string, string]>;
  extraParagraphs: string[];
  participants?: Array<{ name: string; role: string }>;
  signatures: Array<{ header: string; role: string; name: string; sub?: string }>;
}

function buildCaseDocRenderModel(doc: BkCaseDocument, settings: SchoolSettings): CaseDocRenderSection {
  const dateLabel = formatDateId(doc.event_date || new Date().toISOString().slice(0, 10));
  const timeLoc = [doc.event_time, doc.location].filter(Boolean).join(' • ') || '-';
  const option = CASE_DOC_TYPE_OPTIONS.find((o) => o.type === doc.doc_type);

  if (doc.doc_type === 'home_visit') {
    const p = parseCaseDocPayload(
      doc.payload_json,
      createDefaultCaseDocPayload('home_visit', null, settings) as HomeVisitDocPayload,
    );
    return {
      title: 'BERITA ACARA KUNJUNGAN RUMAH (HOME VISIT)',
      intro: `Pada hari ini, tanggal ${dateLabel}${doc.event_time ? ` pukul ${doc.event_time}` : ''}, bertempat di ${doc.location || p.studentAddress || 'kediaman keluarga siswa'}, telah dilaksanakan kegiatan Kunjungan Rumah (Home Visit) oleh Unit Bimbingan dan Konseling ${settings.school_name} dengan rincian sebagai berikut:`,
      rows: [
        ['Nama Siswa / Kelas', `${p.studentName || '-'} (${p.studentClass || '-'})`],
        ['NISN', p.studentNisn || '-'],
        ['Alamat Kunjungan', doc.location || p.studentAddress || '-'],
        ['Petugas BK Pelaksana', p.counselorName || settings.counselor_name || '-'],
        ['Pendamping (Opsional)', p.coCounselorName || '-'],
        ['Pihak Keluarga Ditemui', `${p.familyMet || p.parentName || '-'} (${p.familyRelation || 'Orang Tua/Wali'})`],
        ['Tujuan Kunjungan Rumah', p.purpose || '-'],
        ['Temuan / Observasi Keluarga', p.familyEnvironmentFindings || '-'],
        ['Kesepakatan & Tindak Lanjut', p.agreementPlan || '-'],
      ],
      extraParagraphs: [
        'Demikian Berita Acara Kunjungan Rumah ini dibuat dengan sebenarnya sebagai bahan dokumentasi profesional dan pendampingan berkelanjutan peserta didik sesuai asas kerahasiaan BK.',
      ],
      signatures: [
        { header: 'Mengetahui,', role: 'Kepala Sekolah', name: settings.principal_name || '.........................', sub: `NIP. ${settings.principal_nip || '-'}` },
        { header: 'Orang Tua / Wali Siswa,', role: p.familyRelation || 'Orang Tua / Wali', name: p.familyMet || p.parentName || '.........................' },
        { header: dateLabel, role: 'Guru BK Pelaksana', name: p.counselorName || settings.counselor_name || '.........................', sub: `NIP. ${settings.counselor_nip || '-'}` },
      ],
    };
  }

  if (doc.doc_type === 'case_conference') {
    const p = parseCaseDocPayload(
      doc.payload_json,
      createDefaultCaseDocPayload('case_conference', null, settings) as CaseConferenceDocPayload,
    );
    return {
      title: 'BERITA ACARA KONFERENSI KASUS (RAHASIA)',
      confidentialityNote:
        'KLAUSUL KERAHASIAAN POP BK: Dokumen ini bersifat RAHASIA JABATAN. Seluruh peserta konferensi kasus terikat Kode Etik Bimbingan dan Konseling untuk tidak menyebarluaskan identitas maupun rincian permasalahan konseli di luar kepentingan pendampingan resmi.',
      intro: `Pada tanggal ${dateLabel} (${timeLoc}), telah diselenggarakan forum terbatas Konferensi Kasus peserta didik di ${settings.school_name} untuk membahas langkah pendampingan terpadu:`,
      rows: [
        ['Identitas Konseli / Siswa', `${p.studentName || '-'} (${p.studentClass || '-'}) — NISN ${p.studentNisn || '-'}`],
        ['Orang Tua / Wali', p.parentName || '-'],
        ['Pimpinan Konferensi', p.chairperson || '-'],
        ['Notulis', p.notetaker || '-'],
        ['Deskripsi Umum Permasalahan', p.problemDescription || '-'],
        ['Masukan & Pandangan Peserta', p.participantInputs || '-'],
        ['Keputusan & Rekomendasi Bersama', p.jointDecision || '-'],
      ],
      participants: p.participants ?? [],
      extraParagraphs: [
        'Seluruh pihak yang hadir menyepakati keputusan bersama di atas dan bertanggung jawab menjaga kerahasiaan data konseli.',
      ],
      signatures: [
        { header: 'Mengetahui,', role: 'Kepala Sekolah', name: settings.principal_name || '.........................', sub: `NIP. ${settings.principal_nip || '-'}` },
        { header: 'Notulis,', role: 'Sekretaris Forum', name: p.notetaker || '.........................' },
        { header: dateLabel, role: 'Pimpinan Konferensi / Guru BK', name: p.chairperson || settings.counselor_name || '.........................', sub: `NIP. ${settings.counselor_nip || '-'}` },
      ],
    };
  }

  if (doc.doc_type === 'informed_consent') {
    const p = parseCaseDocPayload(
      doc.payload_json,
      createDefaultCaseDocPayload('informed_consent', null, settings) as InformedConsentDocPayload,
    );
    return {
      title: 'SURAT PERSETUJUAN KONSELING (INFORMED CONSENT)',
      intro: `Berdasarkan asas kesukarelaan, keterbukaan, dan Kode Etik Profesi Bimbingan dan Konseling di ${settings.school_name}, kami yang bertanda tangan di bawah ini menyatakan keterangan persetujuan layanan konseling:`,
      rows: [
        ['Nama Konseli / Siswa', `${p.studentName || '-'} (Kelas ${p.studentClass || '-'})`],
        ['NISN / Alamat', `${p.studentNisn || '-'} / ${p.studentAddress || '-'}`],
        ['Orang Tua / Wali Penanggung Jawab', `${p.parentName || '-'} (${p.parentRelation || 'Orang Tua/Wali'})${p.parentPhone ? ` • ${p.parentPhone}` : ''}`],
        ['Guru BK / Konselor Pendamping', p.counselorName || settings.counselor_name || '-'],
        ['Ruang Lingkup Layanan', p.serviceScope || '-'],
        ['Tanggal & Tempat', `${dateLabel} (${timeLoc})`],
        ['Status Persetujuan', p.consentStatus === 'Tidak Setuju' ? 'TIDAK SETUJU' : 'SETUJU MENGIKUTI LAYANAN'],
      ],
      extraParagraphs: [
        `1. Pemahaman Hak Konseli: ${p.rightsStatement || '-'}`,
        `2. Asas Kerahasiaan & Batas Pengecualian: ${p.confidentialityClause || '-'}`,
        ...(p.notes ? [`3. Catatan Tambahan: ${p.notes}`] : []),
        'Demikian pernyataan persetujuan ini dibuat secara sadar tanpa paksaan dari pihak mana pun.',
      ],
      signatures: [
        { header: 'Menyetujui,', role: 'Konseli / Siswa', name: p.studentName || '.........................' },
        { header: 'Mengetahui & Menyetujui,', role: p.parentRelation || 'Orang Tua / Wali', name: p.parentName || '.........................' },
        { header: dateLabel, role: 'Guru BK / Konselor', name: p.counselorName || settings.counselor_name || '.........................', sub: `NIP. ${settings.counselor_nip || '-'}` },
      ],
    };
  }

  const p = parseCaseDocPayload(
    doc.payload_json,
    createDefaultCaseDocPayload('referral', null, settings) as ReferralDocPayload,
  );
  return {
    title: option?.label.toUpperCase() || 'SURAT ALIH TANGAN KASUS (REFERRAL)',
    intro: `Dengan hormat, Unit Bimbingan dan Konseling ${settings.school_name} menyampaikan permohonan alih tangan kasus (referral) untuk penanganan ahli lebih lanjut bagi peserta didik berikut:`,
    rows: [
      ['Kepada Yth. Instansi / Ahli Tujuan', `${p.targetAgency || '-'}${p.targetRecipientName ? ` — ${p.targetRecipientName}` : ''}`],
      ['Nama Siswa / Kelas', `${p.studentName || '-'} (${p.studentClass || '-'})`],
      ['NISN / Alamat', `${p.studentNisn || '-'} / ${p.studentAddress || '-'}`],
      ['Orang Tua / Wali', p.parentName || '-'],
      ['Deskripsi Kebutuhan Rujukan', p.referralNeedDescription || '-'],
      ['Layanan BK yang Telah Dilakukan', p.priorBkServices || '-'],
      ['Berkas / Catatan Dilampirkan', p.attachedDocuments || '-'],
      ['Persetujuan Orang Tua / Wali', p.parentConsentConfirmed ? `Disetujui (${p.parentConsentNote || 'Ya'})` : `Belum/Catatan: ${p.parentConsentNote || '-'}`],
    ],
    extraParagraphs: [
      'Alih tangan kasus ini dilaksanakan atas sepengetahuan dan persetujuan orang tua/wali demi kepentingan terbaik peserta didik. Mohon umpan balik profesional secukupnya guna kesinambungan pendampingan di sekolah.',
    ],
    signatures: [
      { header: 'Mengetahui,', role: 'Kepala Sekolah', name: settings.principal_name || '.........................', sub: `NIP. ${settings.principal_nip || '-'}` },
      { header: 'Menyetujui,', role: 'Orang Tua / Wali Siswa', name: p.parentName || '.........................' },
      { header: dateLabel, role: 'Guru BK / Konselor', name: p.counselorName || settings.counselor_name || '.........................', sub: `NIP. ${settings.counselor_nip || '-'}` },
    ],
  };
}

export function buildCaseDocumentPdfBytes(docEntry: BkCaseDocument, settings: SchoolSettings): Uint8Array {
  const model = buildCaseDocRenderModel(docEntry, settings);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(model.title, pageWidth / 2, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Nomor: ${docEntry.document_number}`, pageWidth / 2, y, { align: 'center' });
  y += 7;

  if (model.confidentialityNote) {
    autoTable(doc, {
      startY: y,
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 2.5, fillColor: [254, 242, 242], textColor: [153, 27, 27] },
      body: [[model.confidentialityNote]],
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 5;
  }

  const introLines = doc.splitTextToSize(model.intro, pageWidth - 32) as string[];
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(introLines, 16, y);
  y += introLines.length * 4.5 + 3;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    styles: { fontSize: 8.8, cellPadding: 2.2, textColor: [15, 23, 42], overflow: 'linebreak' },
    columnStyles: { 0: { cellWidth: 56, fontStyle: 'bold', fillColor: [248, 250, 252] } },
    body: model.rows,
  });
  y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 5;

  if (model.participants && model.participants.length > 0) {
    autoTable(doc, {
      startY: y,
      theme: 'grid',
      headStyles: { fillColor: [15, 118, 110], textColor: 255, fontSize: 8.5 },
      styles: { fontSize: 8.5, cellPadding: 2, minCellHeight: 9 },
      head: [['No', 'Nama Peserta Konferensi', 'Jabatan / Peran', 'Tanda Tangan']],
      body: model.participants.map((pt, idx) => [
        String(idx + 1),
        pt.name || '-',
        pt.role || '-',
        `${idx + 1}. ....................`,
      ]),
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 5;
  }

  for (const para of model.extraParagraphs) {
    const lines = doc.splitTextToSize(para, pageWidth - 32) as string[];
    if (y + lines.length * 4.5 > 268) {
      doc.addPage();
      y = 20;
    }
    doc.setFontSize(9);
    doc.text(lines, 16, y);
    y += lines.length * 4.3 + 2.5;
  }

  let sigY = y + 6;
  if (sigY > 246) {
    doc.addPage();
    sigY = 22;
  }
  const cols = model.signatures.length;
  const colW = (pageWidth - 32) / Math.max(1, cols);
  model.signatures.forEach((sig, idx) => {
    const x = 16 + idx * colW;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.text(sig.header, x, sigY);
    doc.setFont('helvetica', 'bold');
    doc.text(sig.role, x, sigY + 4.5);
    doc.text(sig.name, x, sigY + 23);
    if (sig.sub) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(sig.sub, x, sigY + 27.5);
    }
  });

  return new Uint8Array(doc.output('arraybuffer'));
}

export async function buildCaseDocumentDocxBytes(
  docEntry: BkCaseDocument,
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const model = buildCaseDocRenderModel(docEntry, settings);
  const noBorder = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };

  const detailTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: model.rows.map(
      ([label, value]) =>
        new TableRow({
          children: [
            new TableCell({
              width: { size: 34, type: WidthType.PERCENTAGE },
              children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 20 })] })],
            }),
            new TableCell({
              width: { size: 66, type: WidthType.PERCENTAGE },
              children: [new Paragraph({ children: [new TextRun({ text: value, size: 20 })] })],
            }),
          ],
        }),
    ),
  });

  const participantBlocks: (Paragraph | Table)[] = [];
  if (model.participants && model.participants.length > 0) {
    participantBlocks.push(
      new Paragraph({
        spacing: { before: 140, after: 80 },
        children: [new TextRun({ text: 'Daftar Peserta & Tanda Tangan Konferensi Kasus:', bold: true, size: 20 })],
      }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: ['No', 'Nama Peserta', 'Jabatan / Peran', 'Tanda Tangan'].map(
              (h) =>
                new TableCell({
                  children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 19 })] })],
                }),
            ),
          }),
          ...model.participants.map(
            (pt, idx) =>
              new TableRow({
                children: [String(idx + 1), pt.name || '-', pt.role || '-', `${idx + 1}. ...................`].map(
                  (val) =>
                    new TableCell({
                      children: [new Paragraph({ children: [new TextRun({ text: val, size: 19 })] })],
                    }),
                ),
              }),
          ),
        ],
      }),
    );
  }

  const sigTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: model.signatures.map(
          (sig) =>
            new TableCell({
              width: { size: Math.floor(100 / Math.max(1, model.signatures.length)), type: WidthType.PERCENTAGE },
              borders: noBorder,
              children: [
                new Paragraph({ children: [new TextRun({ text: sig.header, size: 19 })] }),
                new Paragraph({ children: [new TextRun({ text: sig.role, bold: true, size: 19 })] }),
                new Paragraph({ text: '', spacing: { after: 480 } }),
                new Paragraph({ children: [new TextRun({ text: sig.name, bold: true, underline: {}, size: 19 })] }),
                ...(sig.sub ? [new Paragraph({ children: [new TextRun({ text: sig.sub, size: 18 })] })] : []),
              ],
            }),
        ),
      }),
    ],
  });

  const doc = new Document({
    sections: [
      {
        children: [
          ...makeKopHeaderDocx(settings),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: model.title, bold: true, underline: {}, size: 23 })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [new TextRun({ text: `Nomor: ${docEntry.document_number}`, size: 20 })],
          }),
          ...(model.confidentialityNote
            ? [
                new Paragraph({
                  spacing: { after: 120 },
                  children: [new TextRun({ text: model.confidentialityNote, bold: true, size: 18, color: '991B1B' })],
                }),
              ]
            : []),
          new Paragraph({
            spacing: { after: 120 },
            children: [new TextRun({ text: model.intro, size: 20 })],
          }),
          detailTable,
          ...participantBlocks,
          new Paragraph({ text: '', spacing: { after: 100 } }),
          ...model.extraParagraphs.map(
            (text) =>
              new Paragraph({
                spacing: { after: 100 },
                children: [new TextRun({ text, size: 20 })],
              }),
          ),
          new Paragraph({ text: '', spacing: { after: 140 } }),
          sigTable,
        ],
      },
    ],
  });

  return new Uint8Array(await Packer.toArrayBuffer(doc));
}
