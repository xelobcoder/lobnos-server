import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     expense: { id: 10, employeeid: 11, submitted_by: undefined as number | undefined, branchid: 4, amount: 150, approved: 0, workflow_status: 'pending_approval' },
     controls: { allow_self_approval: false, require_separate_payer: true, allow_approval_override: false },
     can: vi.fn(),
}));
vi.mock('../../models/Expenses/ExpenseReceiptService', () => ({ assertExpenseAccess: vi.fn(async () => mocks.expense) }));
vi.mock('../../accountingModule/services/AuthorityService', () => ({ AuthorityService: class { can = mocks.can; canPayUpTo = vi.fn(async () => ({ allowed: false, reason: 'Not delegated' })); } }));
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn(async () => () => ({ where: () => ({ whereRaw: () => ({ sum: () => ({ first: async () => ({ total: 0 }) }) }) }) })) }));
vi.mock('../../models/Expenses/ExpenseWorkflowService', () => ({ ExpenseWorkflowService: class { controls = vi.fn(async () => mocks.controls); } }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: () => ({ employeeid: 22, branch: 4, tenantId: 3 }) }));

import { ExpenseNextActions } from './ExpenseNextActions';

beforeEach(() => {
     mocks.expense = { id: 10, employeeid: 11, submitted_by: undefined, branchid: 4, amount: 150, approved: 0, workflow_status: 'pending_approval' };
     mocks.can.mockReset().mockImplementation(async (_id, permission) => ({ allowed: permission === 'expense.reject', reason: 'Not delegated' }));
});

describe('expense review capabilities', () => {
     it('exposes rejection independently from approval', async () => {
          const json = vi.fn();
          await ExpenseNextActions({ params: { expenseId: '10' } } as any, { json } as any);
          expect(json).toHaveBeenCalledWith(expect.objectContaining({ canApprove: false, canReject: true, canDeleteReceipts: false }));
     });

     it('explains why the submitter cannot review their own expense', async () => {
          mocks.expense.submitted_by = 22;
          mocks.can.mockResolvedValue({ allowed: true, reason: 'Granted' });
          const json = vi.fn();
          await ExpenseNextActions({ params: { expenseId: '10' } } as any, { json } as any);
          expect(json).toHaveBeenCalledWith(expect.objectContaining({ canApprove: false, canReject: false, reason: expect.stringContaining('Self-approval is disabled') }));
     });

     it('only offers cancellation of an eligible expense to a delegated canceller', async () => {
          mocks.can.mockImplementation(async (_id, permission) => ({ allowed: permission === 'expense.cancel', reason: 'Not delegated' }));
          const json = vi.fn();
          await ExpenseNextActions({ params: { expenseId: '10' } } as any, { json } as any);
          expect(json).toHaveBeenCalledWith(expect.objectContaining({ canCancel: true }));
          mocks.expense.workflow_status = 'cancelled';
          await ExpenseNextActions({ params: { expenseId: '10' } } as any, { json } as any);
          expect(json).toHaveBeenLastCalledWith(expect.objectContaining({ canCancel: false }));
     });
});
