import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ can: vi.fn() }));
vi.mock('../accountingModule/services/AuthorityService', () => ({
     AuthorityService: class { can = mocks.can; },
     ACCOUNTING_ROLES: [], OWNER_ONLY_ROLES: [],
}));
import { requireAuthority } from './authority';

beforeEach(() => mocks.can.mockReset());

describe('expense creation authority middleware', () => {
     it('uses the authenticated employee and branch for a delegated creation', async () => {
          mocks.can.mockResolvedValue({ allowed: true, source: 'delegation', delegationId: 7 });
          const req: any = { authUser: { employeeid: 22, tenantId: 3, branch: 4 }, body: { employeeid: 999, branchid: 9 } };
          const next = vi.fn();
          await requireAuthority('expense.create')(req, {} as any, next);
          expect(mocks.can).toHaveBeenCalledWith(22, 'expense.create', null, 4);
          expect(next).toHaveBeenCalledOnce();
     });

     it('returns the denial reason and does not create when authority is missing', async () => {
          mocks.can.mockResolvedValue({ allowed: false, reason: 'Authority does not cover this branch' });
          const req: any = { authUser: { employeeid: 22, tenantId: 3, branch: 4 } };
          const json = vi.fn();
          const status = vi.fn(() => ({ json }));
          const next = vi.fn();
          await requireAuthority('expense.create')(req, { status } as any, next);
          expect(status).toHaveBeenCalledWith(403);
          expect(json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Authority does not cover this branch' }));
          expect(next).not.toHaveBeenCalled();
     });
});
