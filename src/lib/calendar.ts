import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  listCounselingRecords,
  listHomeVisits,
  listRplDocuments,
  listStudentInbox,
  listStudents,
  toPopBkComponent,
} from '../db/queries';
import type {
  CalendarCategory,
  CalendarIntegrationStatus,
  CalendarScheduleItem,
  CalendarSyncResult,
  PopBkComponent,
  RplDocument,
  RplEvaluation,
  RplTrackerStats,
  RplTrackerStatus,
  TrackerBucketStat,
} from '../types/models';

export const POP_BK_COMPONENTS: readonly PopBkComponent[] = [
  'Layanan Dasar',
  'Peminatan & Perencanaan Individual',
  'Layanan Responsif',
  'Dukungan Sistem',
] as const;

export const RPL_STATUS_OPTIONS: Array<{
  value: RplTrackerStatus;
  label: string;
  tone: 'neutral' | 'teal' | 'success' | 'warning';
}> = [
  { value: 'draft', label: 'Draft', tone: 'neutral' },
  { value: 'terjadwal', label: 'Terjadwal', tone: 'teal' },
  { value: 'terlaksana', label: 'Terlaksana', tone: 'success' },
  { value: 'tertunda', label: 'Tertunda', tone: 'warning' },
];

export interface RplTrackerFilter {
  academicYear?: string;
  semester?: string;
  targetClass?: string;
  serviceDomain?: string;
  status?: string;
  komponenPop?: string;
}

export interface UpdateRplTrackerInput {
  id: number;
  status: RplTrackerStatus;
  tanggalRencana?: string | null;
  waktuMulai?: string | null;
  waktuSelesai?: string | null;
  tanggalRealisasi?: string | null;
  catatanEvaluasi?: string | null;
  semester?: 'Ganjil' | 'Genap';
  komponenPop?: PopBkComponent;
}

export function getLocalTzOffsetMinutes(): number {
  try {
    return -new Date().getTimezoneOffset();
  } catch {
    return 420;
  }
}

export function getEffectivePopComponent(
  doc: Pick<RplDocument, 'komponen_pop' | 'service_component'>,
): PopBkComponent {
  const raw = (doc.komponen_pop ?? '').trim() || doc.service_component;
  return toPopBkComponent(raw);
}

export function getEffectiveRplStatus(
  doc: Pick<RplDocument, 'status' | 'evaluation_json' | 'tanggal_rencana'>,
): RplTrackerStatus {
  const raw = (doc.status ?? '').trim().toLowerCase();
  if (raw === 'draft' || raw === 'terjadwal' || raw === 'terlaksana' || raw === 'tertunda') {
    if (raw === 'draft' && (doc.tanggal_rencana ?? '').trim()) {
      return 'terjadwal';
    }
    return raw;
  }
  try {
    const parsed = JSON.parse(doc.evaluation_json || '{}') as Partial<RplEvaluation>;
    if (parsed.status === 'Terlaksana') return 'terlaksana';
    if (parsed.status === 'Perlu Perbaikan') return 'tertunda';
  } catch {
    // Abaikan JSON rusak.
  }
  return (doc.tanggal_rencana ?? '').trim() ? 'terjadwal' : 'draft';
}

export function getRplStatusBadgeMeta(status: RplTrackerStatus) {
  return RPL_STATUS_OPTIONS.find((o) => o.value === status) ?? RPL_STATUS_OPTIONS[0];
}

function roundOneDecimal(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.round((num / den) * 1000) / 10;
}

export function formatPercentId(val: number): string {
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded)
    ? `${rounded}%`
    : `${rounded.toFixed(1).replace('.', ',')}%`;
}

