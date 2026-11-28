import * as XLSX from 'xlsx';
import type { ByoiInstrumentType } from '../data/bkInstruments';
import { inferCohortYear } from './bkLogic';
import type {
  AkpdQuestionRow,
  CustomInstrumentItemRow,
  InboxUrgency,
  Student,
} from '../types/models';

export type StudentImportRow = Omit<Student, 'id' | 'created_at' | 'updated_at'>;

const PARENT_EXCLUDE_TERMS = [
  'hp',
  'wa',
  'whatsapp',
  'telepon',
  'telp',
  'nik',
  'pekerjaan',
  'pendidikan',
  'penghasilan',
  'tahun',
  'lahir',
  'alamat',
  'kip',
  'kondisi',
];

function normHeader(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCellString(v: unknown): string {
  const text = String(v ?? '').trim();
  if (!text || text === '-' || text === '—' || text === '--') return '';
  return text;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatExcelDateOrText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return `${raw.getUTCFullYear()}-${pad2(raw.getUTCMonth() + 1)}-${pad2(raw.getUTCDate())}`;
  }

  const numericSerial =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d{5}(?:\.\d+)?$/.test(raw.trim())
        ? Number(raw.trim())
        : Number.NaN;

  if (Number.isFinite(numericSerial) && numericSerial >= 15000 && numericSerial <= 80000) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(numericSerial) * 86_400_000);
    if (!Number.isNaN(dt.getTime())) {
      return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    }
  }

  const text = cleanCellString(raw);
  if (!text) return '';

  const isoMatch = text.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }

  const dmyMatch = text.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (dmyMatch) {
    let day = Number(dmyMatch[1]);
    let month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (day <= 12 && month > 12) {
      [day, month] = [month, day];
    }
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }

  return text;
}

function formatTtlValue(raw: unknown): string {
  if (raw instanceof Date || typeof raw === 'number') {
    return formatExcelDateOrText(raw);
  }
  const text = cleanCellString(raw);
  if (!text) return '';
  if (/^\d{5}(?:\.\d+)?$/.test(text)) {
    return formatExcelDateOrText(text);
  }
  const commaIdx = text.lastIndexOf(',');
  if (commaIdx > 0) {
    const place = text.slice(0, commaIdx).trim();
    const datePart = formatExcelDateOrText(text.slice(commaIdx + 1).trim());
    return datePart ? `${place}, ${datePart}` : place;
  }
  return formatExcelDateOrText(text);
}

function pickColRaw(
  row: Record<string, unknown>,
  aliases: string[],
  options?: { excludeTerms?: string[]; allowDash?: boolean },
): unknown {
  const entries = Object.entries(row);
  const excludes = options?.excludeTerms ?? [];
  const hasVal = (v: unknown) =>
    options?.allowDash ? String(v ?? '').trim() !== '' : cleanCellString(v) !== '';
  const isAllowed = (norm: string) => {
    const tokens = norm.split(' ');
    return !excludes.some((ex) => tokens.includes(ex));
  };

  for (const alias of aliases) {
    for (const [k, v] of entries) {
      const norm = normHeader(k);
      if (norm === alias && isAllowed(norm) && hasVal(v)) {
        return v;
      }
    }
  }
  for (const alias of aliases) {
    for (const [k, v] of entries) {
      const norm = normHeader(k);
      if (norm.includes(alias) && isAllowed(norm) && hasVal(v)) {
        return v;
      }
    }
  }
  return '';
}

function pickCol(
  row: Record<string, unknown>,
  aliases: string[],
  options?: { excludeTerms?: string[] },
): string {
  return cleanCellString(pickColRaw(row, aliases, options));
}

function parseGender(raw: string): 'L' | 'P' {
  const clean = raw.trim().toUpperCase();
  if (clean.startsWith('P') || clean.includes('PEREMPUAN') || clean === 'W') return 'P';
  return 'L';
}

function parseYesFlag(raw: string): number {
  const clean = raw.trim().toLowerCase();
  return ['ya', 'y', '1', 'true', 'iya', 'kip'].includes(clean) ? 1 : 0;
}

function inferGradeLevel(className: string, explicitGrade: string): string {
  if (explicitGrade.trim()) return explicitGrade.trim();
  const match = className.trim().match(/^(XII|XI|X|IX|VIII|VII|12|11|10|9|8|7)\b/i);
  return match ? match[1].toUpperCase() : '';
}

