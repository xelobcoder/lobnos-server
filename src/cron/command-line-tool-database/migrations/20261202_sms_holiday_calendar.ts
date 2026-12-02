import type { Knex } from 'knex';
import { ensureSmsHolidaySchema } from '../../../models/application/sms/SmsHolidaySchema';

export const up = (db: Knex) => ensureSmsHolidaySchema(db);
export async function down(_db: Knex): Promise<void> {
     // Keep holiday campaign definitions and queue relationships as delivery evidence.
}
