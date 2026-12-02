import type { Knex } from 'knex';

/**
 * Holiday definitions and their single durable campaign occurrence are tenant-local.
 * The linked SMS job remains the only source of truth for recipient delivery state.
 */
export async function ensureSmsHolidaySchema(db: Knex): Promise<void> {
     if (!(await db.schema.hasTable('sms_holiday_campaigns'))) {
          await db.schema.createTable('sms_holiday_campaigns', table => {
               table.increments('id').primary();
               table.string('name', 100).notNullable();
               table.date('holiday_date').notNullable();
               table.string('local_send_time', 5).notNullable();
               table.string('timezone', 64).notNullable();
               table.string('audience_mode', 16).notNullable();
               table.bigInteger('template_id').unsigned().nullable();
               table.text('custom_body').nullable();
               table.string('mode', 16).notNullable();
               table.string('status', 20).notNullable().defaultTo('draft');
               table.integer('created_by').unsigned().notNullable();
               table.integer('branch_id').unsigned().nullable();
               table.dateTime('created_at').notNullable().defaultTo(db.fn.now());
               table.dateTime('updated_at').notNullable().defaultTo(db.fn.now());
               table.index(['holiday_date', 'status'], 'idx_sms_holiday_date_status');
               table.index(['branch_id', 'created_by'], 'idx_sms_holiday_owner');
          });
     }

     if (!(await db.schema.hasTable('sms_holiday_selected_patients'))) {
          await db.schema.createTable('sms_holiday_selected_patients', table => {
               table.increments('id').primary();
               table.integer('holiday_id').unsigned().notNullable();
               table.integer('patient_id').unsigned().notNullable();
               table.unique(['holiday_id', 'patient_id'], 'uq_sms_holiday_patient');
               table.index(['patient_id'], 'idx_sms_holiday_patient');
          });
     }

     if (!(await db.schema.hasTable('sms_holiday_occurrences'))) {
          await db.schema.createTable('sms_holiday_occurrences', table => {
               table.increments('id').primary();
               table.integer('holiday_id').unsigned().notNullable().unique('uq_sms_holiday_occurrence');
               table.bigInteger('job_id').unsigned().nullable().unique('uq_sms_holiday_job');
               table.string('request_key', 36).notNullable().unique('uq_sms_holiday_request');
               table.string('state', 20).notNullable();
               table.dateTime('created_at').notNullable().defaultTo(db.fn.now());
               table.dateTime('updated_at').notNullable().defaultTo(db.fn.now());
          });
     }
}
