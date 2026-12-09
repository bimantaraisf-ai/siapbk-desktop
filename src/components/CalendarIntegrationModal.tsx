import { useEffect, useState } from 'react';
import { Cloud, CloudOff, Download, Link2, RefreshCw, Unlink, Upload } from 'lucide-react';
import {
  Modal,
  btnDanger,
  btnPrimary,
  btnSecondary,
  inputCls,
  labelCls,
} from './ui';
import { isTauriRuntime } from '../db/client';
import { formatInvokeError } from '../lib/db';
import {
  connectGoogleCalendar,
  disconnectGoogleCalendar,
  fetchCredentialUrlPreview,
  saveCalendarIntegration,
  syncIcalFeed,
} from '../lib/calendar';
import { pickAndReadTextFile } from '../lib/files';
import type { CalendarCredentialSource, CalendarIntegrationStatus } from '../types/models';

export function CalendarIntegrationModal({
  open,
  onClose,
  integration,
  busy,
  onBusyChange,
  onIntegrationChange,
  onReloadCalendar,
  onSyncNow,
  onExportIcs,
  notify,
  isDemoMode = false,
}: {
  open: boolean;
  onClose: () => void;
  integration: CalendarIntegrationStatus | null;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onIntegrationChange: (status: CalendarIntegrationStatus) => void;
  onReloadCalendar: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  onExportIcs: () => Promise<void>;
  notify: (tone: 'success' | 'error' | 'info', text: string) => void;
  isDemoMode?: boolean;
}) {
  const [googleMethodTab, setGoogleMethodTab] = useState<'oauth' | 'ical'>('oauth');
  const [credSource, setCredSource] = useState<CalendarCredentialSource>('env');
  const [credUrl, setCredUrl] = useState('');
  const [credJson, setCredJson] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [calendarId, setCalendarId] = useState('primary');
  const [icalUrl, setIcalUrl] = useState('');
  const [autoSync, setAutoSync] = useState(false);

  useEffect(() => {
    if (!integration) return;
    setGoogleMethodTab(integration.mode === 'ical_link' ? 'ical' : 'oauth');
    setCredSource(integration.credentialSource);
    setCredUrl(integration.credentialUrl);
    setClientId(integration.clientId);
    setCalendarId(integration.calendarId || 'primary');
    setIcalUrl(integration.icalUrl);
    setAutoSync(integration.autoSyncEnabled);
  }, [integration, open]);

  async function handleSaveOAuthConfig(connectAfter = false) {
    if (isDemoMode) {
      notify('info', 'Integrasi Google Calendar & iCal dinonaktifkan di Mode Demo.');
      return;
    }
    if (!isTauriRuntime()) {
      notify('info', 'Koneksi Google Calendar hanya aktif pada aplikasi desktop SI Guru BK.');
      return;
    }
    onBusyChange(true);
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
      onIntegrationChange(savedStatus);
      setClientSecret('');
      if (connectAfter) {
        const linked = await connectGoogleCalendar();
        onIntegrationChange(linked);
        notify('success', `Akun Google Calendar (${linked.accountEmail || 'terhubung'}) berhasil ditautkan.`);
      } else {
        notify('success', 'Konfigurasi credential Google Calendar berhasil disimpan aman.');
      }
      await onReloadCalendar();
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyimpan atau menautkan Google Calendar.'));
    } finally {
      onBusyChange(false);
    }
  }

  async function handleSyncIcalNow() {
    if (isDemoMode) {
      notify('info', 'Integrasi Google Calendar & iCal dinonaktifkan di Mode Demo.');
      return;
    }
    if (!isTauriRuntime()) {
      notify('info', 'Penarikan link iCal hanya tersedia pada aplikasi desktop SI Guru BK.');
      return;
    }
    if (!icalUrl.trim()) {
      notify('error', 'Tempelkan alamat rahasia format .ics dari Google Calendar terlebih dahulu.');
      return;
    }
    onBusyChange(true);
    try {
      await saveCalendarIntegration({
        mode: 'ical_link',
        icalUrl: icalUrl.trim(),
        credentialSource: credSource,
        calendarId: calendarId.trim() || 'primary',
        autoSyncEnabled: autoSync,
      });
      const res = await syncIcalFeed(icalUrl.trim());
      onIntegrationChange(res.status);
      await onReloadCalendar();
      notify('success', res.message);
    } catch (err) {
      notify('error', formatInvokeError(err, 'Gagal menyinkronkan link iCal.'));
    } finally {
      onBusyChange(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Hubungkan Google Calendar"
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        {isDemoMode && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <strong>Mode Demo Aktif:</strong> Integrasi Google Calendar &amp; iCal dinonaktifkan di Mode Demo.
          </div>
        )}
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
              disabled={busy || isDemoMode}
              onClick={async () => {
                onBusyChange(true);
                try {
                  const st = await disconnectGoogleCalendar();
                  onIntegrationChange(st);
                  await onReloadCalendar();
                  notify('info', 'Koneksi akun Google Calendar diputuskan.');
                } finally {
                  onBusyChange(false);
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
                    disabled={busy || isDemoMode || !credUrl.trim()}
                    onClick={async () => {
                      onBusyChange(true);
                      try {
                        const raw = await fetchCredentialUrlPreview(credUrl.trim());
                        setCredJson(raw);
                        await handleSaveOAuthConfig(false);
                      } catch (err) {
                        notify('error', formatInvokeError(err, 'Gagal mengambil JSON dari tautan.'));
                      } finally {
                        onBusyChange(false);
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
                disabled={busy || isDemoMode}
                onClick={() => void handleSaveOAuthConfig(false)}
                className={btnSecondary}
              >
                <span>Simpan Pengaturan</span>
              </button>
              <button
                type="button"
                disabled={busy || isDemoMode}
                onClick={() => void handleSaveOAuthConfig(true)}
                className={btnPrimary}
              >
                <Cloud className="h-4 w-4" aria-hidden="true" />
                <span>{busy ? 'Memproses...' : 'Hubungkan Akun Google'}</span>
              </button>
              {integration?.connected && (
                <button
                  type="button"
                  disabled={busy || isDemoMode}
                  onClick={() => void onSyncNow()}
                  className={btnPrimary}
                >
                  <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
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
                onClick={() => void onExportIcs()}
                className={btnSecondary}
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Ekspor Jadwal SI Guru BK (.ics)</span>
              </button>
              <button
                type="button"
                disabled={busy || isDemoMode}
                onClick={() => void handleSyncIcalNow()}
                className={btnPrimary}
              >
                <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{busy ? 'Menguji...' : 'Uji & Sinkronkan'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
