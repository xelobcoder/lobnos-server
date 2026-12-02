import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     connection: vi.fn(),
     insert: vi.fn(),
     bootstrap: vi.fn(),
}));
vi.mock('./PatientPortalBootstrapper', () => ({ bootstrapPatientPortal: mocks.bootstrap }));
vi.mock('../../hooks/logger', () => ({ default: { error: vi.fn() } }));

import { recordPortalAudit } from './PatientPortalAudit';

describe('recordPortalAudit sign-in metadata', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          mocks.insert.mockResolvedValue(1);
          mocks.connection.mockReturnValue({ insert: mocks.insert });
          mocks.bootstrap.mockResolvedValue(mocks.connection);
     });

     it('persists IP, approximate location, and user-agent for sign-in events', async () => {
          await recordPortalAudit(5, {
               patientid: 42,
               actorType: 'patient',
               actorId: 42,
               action: 'login.success',
               ipAddress: '8.8.8.8',
               userAgent: 'Browser test',
               location: {
                    city: 'Accra',
                    region: 'Greater Accra',
                    country: 'Ghana',
                    countryCode: 'GH',
                    accuracyRadiusKm: 40,
               },
          });

          expect(mocks.connection).toHaveBeenCalledWith('patient_portal_audit');
          expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
               ip_address: '8.8.8.8',
               location_city: 'Accra',
               location_region: 'Greater Accra',
               location_country: 'Ghana',
               location_country_code: 'GH',
               location_accuracy_km: 40,
               user_agent: 'Browser test',
          }));
     });

     it('leaves location fields empty for audit events without a resolved sign-in location', async () => {
          await recordPortalAudit(5, { actorType: 'staff', action: 'results.view', ipAddress: '8.8.8.8' });

          expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
               ip_address: '8.8.8.8',
               location_city: null,
               location_country: null,
               user_agent: null,
          }));
     });
});
