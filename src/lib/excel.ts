import ExcelJS from 'exceljs';
import {
  DCM_DEFAULT_DOMAINS,
  type AumScaleCode,
  type ByoiInstrumentType,
} from '../data/bkInstruments';
import {
  buildManualRecapDetail,
  composeBirthPlaceDate,
  inferCohortYear,
  isStudentActive,
  normalizeClassToken,
  normalizeLivingWith,
  normalizeParentStatus,
  normalizePhoneNumber,
  normalizeStudentNameToken,
  resolveStudentMatch,
  scoreAumPtsdlAssessment,
  scoreDcmAssessment,
  scoreRiasecAssessment,
  scoreVakAssessment,
  splitBirthPlaceDate,
} from './bkLogic';
import type {
  AkpdQuestionRow,
  CustomInstrumentItemRow,
  InboxUrgency,
  Student,
} from '../types/models';

export type StudentImportRow = Omit<Student, 'id' | 'created_at' | 'updated_at'>;

function unwrapCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (value instanceof Date) return value;
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('result' in value) {
      return value.result ?? '';
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('error' in value) {
      return '';
    }
  }
  return value;
}

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  if (!clean.trim()) return [];
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

async function readWorkbookFromBytes(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const isZip = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await wb.xlsx.load(ab);
    return wb;
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  const csvRows = parseCsvRows(text);
  if (csvRows.length > 0) {
    const ws = wb.addWorksheet('Sheet1');
    ws.addRows(csvRows);
  }
  return wb;
}

const DAPODIK_HEADER_TERMS = [
  'nama lengkap',
  'nama peserta didik',
  'nama siswa',
  'nama',
  'nisn',
  'nipd',
  'nis',
  'jenis kelamin',
  'jk',
  'l p',
  'rombel saat ini',
  'rombel',
  'kelas',
  'tempat lahir',
  'tanggal lahir',
  'alamat tinggal',
  'nama ayah',
  'nama ibu',
  'nama wali',
  'no wa',
  'no hp',
  'telepon',
  'status orang tua',
  'mendapatkan kip',
  'tinggal bersama',
  'jenis tinggal',
];

function scoreHeaderRow(cols: Array<[number, string]>): number {
  let score = 0;
  for (const [, text] of cols) {
    const norm = normHeader(text);
    if (!norm) continue;
    if (DAPODIK_HEADER_TERMS.some((term) => norm === term || norm.includes(term))) {
      score += 1;
    }
  }
  return score;
}

function worksheetToJsonRowsWithMeta(
  sheet: ExcelJS.Worksheet,
  includeEmptyRows = false,
  maxHeaderScanRows = 15,
): {
  headerRowNumber: number;
  rows: Array<{ rowNumber: number; hasAnyValue: boolean; data: Record<string, unknown> }>;
} {
  let firstNonEmpty: { rowIdx: number; cols: Array<[number, string]> } | null = null;
  let bestMatched: { rowIdx: number; cols: Array<[number, string]>; score: number } | null = null;
  const scanLimit = Math.min(sheet.rowCount, Math.max(1, maxHeaderScanRows));

  for (let r = 1; r <= scanLimit; r += 1) {
    const row = sheet.getRow(r);
    const cols: Array<[number, string]> = [];
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = String(unwrapCellValue(cell.value) ?? '').trim();
      if (text) cols.push([colNumber, text]);
    });
    if (cols.length === 0) continue;
    if (!firstNonEmpty) {
      firstNonEmpty = { rowIdx: r, cols };
    }
    const score = scoreHeaderRow(cols);
    if (score >= 2 && (!bestMatched || score > bestMatched.score)) {
      bestMatched = { rowIdx: r, cols, score };
    }
  }

  const chosen = bestMatched ?? firstNonEmpty;
  if (!chosen || chosen.cols.length === 0) {
    return { headerRowNumber: 0, rows: [] };
  }

  const result: Array<{ rowNumber: number; hasAnyValue: boolean; data: Record<string, unknown> }> = [];
  for (let r = chosen.rowIdx + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const obj: Record<string, unknown> = {};
    let hasAnyValue = false;
    for (const [colIdx, key] of chosen.cols) {
      const val = unwrapCellValue(row.getCell(colIdx).value);
      if (val !== '' && val !== null && val !== undefined && String(val).trim() !== '') {
        hasAnyValue = true;
      }
      obj[key] = val ?? '';
    }
    if (hasAnyValue || includeEmptyRows) {
      result.push({ rowNumber: r, hasAnyValue, data: obj });
    }
  }
  return { headerRowNumber: chosen.rowIdx, rows: result };
}

function worksheetToJsonRows(
  sheet: ExcelJS.Worksheet,
  includeEmptyRows = false,
): Record<string, unknown>[] {
  return worksheetToJsonRowsWithMeta(sheet, includeEmptyRows).rows.map((r) => r.data);
}

function appendAoaSheet(
  wb: ExcelJS.Workbook,
  name: string,
  rows: unknown[][],
  colWidths?: number[],
): ExcelJS.Worksheet {
  const sheet = wb.addWorksheet(name);
  if (rows.length > 0) {
    sheet.addRows(rows);
  }
  if (colWidths) {
    colWidths.forEach((width, idx) => {
      sheet.getColumn(idx + 1).width = width;
    });
  }
  return sheet;
}

