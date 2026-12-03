import { describe, expect, it } from 'vitest';
import { hasPrimaryRegistrationContact, isRegistrationContactMissing } from './registrationContactPolicy';

describe('registration primary contact policy', () => {
     it('checks the patient phone when the patient owns the contact', () => {
          expect(hasPrimaryRegistrationContact({ contact_pointer: 'self', mobile_number: '0241234567' })).toBe(true);
          expect(hasPrimaryRegistrationContact({ contact_pointer: 'self', mobile_number: '   ' })).toBe(false);
     });

     it('checks the representative phone when a relative owns the contact', () => {
          expect(hasPrimaryRegistrationContact({ contact_pointer: 'relative', mobile_number: '0241234567' })).toBe(false);
          expect(hasPrimaryRegistrationContact({ contact_pointer: 'relative', relativecontactnumber: '0201234567' })).toBe(true);
     });

     it('rejects a missing primary contact only when the facility requires one', () => {
          expect(isRegistrationContactMissing(true, { contact_pointer: 'self' })).toBe(true);
          expect(isRegistrationContactMissing(false, { contact_pointer: 'self' })).toBe(false);
          expect(isRegistrationContactMissing(true, { contact_pointer: 'relative', relativecontactnumber: '0201234567' })).toBe(false);
     });
});
