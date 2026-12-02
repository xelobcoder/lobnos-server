import { expect, it, vi } from 'vitest';
import { ensureSmsHolidaySchema } from './SmsHolidaySchema';

it('creates the holiday configuration, selected audience, and unique occurrence/job link idempotently', async () => {
     const existing = new Set<string>();
     const creates: string[] = [];
     const chain: any = {};
     for (const method of ['primary', 'notNullable', 'nullable', 'defaultTo', 'unsigned', 'unique']) chain[method] = vi.fn(() => chain);
     const table: any = {};
     for (const method of ['increments', 'string', 'date', 'bigInteger', 'text', 'integer', 'dateTime']) {
          table[method] = vi.fn(() => chain);
     }
     table.index = vi.fn(() => table);
     table.unique = vi.fn(() => table);
     const db: any = () => ({});
     db.fn = { now: vi.fn(() => 'NOW') };
     db.schema = {
          hasTable: vi.fn(async (name: string) => existing.has(name)),
          createTable: vi.fn(async (name: string, callback: (builder: any) => void) => {
               creates.push(name);
               callback(table);
               existing.add(name);
          }),
     };

     await ensureSmsHolidaySchema(db);
     await ensureSmsHolidaySchema(db);
     expect(creates).toEqual([
          'sms_holiday_campaigns',
          'sms_holiday_selected_patients',
          'sms_holiday_occurrences',
     ]);
     expect(table.unique).toHaveBeenCalledWith(['holiday_id', 'patient_id'], 'uq_sms_holiday_patient');
     expect(chain.unique).toHaveBeenCalledWith('uq_sms_holiday_occurrence');
     expect(chain.unique).toHaveBeenCalledWith('uq_sms_holiday_job');
});