export function computeRplTrackerStats(
  docs: RplDocument[],
  filter?: RplTrackerFilter,
): RplTrackerStats {
  const isAll = (v?: string) => !v || v.trim() === '' || v.trim().toUpperCase() === 'ALL';

  const normalized = docs
    .map((d) => ({
      doc: d,
      pop: getEffectivePopComponent(d),
      status: getEffectiveRplStatus(d),
    }))
    .filter(({ doc, pop, status }) => {
      if (!isAll(filter?.academicYear) && doc.academic_year !== filter?.academicYear) return false;
      if (!isAll(filter?.semester) && doc.semester !== filter?.semester) return false;
      if (!isAll(filter?.targetClass) && doc.target_class !== filter?.targetClass) return false;
      if (!isAll(filter?.serviceDomain) && doc.service_domain !== filter?.serviceDomain) return false;
      if (!isAll(filter?.komponenPop) && pop !== toPopBkComponent(filter?.komponenPop ?? '')) {
        return false;
      }
      if (!isAll(filter?.status) && status !== filter?.status) return false;
      return true;
    });

  const makeBucket = (
    key: string,
    label: string,
    items: typeof normalized,
  ): TrackerBucketStat => {
    const terlaksana = items.filter((i) => i.status === 'terlaksana').length;
    return {
      key,
      label,
      total: items.length,
      terlaksana,
      terjadwal: items.filter((i) => i.status === 'terjadwal').length,
      draft: items.filter((i) => i.status === 'draft').length,
      tertunda: items.filter((i) => i.status === 'tertunda').length,
      percent: roundOneDecimal(terlaksana, items.length),
    };
  };

  const total = normalized.length;
  const terlaksana = normalized.filter((i) => i.status === 'terlaksana').length;
  const terjadwal = normalized.filter((i) => i.status === 'terjadwal').length;
  const draft = normalized.filter((i) => i.status === 'draft').length;
  const tertunda = normalized.filter((i) => i.status === 'tertunda').length;

  return {
    total,
    terlaksana,
    terjadwal,
    draft,
    tertunda,
    completionPercent: roundOneDecimal(terlaksana, total),
    byComponent: POP_BK_COMPONENTS.map((comp) =>
      makeBucket(
        comp,
        comp,
        normalized.filter((i) => i.pop === comp),
      ),
    ),
    byDomain: (['Pribadi', 'Sosial', 'Belajar', 'Karier'] as const).map((dom) =>
      makeBucket(
        dom,
        dom,
        normalized.filter((i) => i.doc.service_domain === dom),
      ),
    ),
  };
}

function toLegacySvcComp(pop: PopBkComponent): RplDocument['service_component'] {
  if (pop === 'Peminatan & Perencanaan Individual') return 'Perencanaan Individual';
  return pop;
}

function toLegacyEvalStatus(st: RplTrackerStatus): RplEvaluation['status'] {
  if (st === 'terlaksana') return 'Terlaksana';
  if (st === 'tertunda') return 'Perlu Perbaikan';
  return 'Direncanakan';
}

export async function updateRplTrackerStatus(
  db: SqlExecutor,
  input: UpdateRplTrackerInput,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('rpl_update_tracker_status', {
      input: {
        id: input.id,
        status: input.status,
        tanggalRencana: input.tanggalRencana ?? null,
        waktuMulai: input.waktuMulai ?? null,
        waktuSelesai: input.waktuSelesai ?? null,
        tanggalRealisasi: input.tanggalRealisasi ?? null,
        catatanEvaluasi: input.catatanEvaluasi ?? null,
        semester: input.semester ?? null,
        komponenPop: input.komponenPop ?? null,
      },
    });
    return;
  }

  const rows = await db.select<RplDocument[]>('SELECT * FROM rpl_documents WHERE id = $1;', [
    input.id,
  ]);
  const doc = rows[0];
  if (!doc) throw new Error('Dokumen RPL tidak ditemukan.');

  const pop = input.komponenPop ?? getEffectivePopComponent(doc);
  const planDate =
    input.tanggalRencana !== undefined
      ? (input.tanggalRencana ?? '').trim() || null
      : doc.tanggal_rencana ?? null;
  const startTime =
    input.waktuMulai !== undefined
      ? (input.waktuMulai ?? '').trim() || null
      : doc.waktu_mulai ?? null;
  const endTime =
    input.waktuSelesai !== undefined
      ? (input.waktuSelesai ?? '').trim() || null
      : doc.waktu_selesai ?? null;
  let realizedDate =
    input.tanggalRealisasi !== undefined
      ? (input.tanggalRealisasi ?? '').trim() || null
      : doc.tanggal_realisasi ?? null;
  if (input.status === 'terlaksana' && !realizedDate) {
    realizedDate = new Date().toISOString().slice(0, 10);
  }
  const notes =
    input.catatanEvaluasi !== undefined
      ? (input.catatanEvaluasi ?? '').trim() || null
      : doc.catatan_evaluasi ?? null;

  let evalObj: RplEvaluation = { proses: '', hasil: '' };
  try {
    evalObj = { ...evalObj, ...(JSON.parse(doc.evaluation_json || '{}') as Partial<RplEvaluation>) };
  } catch {
    // Abaikan JSON rusak.
  }
  evalObj.status = toLegacyEvalStatus(input.status);
  if (notes) evalObj.revisionNote = notes;

  const statusPelaksanaan = input.status === 'terlaksana' ? 'Terlaksana' : 'Rencana';

  await db.execute(
    `UPDATE rpl_documents SET
      semester = $1,
      service_component = $2,
      komponen_pop = $3,
      status = $4,
      status_pelaksanaan = $5,
      tanggal_rencana = $6,
      waktu_mulai = $7,
      waktu_selesai = $8,
      tanggal_realisasi = $9,
      tanggal_pelaksanaan = $10,
      catatan_evaluasi = $11,
      evaluation_json = $12,
      last_synced_at = ''
    WHERE id = $13;`,
    [
      input.semester ?? doc.semester,
      toLegacySvcComp(pop),
      pop,
      input.status,
      statusPelaksanaan,
      planDate,
      startTime,
      endTime,
      realizedDate,
      realizedDate || doc.tanggal_pelaksanaan || '',
      notes,
      JSON.stringify(evalObj),
      input.id,
    ],
  );
}

