import { invoke, isTauri } from '@tauri-apps/api/core';

export interface SqlExecutor {
  execute(query: string, bindValues?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }>;
  select<T>(query: string, bindValues?: unknown[]): Promise<T>;
}

export interface DbStatus {
  initialized: boolean;
  encrypted: boolean;
  unlocked: boolean;
  isDemoMode?: boolean;
  needsMigration: boolean;
  hasLegacyPin: boolean;
  schoolName: string;
  dbDir: string;
  appVersion?: string;
  schemaVersion?: number;
}

const STORAGE_KEY = 'sigurubk_browser_db_v1';
const DEMO_STORAGE_KEY = 'sigurubk_demo_sandbox_v1';
let browserDemoActive = false;

const ALL_TABLES = [
  'school_settings',
  'students',
  'akpd_questions',
  'akpd_responses',
  'sociometry_sessions',
  'sociometry_choices',
  'other_assessments',
  'custom_instruments',
  'custom_instrument_items',
  'rpl_documents',
  'bk_journals',
  'bk_evaluations',
  'counseling_records',
  'student_inbox',
  'behavior_logs',
  'home_visits',
  'guest_book',
  'generated_letters',
  'bk_case_documents',
  'calendar_events',
  'calendar_integrations',
  'bk_counselors',
  'bk_class_assignments',
  'alumni_tracer',
  'spj_documents',
  'student_promotion_batches',
  'student_promotion_snapshots',
] as const;

type RowRecord = Record<string, unknown>;
interface BrowserStoreState {
  seq: Record<string, number>;
  tables: Record<string, RowRecord[]>;
}

let dbPromise: Promise<SqlExecutor> | null = null;

export function isTauriRuntime(): boolean {
  return (
    isTauri() ||
    (typeof window !== 'undefined' &&
      Boolean((window as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__?.invoke))
  );
}

function nowSqlite(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function extractBalancedParens(input: string, openIdx: number): { inner: string; endIdx: number } {
  let depth = 0;
  let inQuote = false;
  for (let i = openIdx; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      inQuote = !inQuote;
      continue;
    }
    if (!inQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          return { inner: input.slice(openIdx + 1, i), endIdx: i };
        }
      }
    }
  }
  throw new Error('Kueri SQL memiliki tanda kurung yang tidak seimbang.');
}

