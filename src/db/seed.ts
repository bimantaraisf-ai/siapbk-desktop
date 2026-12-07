import { AKPD_BANK_SOAL } from '../data/bkInstruments';
import { isTauriRuntime, type SqlExecutor } from './client';

export async function seedDatabase(db: SqlExecutor): Promise<void> {
  const initialPinMarker = isTauriRuntime() ? 'encrypted:argon2id' : '';
  await db.execute(
    `INSERT OR IGNORE INTO school_settings (
      id, department_name, school_name, npsn, education_level,
      address, phone_email, principal_name, principal_nip,
      coordinator_name, counselor_name, counselor_nip,
      counselors_json, pin_hash, auto_lock_minutes, letter_counter
    ) VALUES (
      1, '', 'SMA Negeri 1 Nusantara', '', 'SMA',
      '', '', '', '',
      '', '', '',
      '[]', $1, 5, 0
    );`,
    [initialPinMarker],
  );

  const existing = await db.select<{ id: string; package_key?: string; statement: string }[]>(
    'SELECT id, package_key, statement FROM akpd_questions;',
  );
  const existingMap = new Map(existing.map((r) => [r.id, r]));

  const needsUpsert = AKPD_BANK_SOAL.filter((item) => {
    const found = existingMap.get(item.id);
    return !found || found.package_key !== item.packageKey || found.statement !== item.statement;
  });

  if (needsUpsert.length > 0) {
    const CHUNK = 50;
    for (let i = 0; i < needsUpsert.length; i += CHUNK) {
      const slice = needsUpsert.slice(i, i + CHUNK);
      const valuesSql: string[] = [];
      const binds: unknown[] = [];
      let p = 1;
      for (const item of slice) {
        valuesSql.push(`($${p},$${p + 1},$${p + 2},$${p + 3},$${p + 4},$${p + 5},$${p + 6},$${p + 7},$${p + 8},$${p + 9},$${p + 10})`);
        binds.push(
          item.id,
          item.packageKey,
          item.level,
          item.gradeLevel,
          item.domain,
          item.itemNumber,
          item.statement,
          item.skkpdAspect,
          item.defaultRplTopic,
          item.recommendedComponent,
          item.isCritical ? 1 : 0,
        );
        p += 11;
      }
      await db.execute(
        `INSERT INTO akpd_questions (
          id, package_key, level, grade_level, domain, item_number, statement,
          skkpd_aspect, default_rpl_topic, recommended_component, is_critical
        ) VALUES ${valuesSql.join(', ')}
        ON CONFLICT(id) DO UPDATE SET
          package_key = excluded.package_key,
          level = excluded.level,
          grade_level = excluded.grade_level,
          domain = excluded.domain,
          item_number = excluded.item_number,
          statement = excluded.statement,
          skkpd_aspect = excluded.skkpd_aspect,
          default_rpl_topic = excluded.default_rpl_topic,
          recommended_component = excluded.recommended_component,
          is_critical = excluded.is_critical;`,
        binds,
      );
    }
  }

  // Hapus butir placeholder lama jika tidak ada respons historis yang masih merujuknya.
  const staleRows = existing.filter((r) => !r.package_key);
  if (staleRows.length > 0) {
    const responses = await db.select<{ id: number }[]>('SELECT id FROM akpd_responses LIMIT 1;');
    if (responses.length === 0) {
      await db.execute(`DELETE FROM akpd_questions WHERE package_key = '';`);
    }
  }

  await db.execute(`INSERT OR IGNORE INTO calendar_integrations (id) VALUES (1);`);

  const existingCounselors = await db.select<{ id: string }[]>(
    'SELECT id FROM bk_counselors LIMIT 1;',
  );
  if (existingCounselors.length === 0) {
    const settingsRows = await db.select<
      {
        counselor_name?: string;
        counselor_nip?: string;
        coordinator_name?: string;
      }[]
    >('SELECT counselor_name, counselor_nip, coordinator_name FROM school_settings WHERE id = 1;');
    const st = settingsRows[0];
    const defaultName =
      (st?.counselor_name ?? '').trim() ||
      (st?.coordinator_name ?? '').trim() ||
      'Koordinator BK';
    const defaultNip = (st?.counselor_nip ?? '').trim();
    await db.execute(
      `INSERT OR IGNORE INTO bk_counselors (
        id, name, nip, role, phone, is_active
      ) VALUES ('counselor-default', $1, $2, 'koordinator', '', 1);`,
      [defaultName, defaultNip],
    );
  }
}
