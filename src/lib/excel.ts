import * as XLSX from 'xlsx';
import type { ByoiInstrumentType } from '../data/bkInstruments';
import type { AkpdQuestionRow, CustomInstrumentItemRow, Student } from '../types/models';

export type StudentImportRow = Omit<Student, 'id' | 'created_at'>;

function normHeader(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickCol(row: Record<string, unknown>, aliases: string[]): string {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    for (const [k, v] of entries) {
      if (normHeader(k) === alias || normHeader(k).includes(alias)) {
        const text = String(v ?? '').trim();
        if (text) return text;
      }
    }
  }
  return '';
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
    'Sleman, 14 Mei 2010',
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
    const ttlDirect = pickCol(row, ['tempat tanggal lahir', 'ttl']);
    const birthPlace = pickCol(row, ['tempat lahir']);
    const birthDate = pickCol(row, ['tanggal lahir']);
    const ttl = ttlDirect || [birthPlace, birthDate].filter(Boolean).join(', ');
    const address = pickCol(row, ['alamat']);
    const parentName = pickCol(row, ['nama orang tua wali', 'nama ortu', 'nama wali', 'nama ayah', 'nama ibu']);
    const parentPhone = pickCol(row, ['no whatsapp ortu', 'whatsapp ortu', 'no hp ortu', 'hp ortu', 'no hp', 'telepon']);
    const familyCond = pickCol(row, ['kondisi keluarga', 'keterangan keluarga']);
    const kipRaw = pickCol(row, ['status kip', 'penerima kip', 'kip']);

    parsed.push({
      nisn,
      full_name: fullName,
      gender: parseGender(genderRaw),
      class_name: className,
      grade_level: inferGradeLevel(className, gradeRaw),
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
  sheet['!cols'] = headers.map((h) => ({ wch: h.startsWith('AKPD-') ? 11 : 18 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Impor_AKPD');

  const legendRows = [
    ['Kode Butir', 'Paket', 'Nomor', 'Bidang', 'Jenjang', 'Pernyataan', 'Keterangan Pengisian'],
    ...questions.map((q) => [
      q.id,
      q.package_key || `${q.level}-${q.grade_level}`,
      q.item_number,
      q.domain,
      q.level,
      q.statement,
      'Isi 1 atau Ya pada sheet Impor_AKPD jika siswa memilih butir ini (boleh pakai kode butir atau nomor 1-50)',
    ]),
  ];
  const legendSheet = XLSX.utils.aoa_to_sheet(legendRows);
  XLSX.utils.book_append_sheet(wb, legendSheet, 'Daftar_Kode_Soal');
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
): { matched: ParsedAkpdImportRow[]; unmatchedNames: string[] } {
  const wb = XLSX.read(bytes, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return { matched: [], unmatchedNames: [] };
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });

  const byNisn = new Map(students.filter((s) => s.nisn.trim()).map((s) => [s.nisn.trim(), s]));
  const byNameClass = new Map(
    students.map((s) => [`${s.full_name.trim().toLowerCase()}|${s.class_name.trim().toLowerCase()}`, s]),
  );
  const byNameOnly = new Map(students.map((s) => [s.full_name.trim().toLowerCase(), s]));
  const validQuestionIds = new Set(questions.map((q) => q.id));
  const byNumber = new Map(questions.map((q) => [String(q.item_number), q.id]));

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
      const upperKey = colKey.trim().toUpperCase();
      const strVal = String(val ?? '').trim();
      const targetId = validQuestionIds.has(upperKey)
        ? upperKey
        : byNumber.get(colKey.trim().replace(/^no\.?\s*/i, ''));
      if (targetId && ['1', 'ya', 'y', 'v', 'x', 'true', 'iya', 'pilih'].includes(strVal.toLowerCase())) {
        chosen.add(targetId);
      }
      if (normHeader(colKey).includes('item terpilih') || normHeader(colKey).includes('butir masalah')) {
        for (const token of strVal.split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean)) {
          if (validQuestionIds.has(token.toUpperCase())) chosen.add(token.toUpperCase());
          else if (byNumber.has(token)) chosen.add(byNumber.get(token)!);
        }
      }
    }

    matched.push({
      studentId: student.id,
      studentName: student.full_name,
      answerIds: Array.from(chosen),
    });
  }

  return { matched, unmatchedNames };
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
