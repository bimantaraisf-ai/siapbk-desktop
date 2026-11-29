import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Download,
  ExternalLink,
  Link2,
  List,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import {
  Card,
  EmptyState,
  Modal,
  SectionHeader,
  StatusBadge,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from '../components/ui';
import { isTauriRuntime, type SqlExecutor } from '../db/client';
import {
  buildGoogleCalendarQuickAddUrl,
  connectGoogleCalendar,
  deleteCalendarEvent,
  disconnectGoogleCalendar,
  exportCalendarIcs,
  fetchCredentialUrlPreview,
  getCalendarIntegrationStatus,
  listUnifiedCalendarEvents,
  saveCalendarIntegration,
  syncGoogleCalendarNow,
  syncIcalFeed,
  upsertCalendarEvent,
} from '../lib/calendar';
import { openExternalUrl, pickAndReadTextFile, saveTextFile } from '../lib/files';
import type {
  CalendarCategory,
  CalendarCredentialSource,
  CalendarIntegrationStatus,
  CalendarScheduleItem,
  NavKey,
  RplDocument,
  SchoolSettings,
} from '../types/models';

type CalendarViewMode = 'month' | 'week' | 'list';
type CategoryFilter = 'ALL' | 'rpl' | 'layanan' | 'asesmen' | 'umum' | 'google';

const WEEKDAY_NAMES = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseYmdLocal(ymd: string): Date {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function addDaysYmd(ymd: string, delta: number): string {
  const dt = parseYmdLocal(ymd);
  dt.setDate(dt.getDate() + delta);
  return toYmd(dt);
}

function getMondayOfWeek(ymd: string): string {
  const dt = parseYmdLocal(ymd);
  const dow = dt.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setDate(dt.getDate() + diff);
  return toYmd(dt);
}

function getMonthGridDays(year: number, monthIndex: number): string[] {
  const firstDay = new Date(year, monthIndex, 1);
  const startOffset = firstDay.getDay() === 0 ? 6 : firstDay.getDay() - 1;
  const start = new Date(year, monthIndex, 1 - startOffset);
  const days: string[] = [];
  for (let i = 0; i < 42; i++) {
    const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    days.push(toYmd(cur));
  }
  return days;
}

function formatDateHeadingId(ymd: string): string {
  const dt = parseYmdLocal(ymd);
  return dt.toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatItemTimeLabel(item: CalendarScheduleItem): string {
  if (item.allDay || item.startAt.length <= 10) return 'Seharian';
  const sTime = item.startAt.slice(11, 16);
  const eTime = item.endAt.length > 10 ? item.endAt.slice(11, 16) : '';
  return eTime && eTime !== sTime ? `${sTime}–${eTime}` : sTime;
}

function getItemVisualStyle(item: Pick<CalendarScheduleItem, 'category' | 'isExternalGoogle'>): {
  chipCls: string;
  dotCls: string;
  label: string;
} {
  if (item.isExternalGoogle) {
    return {
      chipCls:
        'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 dark:border-indigo-700/60 dark:bg-indigo-950/60 dark:text-indigo-200',
      dotCls: 'bg-indigo-600',
      label: 'Google Calendar',
    };
  }
  if (item.category === 'rpl') {
    return {
      chipCls:
        'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/60 dark:text-emerald-200',
      dotCls: 'bg-emerald-600',
      label: 'Program & RPL',
    };
  }
  if (item.category === 'layanan') {
    return {
      chipCls:
        'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-200',
      dotCls: 'bg-sky-600',
      label: 'Layanan & Kasus',
    };
  }
  if (item.category === 'asesmen') {
    return {
      chipCls:
        'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-800/60 dark:bg-amber-950/60 dark:text-amber-200',
      dotCls: 'bg-amber-500',
      label: 'Asesmen BK',
    };
  }
  return {
    chipCls:
      'border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200 dark:border-slate-600 dark:bg-slate-800/70 dark:text-slate-200',
    dotCls: 'bg-slate-500',
    label: 'Agenda Umum BK',
  };
}

function getSourceTargetNav(sourceTable: string, category: CalendarCategory): {
  nav: NavKey;
  label: string;
} | null {
  if (sourceTable === 'rpl_documents') return { nav: 'program', label: 'Buka Program & RPL' };
  if (
    sourceTable === 'counseling_records' ||
    sourceTable === 'home_visits' ||
    sourceTable === 'student_inbox'
  ) {
    return { nav: 'layanan', label: 'Buka Layanan & Kasus' };
  }
  if (category === 'asesmen') return { nav: 'asesmen', label: 'Buka Pusat Asesmen' };
  return null;
}

function getSyncBadgeLabel(syncStatus: CalendarScheduleItem['syncStatus']): string {
  if (syncStatus === 'synced') return 'Tersinkron Google';
  if (syncStatus === 'pending_push') return 'Menunggu Kirim Online';
  if (syncStatus === 'error') return 'Perlu Kirim Ulang';
  return 'Tersimpan Lokal';
}

export function CalendarPage({
  db,
  settings,
  rplDocuments,
  onNavigate,
  onReload,
  notify,
}: {
  db: SqlExecutor;
  settings: SchoolSettings;
  rplDocuments: RplDocument[];
  onNavigate: (tab: NavKey) => void;
  onReload: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const today = toYmd(new Date());
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [cursorDate, setCursorDate] = useState(today);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');

  const [events, setEvents] = useState<CalendarScheduleItem[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [integration, setIntegration] = useState<CalendarIntegrationStatus | null>(null);

  // Detail Agenda & Form Modal Agenda Baru/Edit
  const [detailItem, setDetailItem] = useState<CalendarScheduleItem | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [evTitle, setEvTitle] = useState('');
  const [evCategory, setEvCategory] = useState<'umum' | 'asesmen'>('umum');
  const [evDate, setEvDate] = useState(today);
  const [evEndDate, setEvEndDate] = useState(today);
  const [evAllDay, setEvAllDay] = useState(false);
  const [evStartTime, setEvStartTime] = useState('08:00');
  const [evEndTime, setEvEndTime] = useState('09:00');
  const [evLocation, setEvLocation] = useState('Ruang BK');
  const [evDesc, setEvDesc] = useState('');
  const [savingEvent, setSavingEvent] = useState(false);

  // Modal Integrasi Google Calendar
  const [googleModalOpen, setGoogleModalOpen] = useState(false);
  const [googleMethodTab, setGoogleMethodTab] = useState<'oauth' | 'ical'>('oauth');
  const [credSource, setCredSource] = useState<CalendarCredentialSource>('env');
  const [credUrl, setCredUrl] = useState('');
  const [credJson, setCredJson] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [calendarId, setCalendarId] = useState('primary');
  const [icalUrl, setIcalUrl] = useState('');
  const [autoSync, setAutoSync] = useState(false);
  const [busyGoogle, setBusyGoogle] = useState(false);

  const loadCalendarData = useCallback(async () => {
    setLoadingEvents(true);
    try {
      const [evList, st] = await Promise.all([
        listUnifiedCalendarEvents(db),
        getCalendarIntegrationStatus(),
      ]);
      setEvents(evList);
      setIntegration(st);
      setGoogleMethodTab(st.mode === 'ical_link' ? 'ical' : 'oauth');
      setCredSource(st.credentialSource);
      setCredUrl(st.credentialUrl);
      setClientId(st.clientId);
      setCalendarId(st.calendarId || 'primary');
      setIcalUrl(st.icalUrl);
      setAutoSync(st.autoSyncEnabled);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal memuat jadwal kalender.');
    } finally {
      setLoadingEvents(false);
    }
  }, [db, notify]);

  useEffect(() => {
    void loadCalendarData();
  }, [loadCalendarData, rplDocuments]);

  const cursorParts = useMemo(() => {
    const dt = parseYmdLocal(cursorDate);
    return { year: dt.getFullYear(), month: dt.getMonth() };
  }, [cursorDate]);

  const monthDays = useMemo(
    () => getMonthGridDays(cursorParts.year, cursorParts.month),
    [cursorParts],
  );
  const weekDays = useMemo(() => {
    const monday = getMondayOfWeek(cursorDate);
    return Array.from({ length: 7 }, (_, i) => addDaysYmd(monday, i));
  }, [cursorDate]);

  const filteredEvents = useMemo(() => {
    if (categoryFilter === 'ALL') return events;
    if (categoryFilter === 'google') return events.filter((e) => e.isExternalGoogle);
    return events.filter((e) => !e.isExternalGoogle && e.category === categoryFilter);
  }, [events, categoryFilter]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarScheduleItem[]>();
    for (const ev of filteredEvents) {
      const startD = ev.startAt.slice(0, 10);
      const endD = (ev.endAt || ev.startAt).slice(0, 10);
      if (!startD) continue;
      let cur = startD;
      let guard = 0;
      while (cur <= endD && guard < 31) {
        const list = map.get(cur) ?? [];
        list.push(ev);
        map.set(cur, list);
        cur = addDaysYmd(cur, 1);
        guard += 1;
      }
    }
    return map;
  }, [filteredEvents]);

  const pendingPushCount = useMemo(
    () => events.filter((e) => e.syncStatus === 'pending_push' || e.syncStatus === 'error').length,
    [events],
  );

  const visibleListEvents = useMemo(() => {
    const monthPrefix = `${cursorParts.year}-${pad2(cursorParts.month + 1)}`;
    if (viewMode === 'list') {
      const inMonth = filteredEvents.filter((e) => e.startAt.startsWith(monthPrefix));
      return inMonth.length > 0 ? inMonth : filteredEvents;
    }
    return filteredEvents;
  }, [filteredEvents, cursorParts, viewMode]);

  function shiftPeriod(dir: -1 | 1) {
    if (viewMode === 'week') {
      setCursorDate(addDaysYmd(cursorDate, dir * 7));
      return;
    }
    const dt = new Date(cursorParts.year, cursorParts.month + dir, 1);
    setCursorDate(toYmd(dt));
  }

  function openCreateEventModal(prefillDate = cursorDate) {
    setEditId(null);
    setEvTitle('');
    setEvCategory('umum');
    setEvDate(prefillDate);
    setEvEndDate(prefillDate);
    setEvAllDay(false);
    setEvStartTime('08:00');
    setEvEndTime('09:00');
    setEvLocation('Ruang BK');
    setEvDesc('');
    setEditorOpen(true);
  }

  function openEditEventModal(item: CalendarScheduleItem) {
    if (item.id === null) return;
    setEditId(item.id);
    setEvTitle(item.title);
    setEvCategory(item.category === 'asesmen' ? 'asesmen' : 'umum');
    setEvDate(item.startAt.slice(0, 10));
    setEvEndDate((item.endAt || item.startAt).slice(0, 10));
    setEvAllDay(item.allDay);
    setEvStartTime(item.startAt.length > 10 ? item.startAt.slice(11, 16) : '08:00');
    setEvEndTime(item.endAt.length > 10 ? item.endAt.slice(11, 16) : '09:00');
    setEvLocation(item.location);
    setEvDesc(item.description);
    setDetailItem(null);
    setEditorOpen(true);
  }

  async function handleSaveAgenda(e: React.FormEvent) {
    e.preventDefault();
    if (!evTitle.trim()) {
      notify('error', 'Judul agenda wajib diisi.');
      return;
    }
    setSavingEvent(true);
    try {
      const dStart = evDate.trim() || today;
      const dEnd = evEndDate >= dStart ? evEndDate : dStart;
      const startAt = evAllDay ? dStart : `${dStart}T${evStartTime || '08:00'}:00`;
      const endAt = evAllDay ? dEnd : `${dEnd}T${evEndTime || '09:00'}:00`;
      await upsertCalendarEvent(db, {
        id: editId,
        title: evTitle.trim(),
        category: evCategory,
        startAt,
        endAt,
        allDay: evAllDay,
        location: evLocation.trim(),
        description: evDesc.trim(),
      });
      setEditorOpen(false);
      await loadCalendarData();
      await onReload();
      if (integration?.autoSyncEnabled && integration.connected && isTauriRuntime()) {
        void syncGoogleCalendarNow()
          .then(async () => {
            await loadCalendarData();
          })
          .catch(() => {});
      }
      notify(
        'success',
        integration?.connected
          ? 'Agenda disimpan. Akan dikirim ke Google Calendar saat sinkronisasi.'
          : 'Agenda berhasil disimpan ke Kalender Internal.',
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan agenda kalender.');
    } finally {
      setSavingEvent(false);
    }
  }

  async function handleExportIcs(opts?: { uidKey?: string; label?: string }) {
    try {
      const monthPrefix = `${cursorParts.year}-${pad2(cursorParts.month + 1)}`;
      const icsText = await exportCalendarIcs(
        db,
        opts?.uidKey
          ? { uidKey: opts.uidKey }
          : viewMode === 'month'
            ? { startDate: `${monthPrefix}-01`, endDate: `${monthPrefix}-31` }
            : undefined,
      );
      const safeSlug = opts?.label
        ? opts.label.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)
        : `Kalender_BK_${monthPrefix}`;
      const saved = await saveTextFile(`${safeSlug}.ics`, icsText, {
        name: 'Berkas Kalender (.ics)',
        extensions: ['ics'],
      });
      if (saved) notify('success', 'Berkas jadwal .ics siap diimpor ke Google Calendar atau aplikasi kalender lain.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal mengekspor berkas kalender.');
    }
  }

  async function handleSaveOAuthConfig(connectAfter = false) {
    if (!isTauriRuntime()) {
      notify('info', 'Koneksi Google Calendar hanya aktif pada aplikasi desktop SI Guru BK.');
      return;
    }
    setBusyGoogle(true);
    try {
      const savedStatus = await saveCalendarIntegration({
        mode: 'oauth_credential',
        credentialSource: credSource,
        credentialUrl: credUrl.trim(),
        credentialJson: credJson.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim() || undefined,
        calendarId: calendarId.trim() || 'primary',
        icalUrl: icalUrl.trim(),
        autoSyncEnabled: autoSync,
      });
      setIntegration(savedStatus);
      setClientSecret('');
      if (connectAfter) {
        const linked = await connectGoogleCalendar();
        setIntegration(linked);
        notify('success', `Akun Google Calendar (${linked.accountEmail || 'terhubung'}) berhasil ditautkan.`);
      } else {
        notify('success', 'Konfigurasi credential Google Calendar berhasil disimpan aman.');
      }
      await loadCalendarData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyimpan atau menautkan Google Calendar.');
    } finally {
      setBusyGoogle(false);
    }
  }

  async function handleSyncIcalNow() {
    if (!isTauriRuntime()) {
      notify('info', 'Penarikan link iCal hanya tersedia pada aplikasi desktop SI Guru BK.');
      return;
    }
    if (!icalUrl.trim()) {
      notify('error', 'Tempelkan alamat rahasia format .ics dari Google Calendar terlebih dahulu.');
      return;
    }
    setBusyGoogle(true);
    try {
      await saveCalendarIntegration({
        mode: 'ical_link',
        icalUrl: icalUrl.trim(),
        credentialSource: credSource,
        calendarId: calendarId.trim() || 'primary',
        autoSyncEnabled: autoSync,
      });
      const res = await syncIcalFeed(icalUrl.trim());
      setIntegration(res.status);
      await loadCalendarData();
      notify('success', res.message);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Gagal menyinkronkan link iCal.');
    } finally {
      setBusyGoogle(false);
    }
  }

  async function handleSyncGoogleNow() {
    if (!isTauriRuntime()) {
      notify('info', 'Sinkronisasi Google Calendar tersedia di aplikasi desktop SI Guru BK.');
      return;
    }
    setBusyGoogle(true);
    try {
      const res = await syncGoogleCalendarNow();
      setIntegration(res.status);
      await loadCalendarData();
      await onReload();
      notify(res.errorCount > 0 ? 'info' : 'success', res.message);
    } catch (err) {
      await loadCalendarData();
      notify('error', err instanceof Error ? err.message : 'Sinkronisasi Google Calendar belum berhasil.');
    } finally {
      setBusyGoogle(false);
    }
  }

  const headerPeriodLabel =
    viewMode === 'week'
      ? `Minggu ${formatDateHeadingId(weekDays[0]).split(',')[1] ?? weekDays[0]} – ${formatDateHeadingId(weekDays[6]).split(',')[1] ?? weekDays[6]}`
      : `${MONTH_NAMES_ID[cursorParts.month]} ${cursorParts.year}`;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Kalender Internal & Agenda BK Terpadu"
        subtitle={`${settings.school_name ? `${settings.school_name} • ` : ''}Otomatis menggabungkan jadwal Program & RPL, tindak lanjut konseling, Home Visit, Asesmen, Agenda Umum BK, dan Google Calendar.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleExportIcs()}
              className={btnSecondary}
              title="Unduh jadwal bulan/periode ini ke format .ics untuk diimpor ke Google Calendar"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Ekspor .ics</span>
            </button>
            <button
              type="button"
              onClick={() => setGoogleModalOpen(true)}
              className={integration?.connected || integration?.mode === 'ical_link' ? btnSecondary : btnSecondary}
            >
              <Cloud className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>
                {integration?.connected
                  ? `Google Terhubung`
                  : integration?.mode === 'ical_link' && integration.icalUrl
                    ? 'Link iCal Aktif'
                    : 'Hubungkan Google Calendar'}
              </span>
            </button>
            {(integration?.connected || (integration?.mode === 'ical_link' && integration.icalUrl)) && (
              <button
                type="button"
                disabled={busyGoogle}
                onClick={() => void handleSyncGoogleNow()}
                className={btnSecondary}
              >
                <RefreshCw className={`h-4 w-4 ${busyGoogle ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Sinkronkan{pendingPushCount > 0 ? ` (${pendingPushCount})` : ''}</span>
              </button>
            )}
            <button type="button" onClick={() => openCreateEventModal(cursorDate)} className={btnPrimary}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Agenda BK</span>
            </button>
          </div>
        }
      />

      {/* Toolbar Navigasi Tanggal, Switcher Mode Tampilan & Legenda Warna */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => shiftPeriod(-1)}
              aria-label="Periode sebelumnya"
              className={`${btnSecondary} px-2.5 py-1.5`}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setCursorDate(today)}
              className={`${btnSecondary} px-3 py-1.5 text-xs`}
            >
              Hari Ini
            </button>
            <button
              type="button"
              onClick={() => shiftPeriod(1)}
              aria-label="Periode berikutnya"
              className={`${btnSecondary} px-2.5 py-1.5`}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <h2 className="ml-1 text-base font-bold text-[#0F172A]">{headerPeriodLabel}</h2>
            <span className="text-xs text-[#64748B] tabular-nums">({filteredEvents.length} agenda)</span>
          </div>

          <div
            role="tablist"
            aria-label="Mode tampilan kalender"
            className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-1"
          >
            {[
              { key: 'month' as CalendarViewMode, label: 'Bulan', icon: CalendarDays },
              { key: 'week' as CalendarViewMode, label: 'Minggu', icon: Clock },
              { key: 'list' as CalendarViewMode, label: 'Daftar Agenda', icon: List },
            ].map((m) => {
              const Icon = m.icon;
              const active = viewMode === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewMode(m.key)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition ${
                    active ? 'bg-[#0F766E] text-white shadow-xs' : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Filter & Kode Warna Kategori */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-3">
          {[
            { key: 'ALL' as CategoryFilter, label: 'Semua Agenda', dot: 'bg-[#0F766E]' },
            { key: 'rpl' as CategoryFilter, label: 'Program & RPL', dot: 'bg-emerald-600' },
            { key: 'layanan' as CategoryFilter, label: 'Layanan & Kasus', dot: 'bg-sky-600' },
            { key: 'asesmen' as CategoryFilter, label: 'Asesmen', dot: 'bg-amber-500' },
            { key: 'umum' as CategoryFilter, label: 'Agenda Umum BK', dot: 'bg-slate-500' },
            { key: 'google' as CategoryFilter, label: 'Google Calendar', dot: 'bg-indigo-600' },
          ].map((cat) => {
            const active = categoryFilter === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategoryFilter(cat.key)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? 'border-[#0F766E] bg-[#0F766E] text-white'
                    : 'border-[#E2E8F0] bg-white text-[#334155] hover:bg-slate-50'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${active ? 'bg-white' : cat.dot}`}
                  aria-hidden="true"
                />
                <span>{cat.label}</span>
              </button>
            );
          })}
          {pendingPushCount > 0 && (
            <StatusBadge tone="warning">
              {pendingPushCount} perubahan lokal menunggu sinkron Google
            </StatusBadge>
          )}
        </div>
      </Card>

      {/* ==================== TAMPILAN BULAN (MONTH GRID) ==================== */}
      {viewMode === 'month' && (
        <Card className="overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[#E2E8F0] bg-[#F8FAFC] text-center text-xs font-semibold text-[#475569]">
            {WEEKDAY_NAMES.map((day) => (
              <div key={day} className="border-r border-[#E2E8F0] py-2.5 last:border-r-0">
                {day}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {monthDays.map((ymd) => {
              const dt = parseYmdLocal(ymd);
              const inMonth = dt.getMonth() === cursorParts.month;
              const isToday = ymd === today;
              const dayItems = eventsByDay.get(ymd) ?? [];
              return (
                <div
                  key={ymd}
                  onClick={() => openCreateEventModal(ymd)}
                  className={`min-h-[112px] cursor-pointer border-r border-b border-[#E2E8F0] p-1.5 transition hover:bg-slate-50/70 [&:nth-child(7n)]:border-r-0 ${
                    inMonth ? 'bg-white' : 'bg-[#F8FAFC] opacity-70'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                        isToday
                          ? 'bg-[#0F766E] text-white'
                          : inMonth
                            ? 'text-[#0F172A]'
                            : 'text-[#64748B]'
                      }`}
                    >
                      {dt.getDate()}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openCreateEventModal(ymd);
                      }}
                      aria-label={`Tambah agenda pada ${ymd}`}
                      className="rounded p-0.5 text-[#64748B] opacity-70 hover:bg-slate-200 hover:text-[#0F172A] hover:opacity-100"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="space-y-1">
                    {dayItems.slice(0, 3).map((item) => {
                      const style = getItemVisualStyle(item);
                      return (
                        <button
                          key={`${ymd}-${item.uidKey}`}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDetailItem(item);
                          }}
                          className={`flex w-full items-center gap-1 rounded border px-1.5 py-0.5 text-left text-[11px] font-medium transition ${style.chipCls}`}
                          title={`${item.title} (${formatItemTimeLabel(item)})`}
                        >
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dotCls}`} />
                          <span className="min-w-0 flex-1 truncate">{item.title}</span>
                          {item.isExternalGoogle && (
                            <span className="shrink-0 rounded bg-indigo-600/15 px-1 text-[9px] font-bold text-indigo-700 dark:text-indigo-200">
                              Google
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {dayItems.length > 3 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCursorDate(ymd);
                          setViewMode('list');
                        }}
                        className="w-full px-1 text-left text-[10px] font-semibold text-[#0F766E] hover:underline"
                      >
                        +{dayItems.length - 3} agenda lainnya
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* ==================== TAMPILAN MINGGU (WEEK VIEW) ==================== */}
      {viewMode === 'week' && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-7">
          {weekDays.map((ymd) => {
            const dt = parseYmdLocal(ymd);
            const isToday = ymd === today;
            const dayItems = eventsByDay.get(ymd) ?? [];
            const dayIdx = dt.getDay() === 0 ? 6 : dt.getDay() - 1;
            return (
              <Card
                key={ymd}
                className={`flex min-h-[280px] flex-col p-3 ${
                  isToday ? 'ring-2 ring-[#0F766E]' : ''
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-[#64748B]">
                      {WEEKDAY_NAMES[dayIdx]}
                    </p>
                    <p className={`text-base font-bold tabular-nums ${isToday ? 'text-[#0F766E]' : 'text-[#0F172A]'}`}>
                      {dt.getDate()} {MONTH_NAMES_ID[dt.getMonth()].slice(0, 3)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateEventModal(ymd)}
                    aria-label={`Tambah agenda pada ${ymd}`}
                    className={`${btnSecondary} px-2 py-1 text-xs`}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {dayItems.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => openCreateEventModal(ymd)}
                    className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-[#E2E8F0] p-2 text-center text-[11px] text-[#64748B] hover:border-[#0F766E] hover:text-[#0F766E]"
                  >
                    + Tambah Agenda
                  </button>
                ) : (
                  <ul className="space-y-2">
                    {dayItems.map((item) => {
                      const style = getItemVisualStyle(item);
                      return (
                        <li key={`${ymd}-${item.uidKey}`}>
                          <button
                            type="button"
                            onClick={() => setDetailItem(item)}
                            className={`w-full rounded-lg border p-2 text-left transition ${style.chipCls}`}
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px] font-semibold opacity-90">
                              <span>{formatItemTimeLabel(item)}</span>
                              {item.isExternalGoogle && (
                                <span className="rounded bg-indigo-600/20 px-1 py-0.2 font-bold">
                                  Google
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs font-semibold leading-snug">{item.title}</p>
                            {item.location && (
                              <p className="mt-0.5 truncate text-[10px] opacity-80">{item.location}</p>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* ==================== TAMPILAN DAFTAR AGENDA ==================== */}
      {viewMode === 'list' && (
        <Card className="p-5">
          {loadingEvents ? (
            <p className="text-sm text-[#475569]">Memuat jadwal terpadu...</p>
          ) : visibleListEvents.length === 0 ? (
            <EmptyState
              icon={<Calendar className="h-6 w-6" />}
              title="Belum Ada Agenda Terjadwal"
              description="Jadwalkan RPL di menu Program & RPL, catat tindak lanjut konseling, atau klik Tambah Agenda BK di kanan atas."
              action={
                <button type="button" onClick={() => openCreateEventModal(cursorDate)} className={btnPrimary}>
                  Tambah Agenda BK
                </button>
              }
            />
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {visibleListEvents.map((item) => {
                const style = getItemVisualStyle(item);
                return (
                  <li
                    key={item.uidKey}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <button
                      type="button"
                      onClick={() => setDetailItem(item)}
                      className="min-w-0 flex-1 text-left focus:outline-none"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${style.chipCls}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${style.dotCls}`} />
                          <span>{style.label}</span>
                        </span>
                        {item.isExternalGoogle && (
                          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                            Google
                          </span>
                        )}
                        <span className="text-xs font-semibold text-[#0F766E] tabular-nums">
                          {formatDateHeadingId(item.startAt)} • {formatItemTimeLabel(item)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-semibold text-[#0F172A]">{item.title}</p>
                      {(item.location || item.description) && (
                        <p className="mt-0.5 line-clamp-1 text-xs text-[#475569]">
                          {item.location ? `${item.location} — ` : ''}
                          {item.description}
                        </p>
                      )}
                    </button>
                    <div className="flex items-center gap-2">
                      <StatusBadge tone={item.status === 'terlaksana' ? 'success' : 'neutral'}>
                        {item.status === 'terlaksana' ? 'Terlaksana' : item.metaBadge}
                      </StatusBadge>
                      <button
                        type="button"
                        onClick={() => setDetailItem(item)}
                        className={`${btnSecondary} px-2.5 py-1 text-xs`}
                      >
                        Detail
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}

      {/* ==================== MODAL DETAIL AGENDA ==================== */}
      <Modal
        open={Boolean(detailItem)}
        onClose={() => setDetailItem(null)}
        title="Detail Agenda & Pintasan"
        maxWidthClass="max-w-lg"
      >
        {detailItem && (() => {
          const style = getItemVisualStyle(detailItem);
          const sourceNav = getSourceTargetNav(detailItem.sourceTable, detailItem.category);
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${style.chipCls}`}>
                  <span className={`h-2 w-2 rounded-full ${style.dotCls}`} />
                  <span>{style.label}</span>
                </span>
                {detailItem.isExternalGoogle && (
                  <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">
                    Google
                  </span>
                )}
                <StatusBadge tone={detailItem.syncStatus === 'synced' ? 'success' : 'neutral'}>
                  {getSyncBadgeLabel(detailItem.syncStatus)}
                </StatusBadge>
              </div>

              <div>
                <h3 className="text-base font-bold text-[#0F172A]">{detailItem.title}</h3>
                <div className="mt-2 space-y-1 text-xs text-[#475569]">
                  <p className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>
                      {formatDateHeadingId(detailItem.startAt)} • {formatItemTimeLabel(detailItem)}
                    </span>
                  </p>
                  {detailItem.location && (
                    <p className="flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                      <span>{detailItem.location}</span>
                    </p>
                  )}
                </div>
              </div>

              {detailItem.description && (
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs whitespace-pre-line text-[#334155]">
                  {detailItem.description}
                </div>
              )}

              <div className="flex flex-wrap gap-2 border-t border-[#E2E8F0] pt-3">
                {sourceNav && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetailItem(null);
                      onNavigate(sourceNav.nav);
                    }}
                    className={btnPrimary}
                  >
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    <span>{sourceNav.label}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openExternalUrl(buildGoogleCalendarQuickAddUrl(detailItem))}
                  className={btnSecondary}
                >
                  <CalendarPlus className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Tambah ke Google Calendar (Tautan Cepat)</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleExportIcs({
                      uidKey: detailItem.uidKey,
                      label: detailItem.title,
                    })
                  }
                  className={btnSecondary}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Unduh .ics</span>
                </button>
              </div>

              {detailItem.id !== null && !detailItem.isExternalGoogle && (
                <div className="flex justify-end gap-2 border-t border-[#E2E8F0] pt-3">
                  <button
                    type="button"
                    onClick={() => openEditEventModal(detailItem)}
                    className={btnSecondary}
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit Agenda</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const targetId = detailItem.id;
                      if (!targetId) return;
                      await deleteCalendarEvent(db, targetId, true);
                      setDetailItem(null);
                      await loadCalendarData();
                      notify('info', 'Agenda dihapus dari kalender.');
                    }}
                    className={btnDanger}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Hapus</span>
                  </button>
                </div>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* ==================== MODAL TAMBAH / EDIT AGENDA BK ==================== */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editId ? 'Edit Agenda BK' : 'Tambah Agenda / Jadwal BK Baru'}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSaveAgenda} className="space-y-3.5">
          <div>
            <label htmlFor="cal-ev-title" className={labelCls}>Judul Agenda *</label>
            <input
              id="cal-ev-title"
              required
              className={inputCls}
              placeholder="Misal: Jadwal Pengisian AKPD Kelas XI / Rapat Kasus"
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="cal-ev-cat" className={labelCls}>Kategori Warna</label>
              <select
                id="cal-ev-cat"
                className={inputCls}
                value={evCategory}
                onChange={(e) => setEvCategory(e.target.value as 'umum' | 'asesmen')}
              >
                <option value="umum">Agenda Umum BK / Rapat (Abu-abu)</option>
                <option value="asesmen">Jadwal Asesmen AKPD / Instrumen (Oranye)</option>
              </select>
            </div>
            <div>
              <label htmlFor="cal-ev-loc" className={labelCls}>Tempat / Lokasi</label>
              <input
                id="cal-ev-loc"
                className={inputCls}
                placeholder="Ruang BK / Lab Komputer"
                value={evLocation}
                onChange={(e) => setEvLocation(e.target.value)}
              />
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#334155]">
            <input
              type="checkbox"
              checked={evAllDay}
              onChange={(e) => setEvAllDay(e.target.checked)}
              className="h-4 w-4 accent-[#0F766E]"
            />
            <span>Agenda sepanjang hari (tanpa jam spesifik)</span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="cal-ev-start" className={labelCls}>Tanggal Mulai *</label>
              <input
                id="cal-ev-start"
                type="date"
                required
                className={inputCls}
                value={evDate}
                onChange={(e) => {
                  setEvDate(e.target.value);
                  if (evEndDate < e.target.value) setEvEndDate(e.target.value);
                }}
              />
            </div>
            <div>
              <label htmlFor="cal-ev-end" className={labelCls}>Tanggal Selesai</label>
              <input
                id="cal-ev-end"
                type="date"
                className={inputCls}
                value={evEndDate}
                onChange={(e) => setEvEndDate(e.target.value)}
              />
            </div>
          </div>

          {!evAllDay && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="cal-ev-ts" className={labelCls}>Jam Mulai</label>
                <input
                  id="cal-ev-ts"
                  type="time"
                  className={inputCls}
                  value={evStartTime}
                  onChange={(e) => setEvStartTime(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="cal-ev-te" className={labelCls}>Jam Selesai</label>
                <input
                  id="cal-ev-te"
                  type="time"
                  className={inputCls}
                  value={evEndTime}
                  onChange={(e) => setEvEndTime(e.target.value)}
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="cal-ev-desc" className={labelCls}>Catatan / Deskripsi</label>
            <textarea
              id="cal-ev-desc"
              rows={3}
              className={inputCls}
              placeholder="Detail persiapan, peserta, atau catatan koordinasi..."
              value={evDesc}
              onChange={(e) => setEvDesc(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditorOpen(false)} className={btnSecondary}>
              Batal
            </button>
            <button type="submit" disabled={savingEvent} className={btnPrimary}>
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{savingEvent ? 'Menyimpan...' : 'Simpan Agenda'}</span>
            </button>
          </div>
        </form>
      </Modal>

      {/* ==================== MODAL HUBUNGKAN GOOGLE CALENDAR (2 METODE) ==================== */}
      <Modal
        open={googleModalOpen}
        onClose={() => setGoogleModalOpen(false)}
        title="Hubungkan Google Calendar"
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          {/* Status Koneksi Ringkas */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
            <div className="flex items-center gap-2.5">
              {integration?.connected ? (
                <Cloud className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
              ) : (
                <CloudOff className="h-5 w-5 text-[#64748B]" aria-hidden="true" />
              )}
              <div>
                <p className="font-bold text-[#0F172A]">
                  {integration?.connected
                    ? `Terhubung ke Akun Google (${integration.accountEmail || 'Aktif'})`
                    : integration?.mode === 'ical_link' && integration.icalUrl
                      ? 'Terhubung via Link iCal Google Calendar (Baca-Saja)'
                      : 'Google Calendar Belum Terhubung'}
                </p>
                <p className="text-[#475569]">
                  {integration?.lastSyncAt
                    ? `Sinkronisasi terakhir: ${integration.lastSyncAt.replace('T', ' ').slice(0, 19)}`
                    : 'Jadwal tetap berjalan 100% secara luring (offline-first).'}
                </p>
              </div>
            </div>
            {integration?.connected && (
              <button
                type="button"
                disabled={busyGoogle}
                onClick={async () => {
                  setBusyGoogle(true);
                  try {
                    const st = await disconnectGoogleCalendar();
                    setIntegration(st);
                    await loadCalendarData();
                    notify('info', 'Koneksi akun Google Calendar diputuskan.');
                  } finally {
                    setBusyGoogle(false);
                  }
                }}
                className={btnDanger}
              >
                <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Putuskan</span>
              </button>
            )}
          </div>

          {integration?.lastSyncError && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]">
              <strong>Kendala Terakhir:</strong> {integration.lastSyncError}
            </div>
          )}

          {/* Switcher 2 Metode */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setGoogleMethodTab('oauth')}
              className={`flex-1 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition ${
                googleMethodTab === 'oauth'
                  ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E]'
                  : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50'
              }`}
            >
              <span className="block font-bold">Metode 1: Credential Google (2 Arah)</span>
              <span className="mt-0.5 block text-[11px] font-normal opacity-85">
                Kirim jadwal RPL & Agenda BK ke Google Calendar dan tarik perubahan masuk.
              </span>
            </button>
            <button
              type="button"
              onClick={() => setGoogleMethodTab('ical')}
              className={`flex-1 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition ${
                googleMethodTab === 'ical'
                  ? 'border-[#0F766E] bg-[#F0FDFA] text-[#0F766E]'
                  : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50'
              }`}
            >
              <span className="block font-bold">Metode 2: Link iCal / Secret Address</span>
              <span className="mt-0.5 block text-[11px] font-normal opacity-85">
                Cepat tanpa verifikasi Google Cloud; tampilkan kalender Google secara baca-saja.
              </span>
            </button>
          </div>

          {/* METODE 1: CREDENTIAL GOOGLE OAUTH */}
          {googleMethodTab === 'oauth' && (
            <div className="space-y-3.5 rounded-xl border border-[#E2E8F0] p-4">
              <div>
                <label htmlFor="gcal-cred-src" className={labelCls}>
                  Sumber Credential Google Cloud Desktop OAuth
                </label>
                <select
                  id="gcal-cred-src"
                  className={inputCls}
                  value={credSource}
                  onChange={(e) => setCredSource(e.target.value as CalendarCredentialSource)}
                >
                  <option value="env">
                    Credential Bawaan Aplikasi {integration?.projectOauthAvailable ? '(Tersedia)' : '(Belum Diisi di .env)'}
                  </option>
                  <option value="url">Tautan / Link URL File credential.json (HTTPS)</option>
                  <option value="json">Unggah / Tempel Isi Berkas credentials.json</option>
                  <option value="manual">Isi Manual Client ID & Client Secret</option>
                </select>
              </div>

              {credSource === 'url' && (
                <div className="space-y-2">
                  <label htmlFor="gcal-cred-url" className={labelCls}>
                    Link URL File JSON Credential
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      id="gcal-cred-url"
                      type="url"
                      className={`${inputCls} flex-1`}
                      placeholder="https://.../credentials.json"
                      value={credUrl}
                      onChange={(e) => setCredUrl(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={busyGoogle || !credUrl.trim()}
                      onClick={async () => {
                        setBusyGoogle(true);
                        try {
                          const raw = await fetchCredentialUrlPreview(credUrl.trim());
                          setCredJson(raw);
                          await handleSaveOAuthConfig(false);
                        } catch (err) {
                          notify('error', err instanceof Error ? err.message : 'Gagal mengambil JSON dari tautan.');
                        } finally {
                          setBusyGoogle(false);
                        }
                      }}
                      className={btnSecondary}
                    >
                      <Link2 className="h-4 w-4" aria-hidden="true" />
                      <span>Ambil Link JSON</span>
                    </button>
                  </div>
                </div>
              )}

              {credSource === 'json' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="gcal-cred-json" className={labelCls}>
                      Isi Berkas credentials.json {integration?.hasCredentialJson ? '(Sudah Tersimpan Aman)' : ''}
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        const picked = await pickAndReadTextFile({
                          name: 'Google OAuth Credential JSON',
                          extensions: ['json'],
                        });
                        if (picked) {
                          setCredJson(picked.text);
                          notify('info', `Berkas "${picked.name}" siap disimpan.`);
                        }
                      }}
                      className={`${btnSecondary} px-2.5 py-1 text-xs`}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Pilih File JSON</span>
                    </button>
                  </div>
                  <textarea
                    id="gcal-cred-json"
                    rows={4}
                    className={`${inputCls} font-mono text-xs`}
                    placeholder='Tempel isi {"installed":{"client_id":"...","client_secret":"..."}}'
                    value={credJson}
                    onChange={(e) => setCredJson(e.target.value)}
                  />
                </div>
              )}

              {credSource === 'manual' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="gcal-cid" className={labelCls}>Client ID</label>
                    <input
                      id="gcal-cid"
                      className={inputCls}
                      placeholder="123456-abc.apps.googleusercontent.com"
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="gcal-csec" className={labelCls}>
                      Client Secret {integration?.hasClientSecret ? '(Tersimpan — kosongkan bila tetap)' : ''}
                    </label>
                    <input
                      id="gcal-csec"
                      type="password"
                      className={inputCls}
                      placeholder={integration?.hasClientSecret ? '••••••••' : 'Opsional sesuai tipe client'}
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="gcal-cal-id" className={labelCls}>Calendar ID</label>
                  <input
                    id="gcal-cal-id"
                    className={inputCls}
                    placeholder="primary"
                    value={calendarId}
                    onChange={(e) => setCalendarId(e.target.value)}
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#334155]">
                    <input
                      type="checkbox"
                      checked={autoSync}
                      onChange={(e) => setAutoSync(e.target.checked)}
                      className="h-4 w-4 accent-[#0F766E]"
                    />
                    <span>Kirim otomatis saat online (antrean offline aktif)</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 border-t border-[#E2E8F0] pt-3">
                <button
                  type="button"
                  disabled={busyGoogle}
                  onClick={() => void handleSaveOAuthConfig(false)}
                  className={btnSecondary}
                >
                  <span>Simpan Pengaturan</span>
                </button>
                <button
                  type="button"
                  disabled={busyGoogle}
                  onClick={() => void handleSaveOAuthConfig(true)}
                  className={btnPrimary}
                >
                  <Cloud className="h-4 w-4" aria-hidden="true" />
                  <span>{busyGoogle ? 'Memproses...' : 'Hubungkan Akun Google'}</span>
                </button>
                {integration?.connected && (
                  <button
                    type="button"
                    disabled={busyGoogle}
                    onClick={() => void handleSyncGoogleNow()}
                    className={btnPrimary}
                  >
                    <RefreshCw className={`h-4 w-4 ${busyGoogle ? 'animate-spin' : ''}`} aria-hidden="true" />
                    <span>Sinkronkan Sekarang</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* METODE 2: LINK ICAL / SECRET ADDRESS */}
          {googleMethodTab === 'ical' && (
            <div className="space-y-3.5 rounded-xl border border-[#E2E8F0] p-4">
              <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-3 text-xs leading-relaxed text-[#0F172A]">
                <p className="font-bold text-[#0F766E]">Cara Menyalin Link iCal Google Calendar (3 Langkah):</p>
                <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                  <li>Buka <strong>Google Calendar</strong> di peramban → klik ikon <strong>Setelan (gerigi)</strong> lalu pilih kalender Anda.</li>
                  <li>Gulir ke bagian <strong>Integrasikan kalender</strong> → salin URL pada <strong>Alamat rahasia dalam format iCal</strong>.</li>
                  <li>Tempel tautan <code>.ics</code> di bawah ini lalu klik <strong>Uji &amp; Sinkronkan</strong>.</li>
                </ol>
              </div>

              <div>
                <label htmlFor="gcal-ical-url" className={labelCls}>
                  Alamat Rahasia Format iCal (.ics)
                </label>
                <input
                  id="gcal-ical-url"
                  type="url"
                  className={inputCls}
                  placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
                  value={icalUrl}
                  onChange={(e) => setIcalUrl(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-3">
                <button
                  type="button"
                  onClick={() => void handleExportIcs()}
                  className={btnSecondary}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Ekspor Jadwal SI Guru BK (.ics)</span>
                </button>
                <button
                  type="button"
                  disabled={busyGoogle}
                  onClick={() => void handleSyncIcalNow()}
                  className={btnPrimary}
                >
                  <RefreshCw className={`h-4 w-4 ${busyGoogle ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{busyGoogle ? 'Menguji...' : 'Uji & Sinkronkan'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