export function buildStudentTemplateXlsxBytes(): Uint8Array {
  const headers = [
    'NISN',
    'Nama Lengkap',
    'L/P',
    'Kelas',
    'Tingkat',
    'Angkatan',
    'Tempat Tanggal Lahir',
    'Alamat',
    'Nama Orang Tua/Wali',
    'No. WhatsApp Ortu',
    'Kondisi Keluarga',
    'Status KIP (Ya/Tidak)',
  ];
  const sample = [
    '0081234567',
    'Aulia Rahma Putri',
    'P',
    'X-A',
    'X',
    '2026',
    'Sleman, 2010-05-14',
    'Jl. Kaliurang Km 6, Sleman',
    'Budi Santoso',
    '081234567890',
    'Tinggal bersama orang tua lengkap',
    'Tidak',
  ];
  const sheet = XLSX.utils.aoa_to_sheet([headers, sample]);
  sheet['!cols'] = headers.map((h) => ({ wch: Math.max(16, h.length + 4) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Template_Siswa');
  return new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
}

export function parseStudentsSpreadsheet(bytes: Uint8Array): StudentImportRow[] {
  const wb = XLSX.read(bytes, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = wb.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  const parsed: StudentImportRow[] = [];
  for (const row of rawRows) {
    const fullName = pickCol(row, ['nama lengkap', 'nama peserta didik', 'nama siswa', 'nama']);
    const className = pickCol(row, ['kelas', 'rombel saat ini', 'rombel', 'rombongan belajar']);
    if (!fullName || !className) continue;

    const nisn = pickCol(row, ['nisn', 'nipd', 'nis']);
    const genderRaw = pickCol(row, ['l p', 'jenis kelamin', 'jk', 'gender']);
    const gradeRaw = pickCol(row, ['tingkat', 'tingkat pendidikan', 'fase']);
    const gradeLevel = inferGradeLevel(className, gradeRaw);
    const cohortRaw = pickCol(row, ['angkatan', 'tahun masuk', 'cohort year', 'cohort']);
    const cohortYear = cohortRaw.replace(/[^0-9]/g, '').slice(0, 4) || inferCohortYear(gradeLevel, className);

    const ttlDirectRaw = pickColRaw(row, ['tempat tanggal lahir', 'ttl']);
    const birthPlace = pickCol(row, ['tempat lahir']);
    const birthDateRaw = pickColRaw(row, ['tanggal lahir', 'tgl lahir', 'birth date']);
    const birthDateFormatted = formatExcelDateOrText(birthDateRaw);
    const ttl = formatTtlValue(ttlDirectRaw) || [birthPlace, birthDateFormatted].filter(Boolean).join(', ');

    const address = pickCol(row, ['alamat']);
    const parentName = pickCol(
      row,
      [
        'nama orang tua wali',
        'nama orang tua',
        'nama ortu wali',
        'nama ortu',
        'nama wali',
        'parent name',
        'orang tua wali',
        'orang tua',
        'ortu',
        'wali murid',
        'wali',
        'nama ayah',
        'nama ibu',
        'ayah ibu',
        'ayah',
        'ibu',
      ],
      { excludeTerms: PARENT_EXCLUDE_TERMS },
    );
    const parentPhone = pickCol(row, [
      'no whatsapp ortu',
      'whatsapp ortu',
      'no hp ortu',
      'hp ortu',
      'no telepon ortu',
      'no hp',
      'whatsapp',
      'telepon',
    ]);
    const familyCond = pickCol(row, ['kondisi keluarga', 'keterangan keluarga']);
    const kipRaw = pickCol(row, ['status kip', 'penerima kip', 'kip']);

    parsed.push({
      nisn,
      full_name: fullName,
      gender: parseGender(genderRaw),
      class_name: className,
      grade_level: gradeLevel,
      cohort_year: cohortYear,
      birth_place_date: ttl,
      address,
      parent_name: parentName,
      parent_phone: parentPhone,
      family_condition: familyCond,
      is_kip: parseYesFlag(kipRaw),
      risk_flag: 0,
      status: 'Aktif',
    });
  }
  return parsed;
}

const AKPD_ASPECT_DETAILS: Array<{
  no: number;
  domain: 'Pribadi' | 'Sosial' | 'Belajar' | 'Karier';
  focus: string;
  recommendation: string;
}> = [
  {
    no: 1,
    domain: 'Pribadi',
    focus: 'Pemahaman diri, regulasi emosi, karakter etis, dan kemandirian pribadi',
    recommendation: 'Bimbingan Klasikal, Bimbingan Kelompok, Konseling Individual',
  },
  {
    no: 2,
    domain: 'Sosial',
    focus: 'Relasi teman sebaya, komunikasi asertif, empati, dan etika sosial',
    recommendation: 'Bimbingan Kelompok, Bimbingan Klasikal, Konseling Kelompok',
  },
  {
    no: 3,
    domain: 'Belajar',
    focus: 'Strategi belajar efektif, kedisiplinan tugas, konsentrasi, dan motivasi belajar',
    recommendation: 'Bimbingan Klasikal, Layanan Penguasaan Konten, Konseling Belajar',
  },
  {
    no: 4,
    domain: 'Karier',
    focus: 'Wawasan profesi, peminatan jurusan/studi lanjut, dan rencana pasca-lulus',
    recommendation: 'Layanan Peminatan / Perencanaan Individual, Bimbingan Klasikal, Bimbingan Kelompok',
  },
];

function formatItemNumberRanges(nums: number[]): string {
  if (nums.length === 0) return '-';
  const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? String(start) : `${start}–${prev}`);
    start = cur;
    prev = cur;
  }
  parts.push(start === prev ? String(start) : `${start}–${prev}`);
  return parts.join(', ');
}

function resolveAkpdColumnQuestionId(
  colKey: string,
  validQuestionIds: Set<string>,
  byNumber: Map<string, string>,
): string | undefined {
  const raw = colKey.trim();
  const upper = raw.toUpperCase();
  if (validQuestionIds.has(upper)) return upper;

  const stripped = raw
    .replace(/^(?:#|Q(?=\d)|NO[._\s-]*|BUTIR[._\s-]*|ITEM[._\s-]*)+/i, '')
    .trim();
  if (/^\d+$/.test(stripped)) {
    return byNumber.get(String(Number(stripped)));
  }
  return undefined;
}

export function buildAkpdTemplateXlsxBytes(
  questions: AkpdQuestionRow[],
  students: Student[],
): Uint8Array {
  const headers = ['NISN', 'Nama Siswa', 'Kelas', ...questions.map((q) => q.id)];
  const sampleRows = (students.length > 0 ? students.slice(0, 5) : []).map((s) => [
    s.nisn,
    s.full_name,
    s.class_name,
    ...questions.map(() => ''),
  ]);
  if (sampleRows.length === 0) {
    sampleRows.push([
      '0081234567',
      'Contoh Nama Siswa',
      'X-A',
      ...questions.map((_, idx) => (idx % 5 === 0 ? '1' : '')),
    ]);
  }
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...sampleRows]);
  sheet['!cols'] = headers.map((h) => ({ wch: h.startsWith('AKPD-') ? 16 : 20 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Impor_AKPD');

  const legendRows = [
    ['Kode Butir', 'Paket', 'Nomor', 'Aspek', 'Jenjang', 'Pernyataan', 'Keterangan Pengisian'],
    ...questions.map((q) => [
      q.id,
      q.package_key || `${q.level}-${q.grade_level}`,
      q.item_number,
      q.domain,
      q.level,
      q.statement,
      'Isi 1 atau Ya pada sheet Impor_AKPD (header kolom boleh AKPD-..., 1–50, No_1, No 1, No.1, #1, atau Q1)',
    ]),
  ];
  const legendSheet = XLSX.utils.aoa_to_sheet(legendRows);
  legendSheet['!cols'] = [
    { wch: 18 },
    { wch: 12 },
    { wch: 8 },
    { wch: 11 },
    { wch: 10 },
    { wch: 56 },
    { wch: 52 },
  ];
  XLSX.utils.book_append_sheet(wb, legendSheet, 'Daftar_Kode_Soal');

  const aspectRows: Array<Array<string | number>> = [
    ['No', 'Aspek', 'Nomor Butir', 'Jumlah Butir', 'Fokus Kebutuhan', 'Rekomendasi Layanan BK'],
    ...AKPD_ASPECT_DETAILS.map((meta) => {
      const domainNums = questions
        .filter((q) => q.domain === meta.domain)
        .map((q) => q.item_number);
      return [
        meta.no,
        meta.domain,
        formatItemNumberRanges(domainNums),
        domainNums.length,
        meta.focus,
        meta.recommendation,
      ];
    }),
    [
      '',
      'Total',
      questions.length > 0 ? `1–${questions.length}` : '-',
      questions.length,
      'Rekap 4 Aspek AKPD (Pribadi, Sosial, Belajar, Karier)',
      'Dasar pemetaan prioritas Prota, Promes, dan RPL BK',
    ],
  ];
  const aspectSheet = XLSX.utils.aoa_to_sheet(aspectRows);
  aspectSheet['!cols'] = [
    { wch: 6 },
    { wch: 12 },
    { wch: 28 },
    { wch: 14 },
    { wch: 52 },
    { wch: 56 },
  ];
  XLSX.utils.book_append_sheet(wb, aspectSheet, 'Detail_Aspek');

  return new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
}

export interface ParsedAkpdImportRow {
  studentId: number;
  studentName: string;
  answerIds: string[];
}

export function parseAkpdSpreadsheet(
  bytes: Uint8Array,
  students: Student[],
  questions: AkpdQuestionRow[],
): {
  matched: ParsedAkpdImportRow[];
  unmatchedNames: string[];
  recognizedColumnsCount: number;
  warning?: string;
} {
  const wb = XLSX.read(bytes, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return { matched: [], unmatchedNames: [], recognizedColumnsCount: 0 };
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });

  const byNisn = new Map(students.filter((s) => s.nisn.trim()).map((s) => [s.nisn.trim(), s]));
  const byNameClass = new Map(
    students.map((s) => [`${s.full_name.trim().toLowerCase()}|${s.class_name.trim().toLowerCase()}`, s]),
  );
  const byNameOnly = new Map(students.map((s) => [s.full_name.trim().toLowerCase(), s]));
  const validQuestionIds = new Set(questions.map((q) => q.id.toUpperCase()));
  const byNumber = new Map(questions.map((q) => [String(q.item_number), q.id]));

  const recognizedCols = new Set<string>();
  const matched: ParsedAkpdImportRow[] = [];
  const unmatchedNames: string[] = [];

  for (const row of rawRows) {
    const nisn = pickCol(row, ['nisn', 'nipd', 'nis']);
    const name = pickCol(row, ['nama siswa', 'nama lengkap', 'nama']);
    const className = pickCol(row, ['kelas', 'rombel']);

    if (!nisn && !name) continue;
    const student =
      (nisn ? byNisn.get(nisn) : undefined) ??
      (name && className ? byNameClass.get(`${name.toLowerCase()}|${className.toLowerCase()}`) : undefined) ??
      (name ? byNameOnly.get(name.toLowerCase()) : undefined);

    if (!student) {
      unmatchedNames.push(name || nisn);
      continue;
    }

    const chosen = new Set<string>();
    for (const [colKey, val] of Object.entries(row)) {
      const strVal = String(val ?? '').trim();
      const targetId = resolveAkpdColumnQuestionId(colKey, validQuestionIds, byNumber);
      if (targetId) {
        recognizedCols.add(colKey);
        if (['1', 'ya', 'y', 'v', 'x', 'true', 'iya', 'pilih'].includes(strVal.toLowerCase())) {
          chosen.add(targetId);
        }
      }
      if (normHeader(colKey).includes('item terpilih') || normHeader(colKey).includes('butir masalah')) {
        recognizedCols.add(colKey);
        for (const token of strVal.split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean)) {
          const resolvedToken = resolveAkpdColumnQuestionId(token, validQuestionIds, byNumber);
          if (resolvedToken) chosen.add(resolvedToken);
        }
      }
    }

    matched.push({
      studentId: student.id,
      studentName: student.full_name,
      answerIds: Array.from(chosen).sort(),
    });
  }

  const totalSelected = matched.reduce((sum, r) => sum + r.answerIds.length, 0);
  let warning: string | undefined;
  if (matched.length > 0 && totalSelected === 0) {
    warning =
      recognizedCols.size === 0
        ? `Baris siswa cocok (${matched.length} siswa), tetapi tidak ada kolom butir yang cocok dan total jawaban terdeteksi = 0. Gunakan header kolom kode butir (AKPD-...), 1–50, No_1, No 1, No.1, #1, atau Q1.`
        : `Baris siswa cocok (${matched.length} siswa), tetapi total jawaban 'Ya' terdeteksi = 0. Periksa pengisian tanda 1/Ya agar data kosong tidak tersimpan diam-diam.`;
  }

  return {
    matched,
    unmatchedNames,
    recognizedColumnsCount: recognizedCols.size,
    warning,
  };
}

export function buildCustomInstrumentTemplateXlsxBytes(type: ByoiInstrumentType): Uint8Array {
  const headers = [
    'Nomor',
    'Bidang / Kode',
    'Label Bidang',
    'Pernyataan Soal (Kosongkan untuk LJD)',
    'Arah Skor (positif/negatif)',
    'Opsi A (Opsional VAK)',
    'Opsi B (Opsional VAK)',
    'Opsi C (Opsional VAK)',
  ];
  const sampleRows =
    type === 'VAK'
      ? [
          [1, 'Visual', 'Visual', '', 'positif', '', '', ''],
          [2, 'Auditori', 'Auditori', '', 'positif', '', '', ''],
          [3, 'Kinestetik', 'Kinestetik', '', 'positif', '', '', ''],
        ]
      : type === 'RIASEC'
        ? [
            [1, 'R', 'Realistic', '', 'positif', '', '', ''],
            [2, 'I', 'Investigative', '', 'positif', '', '', ''],
            [3, 'A', 'Artistic', '', 'positif', '', '', ''],
          ]
        : type === 'AUM_PTSDL'
          ? [
              [1, 'P', 'Prasyarat Penguasaan Materi', '', 'positif', '', '', ''],
              [2, 'T', 'Keterampilan Belajar', '', 'negatif', '', '', ''],
              [3, 'S', 'Sarana Belajar', '', 'positif', '', '', ''],
            ]
          : [
              [1, '1. Kesehatan', '1. Kesehatan', '', 'positif', '', '', ''],
              [2, '7. Kebiasaan Belajar', '7. Kebiasaan Belajar', '', 'positif', '', '', ''],
            ];

  const sheet = XLSX.utils.aoa_to_sheet([headers, ...sampleRows]);
  sheet['!cols'] = [
    { wch: 10 },
    { wch: 22 },
    { wch: 26 },
    { wch: 44 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, `Bank_${type}`);
  return new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
}

export function parseCustomInstrumentSpreadsheet(
  bytes: Uint8Array,
  type: ByoiInstrumentType,
  instrumentId: string,
): Omit<CustomInstrumentItemRow, 'instrument_id'>[] {
  const wb = XLSX.read(bytes, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });
  const items: Omit<CustomInstrumentItemRow, 'instrument_id'>[] = [];
  rawRows.forEach((row, idx) => {
    const numRaw = Number(pickCol(row, ['nomor', 'no', 'item']));
    const itemNumber = Number.isFinite(numRaw) && numRaw > 0 ? Math.round(numRaw) : idx + 1;
    const domainCodeRaw = pickCol(row, ['bidang kode', 'bidang / kode', 'kode bidang', 'kode', 'bidang']);
    const domainLabelRaw = pickCol(row, ['label bidang', 'label', 'bidang']);
    if (!domainCodeRaw && !domainLabelRaw) return;
    const domainCode = domainCodeRaw || domainLabelRaw;
    const domainLabel = domainLabelRaw || domainCode;
    const statement = pickCol(row, ['pernyataan', 'soal', 'butir']);
    const dirRaw = pickCol(row, ['arah skor', 'arah', 'direction']).toLowerCase();
    const scoringDirection: 'positif' | 'negatif' = dirRaw.startsWith('neg') ? 'negatif' : 'positif';
    items.push({
      id: `${instrumentId}-I${String(itemNumber).padStart(3, '0')}`,
      item_number: itemNumber,
      domain_code: domainCode,
      domain_label: domainLabel,
      statement,
      scoring_direction: type === 'AUM_PTSDL' ? scoringDirection : 'positif',
      option_a_label: pickCol(row, ['opsi a']),
      option_b_label: pickCol(row, ['opsi b']),
      option_c_label: pickCol(row, ['opsi c']),
    });
  });
  return items.sort((a, b) => a.item_number - b.item_number);
}

export interface InboxImportRow {
  reported_at: string;
  nisn: string;
  student_name: string;
  class_name: string;
  category: string;
  message: string;
  urgency: InboxUrgency;
  contact: string;
  preferred_time: string;
  matched_student_id: number | null;
}

export interface InboxSpreadsheetParseResult {
  rows: InboxImportRow[];
  skippedEmpty: number;
  unmatchedCount: number;
  unmatchedSamples: string[];
}

export function normalizeInboxUrgency(raw: string): InboxUrgency {
  const clean = raw.trim().toLowerCase();
  if (!clean) return 'Sedang';
  if (
    clean.includes('tinggi') ||
    clean.includes('mendesak') ||
    clean.includes('darurat') ||
    clean.includes('segera') ||
    clean.includes('urgent') ||
    clean.includes('berat') ||
    clean.includes('high') ||
    clean === '4' ||
    clean === '5'
  ) {
    return 'Tinggi';
  }
  if (
    clean.includes('rendah') ||
    clean.includes('ringan') ||
    clean.includes('tidak mendesak') ||
    clean.includes('low') ||
    clean === '1' ||
    clean === '2'
  ) {
    return 'Rendah';
  }
  return 'Sedang';
}

function formatInboxTimestamp(raw: unknown): string {
  if (raw instanceof Date) return formatExcelDateOrText(raw);
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 15000 && raw <= 80000) {
    const datePart = formatExcelDateOrText(raw);
    const frac = raw - Math.floor(raw);
    if (frac > 0.0005) {
      const totalMins = Math.round(frac * 24 * 60);
      const hh = pad2(Math.floor(totalMins / 60) % 24);
      const mm = pad2(totalMins % 60);
      return `${datePart} ${hh}:${mm}`;
    }
    return datePart;
  }
  const text = cleanCellString(raw);
  if (!text) return '';
  if (/^\d{5}(?:\.\d+)?$/.test(text)) {
    return formatInboxTimestamp(Number(text));
  }
  const matchDt = text.match(/^(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{4}|\d{4}[/\-.]\d{1,2}[/\-.]\d{1,2})\s+(\d{1,2}:\d{2})/);
  if (matchDt) {
    return `${formatExcelDateOrText(matchDt[1])} ${matchDt[2]}`;
  }
  return formatExcelDateOrText(text);
}

function normMatchToken(val: string): string {
  return val.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function buildInboxTemplateXlsxBytes(): Uint8Array {
  const headers = [
    'Tanggal / Timestamp',
    'NISN',
    'Nama Siswa',
    'Kelas',
    'Kategori Masalah',
    'Deskripsi Masalah',
    'Tingkat Urgensi',
    'Kontak (HP/WA)',
    'Waktu Konseling Diinginkan',
  ];
  const sample = [
    '2026-11-28 08:30',
    '0081234567',
    'Aulia Rahma Putri',
    'X-A',
    'Masalah Belajar',
    'Sulit berkonsentrasi saat belajar di rumah menjelang ujian semester.',
    'Tinggi',
    '081234567890',
    'Jam Istirahat',
  ];
  const sheet1 = XLSX.utils.aoa_to_sheet([headers, sample]);
  sheet1['!cols'] = headers.map((h) => ({ wch: Math.max(18, h.length + 4) }));

  const guide = XLSX.utils.aoa_to_sheet([
    ['Panduan Impor Kotak Masalah (Google Form -> Excel/CSV)'],
    ['1. Unduh hasil respons Google Form dalam format .xlsx atau .csv dari Google Sheets / Responses.'],
    ['2. Nama kolom seperti Timestamp, NISN, Nama Siswa, Kelas, Kategori/Topik, Deskripsi/Cerita Masalah, Tingkat Urgensi, dan Kontak otomatis dicocokkan.'],
    ['3. Siswa dicocokkan lewat NISN atau Nama + Kelas. Baris yang belum cocok dengan Data Siswa tetap masuk agar tidak hilang dan ditandai untuk verifikasi Guru BK.'],
    ['4. Pengimporan ulang file yang sama otomatis melewatkan entri duplikat.'],
  ]);
  guide['!cols'] = [{ wch: 96 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet1, 'Templat_Kotak_Masalah');
  XLSX.utils.book_append_sheet(wb, guide, 'Panduan_Google_Form');
  return new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer);
}

export function parseInboxSpreadsheet(
  bytes: Uint8Array,
  students: Student[],
): InboxSpreadsheetParseResult {
  const wb = XLSX.read(bytes, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    return { rows: [], skippedEmpty: 0, unmatchedCount: 0, unmatchedSamples: [] };
  }
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });

  const byNisn = new Map<string, Student>();
  const byNameAndClass = new Map<string, Student>();
  const byNameOnly = new Map<string, Student[]>();
  for (const st of students) {
    const cleanNisn = st.nisn.trim();
    if (cleanNisn) byNisn.set(cleanNisn, st);
    const nName = normMatchToken(st.full_name);
    const nClass = normMatchToken(st.class_name);
    if (nName && nClass) byNameAndClass.set(`${nName}|${nClass}`, st);
    if (nName) {
      const list = byNameOnly.get(nName) ?? [];
      list.push(st);
      byNameOnly.set(nName, list);
    }
  }

  const parsed: InboxImportRow[] = [];
  let skippedEmpty = 0;
  let unmatchedCount = 0;
  const unmatchedSamples: string[] = [];

  for (const row of rawRows) {
    const rawMsg = pickCol(row, [
      'deskripsi masalah',
      'uraian masalah',
      'cerita masalah',
      'isi pesan',
      'keluhan',
      'masalah yang dihadapi',
      'ceritakan masalahmu',
      'detail masalah',
      'deskripsi',
      'pesan',
      'curhat',
    ]);
    const rawName = pickCol(
      row,
      [
        'nama siswa',
        'nama lengkap siswa',
        'nama peserta didik',
        'nama konseli',
        'nama lengkap',
        'nama kamu',
        'full name',
        'nama',
        'name',
      ],
      { excludeTerms: ['ortu', 'orang', 'wali', 'guru'] },
    );

    if (!rawMsg && !rawName) {
      skippedEmpty += 1;
      continue;
    }
    if (!rawMsg) {
      skippedEmpty += 1;
      continue;
    }

    const nisn = pickCol(row, ['nisn', 'nomor induk', 'nipd', 'nis']);
    const className = pickCol(row, ['kelas saat ini', 'kelas', 'rombel', 'class']);
    const category =
      pickCol(row, [
        'kategori topik masalah',
        'kategori masalah',
        'topik masalah',
        'jenis masalah',
        'kategori',
        'topik',
        'permasalahan',
        'bidang masalah',
      ]) || 'Curhat / Lainnya';
    const urgencyRaw = pickCol(row, [
      'tingkat urgensi prioritas',
      'tingkat urgensi',
      'urgensi',
      'prioritas',
      'tingkat kepentingan',
      'skala prioritas',
      'seberapa mendesak',
    ]);
    const contact = pickCol(row, [
      'kontak yang bisa dihubungi',
      'kontak hp wa',
      'no whatsapp',
      'whatsapp',
      'no hp',
      'kontak',
      'telepon',
      'email',
    ]);
    const preferredTime =
      pickCol(row, [
        'waktu konseling diinginkan',
        'waktu diinginkan',
        'jadwal diinginkan',
        'waktu luang',
        'kapan bisa konseling',
        'waktu konseling',
      ]) || 'Menyesuaikan jadwal Guru BK';
    const tsRaw = pickColRaw(row, [
      'tanggal timestamp',
      'timestamp',
      'cap waktu',
      'tanda waktu',
      'waktu pengisian',
      'tanggal lapor',
      'tanggal',
      'date',
    ]);
    const reportedAt = formatInboxTimestamp(tsRaw);

    let matched: Student | undefined;
    if (nisn && byNisn.has(nisn)) {
      matched = byNisn.get(nisn);
    } else if (rawName) {
      const nName = normMatchToken(rawName);
      const nClass = normMatchToken(className);
      if (nClass && byNameAndClass.has(`${nName}|${nClass}`)) {
        matched = byNameAndClass.get(`${nName}|${nClass}`);
      } else if (!nClass && (byNameOnly.get(nName)?.length ?? 0) === 1) {
        matched = byNameOnly.get(nName)?.[0];
      }
    }

    const finalName = matched?.full_name || rawName || 'Anonim';
    const finalClass = matched?.class_name || className || 'Belum Terdata';
    if (!matched) {
      unmatchedCount += 1;
      if (unmatchedSamples.length < 10) {
        unmatchedSamples.push(`${finalName} (${finalClass})`);
      }
    }

    parsed.push({
      reported_at: reportedAt,
      nisn: matched?.nisn || nisn,
      student_name: finalName,
      class_name: finalClass,
      category,
      message: rawMsg,
      urgency: normalizeInboxUrgency(urgencyRaw),
      contact,
      preferred_time: preferredTime,
      matched_student_id: matched?.id ?? null,
    });
  }

  return { rows: parsed, skippedEmpty, unmatchedCount, unmatchedSamples };
}
