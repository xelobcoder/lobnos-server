import { Knex } from 'knex';

/** Recovery/password replacement must remove a potentially compromised alternate credential. */
export async function revokePatientGoogle(trx: Knex.Transaction, patientid: number): Promise<void> {
     // Existing installations may not have opted into the Google migration yet.
     if (await trx.schema.hasTable('patient_portal_google_identities')) {
          await trx('patient_portal_google_identities').where({ patientid }).del();
     }
}
