import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ required: vi.fn(), create: vi.fn() }));
vi.mock('../../models/application/appsettings/appset', () => ({
     default: class { getRegistrationContactRequirement = mocks.required; },
}));
vi.mock('../../models/registration/registration', () => ({
     default: class { static addNewPatient = mocks.create; },
     LinkedContactError: class extends Error {},
     PatientPrimaryContactInUseError: class extends Error {},
}));

import { addNewPatient } from './registrationHandlers';

describe('registration contact enforcement', () => {
     const actor = { employeeid: 3, tenantId: 42, role: 'admin' };
     const res = () => ({ status: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() });

     beforeEach(() => {
          vi.clearAllMocks();
          mocks.create.mockResolvedValue(undefined);
     });

     it('rejects a registration without the selected primary contact when required', async () => {
          mocks.required.mockResolvedValue(true);
          const response = res();
          const request = { authUser: actor, body: { contact_pointer: 'self', mobile_number: '' } };
          await addNewPatient(request as any, response as any);
          expect(mocks.required).toHaveBeenCalledWith(42);
          expect(response.status).toHaveBeenCalledWith(400);
          expect(mocks.create).not.toHaveBeenCalled();
     });

     it('allows a registration without a phone when optional', async () => {
          mocks.required.mockResolvedValue(false);
          const response = res();
          const request = { authUser: actor, body: { contact_pointer: 'self', mobile_number: '' } };
          await addNewPatient(request as any, response as any);
          expect(mocks.create).toHaveBeenCalledWith(42, request, response);
     });

     it('accepts a representative primary contact when required', async () => {
          mocks.required.mockResolvedValue(true);
          const response = res();
          const request = { authUser: actor, body: {
               contact_pointer: 'relative', contact_relationship: 'mother',
               relativecontactnumber: '0201234567', relativecontactname: 'Representative',
          } };
          await addNewPatient(request as any, response as any);
          expect(mocks.create).toHaveBeenCalledWith(42, request, response);
     });

     it('does not register when the facility policy cannot be loaded', async () => {
          mocks.required.mockRejectedValue(new Error('database unavailable'));
          const response = res();
          await addNewPatient({ authUser: actor, body: {} } as any, response as any);
          expect(response.status).toHaveBeenCalledWith(500);
          expect(mocks.create).not.toHaveBeenCalled();
     });
});
