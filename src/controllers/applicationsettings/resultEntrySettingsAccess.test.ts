import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: vi.fn(), getSettings: vi.fn(), updateSettings: vi.fn(), getManagerIds: vi.fn(), updateManagerIds: vi.fn() }));
vi.mock('../../LobnosAuth/user', () => ({
     default: class { getUserRole = mocks.role; },
}));
vi.mock('../../models/application/appsettings/result-settings/resultSettings', () => ({
     default: class {
          static getResultEntrySettings = mocks.getSettings;
          static updateResultEntrySettings = mocks.updateSettings;
          static getManagerApprovalTestIds = mocks.getManagerIds;
          static updateManagerApprovalTestIds = mocks.updateManagerIds;
     },
}));
vi.mock('../../models/application/appsettings/appset', () => ({ default: class {} }));
vi.mock('../../models/application/Tax', () => ({ default: class {} }));
vi.mock('../../database/TiifuWorkingClass', () => ({ TiifuWorkingClass: class {} }));
vi.mock('../../hooks/logger', () => ({ default: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../../hooks/helper', () => ({ responseError: vi.fn(), customError: vi.fn() }));
vi.mock('../../models/application/appsettings/billingLayout', () => ({ isBillingLayout: vi.fn() }));
vi.mock('../../models/billing/multi/initCustomerBilling', () => ({ CustomerBillingInit: class {} }));
vi.mock('../../models/billing/billing-new-client-multi', () => ({ SubmitCustomerBilling: vi.fn() }));
vi.mock('../../models/billing/multi/customerBillingCheckout', () => ({ CustomerBillingCheckout: class {} }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: vi.fn() }));
vi.mock('../../database/interface', () => ({ categoryColumnMapper: {}, smsTemplatePlaceholdersOptions: {} }));

import { resultEntrySettingsHandler, resultEntrySettingsUpdateHandler, managerApprovalTestIdsHandler, updateManagerApprovalTestIdsHandler } from './handler';
import { customError } from '../../hooks/helper';
import { getAuthUser } from '../../middleware/authority';

function response() {
     const res = { send: vi.fn(), status: vi.fn() } as any;
     res.status.mockReturnValue(res);
     return res;
}

beforeEach(() => {
     vi.clearAllMocks();
     mocks.role.mockResolvedValue('sonographer');
     vi.mocked(getAuthUser).mockReturnValue({ tenantId: 1, employeeid: 7, role: 'sonographer' } as any);
     mocks.getSettings.mockResolvedValue({ minimumResultValidation: 1, maximumResultValidation: 2 });
     mocks.updateSettings.mockResolvedValue(true);
     mocks.getManagerIds.mockResolvedValue([3, 5]);
     mocks.updateManagerIds.mockResolvedValue([3, 5]);
});

describe('result-entry settings access', () => {
     it('allows sonographers to read the approval limits needed for ultrasound review', async () => {
          const res = response();
          await resultEntrySettingsHandler({ query: { tenantId: 1 } } as any, res);
          expect(res.send).toHaveBeenCalledWith({ result: { minimumResultValidation: 1, maximumResultValidation: 2 } });
          expect(mocks.getSettings).toHaveBeenCalledWith(1);
     });

     it('does not allow sonographers to change result-entry settings', async () => {
          const res = response();
          await resultEntrySettingsUpdateHandler({ query: { tenantId: 1 }, body: {} } as any, res);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 403, res);
          expect(mocks.updateSettings).not.toHaveBeenCalled();
     });

     it('rejects settings access outside the authenticated tenant', async () => {
          const res = response();
          await resultEntrySettingsHandler({ query: { tenantId: 2 } } as any, res);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 403, res);
          expect(mocks.getSettings).not.toHaveBeenCalled();
     });

     it('allows a manager to read and replace only the selected manager-approval test IDs', async () => {
          vi.mocked(getAuthUser).mockReturnValue({ tenantId: 1, employeeid: 7, role: 'manager' } as any);
          const getResponse = response();
          await managerApprovalTestIdsHandler({ query: { tenantId: 1 } } as any, getResponse);
          expect(getResponse.send).toHaveBeenCalledWith({ testIds: [3, 5] });
          const putResponse = response();
          await updateManagerApprovalTestIdsHandler({ query: { tenantId: 1 }, body: { testIds: [3, 5], expectedTestIds: [3] } } as any, putResponse);
          expect(mocks.updateManagerIds).toHaveBeenCalledWith(1, [3, 5], [3]);
          expect(putResponse.send).toHaveBeenCalledWith({ testIds: [3, 5] });
     });

     it('denies scientists from reading or writing selected manager approval configuration', async () => {
          const getResponse = response(), putResponse = response();
          await managerApprovalTestIdsHandler({ query: { tenantId: 1 } } as any, getResponse);
          await updateManagerApprovalTestIdsHandler({ query: { tenantId: 1 }, body: { testIds: [] } } as any, putResponse);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 403, getResponse);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 403, putResponse);
          expect(mocks.getManagerIds).not.toHaveBeenCalled();
          expect(mocks.updateManagerIds).not.toHaveBeenCalled();
     });

     it('rejects malformed configuration payloads and mismatched facilities', async () => {
          vi.mocked(getAuthUser).mockReturnValue({ tenantId: 1, employeeid: 7, role: 'admin' } as any);
          const invalid = response();
          await updateManagerApprovalTestIdsHandler({ query: { tenantId: 1 }, body: { testIds: ['3'] } } as any, invalid);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 400, invalid);
          const mismatched = response();
          await managerApprovalTestIdsHandler({ query: { tenantId: 2 } } as any, mismatched);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 403, mismatched);
     });

     it('requires an optimistic snapshot and returns conflict when the selection changed', async () => {
          vi.mocked(getAuthUser).mockReturnValue({ tenantId: 1, employeeid: 7, role: 'manager' } as any);
          const invalid = response();
          await updateManagerApprovalTestIdsHandler({ query: { tenantId: 1 }, body: { testIds: [] } } as any, invalid);
          expect(customError).toHaveBeenCalledWith(expect.any(String), 400, invalid);
          mocks.updateManagerIds.mockRejectedValue(Object.assign(new Error('Reload'), { statusCode: 409, code: 'MANAGER_APPROVAL_SETTINGS_CONFLICT' }));
          const conflict = response();
          await updateManagerApprovalTestIdsHandler({ query: { tenantId: 1 }, body: { testIds: [5], expectedTestIds: [] } } as any, conflict);
          expect(conflict.status).toHaveBeenCalledWith(409);
          expect(conflict.send).toHaveBeenCalledWith(expect.objectContaining({ code: 'MANAGER_APPROVAL_SETTINGS_CONFLICT' }));
     });

     it('reports malformed stored policy on both settings operations', async () => {
          vi.mocked(getAuthUser).mockReturnValue({ tenantId: 1, employeeid: 7, role: 'manager' } as any);
          const invalid = Object.assign(new Error('Invalid policy'), { code: 'INVALID_MANAGER_APPROVAL_POLICY' });
          mocks.getManagerIds.mockRejectedValue(invalid);
          mocks.updateManagerIds.mockRejectedValue(invalid);
          const getResponse = response(), putResponse = response();
          await managerApprovalTestIdsHandler({ query: { tenantId: 1 } } as any, getResponse);
          await updateManagerApprovalTestIdsHandler({ query: { tenantId: 1 }, body: { testIds: [], expectedTestIds: [] } } as any, putResponse);
          for (const res of [getResponse, putResponse]) {
               expect(res.status).toHaveBeenCalledWith(503);
               expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_MANAGER_APPROVAL_POLICY' }));
          }
     });
});