async function writeWorkbookBytes(wb: ExcelJS.Workbook): Promise<Uint8Array> {
  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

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

function extractNisnAndNis(row: Record<string, unknown>): { nisn: string; nis: string } {
  const nisn = pickCol(row, ['nisn']);
  const nis = pickCol(row, ['nis', 'nipd', 'nomor induk'], { excludeTerms: ['nisn'] });
  return { nisn, nis };
}

function collectDuplicateNameClassLabels(
  entries: Array<{ fullName: string; className: string }>,
): string[] {
  const map = new Map<string, { label: string; count: number }>();
  for (const item of entries) {
    const fn = item.fullName.trim();
    const cl = item.className.trim();
    if (!fn || !cl) continue;
    const key = `${normalizeStudentNameToken(fn)}|${normalizeClassToken(cl)}`;
    const prev = map.get(key);
    map.set(key, { label: prev?.label ?? `${fn} (${cl})`, count: (prev?.count ?? 0) + 1 });
  }
  return Array.from(map.values())
    .filter((v) => v.count >= 2)
    .map((v) => `${v.label} ×${v.count}`);
}

export async function buildStudentTemplateXlsxBytes(): Promise<Uint8Array> {
  const headers = [
    'Nama',
    'NISN',
    'Jenis Kelamin',
    'Kelas',
    'Tempat Lahir',
    'Tanggal Lahir',
    'Alamat Tinggal',
    'Nama Ayah/Wali',
    'Nama Ibu',
    'No WA Ayah/Wali',
    'No WA Ibu',
    'Status Orang Tua (Lengkap/Pisah/Meninggal)',
    'Mendapatkan KIP (Ya/Tidak)',
    'Tinggal Bersama (Orang Tua/Wali/Kost)',
  ];
  const sample = [
    'Aulia Rahma Putri',
    '0081234567',
    'Perempuan',
    'X-A',
    'Sleman',
    '2010-05-14',
    'Jl. Kaliurang Km 6, Sleman',
    'Budi Santoso',
    'Siti Aminah',
    '081234567890',
    '081345678901',
    'Lengkap',
    'Tidak',
    'Orang Tua',
  ];
  const wb = new ExcelJS.Workbook();
  appendAoaSheet(
    wb,
    'Template_Siswa',
    [headers, sample],
    headers.map((h) => Math.max(16, h.length + 4)),
  );
  return writeWorkbookBytes(wb);
}

export interface DapodikSkippedRow {
  rowNumber: number;
  name: string;
  nisn: string;
  className: string;
  reason: string;
}

export interface DapodikParsePreviewResult {
  rows: StudentImportRow[];
  skippedRows: DapodikSkippedRow[];
  headerRowNumber: number;
  totalDataRows: number;
}

export async function parseDapodikStudentsWithPreview(
  bytes: Uint8Array,
): Promise<DapodikParsePreviewResult> {
  const wb = await readWorkbookFromBytes(bytes);
  const sheet = wb.worksheets[0];
  if (!sheet) {
    return { rows: [], skippedRows: [], headerRowNumber: 0, totalDataRows: 0 };
  }
  const { headerRowNumber, rows: rawRows } = worksheetToJsonRowsWithMeta(sheet, false, 15);

  const parsed: StudentImportRow[] = [];
  const skippedRows: DapodikSkippedRow[] = [];

  for (const item of rawRows) {
    const row = item.data;
    const fullName = pickCol(row, ['nama lengkap', 'nama peserta didik', 'nama siswa', 'nama']);
    const className = pickCol(row, ['rombel saat ini', 'rombel', 'rombongan belajar', 'kelas']);
    const { nisn, nis } = extractNisnAndNis(row);

    if (!fullName || !className) {
      const reason =
        !fullName && !className
          ? 'Nama siswa dan Rombel/Kelas kosong'
          : !fullName
            ? 'Nama siswa wajib diisi'
            : 'Rombel / Kelas wajib diisi';
      skippedRows.push({
        rowNumber: item.rowNumber,
        name: fullName,
        nisn,
        className,
        reason,
      });
      continue;
    }

    const genderRaw = pickCol(row, ['jenis kelamin', 'jk', 'l p', 'gender']);
    const gradeRaw = pickCol(row, ['tingkat', 'tingkat pendidikan', 'fase']);
    const gradeLevel = inferGradeLevel(className, gradeRaw);
    const cohortRaw = pickCol(row, ['angkatan', 'tahun masuk', 'cohort year', 'cohort']);
    const cohortYear = cohortRaw.replace(/[^0-9]/g, '').slice(0, 4) || inferCohortYear(gradeLevel, className);

    const ttlDirectRaw = pickColRaw(row, ['tempat tanggal lahir', 'tempat tgl lahir', 'ttl']);
    const rawBirthPlace = pickCol(row, ['tempat lahir'], { excludeTerms: ['tanggal', 'tgl', 'ttl'] });
    const birthDateRaw = pickColRaw(row, ['tanggal lahir', 'tgl lahir', 'birth date'], {
      excludeTerms: ['tempat', 'ttl'],
    });
    const rawBirthDate = formatExcelDateOrText(birthDateRaw);
    const ttlFormatted = formatTtlValue(ttlDirectRaw);
    const splitTtl =
      !rawBirthPlace && !rawBirthDate && ttlFormatted
        ? splitBirthPlaceDate(ttlFormatted)
        : null;
    const birthPlace = rawBirthPlace || splitTtl?.birthPlace || '';
    const birthDate = rawBirthDate || splitTtl?.birthDate || '';
    const ttl = composeBirthPlaceDate(birthPlace, birthDate, ttlFormatted);

    const address = pickCol(row, ['alamat tinggal', 'alamat rumah', 'alamat jalan', 'alamat']);
    const fatherOrGuardianName = pickCol(
      row,
      [
        'nama ayah wali',
        'nama ayah',
        'ayah wali',
        'nama wali',
        'nama orang tua wali',
        'nama orang tua',
        'nama ortu wali',
        'nama ortu',
        'parent name',
        'orang tua wali',
        'orang tua',
        'ortu',
        'wali murid',
        'wali',
        'ayah',
      ],
      { excludeTerms: [...PARENT_EXCLUDE_TERMS, 'ibu'] },
    );
    const motherName = pickCol(
      row,
      ['nama ibu kandung', 'nama ibu', 'ibu kandung', 'ibu'],
      { excludeTerms: [...PARENT_EXCLUDE_TERMS, 'ayah', 'wali'] },
    );
    const fatherOrGuardianWa = normalizePhoneNumber(
      pickCol(
        row,
        [
          'no wa ayah wali',
          'no wa ayah',
          'wa ayah wali',
          'wa ayah',
          'no hp ayah',
          'hp ayah',
          'telepon ayah',
          'no telp ayah',
          'no wa wali',
          'wa wali',
          'hp wali',
          'no whatsapp ortu',
          'whatsapp ortu',
          'no hp ortu',
          'hp ortu',
          'no telepon ortu',
          'no hp',
          'telepon',
          'no telp',
          'telp',
          'whatsapp',
          'hp',
        ],
        { excludeTerms: ['ibu'] },
      ),
    );
    const motherWa = normalizePhoneNumber(
      pickCol(row, [
        'no wa ibu',
        'wa ibu',
        'no hp ibu',
        'hp ibu',
        'telepon ibu',
        'no telp ibu',
        'telp ibu',
      ]),
    );
    const parentName = fatherOrGuardianName || motherName;
    const parentPhone = fatherOrGuardianWa || motherWa;
    const parentStatus = normalizeParentStatus(
      pickCol(row, ['status orang tua', 'status ortu', 'keadaan orang tua']),
    );
    const livingWith = normalizeLivingWith(
      pickCol(row, ['tinggal bersama', 'jenis tinggal', 'status tinggal']),
    );
    const familyCond = pickCol(row, ['kondisi keluarga', 'keterangan keluarga']);
    const kipRaw = pickCol(row, ['mendapatkan kip', 'status kip', 'penerima kip', 'kip']);

    parsed.push({
      nisn,
      nis,
      full_name: fullName,
      gender: parseGender(genderRaw),
      class_name: className,
      grade_level: gradeLevel,
      cohort_year: cohortYear,
      birth_place_date: ttl,
      birth_place: birthPlace,
      birth_date: birthDate,
      address,
      parent_name: parentName,
      parent_phone: parentPhone,
      father_or_guardian_name: fatherOrGuardianName,
      mother_name: motherName,
      father_or_guardian_wa: fatherOrGuardianWa,
      mother_wa: motherWa,
      parent_status: parentStatus,
      living_with: livingWith,
      family_condition: familyCond,
      is_kip: parseYesFlag(kipRaw),
      risk_flag: 0,
      status: 'active',
      graduation_year: null,
    });
  }

  return {
    rows: parsed,
    skippedRows,
    headerRowNumber,
    totalDataRows: rawRows.length,
  };
}

export async function parseStudentsSpreadsheet(bytes: Uint8Array): Promise<StudentImportRow[]> {
  const res = await parseDapodikStudentsWithPreview(bytes);
  return res.rows;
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

export async function buildAkpdTemplateXlsxBytes(
  questions: AkpdQuestionRow[],
  students: Student[],
): Promise<Uint8Array> {
  const headers = ['NISN', 'NIS', 'Nama Siswa', 'Kelas', ...questions.map((q) => q.id)];
  const sampleRows = (students.length > 0 ? students.slice(0, 5) : []).map((s) => [
    s.nisn,
    s.nis ?? '',
    s.full_name,
    s.class_name,
    ...questions.map(() => ''),
  ]);
  if (sampleRows.length === 0) {
    sampleRows.push([
      '0081234567',
      '26001',
      'Contoh Nama Siswa',
      'X-A',
      ...questions.map((_, idx) => (idx % 5 === 0 ? '1' : '')),
    ]);
  }
  const wb = new ExcelJS.Workbook();
  appendAoaSheet(
    wb,
    'Impor_AKPD',
    [headers, ...sampleRows],
    headers.map((h) => (h.startsWith('AKPD-') ? 16 : 20)),
  );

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
  appendAoaSheet(wb, 'Daftar_Kode_Soal', legendRows, [18, 12, 8, 11, 10, 56, 52]);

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
  appendAoaSheet(wb, 'Detail_Aspek', aspectRows, [6, 12, 28, 14, 52, 56]);

  return writeWorkbookBytes(wb);
}

export interface ParsedAkpdImportRow {
  studentId: number;
  studentName: string;
  answerIds: string[];
}

export async function parseAkpdSpreadsheet(
  bytes: Uint8Array,
  students: Student[],
  questions: AkpdQuestionRow[],
): Promise<{
  matched: ParsedAkpdImportRow[];
  unmatchedNames: string[];
  ambiguousNames: string[];
  duplicateNameClassNames: string[];
  recognizedColumnsCount: number;
  warning?: string;
}> {
  const wb = await readWorkbookFromBytes(bytes);
  const sheet = wb.worksheets[0];
  if (!sheet) {
    return {
      matched: [],
      unmatchedNames: [],
      ambiguousNames: [],
      duplicateNameClassNames: [],
      recognizedColumnsCount: 0,
    };
  }
  const rawRows = worksheetToJsonRows(sheet, true);

  const validQuestionIds = new Set(questions.map((q) => q.id.toUpperCase()));
  const byNumber = new Map(questions.map((q) => [String(q.item_number), q.id]));

  const fileIdentities: Array<{ fullName: string; className: string }> = [];
  for (const row of rawRows) {
    const fn = pickCol(row, ['nama siswa', 'nama lengkap', 'nama']);
    const cl = pickCol(row, ['kelas', 'rombel']);
    if (fn && cl) fileIdentities.push({ fullName: fn, className: cl });
  }
  const duplicateNameClassNames = collectDuplicateNameClassLabels(fileIdentities);

  const recognizedCols = new Set<string>();
  const matched: ParsedAkpdImportRow[] = [];
  const unmatchedNames: string[] = [];
  const ambiguousNames: string[] = [];

  for (const row of rawRows) {
    const { nisn, nis } = extractNisnAndNis(row);
    const name = pickCol(row, ['nama siswa', 'nama lengkap', 'nama']);
    const className = pickCol(row, ['kelas', 'rombel']);

    if (!nisn && !nis && !name) continue;
    const resolution = resolveStudentMatch(
      { nisn, nis, fullName: name, className },
      students,
      { allowNameOnlyFallback: !className },
    );

    if (resolution.kind === 'ambiguous') {
      ambiguousNames.push(`${name || nisn || nis}${className ? ` (${className})` : ''}`);
      continue;
    }
    if (resolution.kind === 'unmatched') {
      unmatchedNames.push(`${name || nisn || nis}${className ? ` (${className})` : ''}`);
      continue;
    }
    const student = resolution.student;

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
    ambiguousNames,
    duplicateNameClassNames,
    recognizedColumnsCount: recognizedCols.size,
    warning,
  };
}

function formatSheetTextColumns(sheet: ExcelJS.Worksheet, colIndices: number[], totalRows: number) {
  for (const c of colIndices) {
    const col = sheet.getColumn(c + 1);
    col.numFmt = '@';
    for (let r = 1; r <= totalRows; r += 1) {
      const cell = sheet.getRow(r).getCell(c + 1);
      cell.numFmt = '@';
      cell.value = String(unwrapCellValue(cell.value) ?? '');
    }
  }
}

function getDcmDomainsForExcel(activeItems: CustomInstrumentItemRow[] = []): string[] {
  const seen = new Set<string>();
  const custom: string[] = [];
  for (const item of activeItems) {
    const label = (item.domain_label || item.domain_code || '').trim();
    if (label && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      custom.push(label);
    }
  }
  return custom.length > 0 ? custom : [...DCM_DEFAULT_DOMAINS];
}

export async function buildOtherAssessmentResultTemplateXlsxBytes(
  type: ByoiInstrumentType,
  students: Student[] = [],
  activeItems: CustomInstrumentItemRow[] = [],
): Promise<Uint8Array> {
  const dcmDomains = type === 'DCM' ? getDcmDomainsForExcel(activeItems) : [];
  const scoreHeaders =
    type === 'VAK'
      ? ['Visual', 'Auditori', 'Kinestetik']
      : type === 'RIASEC'
        ? ['R', 'I', 'A', 'S', 'E', 'C']
        : type === 'AUM_PTSDL'
          ? ['P', 'T', 'S', 'D', 'L']
          : dcmDomains;

  const headers = ['NISN', 'NIS', 'Nama Siswa', 'Kelas', 'Tanggal Asesmen', ...scoreHeaders];
  const sampleSt = students.find((s) => isStudentActive(s)) ?? students[0];
  const sampleNisn = sampleSt?.nisn || '0081234567';
  const sampleNis = sampleSt?.nis || '26001';
  const sampleName = sampleSt?.full_name || 'Aulia Rahma Putri';
  const sampleClass = sampleSt?.class_name || 'X-A';
  const sampleDate = new Date().toISOString().slice(0, 10);

  const sampleScores: Array<string | number> =
    type === 'VAK'
      ? [14, 9, 7]
      : type === 'RIASEC'
        ? [8, 12, 10, 14, 7, 5]
        : type === 'AUM_PTSDL'
          ? [75, 80, 70, 68, 82]
          : dcmDomains.map((_, idx) => (idx === 0 || idx === 6 ? 2 : 0));

  const wb = new ExcelJS.Workbook();
  const dataSheet = appendAoaSheet(
    wb,
    `Impor_Hasil_${type}`,
    [headers, [sampleNisn, sampleNis, sampleName, sampleClass, sampleDate, ...sampleScores]],
    headers.map((h, idx) => (idx <= 1 ? 16 : idx === 2 ? 26 : Math.max(14, Math.min(28, h.length + 4)))),
  );
  formatSheetTextColumns(dataSheet, [0, 1], 2);

  const guideRows = [
    ['Panduan Pengisian Impor Hasil Asesmen', `Instrumen: ${type}`],
    ['1. Identitas Siswa', 'Isi NISN (utama), NIS, atau Nama Siswa + Kelas. Kolom NISN & NIS berformat teks agar angka 0 di awal tidak hilang.'],
    ['2. Tanggal Asesmen', 'Gunakan format YYYY-MM-DD (misal 2026-11-28) atau DD/MM/YYYY. Jika dikosongkan, sistem memakai tanggal hari ini.'],
    [
      '3. Format Utama (Rekap Skor Bidang)',
      type === 'VAK'
        ? 'Isi angka skor masing-masing pada kolom Visual, Auditori, dan Kinestetik.'
        : type === 'RIASEC'
          ? 'Isi skor untuk ke-6 bidang minat R, I, A, S, E, dan C.'
          : type === 'AUM_PTSDL'
            ? 'Isi skor atau persentase (0–100) untuk 5 bidang: P, T, S, D, dan L.'
            : 'Isi jumlah masalah per bidang DCM sesuai nama kolom (isi 0 bila tidak ada masalah di bidang tersebut).',
    ],
    [
      '4. Format Alternatif (Jawaban per Nomor Butir)',
      type === 'VAK'
        ? 'Anda juga boleh mengganti kolom skor menjadi kolom nomor soal (1, 2, 3, ...) berisi huruf A/B/C atau angka skor (dengan paket soal aktif).'
        : type === 'RIASEC'
          ? 'Anda juga boleh memakai kolom nomor soal (1, 2, 3, ...) berisi 1/0/Ya atau skala 1–5 sesuai kunci nomor paket aktif.'
          : type === 'DCM'
            ? 'Anda juga boleh memakai kolom nomor soal (1, 2, 3, ...) berisi 1/Ya/V bila bermasalah atau 0 bila tidak.'
            : 'Anda juga boleh memakai kolom nomor soal (1, 2, 3, ...) berisi J/K/S/U/SL atau angka 1–5 (arah skor +/- mengikuti paket aktif).',
    ],
    ['5. Catatan Impor Ulang', 'Unggahan impor hasil tidak memodifikasi Bank Soal maupun kunci jawaban sekolah.'],
  ];
  appendAoaSheet(wb, 'Petunjuk', guideRows, [36, 78]);

  return writeWorkbookBytes(wb);
}

export interface ParsedOtherAssessmentImportRow {
  studentId: number;
  studentName: string;
  className: string;
  takenAt: string;
  mode: 'rekap' | 'butir';
  resultSummary: string;
  detail: Record<string, unknown>;
}

export interface OtherAssessmentImportParseResult {
  matched: ParsedOtherAssessmentImportRow[];
  skippedReasons: string[];
  ambiguousCount: number;
  duplicateNameClassNames: string[];
  detectedFormat: 'rekap' | 'butir' | 'unknown';
}

function parseFlexibleScoreNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const text = String(raw ?? '').trim().replace(/%$/, '').replace(',', '.');
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
}

function stripLeadingDomainNumber(text: string): string {
  return text.replace(/^\d+\s*[.\-_)]*\s*/, '').trim();
}

