import type { Knex } from 'knex';
import { phoneContactsTable } from '../../registration/PatientPhoneContacts';
import { normalizeSmsPhone } from './SmsMessageMetrics';

export type PatientSmsContact = {
     position: number;
     phone: string;
     relationship: string;
     contactName: string | null;
};

export type PatientSmsRecipientOptions = {
     primaryPhone: string | null;
     contacts: PatientSmsContact[];
};

export async function getPatientSmsRecipientOptions(db: Knex, patientId: number): Promise<PatientSmsRecipientOptions> {
     const patient = await db('new_patients').where({ patientid: patientId })
          .first('mobile_number', 'contactpointer');
     if (!patient) throw new Error('Patient record not found');
     const primaryPhone = patient.contactpointer === 'relative' ? null : normalizeSmsPhone(patient.mobile_number);
     const contacts = await db(phoneContactsTable).where({ patient_id: patientId }).orderBy('position')
          .select('position', 'phone', 'relationship', 'contact_name');
     return {
          primaryPhone,
          contacts: contacts.flatMap((contact: any) => {
               const phone = normalizeSmsPhone(contact.phone);
               return phone ? [{
                    position: Number(contact.position),
                    phone,
                    relationship: String(contact.relationship || 'other').trim() || 'other',
                    contactName: String(contact.contact_name || '').replace(/\s+/g, ' ').trim() || null,
               }] : [];
          }),
     };
}

export async function resolvePatientSmsRecipient(
     db: Knex,
     patientId: number,
     recipientPosition?: number,
) {
     const options = await getPatientSmsRecipientOptions(db, patientId);
     if (options.primaryPhone) {
          return recipientPosition === undefined
               ? { phone: options.primaryPhone, position: null, relationship: 'self', contactName: null }
               : null;
     }
     if (recipientPosition === undefined) return null;
     return options.contacts.find(contact => contact.position === recipientPosition) || null;
}