export async function listUnifiedCalendarEvents(
  db: SqlExecutor,
  opts?: { startDate?: string; endDate?: string },
): Promise<CalendarScheduleItem[]> {
  if (isTauriRuntime()) {
    return invoke<CalendarScheduleItem[]>('calendar_list_unified_events', {
      startDate: opts?.startDate ?? null,
      endDate: opts?.endDate ?? null,
    });
  }

  const today = new Date().toISOString().slice(0, 10);
  const [eventsRaw, rpls, counseling, visits, inbox, students] = await Promise.all([
    db.select<
      Array<{
        id: number;
        title: string;
        description: string;
        category: CalendarCategory;
        source_table: string;
        source_id: number | null;
        start_at: string;
        end_at: string;
        all_day: number;
        location: string;
        status: string;
        google_event_id: string | null;
        sync_status: CalendarScheduleItem['syncStatus'];
        updated_at: string;
      }>
    >('SELECT * FROM calendar_events;'),
    listRplDocuments(db),
    listCounselingRecords(db),
    listHomeVisits(db),
    listStudentInbox(db),
    listStudents(db),
  ]);

  const studentById = new Map(students.map((s) => [s.id, s]));
  const items: CalendarScheduleItem[] = [];

  for (const ev of eventsRaw) {
    if (ev.status === 'deleted') continue;
    const isExt = ev.source_table === 'google_calendar' || ev.source_table === 'google_ical';
    items.push({
      uidKey: `event:${ev.id}`,
      id: ev.id,
      title: ev.title,
      description: ev.description ?? '',
      category: ev.category ?? 'umum',
      sourceTable: ev.source_table || 'calendar_events',
      sourceId: ev.source_id ?? null,
      startAt: ev.start_at,
      endAt: ev.end_at || ev.start_at,
      allDay: Number(ev.all_day) === 1,
      location: ev.location ?? '',
      status: ev.status || 'terjadwal',
      googleEventId: ev.google_event_id ?? null,
      syncStatus: ev.sync_status ?? 'local_only',
      updatedAt: ev.updated_at ?? '',
      isExternalGoogle: isExt,
      metaBadge: isExt ? 'Google' : ev.category === 'asesmen' ? 'Asesmen' : 'Agenda BK',
    });
  }

  for (const rpl of rpls) {
    const planDate = (rpl.tanggal_rencana ?? '').trim();
    if (!planDate) continue;
    const d = planDate.slice(0, 10);
    const st = (rpl.waktu_mulai ?? '').trim();
    const et = (rpl.waktu_selesai ?? '').trim();
    const allDay = !st;
    const startAt = st ? `${d}T${st}:00` : d;
    const endAt = et ? `${d}T${et}:00` : st ? `${d}T${st}:00` : d;
    items.push({
      uidKey: `rpl:${rpl.id}`,
      id: null,
      title: `[RPL ${rpl.target_class}] ${rpl.topic}`,
      description: `${getEffectivePopComponent(rpl)} • Bidang ${rpl.service_domain}\n${rpl.purpose}`.trim(),
      category: 'rpl',
      sourceTable: 'rpl_documents',
      sourceId: rpl.id,
      startAt,
      endAt,
      allDay,
      location: `Kelas ${rpl.target_class}`,
      status: getEffectiveRplStatus(rpl),
      googleEventId: rpl.google_event_id ?? null,
      syncStatus: rpl.google_event_id && rpl.last_synced_at ? 'synced' : 'local_only',
      updatedAt: rpl.last_synced_at || rpl.created_at,
      isExternalGoogle: false,
      metaBadge: `RPL • ${rpl.target_class}`,
    });
  }

  for (const c of counseling) {
    const st = studentById.get(c.student_id);
    const sName = st?.full_name || 'Siswa';
    const cls = st?.class_name || '';
    if (c.next_session_date?.trim()) {
      const d = c.next_session_date.trim().slice(0, 10);
      items.push({
        uidKey: `counseling_next:${c.id}`,
        id: null,
        title: `Tindak Lanjut ${c.service_type}: ${sName}`,
        description: c.follow_up_plan || c.summary || '',
        category: 'layanan',
        sourceTable: 'counseling_records',
        sourceId: c.id,
        startAt: `${d}T09:00:00`,
        endAt: `${d}T09:45:00`,
        allDay: false,
        location: 'Ruang Konseling BK',
        status: d < today ? 'terlaksana' : 'terjadwal',
        googleEventId: null,
        syncStatus: 'local_only',
        updatedAt: d,
        isExternalGoogle: false,
        metaBadge: cls || 'Konseling',
      });
    }
    if (c.session_date?.trim()) {
      const d = c.session_date.trim().slice(0, 10);
      items.push({
        uidKey: `counseling_session:${c.id}`,
        id: null,
        title: `Konseling ${c.service_type} #${c.session_number}: ${sName}`,
        description: c.summary || '',
        category: 'layanan',
        sourceTable: 'counseling_records',
        sourceId: c.id,
        startAt: d,
        endAt: d,
        allDay: true,
        location: 'Ruang BK',
        status: d <= today ? 'terlaksana' : 'terjadwal',
        googleEventId: null,
        syncStatus: 'local_only',
        updatedAt: d,
        isExternalGoogle: false,
        metaBadge: cls || c.service_type,
      });
    }
  }

  for (const h of visits) {
    if (!h.visit_date?.trim()) continue;
    const d = h.visit_date.trim().slice(0, 10);
    const st = studentById.get(h.student_id);
    const sName = st?.full_name || 'Siswa';
    const cls = st?.class_name || '';
    items.push({
      uidKey: `home_visit:${h.id}`,
      id: null,
      title: `Kunjungan Rumah: ${sName}`,
      description: [h.attendees ? `Peserta: ${h.attendees}` : '', h.findings, h.agreement]
        .filter(Boolean)
        .join('\n'),
      category: 'layanan',
      sourceTable: 'home_visits',
      sourceId: h.id,
      startAt: d,
      endAt: d,
      allDay: true,
      location: 'Rumah Peserta Didik',
      status: d <= today ? 'terlaksana' : 'terjadwal',
      googleEventId: null,
      syncStatus: 'local_only',
      updatedAt: d,
      isExternalGoogle: false,
      metaBadge: cls ? `Home Visit • ${cls}` : 'Home Visit',
    });
  }

  for (const ib of inbox) {
    if (ib.status !== 'Dijadwalkan') continue;
    const dateMatch = [ib.preferred_time, ib.reported_at ?? '', ib.created_at]
      .join(' ')
      .match(/\d{4}-\d{2}-\d{2}/);
    if (!dateMatch) continue;
    const d = dateMatch[0];
    items.push({
      uidKey: `inbox:${ib.id}`,
      id: null,
      title: `Konseling Kotak Masalah: ${ib.student_name} (${ib.class_name})`,
      description: `Topik ${ib.category} • ${ib.preferred_time}\n${ib.message}`.trim(),
      category: 'layanan',
      sourceTable: 'student_inbox',
      sourceId: ib.id,
      startAt: d,
      endAt: d,
      allDay: true,
      location: 'Ruang BK',
      status: 'terjadwal',
      googleEventId: null,
      syncStatus: 'local_only',
      updatedAt: d,
      isExternalGoogle: false,
      metaBadge: 'Kotak Masalah',
    });
  }

  const startBound = opts?.startDate?.trim().slice(0, 10) ?? '';
  const endBound = opts?.endDate?.trim().slice(0, 10) ?? '';
  return items
    .filter((it) => {
      const day = it.startAt.slice(0, 10);
      if (startBound && day < startBound) return false;
      if (endBound && day > endBound) return false;
      return true;
    })
    .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.title.localeCompare(b.title));
}

