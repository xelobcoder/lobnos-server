import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';

const mocks = vi.hoisted(() => ({ actor: vi.fn(), preview: vi.fn(), access: vi.fn(), settings: vi.fn() }));
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: mocks.actor }));
vi.mock('../../models/operations/LabAccessPolicy', () => ({ assertLabTestAccess: mocks.access, controlsFail: (message: string, statusCode: number) => { throw Object.assign(new Error(message), { statusCode }); } }));
vi.mock('../../models/result/resultPrint', () => ({ default: class { previewReport = mocks.preview; } }));
vi.mock('../../models/application/appsettings/appset', () => ({ default: class { getAllAppSettings = mocks.settings; } }));
vi.mock('../../hooks/helper', () => ({
     customError: (message: string, status: number, res: any) => res.status(status).send({ message }),
     responseError: (res: any) => res.status(500).send({ message: 'Error' }),
}));

import KnexConnection from '../../database/KnexConnections';
import { previewReport } from './handlers';

let fixture: ReturnType<typeof accountingSqlDatabase>;
function response() {
     const res = { status: vi.fn(), send: vi.fn() };
     res.status.mockReturnValue(res);
     return res as any;
}
const request = { query: { tenantId: '4', billingid: 20, testid: 3 } } as any;

beforeEach(() => {
     vi.clearAllMocks();
     fixture = accountingSqlDatabase();
     fixture.native.exec(`
          CREATE TABLE billing(billingid INTEGER, branchid INTEGER);
          CREATE TABLE test_ascension(id INTEGER, billingid INTEGER, testid INTEGER);
          CREATE TABLE dbotestresultapproval(ascensionid INTEGER, approval_revision INTEGER);
          CREATE TABLE lab_result_manager_approval_events(ascensionid INTEGER, revision INTEGER, id INTEGER);
          CREATE TABLE resultsettings(id INTEGER, resultsEntrySettings TEXT);
          INSERT INTO billing VALUES (20, 2);
          INSERT INTO test_ascension VALUES (7,20,3);
          INSERT INTO dbotestresultapproval VALUES (7,1);
          INSERT INTO resultsettings VALUES (1,'{"managerApprovalRequiredTestIds":[3]}');
     `);
     vi.mocked(KnexConnection).mockResolvedValue(fixture.db);
     mocks.actor.mockReturnValue({ tenantId: 4, employeeid: 9, branch: 2, role: 'scientist' });
     mocks.access.mockResolvedValue(undefined);
     mocks.preview.mockResolvedValue({ result: [] });
     mocks.settings.mockResolvedValue({ allowCrmToPrintResult: 1 });
});
afterEach(async () => fixture.db.destroy());

describe('internal result-entry preview and issuance guard', () => {
     it('allows an authorized scientist to preview while manager approval is pending', async () => {
          const res = response();
          await previewReport(request, res);
          expect(mocks.access).toHaveBeenCalledWith(fixture.db, expect.objectContaining({ employeeid: 9 }), 7);
          expect(mocks.preview).toHaveBeenCalledWith(4, 20, 3);
          expect(res.send).toHaveBeenCalledWith({ result: { result: [] } });
     });
     it('does not bypass laboratory assignment access', async () => {
          mocks.access.mockRejectedValue(Object.assign(new Error('Access denied'), { statusCode: 403 }));
          const res = response();
          await previewReport(request, res);
          expect(res.status).toHaveBeenCalledWith(403);
          expect(mocks.preview).not.toHaveBeenCalled();
     });
     it('still blocks CRM and other users from viewing an unapproved selected result', async () => {
          for (const role of ['crm', 'manager']) {
               mocks.actor.mockReturnValue({ tenantId: 4, employeeid: 9, branch: 2, role });
               const res = response();
               await previewReport(request, res);
               expect(res.status).toHaveBeenCalledWith(409);
               expect(mocks.preview).not.toHaveBeenCalled();
          }
     });
});
