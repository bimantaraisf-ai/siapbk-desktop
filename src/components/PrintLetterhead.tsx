import type { SchoolSettings } from '../types/models';

const SAFE_LOGO_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,/i;

export function PrintLetterhead({
  settings,
  compact = false,
}: {
  settings: SchoolSettings;
  compact?: boolean;
}) {
  const line1 = (settings.institution_header_line1 ?? '').trim();
  const line2 =
    (settings.institution_header_line2 ?? '').trim() ||
    (settings.department_name ?? '').trim();
  const rawLeftLogo = (settings.logo_left_data_url ?? '').trim();
  const rawRightLogo =
    (settings.logo_right_data_url ?? '').trim() || (settings.logo_base64 ?? '').trim();
  const leftLogo = SAFE_LOGO_DATA_URL_RE.test(rawLeftLogo) ? rawLeftLogo : '';
  const rightLogo = SAFE_LOGO_DATA_URL_RE.test(rawRightLogo) ? rawRightLogo : '';
  const contactLine =
    [
      (settings.school_phone ?? '').trim() ? `Telp. ${settings.school_phone?.trim()}` : '',
      (settings.school_email ?? '').trim() ? `Email: ${settings.school_email?.trim()}` : '',
      (settings.school_website ?? '').trim(),
    ]
      .filter(Boolean)
      .join(' • ') || (settings.phone_email ?? '').trim();

  const logoSize = compact ? 'h-12 w-12' : 'h-16 w-16';

  return (
    <header className="mb-4">
      <div className="flex items-center gap-3">
        <div className={`flex ${logoSize} shrink-0 items-center justify-center`}>
          {leftLogo ? (
            <img
              src={leftLogo}
              alt="Logo Instansi"
              className={`${logoSize} object-contain`}
            />
          ) : null}
        </div>
        <div className="flex-1 text-center text-[#0F172A]">
          {line1 && (
            <p className="text-[11px] font-bold uppercase tracking-wide">{line1}</p>
          )}
          {line2 && (
            <p className="text-[11px] font-bold uppercase tracking-wide">{line2}</p>
          )}
          <h2 className={compact ? 'text-sm font-extrabold uppercase' : 'text-base font-extrabold uppercase'}>
            {settings.school_name || 'SATUAN PENDIDIKAN'}
          </h2>
          {settings.npsn && (
            <p className="text-[10px] font-semibold text-[#334155]">
              NPSN: {settings.npsn}
            </p>
          )}
          {settings.address && (
            <p className="text-[10px] text-[#334155]">{settings.address}</p>
          )}
          {contactLine && (
            <p className="text-[10px] text-[#475569]">{contactLine}</p>
          )}
        </div>
        <div className={`flex ${logoSize} shrink-0 items-center justify-center`}>
          {rightLogo ? (
            <img
              src={rightLogo}
              alt="Logo Sekolah"
              className={`${logoSize} object-contain`}
            />
          ) : null}
        </div>
      </div>
      <div className="mt-2.5 border-b-[3px] border-[#0F172A]" />
      <div className="mt-0.5 border-b border-[#0F172A]" />
    </header>
  );
}