export async function upsertCalendarEvent(
  db: SqlExecutor,
  input: {
    id?: number | null;
    title: string;
    description?: string;
    category?: CalendarCategory;
    startAt: string;
    endAt?: string;
    allDay?: boolean;
    location?: string;
    status?: string;
  },
): Promise<CalendarScheduleItem> {
  if (isTauriRuntime()) {
    return invoke<CalendarScheduleItem>('calendar_upsert_event', {
      input: {
        id: input.id ?? null,
        title: input.title,
        description: input.description ?? '',
        category: input.category ?? 'umum',
        sourceTable: 'calendar_events',
        sourceId: null,
        startAt: input.startAt,
        endAt: input.endAt ?? input.startAt,
        allDay: input.allDay ?? input.startAt.length <= 10,
        location: input.location ?? '',
        status: input.status ?? 'terjadwal',
      },
    });
  }

  const title = input.title.trim();
  if (!title) throw new Error('Judul agenda kalender wajib diisi.');
  const startAt = input.startAt.trim();
  const endAt = (input.endAt ?? '').trim() || startAt;
  const allDay = (input.allDay ?? startAt.length <= 10) ? 1 : 0;
  const category = input.category ?? 'umum';
  let rowId = input.id ?? 0;

  if (rowId) {
    await db.execute(
      `UPDATE calendar_events SET
        title = $1, description = $2, category = $3, start_at = $4, end_at = $5,
        all_day = $6, location = $7, status = $8, updated_at = datetime('now')
       WHERE id = $9;`,
      [
        title,
        input.description ?? '',
        category,
        startAt,
        endAt,
        allDay,
        input.location ?? '',
        input.status ?? 'terjadwal',
        rowId,
      ],
    );
  } else {
    const res = await db.execute(
      `INSERT INTO calendar_events (
        title, description, category, source_table, start_at, end_at, all_day, location, status
       ) VALUES ($1,$2,$3,'calendar_events',$4,$5,$6,$7,$8);`,
      [
        title,
        input.description ?? '',
        category,
        startAt,
        endAt,
        allDay,
        input.location ?? '',
        input.status ?? 'terjadwal',
      ],
    );
    rowId = res.lastInsertId ?? 0;
  }

  const all = await listUnifiedCalendarEvents(db);
  const found = all.find((x) => x.id === rowId);
  if (!found) throw new Error('Agenda gagal dimuat ulang setelah disimpan.');
  return found;
}

