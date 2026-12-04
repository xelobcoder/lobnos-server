import { Knex } from 'knex';

/** Google subjects and one-time challenges are scoped to the facility database. */
export async function up(knex: Knex): Promise<void> {
     if (!(await knex.schema.hasTable('patient_portal_google_identities'))) {
          await knex.schema.createTable('patient_portal_google_identities', table => {
               table.increments('id').primary();
               table.integer('patientid').unsigned().notNullable().unique('uq_portal_google_patient');
               table.string('subject_hash', 64).notNullable().unique('uq_portal_google_subject');
               table.dateTime('created_at').notNullable();
          });
     }
     if (!(await knex.schema.hasTable('patient_portal_google_challenges'))) {
          await knex.schema.createTable('patient_portal_google_challenges', table => {
               table.string('challenge_hash', 64).primary();
               table.string('nonce_hash', 64).notNullable();
               table.string('purpose', 10).notNullable();
               table.integer('patientid').unsigned().nullable();
               table.integer('session_version').unsigned().nullable();
               table.dateTime('expires_at').notNullable().index('idx_portal_google_challenge_expiry');
          });
     }
}

export async function down(knex: Knex): Promise<void> {
     await knex.schema.dropTableIfExists('patient_portal_google_challenges');
     await knex.schema.dropTableIfExists('patient_portal_google_identities');
}
