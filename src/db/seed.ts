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

  for (const item of AKPD_BANK_SOAL) {
    await db.execute(
      `INSERT OR IGNORE INTO akpd_questions (
        id, level, domain, item_number, statement,
        skkpd_aspect, default_rpl_topic, recommended_component, is_critical
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);`,
      [
        item.id,
        item.level,
        item.domain,
        item.itemNumber,
        item.statement,
        item.skkpdAspect,
        item.defaultRplTopic,
        item.recommendedComponent,
        item.isCritical ? 1 : 0,
      ],
    );
  }
}