export async function deleteCalendarEvent(
  db: SqlExecutor,
  id: number,
  alsoDeleteRemote = true,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('calendar_delete_event', { id, alsoDeleteRemote });
    return;
  }
  await db.execute('DELETE FROM calendar_events WHERE id = $1;', [id]);
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function buildIcsFromItemsFallback(items: CalendarScheduleItem[]): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SI Guru BK//Kalender BK//ID',
    'CALSCALE:GREGORIAN',
  ];
  for (const it of items) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${it.uidKey.replace(/:/g, '-')}@sigurubk.local`);
    lines.push(`DTSTAMP:${stamp}`);
    if (it.allDay || it.startAt.length <= 10) {
      const sd = it.startAt.slice(0, 10).replace(/-/g, '');
      const edDate = new Date(`${(it.endAt || it.startAt).slice(0, 10)}T00:00:00Z`);
      edDate.setUTCDate(edDate.getUTCDate() + 1);
      const ed = edDate.toISOString().slice(0, 10).replace(/-/g, '');
      lines.push(`DTSTART;VALUE=DATE:${sd}`);
      lines.push(`DTEND;VALUE=DATE:${ed}`);
    } else {
      const toIcsDt = (raw: string) => {
        const d = raw.replace(/\D/g, '');
        return d.length >= 14 ? `${d.slice(0, 8)}T${d.slice(8, 14)}` : `${d.slice(0, 8)}T${d.slice(8, 12)}00`;
      };
      lines.push(`DTSTART:${toIcsDt(it.startAt)}`);
      lines.push(`DTEND:${toIcsDt(it.endAt || it.startAt)}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(it.title)}`);
    if (it.description.trim()) lines.push(`DESCRIPTION:${escapeIcsText(it.description)}`);
    if (it.location.trim()) lines.push(`LOCATION:${escapeIcsText(it.location)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

export async function exportCalendarIcs(
  db: SqlExecutor,
  opts?: { startDate?: string; endDate?: string; uidKey?: string },
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('calendar_export_ics', {
      startDate: opts?.startDate ?? null,
      endDate: opts?.endDate ?? null,
      uidKey: opts?.uidKey ?? null,
    });
  }
  let items = await listUnifiedCalendarEvents(db, {
    startDate: opts?.startDate,
    endDate: opts?.endDate,
  });
  if (opts?.uidKey) {
    items = items.filter((it) => it.uidKey === opts.uidKey);
  }
  return buildIcsFromItemsFallback(items);
}

