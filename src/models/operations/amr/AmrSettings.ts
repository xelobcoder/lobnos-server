import type { Knex } from 'knex';
import { up as migrateAmrEnabled } from '../../../cron/command-line-tool-database/migrations/20261207_amr_enabled';

export async function isAmrEnabled(db: Knex | Knex.Transaction, lock = false): Promise<boolean> {
     let query = db('applicationsettings').where({ keyid: 1 });
     if (lock) query = query.forUpdate();
     const settings = await query.first();
     if (!settings) throw new Error('Application settings are unavailable');
     if (settings.amrEnabled == null) return true;
     const value = Number(settings.amrEnabled);
     if (value !== 0 && value !== 1) throw new Error('Invalid AMR configuration');
     return value === 1;
}

export async function setAmrEnabled(db: Knex, enabled: boolean): Promise<void> {
     await migrateAmrEnabled(db);
     await db.transaction(async trx => {
          const settings = await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first('keyid');
          if (!settings) throw Object.assign(new Error('Application settings must be initialized first'), { statusCode: 409 });
          await trx('applicationsettings').where({ keyid: 1 }).update({ amrEnabled: enabled ? 1 : 0 });
     });
}
