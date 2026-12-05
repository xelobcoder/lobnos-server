import { describe, expect, it } from 'vitest';
import { memorySmsDb } from './testing/MemorySmsDb';
import { getPatientSmsRecipientOptions, resolvePatientSmsRecipient } from './PatientSmsRecipients';

describe('saved patient SMS recipient options', () => {
     it('resolves an explicitly selected associated contact without treating its owner as the patient', async () => {
          const db = memorySmsDb();
          await db('new_patients').insert([
               { patientid: 1, mobile_number: null, contactpointer: 'relative' },
               { patientid: 2, mobile_number: '0241234567', contactpointer: 'self' },
          ]);
          await db('patient_phone_contacts').insert({
               patient_id: 1, position: 0, phone: '0241234567', relationship: 'brother', contact_name: 'Kwame',
          });

          const options = await getPatientSmsRecipientOptions(db as any, 1);
          const recipient = await resolvePatientSmsRecipient(db as any, 1, 0);

          expect(options.primaryPhone).toBeNull();
          expect(options.contacts).toEqual([{ position: 0, phone: '0241234567', relationship: 'brother', contactName: 'Kwame' }]);
          expect(recipient).toMatchObject({ position: 0, phone: '0241234567', relationship: 'brother' });
     });

     it('uses a valid primary number by default and rejects a selected contact while it is available', async () => {
          const db = memorySmsDb();
          await db('new_patients').insert({ patientid: 1, mobile_number: '0241234567', contactpointer: 'self' });
          await db('patient_phone_contacts').insert({
               patient_id: 1, position: 2, phone: '0247654321', relationship: 'spouse', contact_name: 'Ama',
          });

          await expect(resolvePatientSmsRecipient(db as any, 1)).resolves.toMatchObject({
               position: null, phone: '0241234567', relationship: 'self',
          });
          await expect(resolvePatientSmsRecipient(db as any, 1, 2)).resolves.toBeNull();
     });

     it('does not resolve a missing or invalid associated-contact selection', async () => {
          const db = memorySmsDb();
          await db('new_patients').insert({ patientid: 1, mobile_number: null, contactpointer: 'relative' });
          await db('patient_phone_contacts').insert({
               patient_id: 1, position: 2, phone: 'invalid', relationship: 'other', contact_name: 'Relative',
          });

          await expect(resolvePatientSmsRecipient(db as any, 1)).resolves.toBeNull();
          await expect(resolvePatientSmsRecipient(db as any, 1, 2)).resolves.toBeNull();
     });
});