export async function getCalendarIntegrationStatus(): Promise<CalendarIntegrationStatus> {
  if (!isTauriRuntime()) {
    return {
      mode: 'none',
      credentialSource: 'env',
      credentialUrl: '',
      hasCredentialJson: false,
      clientId: '',
      hasClientSecret: false,
      projectOauthAvailable: false,
      calendarId: 'primary',
      icalUrl: '',
      accountEmail: '',
      connected: false,
      autoSyncEnabled: false,
      lastSyncAt: '',
      lastSyncError: '',
    };
  }
  return invoke<CalendarIntegrationStatus>('calendar_get_integration_status');
}

export async function saveCalendarIntegration(input: {
  mode: CalendarIntegrationStatus['mode'];
  credentialSource?: CalendarIntegrationStatus['credentialSource'];
  credentialUrl?: string;
  credentialJson?: string;
  clientId?: string;
  clientSecret?: string;
  clearClientSecret?: boolean;
  calendarId?: string;
  icalUrl?: string;
  autoSyncEnabled?: boolean;
}): Promise<CalendarIntegrationStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Integrasi Google Calendar hanya tersedia di aplikasi desktop SI Guru BK.');
  }
  return invoke<CalendarIntegrationStatus>('calendar_save_integration', { input });
}

export async function fetchCredentialUrlPreview(url: string): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Pengambilan URL credential dilakukan di aplikasi desktop SI Guru BK.');
  }
  return invoke<string>('calendar_fetch_credential_url', { url });
}

export async function syncIcalFeed(icalUrl?: string): Promise<CalendarSyncResult> {
  if (!isTauriRuntime()) {
    throw new Error('Sinkronisasi link iCal memerlukan aplikasi desktop SI Guru BK.');
  }
  return invoke<CalendarSyncResult>('calendar_sync_ical_feed', {
    icalUrl: icalUrl ?? null,
    tzOffsetMinutes: getLocalTzOffsetMinutes(),
  });
}

export async function connectGoogleCalendar(): Promise<CalendarIntegrationStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Penautan akun Google Calendar hanya tersedia di aplikasi desktop.');
  }
  return invoke<CalendarIntegrationStatus>('calendar_google_connect');
}

export async function disconnectGoogleCalendar(): Promise<CalendarIntegrationStatus> {
  if (!isTauriRuntime()) {
    throw new Error('Pemutusan akun Google Calendar hanya tersedia di aplikasi desktop.');
  }
  return invoke<CalendarIntegrationStatus>('calendar_google_disconnect');
}

export async function syncGoogleCalendarNow(): Promise<CalendarSyncResult> {
  if (!isTauriRuntime()) {
    throw new Error('Sinkronisasi Google Calendar hanya tersedia di aplikasi desktop.');
  }
  return invoke<CalendarSyncResult>('calendar_google_sync_now', {
    tzOffsetMinutes: getLocalTzOffsetMinutes(),
  });
}

export function buildGoogleCalendarQuickAddUrl(
  item: Pick<CalendarScheduleItem, 'title' | 'description' | 'location' | 'startAt' | 'endAt' | 'allDay'>,
): string {
  const formatDates = () => {
    if (item.allDay || item.startAt.length <= 10) {
      const sd = item.startAt.slice(0, 10).replace(/-/g, '');
      const edDate = new Date(`${(item.endAt || item.startAt).slice(0, 10)}T00:00:00Z`);
      edDate.setUTCDate(edDate.getUTCDate() + 1);
      const ed = edDate.toISOString().slice(0, 10).replace(/-/g, '');
      return `${sd}/${ed}`;
    }
    const fmtTime = (raw: string) => {
      const d = raw.replace(/\D/g, '');
      return d.length >= 14 ? `${d.slice(0, 8)}T${d.slice(8, 14)}` : `${d.slice(0, 8)}T${d.slice(8, 12)}00`;
    };
    return `${fmtTime(item.startAt)}/${fmtTime(item.endAt || item.startAt)}`;
  };
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: item.title,
    dates: formatDates(),
    details: item.description || '',
    location: item.location || '',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