function resolveScoreColumnDomain(
  type: ByoiInstrumentType,
  header: string,
  dcmDomains: string[],
): string | undefined {
  const norm = normHeader(header);
  if (!norm) return undefined;
  const identityTerms = [
    'nisn',
    'nis',
    'nipd',
    'nomor induk',
    'nama',
    'kelas',
    'rombel',
    'tanggal',
    'timestamp',
    'cap waktu',
    'catatan',
  ];
  if (identityTerms.some((t) => norm === t || norm.startsWith(`${t} `))) return undefined;

  if (type === 'VAK') {
    if (norm === 'v' || norm === 'visual' || norm === 'skor visual' || norm === 'visual v') return 'Visual';
    if (norm === 'a' || norm === 'auditori' || norm === 'auditory' || norm === 'skor auditori' || norm === 'auditori a') return 'Auditori';
    if (norm === 'k' || norm === 'kinestetik' || norm === 'kinesthetic' || norm === 'skor kinestetik' || norm === 'kinestetik k') return 'Kinestetik';
    return undefined;
  }

  if (type === 'RIASEC') {
    const map: Array<{ code: 'R' | 'I' | 'A' | 'S' | 'E' | 'C'; words: string[] }> = [
      { code: 'R', words: ['r', 'skor r', 'realistic', 'r realistic'] },
      { code: 'I', words: ['i', 'skor i', 'investigative', 'i investigative'] },
      { code: 'A', words: ['a', 'skor a', 'artistic', 'a artistic'] },
      { code: 'S', words: ['s', 'skor s', 'social', 's social'] },
      { code: 'E', words: ['e', 'skor e', 'enterprising', 'e enterprising'] },
      { code: 'C', words: ['c', 'skor c', 'conventional', 'c conventional'] },
    ];
    for (const entry of map) {
      if (entry.words.includes(norm) || norm.startsWith(`${entry.code.toLowerCase()} `)) {
        return entry.code;
      }
    }
    return undefined;
  }

  if (type === 'AUM_PTSDL') {
    const map: Array<{ code: 'P' | 'T' | 'S' | 'D' | 'L'; words: string[]; hint: string }> = [
      { code: 'P', words: ['p', 'skor p', 'persen p'], hint: 'prasyarat' },
      { code: 'T', words: ['t', 'skor t', 'persen t'], hint: 'keterampilan' },
      { code: 'S', words: ['s', 'skor s', 'persen s'], hint: 'sarana' },
      { code: 'D', words: ['d', 'skor d', 'persen d'], hint: 'diri pribadi' },
      { code: 'L', words: ['l', 'skor l', 'persen l'], hint: 'lingkungan' },
    ];
    for (const entry of map) {
      if (entry.words.includes(norm) || norm.includes(entry.hint) || norm.startsWith(`${entry.code.toLowerCase()} `)) {
        return entry.code;
      }
    }
    return undefined;
  }

  for (const dom of dcmDomains) {
    const domNorm = normHeader(dom);
    const domNoNum = normHeader(stripLeadingDomainNumber(dom));
    const headerNoNum = normHeader(stripLeadingDomainNumber(header));
    if (norm === domNorm || (domNoNum && headerNoNum === domNoNum) || (domNoNum && norm.includes(domNoNum))) {
      return dom;
    }
  }
  if (/^\d{1,2}[.\s_-]+\S/.test(header.trim())) {
    return header.trim();
  }
  return undefined;
}