function splitTopLevelCsv(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuote = false;
  let depth = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      inQuote = !inQuote;
      current += ch;
      continue;
    }
    if (!inQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function resolveExpr(expr: string, bindValues: unknown[]): unknown {
  const trimmed = expr.trim();
  if (/^\$\d+$/.test(trimmed)) {
    return bindValues[Number(trimmed.slice(1)) - 1];
  }
  if (/^datetime\('now'\)$/i.test(trimmed)) {
    return nowSqlite();
  }
  if (/^null$/i.test(trimmed)) return null;
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed;
}

function matchesWhere(row: RowRecord, whereClause: string | undefined, bindValues: unknown[]): boolean {
  if (!whereClause) return true;
  const w = whereClause.trim();

  if (/^id\s*=\s*1$/i.test(w)) return Number(row.id) === 1;

  const lowerAndMatch = w.match(
    /^lower\((\w+)\)\s*=\s*lower\((\$\d+)\)\s+AND\s+lower\((\w+)\)\s*=\s*lower\((\$\d+)\)$/i,
  );
  if (lowerAndMatch) {
    const [, c1, p1, c2, p2] = lowerAndMatch;
    const v1 = String(resolveExpr(p1, bindValues) ?? '').toLowerCase();
    const v2 = String(resolveExpr(p2, bindValues) ?? '').toLowerCase();
    return String(row[c1] ?? '').toLowerCase() === v1 && String(row[c2] ?? '').toLowerCase() === v2;
  }

  const orEqMatch = w.match(/^(\w+)\s*=\s*'([^']*)'\s+OR\s+(\w+)\s*=\s*(\$\d+)$/i);
  if (orEqMatch) {
    const [, c1, lit1, c2, p2] = orEqMatch;
    const v2 = resolveExpr(p2, bindValues);
    return row[c1] === lit1 || row[c2] === v2;
  }

  const andEqMatch = w.match(/^(\w+)\s*=\s*(\$\d+|'[^']*'|\d+)\s+AND\s+(\w+)\s*=\s*(\$\d+|'[^']*'|\d+)$/i);
  if (andEqMatch) {
    const [, c1, rhs1, c2, rhs2] = andEqMatch;
    return row[c1] === resolveExpr(rhs1, bindValues) && row[c2] === resolveExpr(rhs2, bindValues);
  }

  const simpleEq = w.match(/^(\w+)\s*=\s*(\$\d+|'[^']*'|\d+)$/i);
  if (simpleEq) {
    const [, col, rhs] = simpleEq;
    return row[col] === resolveExpr(rhs, bindValues);
  }

  return true;
}

function applyRowDefaults(table: string, row: RowRecord): RowRecord {
  const ts = nowSqlite();
  if (table === 'school_settings') {
    return {
      department_name: '',
      school_name: 'SMA Negeri 1 Nusantara',
      npsn: '',
      education_level: 'SMA',
      address: '',
      phone_email: '',
      logo_base64: '',
      institution_header_line1: '',
      institution_header_line2: '',
      school_phone: '',
      school_email: '',
      school_website: '',
      logo_left_data_url: '',
      logo_right_data_url: '',
      principal_name: '',
      principal_nip: '',
      coordinator_name: '',
      counselor_name: '',
      counselor_nip: '',
      counselors_json: '[]',
      pin_hash: '',
      auto_lock_minutes: 5,
      letter_counter: 0,
      confirm_student_delete: 1,
      hide_sidebar_donation: 0,
      active_academic_year: '2025/2026',
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'students') {
    return {
      nis: '',
      cohort_year: '',
      birth_place: '',
      birth_date: '',
      father_or_guardian_name: '',
      mother_name: '',
      father_or_guardian_wa: '',
      mother_wa: '',
      parent_status: '',
      living_with: '',
      status: 'active',
      graduation_year: null,
      intervention_status: 'none',
      intervention_updated_at: '',
      synced_at: '',
      created_at: ts,
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'akpd_responses') return { submitted_at: ts, package_key: '', synced_at: '', ...row };
  if (table === 'akpd_questions') return { package_key: '', grade_level: '', ...row };
  if (table === 'sociometry_sessions') {
    return {
      title: '',
      criterion: '',
      session_date: ts.slice(0, 10),
      counselor_id: null,
      created_at: ts,
      weighting_mode: 'equal',
      negative_enabled: 0,
      negative_criteria: '',
      max_negative: 1,
      synced_at: '',
      ...row,
    };
  }
  if (table === 'sociometry_choices') {
    return {
      choice_rank: 1,
      choice_type: 'positive',
      ...row,
    };
  }
  if (table === 'rpl_documents') {
    return {
      komponen_pop: 'Layanan Dasar',
      status: 'draft',
      tanggal_rencana: null,
      waktu_mulai: null,
      waktu_selesai: null,
      tanggal_realisasi: null,
      catatan_evaluasi: null,
      google_event_id: null,
      last_synced_at: null,
      satuan_pendidikan: '',
      kelas_semester: '',
      jenis_layanan: 'Bimbingan Klasikal',
      alokasi_waktu: '2 JP x @ 45 Menit',
      tanggal_pelaksanaan: '',
      status_pelaksanaan: 'Rencana',
      identifikasi_layanan: '',
      dimensi_profil_lulusan: '[]',
      capaian_layanan: '',
      tujuan_umum: '',
      tujuan_khusus: '',
      praktik_pedagogis: '',
      mitra_layanan: '',
      lingkungan_ruang_fisik: '',
      lingkungan_ruang_virtual: '',
      lingkungan_budaya_belajar: '',
      pemanfaatan_digital: '',
      kegiatan_awal: '',
      inti_memahami: '',
      inti_mengaplikasi: '',
      inti_merefleksi: '',
      kegiatan_penutup: '',
      asesmen_proses: '',
      asesmen_hasil: '',
      catatan_tindak_lanjut: '',
      counselor_id: null,
      created_at: ts,
      ...row,
    };
  }
  if (table === 'bk_journals') {
    return {
      waktu_jp: '',
      bidang_layanan: 'Pribadi',
      komponen_layanan: 'Layanan Dasar',
      sasaran: '',
      jumlah_peserta: 0,
      jumlah_laki: 0,
      jumlah_perempuan: 0,
      uraian_kegiatan: '',
      hasil_tindak_lanjut: '',
      source_type: 'manual',
      source_id: null,
      counselor_id: null,
      created_at: ts,
      ...row,
    };
  }
  if (table === 'bk_evaluations') {
    return {
      rpl_id: null,
      judul_program: '',
      periode: '',
      tanggal_evaluasi: '',
      bidang_layanan: 'Pribadi',
      komponen_layanan: 'Layanan Dasar',
      sasaran: '',
      proses_sintaks_json: '{}',
      proses_kesesuaian_waktu: 3,
      proses_kesesuaian_media: 3,
      proses_antusiasme_siswa: 3,
      proses_persentase: 0,
      proses_catatan: '',
      hasil_understanding_pct: 0,
      hasil_comfortable_pct: 0,
      hasil_action_pct: 0,
      hasil_ketuntasan_pct: 0,
      hasil_kategori: 'Cukup',
      hasil_catatan: '',
      analisis_hasil: '',
      rekomendasi_tindak_lanjut: '',
      created_at: ts,
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'bk_case_documents') {
    return {
      student_id: null,
      event_date: '',
      event_time: '',
      location: '',
      payload_json: '{}',
      summary: '',
      counselor_id: null,
      created_at: ts,
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'bk_counselors') {
    return {
      nip: '',
      role: 'guru_bk',
      phone: '',
      is_active: 1,
      created_at: ts,
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'bk_class_assignments') {
    return {
      created_at: ts,
      ...row,
    };
  }
  if (table === 'alumni_tracer') {
    return {
      status: 'belum_terdata',
      institution_name: '',
      major_or_role: '',
      city: '',
      relevance: 'sesuai',
      notes: '',
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'spj_documents') {
    return {
      doc_number: '',
      treasurer_name: '',
      treasurer_nip: '',
      principal_name: '',
      principal_nip: '',
      vendor_name: '',
      notes: '',
      created_at: ts,
      ...row,
    };
  }
  if (table === 'calendar_events') {
    return {
      description: '',
      category: 'umum',
      source_table: 'calendar_events',
      source_id: null,
      end_at: '',
      all_day: 0,
      location: '',
      status: 'terjadwal',
      google_event_id: null,
      external_uid: '',
      sync_status: 'local_only',
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'calendar_integrations') {
    return {
      id: 1,
      mode: 'none',
      credential_source: 'env',
      credential_url: '',
      credential_json: '',
      client_id: '',
      client_secret: '',
      calendar_id: 'primary',
      ical_url: '',
      oauth_tokens_enc: '',
      account_email: '',
      connected: 0,
      auto_sync_enabled: 0,
      last_sync_at: '',
      last_sync_error: '',
      updated_at: ts,
      ...row,
    };
  }
  if (table === 'student_inbox') {
    return {
      nisn: '',
      nis: '',
      urgency: 'Sedang',
      contact: '',
      reported_at: ts,
      synced_at: '',
      created_at: ts,
      ...row,
    };
  }
  if (table === 'custom_instruments') return { updated_at: ts, open_questions_json: '[]', ...row };
  if (table === 'other_assessments') return { taken_at: ts, synced_at: '', ...row };
  if (
    table === 'counseling_records' ||
    table === 'behavior_logs' ||
    table === 'home_visits' ||
    table === 'guest_book' ||
    table === 'generated_letters'
  ) {
    return {
      ...(table === 'counseling_records' ? { counselor_id: null } : {}),
      synced_at: '',
      ...row,
    };
  }
  return row;
}

function parseInsertStatement(q: string) {
  const headMatch = q.match(/^INSERT\s+(?:(OR\s+IGNORE)\s+)?INTO\s+(\w+)\s*\(/i);
  if (!headMatch) return null;

  const orIgnore = Boolean(headMatch[1]);
  const table = headMatch[2];
  const colsParen = extractBalancedParens(q, headMatch[0].length - 1);
  const afterCols = q.slice(colsParen.endIdx + 1);
  const valsKwMatch = afterCols.match(/^\s*VALUES\s*\(/i);
  if (!valsKwMatch) return null;

  const valsOpenIdx = colsParen.endIdx + 1 + valsKwMatch[0].length - 1;
  const valsParen = extractBalancedParens(q, valsOpenIdx);
  const valTuples: string[][] = [splitTopLevelCsv(valsParen.inner)];
  let cursor = valsParen.endIdx + 1;
  while (cursor < q.length) {
    const rest = q.slice(cursor);
    const commaMatch = rest.match(/^\s*,\s*\(/);
    if (!commaMatch) break;
    const nextOpenIdx = cursor + commaMatch[0].length - 1;
    const nextParen = extractBalancedParens(q, nextOpenIdx);
    valTuples.push(splitTopLevelCsv(nextParen.inner));
    cursor = nextParen.endIdx + 1;
  }
  const tail = q.slice(cursor).trim();

  let conflictColsRaw: string | undefined;
  let doUpdateRaw: string | undefined;
  if (tail) {
    const conflictMatch = tail.match(/^ON\s+CONFLICT\s*\(([^)]+)\)\s+DO\s+UPDATE\s+SET\s+([\s\S]+)$/i);
    if (!conflictMatch) return null;
    conflictColsRaw = conflictMatch[1];
    doUpdateRaw = conflictMatch[2];
  }

  return {
    orIgnore,
    table,
    cols: splitTopLevelCsv(colsParen.inner),
    valTuples,
    conflictColsRaw,
    doUpdateRaw,
  };
}

// shortcut: penyimpanan fallback localStorage untuk browser biasa (localhost:1420); kueri JOIN kompleks butuh SQLite Tauri.
export function createBrowserLocalDb(storageKey = STORAGE_KEY): SqlExecutor {
  const memoryFallback: BrowserStoreState = { seq: {}, tables: {} };

  const loadState = (): BrowserStoreState => {
    let state: BrowserStoreState | null = null;
    try {
      if (typeof globalThis.localStorage !== 'undefined') {
        const raw = globalThis.localStorage.getItem(storageKey);
        if (raw) state = JSON.parse(raw) as BrowserStoreState;
      }
    } catch {
      state = null;
    }
    const base = state ?? memoryFallback;
    for (const t of ALL_TABLES) {
      if (!Array.isArray(base.tables[t])) base.tables[t] = [];
      if (typeof base.seq[t] !== 'number') base.seq[t] = 0;
    }
    return base;
  };

  const saveState = (state: BrowserStoreState) => {
    memoryFallback.seq = state.seq;
    memoryFallback.tables = state.tables;
    try {
      if (typeof globalThis.localStorage !== 'undefined') {
        globalThis.localStorage.setItem(storageKey, JSON.stringify(state));
      }
    } catch {
      // Abaikan jika kuota localStorage penuh; tetap simpan di memori sesi.
    }
  };

  return {
    async execute(rawQuery: string, bindValues: unknown[] = []) {
      const q = rawQuery.replace(/\s+/g, ' ').trim().replace(/;$/, '');
      if (/^PRAGMA\b/i.test(q)) return { rowsAffected: 0, lastInsertId: 0 };

      const state = loadState();
      const parsedInsert = parseInsertStatement(q);
      if (parsedInsert) {
        const { orIgnore, table, cols, valTuples, conflictColsRaw, doUpdateRaw } = parsedInsert;
        const rows = state.tables[table] ?? [];
        const stringIdTables = new Set([
          'akpd_questions',
          'custom_instruments',
          'custom_instrument_items',
          'bk_counselors',
          'bk_class_assignments',
          'alumni_tracer',
        ]);
        let rowsAffected = 0;
        let lastInsertId = 0;

        for (const valTokens of valTuples) {
          const newRow: RowRecord = {};
          cols.forEach((col, i) => {
            newRow[col] = resolveExpr(valTokens[i] ?? 'NULL', bindValues);
          });

          if (orIgnore && newRow.id !== undefined && rows.some((r) => r.id === newRow.id)) {
            continue;
          }

          if (conflictColsRaw && doUpdateRaw) {
            const conflictCols = splitTopLevelCsv(conflictColsRaw);
            const existingIdx = rows.findIndex((r) => conflictCols.every((c) => r[c] === newRow[c]));
            if (existingIdx >= 0) {
              const target = { ...rows[existingIdx] };
              for (const assign of splitTopLevelCsv(doUpdateRaw)) {
                const eqIdx = assign.indexOf('=');
                if (eqIdx < 0) continue;
                const k = assign.slice(0, eqIdx).trim();
                const rhs = assign.slice(eqIdx + 1).trim();
                if (/^excluded\.(\w+)$/i.test(rhs)) {
                  target[k] = newRow[rhs.replace(/^excluded\./i, '')];
                } else {
                  target[k] = resolveExpr(rhs, bindValues);
                }
              }
              rows[existingIdx] = target;
              rowsAffected += 1;
              lastInsertId = Number(target.id ?? 0);
              continue;
            }
          }

          if (table === 'students') {
            const nisn = String(newRow.nisn ?? '').trim();
            if (nisn && rows.some((r) => String(r.nisn ?? '').trim() === nisn)) {
              throw new Error(`NISN ${nisn} sudah terdaftar pada siswa lain.`);
            }
          }

          let assignedId = Number(newRow.id ?? 0);
          if (newRow.id === undefined && !stringIdTables.has(table)) {
            assignedId = (state.seq[table] ?? 0) + 1;
            state.seq[table] = assignedId;
            newRow.id = assignedId;
          } else if (typeof newRow.id === 'number') {
            state.seq[table] = Math.max(state.seq[table] ?? 0, newRow.id);
          }

          rows.push(applyRowDefaults(table, newRow));
          rowsAffected += 1;
          lastInsertId = assignedId;
        }

        state.tables[table] = rows;
        saveState(state);
        return { rowsAffected, lastInsertId };
      }

      const updateMatch = q.match(/^UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i);
      if (updateMatch) {
        const [, table, setRaw, whereRaw] = updateMatch;
        const rows = state.tables[table] ?? [];
        const assignments = splitTopLevelCsv(setRaw);
        let changed = 0;

        for (let i = 0; i < rows.length; i++) {
          if (!matchesWhere(rows[i], whereRaw, bindValues)) continue;
          const updated = { ...rows[i] };
          for (const assign of assignments) {
            const eqIdx = assign.indexOf('=');
            if (eqIdx < 0) continue;
            const col = assign.slice(0, eqIdx).trim();
            const rhs = assign.slice(eqIdx + 1).trim();
            updated[col] = resolveExpr(rhs, bindValues);
          }
          rows[i] = updated;
          changed += 1;
        }

        state.tables[table] = rows;
        saveState(state);
        return { rowsAffected: changed, lastInsertId: 0 };
      }

      const deleteMatch = q.match(/^DELETE\s+FROM\s+(\w+)(?:\s+WHERE\s+([\s\S]+))?$/i);
      if (deleteMatch) {
        const [, table, whereRaw] = deleteMatch;
        const rows = state.tables[table] ?? [];
        if (!whereRaw) {
          state.tables[table] = [];
          saveState(state);
          return { rowsAffected: rows.length, lastInsertId: 0 };
        }
        const kept = rows.filter((r) => !matchesWhere(r, whereRaw, bindValues));
        const removed = rows.length - kept.length;
        state.tables[table] = kept;
        saveState(state);
        return { rowsAffected: removed, lastInsertId: 0 };
      }

      throw new Error(`Operasi penyimpanan data tidak didukung di mode peramban web: ${q}`);
    },

    async select<T>(rawQuery: string, bindValues: unknown[] = []): Promise<T> {
      const q = rawQuery.replace(/\s+/g, ' ').trim().replace(/;$/, '');
      const match = q.match(
        /^SELECT\s+([\s\S]+?)\s+FROM\s+(\w+)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\d+))?$/i,
      );
      if (!match) {
        throw new Error(`Pembacaan data tidak didukung di mode peramban web: ${q}`);
      }

      const [, colsRaw, table, whereRaw, orderRaw, limitRaw] = match;
      const state = loadState();
      let rows = (state.tables[table] ?? []).filter((r) => matchesWhere(r, whereRaw, bindValues));

      if (orderRaw) {
        const specs = splitTopLevelCsv(orderRaw).map((s) => {
          const [col, dir] = s.trim().split(/\s+/);
          return { col, desc: /^DESC$/i.test(dir ?? '') };
        });
        rows = rows.slice().sort((a, b) => {
          for (const { col, desc } of specs) {
            const va = a[col];
            const vb = b[col];
            if (va === vb) continue;
            if (typeof va === 'number' && typeof vb === 'number') {
              return desc ? vb - va : va - vb;
            }
            const cmp = String(va ?? '').localeCompare(String(vb ?? ''));
            if (cmp !== 0) return desc ? -cmp : cmp;
          }
          return 0;
        });
      }

      if (limitRaw) rows = rows.slice(0, Number(limitRaw));

      if (colsRaw.trim() === '*') {
        return rows.map((r) => ({ ...r })) as T;
      }

      const selectedCols = splitTopLevelCsv(colsRaw);
      return rows.map((r) => {
        const projected: RowRecord = {};
        for (const c of selectedCols) projected[c] = r[c];
        return projected;
      }) as T;
    },
  };
}

function normalizeBindValues(bindValues?: unknown[]): unknown[] {
  if (!bindValues) return [];
  return bindValues.map((value) => (value === undefined ? null : value));
}

export function formatInvokeError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message ?? '').trim();
    if (msg) return msg;
  }
  return fallback;
}

export function isBrowserDemoMode(): boolean {
  return browserDemoActive;
}

export async function getDbStatus(): Promise<DbStatus> {
  if (isTauriRuntime()) {
    return invoke<DbStatus>('db_status');
  }
  return {
    initialized: true,
    encrypted: false,
    unlocked: true,
    isDemoMode: browserDemoActive,
    needsMigration: false,
    hasLegacyPin: false,
    schoolName: '',
    dbDir: browserDemoActive ? 'Mode Demo Peramban Web' : 'Penyimpanan Peramban Web',
    appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.5.3',
    schemaVersion: 12,
  };
}

export async function enterDemoMode(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('demo_enter_mode');
    return;
  }
  browserDemoActive = true;
  dbPromise = null;
}

export async function resetDemoMode(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('demo_reset_data');
    return;
  }
  if (typeof globalThis.localStorage !== 'undefined') {
    globalThis.localStorage.removeItem(DEMO_STORAGE_KEY);
  }
  dbPromise = null;
}

export async function exitDemoMode(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('demo_exit_mode');
    return;
  }
  browserDemoActive = false;
  dbPromise = null;
}

export async function setupDbPin(pin: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('db_setup_pin', { pin });
  }
}

export async function unlockDb(pin: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('db_unlock', { pin });
  }
}

export async function lockDb(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('db_lock');
  }
}

export async function resetDbVault(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('db_reset_vault');
    return;
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
  }
  dbPromise = null;
}

export async function verifyDbPin(pin: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>('db_verify_pin', { pin });
  }
  return false;
}

export async function changeDbPin(currentPin: string, newPin: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('db_change_pin', { currentPin, newPin });
  }
}

export async function getDb(): Promise<SqlExecutor> {
  if (!dbPromise) {
    dbPromise = (async () => {
      if (isTauriRuntime()) {
        return {
          execute(query: string, bindValues?: unknown[]) {
            return invoke<{ rowsAffected: number; lastInsertId?: number }>('db_execute', {
              query,
              bindValues: normalizeBindValues(bindValues),
            });
          },
          select<T>(query: string, bindValues?: unknown[]) {
            return invoke<T>('db_select', {
              query,
              bindValues: normalizeBindValues(bindValues),
            });
          },
        };
      }
      return createBrowserLocalDb(browserDemoActive ? DEMO_STORAGE_KEY : STORAGE_KEY);
    })();
  }
  return dbPromise;
}
