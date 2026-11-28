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
  formatAkpdSummaryLines,
  summarizeStudentAkpdResponse,
  type LapelprogReport,
  type ProtaPromesEntry,
  type StudentAkpdSummary,
  type Workload24JpResult,
} from './bkLogic';
import type {
  AkpdQuestionRow,
  AkpdResponse,
  LetterContentPayload,
  RplDocument,
  RplEvaluation,
  RplSteps,
  SchoolSettings,
  Student360Detail,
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

function makeKopHeaderDocx(settings: SchoolSettings): (Paragraph | Table)[] {
  const logoBytes = dataUrlToUint8Array(settings.logo_base64);
  const headerTextParagraphs = [
    ...(settings.department_name
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: settings.department_name.toUpperCase(), size: 20, bold: true })],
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
            settings.phone_email,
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
          new TableCell({
            width: { size: 15, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: logoBytes
              ? [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new ImageRun({
                        type: 'png',
                        data: logoBytes,
                        transformation: { width: 56, height: 56 },
                      }),
                    ],
                  }),
                ]
              : [new Paragraph('')],
          }),
          new TableCell({
            width: { size: 85, type: WidthType.PERCENTAGE },
            borders: noBorder,
            children: headerTextParagraphs,
          }),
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
  if (settings.logo_base64) {
    try {
      doc.addImage(settings.logo_base64, 'PNG', 16, 12, 18, 18);
    } catch {
      // Lewati logo jika gambar tidak valid agar PDF tetap terbuat.
    }
  }
  const centerX = pageWidth / 2 + 6;
  let y = 15;
  if (settings.department_name) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(settings.department_name.toUpperCase(), centerX, y, { align: 'center' });
    y += 5;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(settings.school_name.toUpperCase(), centerX, y, { align: 'center' });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const sub =
    [settings.npsn ? `NPSN: ${settings.npsn}` : '', settings.address, settings.phone_email]
      .filter(Boolean)
      .join(' • ') || 'Unit Bimbingan dan Konseling';
  doc.text(sub, centerX, y, { align: 'center', maxWidth: pageWidth - 46 });
  y += 7;
  doc.setLineWidth(0.7);
  doc.line(14, y, pageWidth - 14, y);
  doc.setLineWidth(0.25);
  doc.line(14, y + 1.2, pageWidth - 14, y + 1.2);
  return y + 8;
}

export async function buildRplDocxBytes(
  rpl: RplDocument,
  settings: SchoolSettings,
): Promise<Uint8Array> {
  const steps = JSON.parse(rpl.steps_json || '{}') as Partial<RplSteps>;
  const evaluation = JSON.parse(rpl.evaluation_json || '{}') as Partial<RplEvaluation>;

  const row = (label: string, value: string) =>
    new TableRow({
      children: [
        new TableCell({
          width: { size: 28, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 20 })] })],
        }),
        new TableCell({
          width: { size: 72, type: WidthType.PERCENTAGE },
          children: value
            .split('\n')
            .map((line) => new Paragraph({ children: [new TextRun({ text: line, size: 20 })] })),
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
            spacing: { after: 180 },
            children: [
              new TextRun({
                text: 'RENCANA PELAKSANAAN LAYANAN (RPL) BIMBINGAN DAN KONSELING',
                bold: true,
                size: 24,
              }),
            ],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              row('Tahun Ajaran / Semester', `${rpl.academic_year} / ${rpl.semester}`),
              row('Sasaran Kelas', rpl.target_class),
              row('Komponen Layanan', rpl.service_component),
              row('Bidang Layanan', rpl.service_domain),
              row('Topik / Tema Layanan', rpl.topic),
              row('Capaian Layanan (SKKPD)', rpl.skkpd_goal),
              row('Tujuan Layanan', rpl.purpose),
              row('Metode / Teknik', rpl.method),
              row('Media / Alat', rpl.media),
              row('Alokasi Waktu', steps.durasi || '1 × 45 Menit'),
              row('A. Tahap Pendahuluan', steps.apersepsi || '-'),
              row('B. Tahap Inti', steps.inti || '-'),
              row('C. Tahap Penutup', steps.penutup || '-'),
              row('Evaluasi Proses', evaluation.proses || '-'),
              row('Evaluasi Hasil', evaluation.hasil || '-'),
            ],
          }),
          new Paragraph({ text: '', spacing: { after: 220 } }),
          new Paragraph({
            spacing: { after: 100 },
            children: [new TextRun({ text: 'LAMPIRAN: LEMBAR KERJA PESERTA DIDIK (LKPD)', bold: true, size: 22 })],
          }),
          ...rpl.lkpd_text
            .split('\n')
            .map((line) => new Paragraph({ children: [new TextRun({ text: line, size: 20 })] })),
          new Paragraph({ text: '', spacing: { after: 280 } }),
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
  const steps = JSON.parse(rpl.steps_json || '{}') as Partial<RplSteps>;
  const evaluation = JSON.parse(rpl.evaluation_json || '{}') as Partial<RplEvaluation>;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  let y = drawKopPdf(doc, settings);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('RENCANA PELAKSANAAN LAYANAN (RPL) BIMBINGAN DAN KONSELING', doc.internal.pageSize.getWidth() / 2, y, {
    align: 'center',
  });
  y += 6;

  autoTable(doc, {
    startY: y,
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 2.5, textColor: [15, 23, 42] },
    columnStyles: { 0: { cellWidth: 46, fontStyle: 'bold', fillColor: [241, 245, 249] } },
    body: [
      ['Tahun / Semester', `${rpl.academic_year} / ${rpl.semester}`],
      ['Kelas Sasaran', rpl.target_class],
      ['Komponen Layanan', rpl.service_component],
      ['Bidang Layanan', rpl.service_domain],
      ['Topik Layanan', rpl.topic],
      ['Aspek SKKPD', rpl.skkpd_goal],
      ['Tujuan Layanan', rpl.purpose],
      ['Metode & Media', `${rpl.method} | ${rpl.media}`],
      ['Tahap Pendahuluan', steps.apersepsi || '-'],
      ['Tahap Inti', steps.inti || '-'],
      ['Tahap Penutup', steps.penutup || '-'],
      ['Evaluasi Proses', evaluation.proses || '-'],
      ['Evaluasi Hasil', evaluation.hasil || '-'],
      ['Draf LKPD Siswa', rpl.lkpd_text || '-'],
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
      ['Tempat, Tanggal Lahir & L/P', `${st?.birth_place_date || '-'} (${st?.gender ?? '-'})`],
      ['Alamat', st?.address || '-'],
      ['Orang Tua / Wali & WhatsApp', `${st?.parent_name || '-'} (${st?.parent_phone || '-'})`],
      ['Kondisi Keluarga / Status', `${st?.family_condition || '-'} • Status: ${st?.status ?? '-'}${st?.is_kip ? ' • KIP' : ''}`],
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