function resolveByoiItemCol(
  colKey: string,
  itemsById: Map<string, CustomInstrumentItemRow>,
  itemsByNum: Map<number, CustomInstrumentItemRow>,
): { itemNumber: number; item?: CustomInstrumentItemRow } | undefined {
  const raw = colKey.trim();
  const byId = itemsById.get(raw.toUpperCase());
  if (byId) return { itemNumber: byId.item_number, item: byId };

  const match = raw.match(/^(?:#|Q(?=\d)|NO[._\s-]*|NOMOR[._\s-]*|BUTIR[._\s-]*|ITEM[._\s-]*)+(\d+)$/i) ??
    raw.match(/^(\d+)$/);
  if (!match) return undefined;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return { itemNumber: num, item: itemsByNum.get(num) };
}

export async function parseOtherAssessmentResultsSpreadsheet(
  bytes: Uint8Array,
  type: ByoiInstrumentType,
  students: Student[],
  activeItems: CustomInstrumentItemRow[] = [],
): Promise<OtherAssessmentImportParseResult> {
  let wb: ExcelJS.Workbook;
  try {
    wb = await readWorkbookFromBytes(bytes);
  } catch {
    return {
      matched: [],
      skippedReasons: ['Berkas Excel/CSV tidak dapat dibuka. Pastikan format berkas valid dan tidak rusak.'],
      ambiguousCount: 0,
      duplicateNameClassNames: [],
      detectedFormat: 'unknown',
    };
  }

  const dataSheet =
    wb.worksheets.find((ws) => !normHeader(ws.name).includes('petunjuk') && !normHeader(ws.name).includes('panduan')) ??
    wb.worksheets[0];
  if (!dataSheet) {
    return {
      matched: [],
      skippedReasons: ['Tidak ditemukan lembar kerja data pada berkas Excel tersebut.'],
      ambiguousCount: 0,
      duplicateNameClassNames: [],
      detectedFormat: 'unknown',
    };
  }

  const rawRows = worksheetToJsonRows(dataSheet);
  if (rawRows.length === 0) {
    return {
      matched: [],
      skippedReasons: ['Lembar data Excel masih kosong (belum ada baris hasil siswa).'],
      ambiguousCount: 0,
      duplicateNameClassNames: [],
      detectedFormat: 'unknown',
    };
  }

  const dcmDomains = getDcmDomainsForExcel(activeItems);
  const itemsById = new Map(activeItems.map((it) => [it.id.toUpperCase(), it]));
  const itemsByNum = new Map(activeItems.map((it) => [it.item_number, it]));

  const scoreCols = new Map<string, string>();
  const itemCols = new Map<string, { itemNumber: number; item?: CustomInstrumentItemRow }>();
  const headerKeys = new Set<string>();
  for (const row of rawRows) {
    for (const k of Object.keys(row)) headerKeys.add(k);
  }
  for (const k of headerKeys) {
    const sc = resolveScoreColumnDomain(type, k, dcmDomains);
    if (sc) {
      scoreCols.set(k, sc);
      continue;
    }
    const itCol = resolveByoiItemCol(k, itemsById, itemsByNum);
    if (itCol) itemCols.set(k, itCol);
  }

  const detectedFormat: 'rekap' | 'butir' | 'unknown' =
    itemCols.size >= 1 && scoreCols.size < 2
      ? 'butir'
      : scoreCols.size >= 2
        ? 'rekap'
        : itemCols.size >= 1
          ? 'butir'
          : 'unknown';

  if (detectedFormat === 'unknown') {
    return {
      matched: [],
      skippedReasons: [
        `Kolom skor bidang maupun kolom jawaban per nomor butir untuk ${type} tidak dikenali. Gunakan "Unduh Template Impor Hasil" agar struktur kolom sesuai.`,
      ],
      ambiguousCount: 0,
      duplicateNameClassNames: [],
      detectedFormat: 'unknown',
    };
  }

  const fileIdentities: Array<{ fullName: string; className: string }> = [];
  for (const row of rawRows) {
    const fn = pickCol(row, ['nama siswa', 'nama lengkap', 'nama']);
    const cl = pickCol(row, ['kelas', 'rombel']);
    if (fn && cl) fileIdentities.push({ fullName: fn, className: cl });
  }
  const duplicateNameClassNames = collectDuplicateNameClassLabels(fileIdentities);

  // Untuk AUM PTSDL per butir: deteksi apakah skala numerik memakai 1–5 (ubah ke J/K/S/U/SL -> 0–4) atau 0–4.
  let aumUsesOneToFive = true;
  if (type === 'AUM_PTSDL' && detectedFormat === 'butir') {
    let sawZero = false;
    let sawFive = false;
    for (const row of rawRows) {
      for (const colKey of itemCols.keys()) {
        const num = parseFlexibleScoreNumber(row[colKey]);
        if (num === 0) sawZero = true;
        if (num === 5) sawFive = true;
      }
    }
    if (sawZero && !sawFive) aumUsesOneToFive = false;
  }

  const matched: ParsedOtherAssessmentImportRow[] = [];
  const skippedReasons: string[] = [];
  let ambiguousCount = 0;

  rawRows.forEach((row, idx) => {
    const excelRowNum = idx + 2;
    const { nisn, nis } = extractNisnAndNis(row);
    const name = pickCol(row, ['nama siswa', 'nama lengkap siswa', 'nama lengkap', 'nama']);
    const className = pickCol(row, ['kelas', 'rombel']);
    const allBlank = Object.values(row).every((v) => String(v ?? '').trim() === '');
    if (allBlank) return;

    if (!nisn && !nis && !name) {
      skippedReasons.push(`Baris ${excelRowNum}: tidak memiliki NISN, NIS, maupun Nama Siswa.`);
      return;
    }

    const resolution = resolveStudentMatch(
      { nisn, nis, fullName: name, className },
      students,
      { allowNameOnlyFallback: !className },
    );

    const rowLabel = `${name || nisn || nis}${className ? ` (${className})` : ''}`;
    if (resolution.kind === 'ambiguous') {
      ambiguousCount += 1;
      skippedReasons.push(
        `Baris ${excelRowNum} (${rowLabel}): nama dan kelas sama dengan lebih dari satu siswa tanpa NISN/NIS yang membedakan.`,
      );
      return;
    }
    if (resolution.kind === 'unmatched') {
      skippedReasons.push(
        `Baris ${excelRowNum} (${rowLabel}): tidak ditemukan pada Data Siswa.`,
      );
      return;
    }

    const student = resolution.student;
    const dateRaw = pickColRaw(row, [
      'tanggal asesmen',
      'tanggal',
      'waktu',
      'timestamp',
      'date',
    ]);
    const parsedDate = formatInboxTimestamp(dateRaw);
    const takenAt = parsedDate || new Date().toISOString().slice(0, 10);

    if (detectedFormat === 'rekap') {
      const scores: Record<string, number> = {};
      let validCount = 0;
      let hasInvalidToken = false;
      for (const [colKey, domainKey] of scoreCols.entries()) {
        const rawCell = String(row[colKey] ?? '').trim();
        if (!rawCell) continue;
        const val = parseFlexibleScoreNumber(row[colKey]);
        if (val === null || val < 0) {
          hasInvalidToken = true;
          continue;
        }
        scores[domainKey] = val;
        validCount += 1;
      }
      if (validCount === 0) {
        skippedReasons.push(
          `Baris ${excelRowNum} (${student.full_name}): ${
            hasInvalidToken ? 'nilai skor tidak berupa angka valid.' : 'seluruh kolom skor bidang kosong.'
          }`,
        );
        return;
      }

      const recap = buildManualRecapDetail(type, scores);
      matched.push({
        studentId: student.id,
        studentName: student.full_name,
        className: student.class_name,
        takenAt,
        mode: 'rekap',
        resultSummary: recap.summary,
        detail: { ...recap.detail, importedFromExcel: true, importMode: 'rekap' },
      });
      return;
    }

    // Mode jawaban per nomor butir
    const sortedItemEntries = Array.from(itemCols.entries()).sort(
      (a, b) => a[1].itemNumber - b[1].itemNumber,
    );
    const nonEmptyEntries = sortedItemEntries.filter(
      ([colKey]) => String(row[colKey] ?? '').trim() !== '',
    );
    if (nonEmptyEntries.length === 0) {
      skippedReasons.push(
        `Baris ${excelRowNum} (${student.full_name}): tidak ada jawaban nomor butir yang terisi.`,
      );
      return;
    }

    if (type === 'VAK') {
      const hasAbcLetters = nonEmptyEntries.some(([colKey]) => {
        const up = String(row[colKey] ?? '').trim().toUpperCase();
        return up === 'A' || up === 'B' || up === 'C' || up === 'V' || up === 'K';
      });
      const canUseBank = activeItems.length > 0 && nonEmptyEntries.some(([k]) => itemCols.get(k)?.item);
      if (!hasAbcLetters && !canUseBank) {
        skippedReasons.push(
          `Baris ${excelRowNum} (${student.full_name}): jawaban angka VAK memerlukan paket soal/lembar jawab VAK yang aktif, atau isi huruf A/B/C.`,
        );
        return;
      }

      const syntheticItems: CustomInstrumentItemRow[] = [];
      const answers: Record<string, string | number> = {};
      for (const [colKey, info] of sortedItemEntries) {
        const valStr = String(row[colKey] ?? '').trim();
        if (!valStr) continue;
        const item =
          info.item ??
          ({
            id: `IMP-VAK-${info.itemNumber}`,
            instrument_id: 'IMP-VAK',
            item_number: info.itemNumber,
            domain_code: 'ABC',
            domain_label: 'Pilihan A/B/C',
            statement: '',
            scoring_direction: 'positif',
            option_a_label: 'Visual',
            option_b_label: 'Auditori',
            option_c_label: 'Kinestetik',
          } satisfies CustomInstrumentItemRow);
        syntheticItems.push(item);
        const upper = valStr.toUpperCase();
        if (item.domain_code === 'ABC' || ['A', 'B', 'C', 'V', 'K'].includes(upper)) {
          answers[item.id] = upper;
        } else {
          const num = parseFlexibleScoreNumber(valStr);
          if (num !== null) answers[item.id] = num;
        }
      }
      const scored = scoreVakAssessment(syntheticItems, answers);
      matched.push({
        studentId: student.id,
        studentName: student.full_name,
        className: student.class_name,
        takenAt,
        mode: 'butir',
        resultSummary: scored.summary,
        detail: { ...scored, importedFromExcel: true, importMode: 'butir' },
      });
      return;
    }

    if (type === 'RIASEC') {
      const mappedItems = sortedItemEntries
        .map(([, info]) => info.item)
        .filter((it): it is CustomInstrumentItemRow => Boolean(it));
      if (mappedItems.length === 0) {
        skippedReasons.push(
          `Baris ${excelRowNum} (${student.full_name}): impor jawaban per butir RIASEC membutuhkan kunci bidang/lembar jawab aktif (atau gunakan kolom rekap R, I, A, S, E, C).`,
        );
        return;
      }
      const answers: Record<string, number | string> = {};
      for (const [colKey, info] of sortedItemEntries) {
        if (!info.item) continue;
        const rawStr = String(row[colKey] ?? '').trim();
        if (!rawStr) continue;
        const up = rawStr.toUpperCase();
        if (['YA', 'Y', 'V', 'X', 'TRUE', 'IYA'].includes(up)) {
          answers[info.item.id] = 1;
        } else if (['TIDAK', 'TDK', 'T', 'N', 'FALSE', 'NO'].includes(up)) {
          answers[info.item.id] = 0;
        } else {
          const num = parseFlexibleScoreNumber(rawStr);
          if (num !== null) answers[info.item.id] = num;
        }
      }
      const scored = scoreRiasecAssessment(mappedItems, answers);
      matched.push({
        studentId: student.id,
        studentName: student.full_name,
        className: student.class_name,
        takenAt,
        mode: 'butir',
        resultSummary: scored.summary,
        detail: { ...scored, importedFromExcel: true, importMode: 'butir' },
      });
      return;
    }

    if (type === 'DCM') {
      const YES_TOKENS = new Set(['1', 'ya', 'y', 'v', 'x', 'true', 'iya', '✓', '✔']);
      if (activeItems.length > 0 && nonEmptyEntries.some(([k]) => itemCols.get(k)?.item)) {
        const usedItems: CustomInstrumentItemRow[] = [];
        const checkedIds: string[] = [];
        for (const [colKey, info] of sortedItemEntries) {
          if (!info.item) continue;
          usedItems.push(info.item);
          const v = String(row[colKey] ?? '').trim().toLowerCase();
          if (YES_TOKENS.has(v)) checkedIds.push(info.item.id);
        }
        const scored = scoreDcmAssessment(usedItems, checkedIds);
        matched.push({
          studentId: student.id,
          studentName: student.full_name,
          className: student.class_name,
          takenAt,
          mode: 'butir',
          resultSummary: scored.summary,
          detail: { ...scored, importedFromExcel: true, importMode: 'butir' },
        });
      } else {
        const checkedNums: number[] = [];
        for (const [colKey, info] of sortedItemEntries) {
          const v = String(row[colKey] ?? '').trim().toLowerCase();
          if (YES_TOKENS.has(v)) checkedNums.push(info.itemNumber);
        }
        const totalItems = sortedItemEntries.length;
        matched.push({
          studentId: student.id,
          studentName: student.full_name,
          className: student.class_name,
          takenAt,
          mode: 'butir',
          resultSummary: `${checkedNums.length}/${totalItems} butir masalah ditandai (aktifkan paket DCM untuk rincian per bidang)`,
          detail: {
            totalChecked: checkedNums.length,
            totalItems,
            checkedItemNumbers: checkedNums,
            importedFromExcel: true,
            importMode: 'butir',
          },
        });
      }
      return;
    }

    // AUM_PTSDL jawaban per nomor butir
    const mappedAumItems = sortedItemEntries
      .map(([, info]) => info.item)
      .filter((it): it is CustomInstrumentItemRow => Boolean(it));
    if (mappedAumItems.length === 0) {
      skippedReasons.push(
        `Baris ${excelRowNum} (${student.full_name}): impor jawaban per butir AUM PTSDL membutuhkan paket kunci bidang & arah skor (+/-) aktif (atau gunakan kolom rekap P, T, S, D, L).`,
      );
      return;
    }

    const answers: Record<string, AumScaleCode | number> = {};
    let answeredCount = 0;
    for (const [colKey, info] of sortedItemEntries) {
      if (!info.item) continue;
      const rawStr = String(row[colKey] ?? '').trim();
      if (!rawStr) continue;
      const up = rawStr.toUpperCase();
      if (up === 'J' || up === 'K' || up === 'S' || up === 'U' || up === 'SL') {
        answers[info.item.id] = up;
        answeredCount += 1;
      } else {
        const num = parseFlexibleScoreNumber(rawStr);
        if (num !== null) {
          const mappedRaw = aumUsesOneToFive
            ? Math.max(0, Math.min(4, Math.round(num) - 1))
            : Math.max(0, Math.min(4, Math.round(num)));
          answers[info.item.id] = mappedRaw;
          answeredCount += 1;
        }
      }
    }

    if (answeredCount === 0) {
      skippedReasons.push(
        `Baris ${excelRowNum} (${student.full_name}): jawaban AUM PTSDL tidak valid (gunakan J/K/S/U/SL atau angka 1–5).`,
      );
      return;
    }

    const scored = scoreAumPtsdlAssessment(mappedAumItems, answers, []);
    matched.push({
      studentId: student.id,
      studentName: student.full_name,
      className: student.class_name,
      takenAt,
      mode: 'butir',
      resultSummary: scored.summary,
      detail: { ...scored, importedFromExcel: true, importMode: 'butir' },
    });
  });

  return {
    matched,
    skippedReasons,
    ambiguousCount,
    duplicateNameClassNames,
    detectedFormat,
  };
}

export async function buildCustomInstrumentTemplateXlsxBytes(
  type: ByoiInstrumentType,
): Promise<Uint8Array> {
  const headers = [
    'Nomor',
    'Bidang / Kode',
    'Label Bidang',
    'Pernyataan Soal (Kosongkan bila hanya nomor soal)',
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

  const wb = new ExcelJS.Workbook();
  appendAoaSheet(wb, `Bank_${type}`, [headers, ...sampleRows], [10, 22, 26, 44, 22, 22, 22, 22]);
  return writeWorkbookBytes(wb);
}

export async function parseCustomInstrumentSpreadsheet(
  bytes: Uint8Array,
  type: ByoiInstrumentType,
  instrumentId: string,
): Promise<Omit<CustomInstrumentItemRow, 'instrument_id'>[]> {
  const wb = await readWorkbookFromBytes(bytes);
  const sheet = wb.worksheets[0];
  if (!sheet) return [];
  const rawRows = worksheetToJsonRows(sheet, true);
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
  nis: string;
  student_name: string;
  class_name: string;
  category: string;
  message: string;
  urgency: InboxUrgency;
  contact: string;
  preferred_time: string;
  matched_student_id: number | null;
  is_ambiguous?: boolean;
}

export interface InboxSpreadsheetParseResult {
  rows: InboxImportRow[];
  skippedEmpty: number;
  unmatchedCount: number;
  unmatchedSamples: string[];
  ambiguousCount: number;
  ambiguousSamples: string[];
  duplicateNameClassNames: string[];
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

export async function buildInboxTemplateXlsxBytes(): Promise<Uint8Array> {
  const headers = [
    'Tanggal / Timestamp',
    'NISN',
    'NIS',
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
    '26001',
    'Aulia Rahma Putri',
    'X-A',
    'Masalah Belajar',
    'Sulit berkonsentrasi saat belajar di rumah menjelang ujian semester.',
    'Tinggi',
    '081234567890',
    'Jam Istirahat',
  ];

  const wb = new ExcelJS.Workbook();
  appendAoaSheet(
    wb,
    'Templat_Kotak_Masalah',
    [headers, sample],
    headers.map((h) => Math.max(18, h.length + 4)),
  );
  appendAoaSheet(
    wb,
    'Panduan_Google_Form',
    [
      ['Panduan Impor Kotak Masalah (Google Form -> Excel/CSV)'],
      ['1. Unduh hasil respons Google Form dalam format .xlsx atau .csv dari Google Sheets / Responses.'],
      ['2. Nama kolom seperti Timestamp, NISN, NIS, Nama Siswa, Kelas, Kategori/Topik, Deskripsi/Cerita Masalah, Tingkat Urgensi, dan Kontak otomatis dicocokkan.'],
      ['3. Prioritas pencocokan identitas: NISN -> NIS -> Nama + Kelas. Jika ada nama kembar di kelas tanpa NISN/NIS, baris tetap disimpan dan ditandai peringatan verifikasi.'],
      ['4. Pengimporan ulang file yang sama otomatis melewatkan entri duplikat.'],
    ],
    [96],
  );
  return writeWorkbookBytes(wb);
}

export async function parseInboxSpreadsheet(
  bytes: Uint8Array,
  students: Student[],
): Promise<InboxSpreadsheetParseResult> {
  const wb = await readWorkbookFromBytes(bytes);
  const sheet = wb.worksheets[0];
  if (!sheet) {
    return {
      rows: [],
      skippedEmpty: 0,
      unmatchedCount: 0,
      unmatchedSamples: [],
      ambiguousCount: 0,
      ambiguousSamples: [],
      duplicateNameClassNames: [],
    };
  }
  const rawRows = worksheetToJsonRows(sheet, true);

  const fileIdentities: Array<{ fullName: string; className: string }> = [];
  for (const row of rawRows) {
    const fn = pickCol(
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
    const cl = pickCol(row, ['kelas saat ini', 'kelas', 'rombel', 'class']);
    if (fn && cl) fileIdentities.push({ fullName: fn, className: cl });
  }
  const duplicateNameClassNames = collectDuplicateNameClassLabels(fileIdentities);

  const parsed: InboxImportRow[] = [];
  let skippedEmpty = 0;
  let unmatchedCount = 0;
  let ambiguousCount = 0;
  const unmatchedSamples: string[] = [];
  const ambiguousSamples: string[] = [];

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

    const { nisn, nis } = extractNisnAndNis(row);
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

    const resolution = resolveStudentMatch(
      { nisn, nis, fullName: rawName, className },
      students,
      { allowNameOnlyFallback: !className },
    );
    const matched = resolution.kind === 'matched' ? resolution.student : undefined;

    const finalName = matched?.full_name || rawName || 'Anonim';
    const finalClass = matched?.class_name || className || 'Belum Terdata';
    const finalNisn = matched?.nisn || nisn;
    const finalNis = matched?.nis ?? nis;

    if (resolution.kind === 'ambiguous') {
      ambiguousCount += 1;
      if (ambiguousSamples.length < 10) {
        ambiguousSamples.push(`${finalName} (${finalClass})`);
      }
    } else if (resolution.kind === 'unmatched') {
      unmatchedCount += 1;
      if (unmatchedSamples.length < 10) {
        unmatchedSamples.push(`${finalName} (${finalClass})`);
      }
    }

    parsed.push({
      reported_at: reportedAt,
      nisn: finalNisn,
      nis: finalNis,
      student_name: finalName,
      class_name: finalClass,
      category,
      message: rawMsg,
      urgency: normalizeInboxUrgency(urgencyRaw),
      contact,
      preferred_time: preferredTime,
      matched_student_id: matched?.id ?? null,
      is_ambiguous: resolution.kind === 'ambiguous',
    });
  }

  return {
    rows: parsed,
    skippedEmpty,
    unmatchedCount,
    unmatchedSamples,
    ambiguousCount,
    ambiguousSamples,
    duplicateNameClassNames,
  };
}
