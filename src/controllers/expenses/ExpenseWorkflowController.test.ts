import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ cancel: vi.fn() }));
vi.mock('../../models/Expenses/ExpenseWorkflowService', () => ({ ExpenseWorkflowService: class { cancel = mocks.cancel; } }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: () => ({ employeeid: 22, tenantId: 3, branch: 4 }) }));
vi.mock('../../hooks/logger', () => ({ default: { error: vi.fn() } }));
import { ExpenseWorkflowController } from './ExpenseWorkflowController';

beforeEach(() => { mocks.cancel.mockReset(); });
describe('expense cancellation endpoint', () => {
     it('passes the authenticated actor and reason to the cancellation service', async () => {
          mocks.cancel.mockResolvedValue(undefined);
          const json = vi.fn();
          await ExpenseWorkflowController.cancel({ params: { expenseId: '10' }, body: { reason: 'Duplicate', employeeid: 999 } } as any, { json } as any);
          expect(mocks.cancel).toHaveBeenCalledWith(expect.objectContaining({ employeeid: 22, branch: 4 }), 10, 'Duplicate');
          expect(json).toHaveBeenCalledWith({ success: true });
     });
     it('reports a denied or unsafe cancellation without success', async () => {
          mocks.cancel.mockRejectedValue(Object.assign(new Error('Expense has a payment'), { statusCode: 409 }));
          const json = vi.fn();
          const status = vi.fn(() => ({ json }));
          await ExpenseWorkflowController.cancel({ params: { expenseId: '10' }, body: { reason: 'Duplicate' } } as any, { status } as any);
          expect(status).toHaveBeenCalledWith(409);
          expect(json).toHaveBeenCalledWith({ success: false, message: 'Expense has a payment' });
     });
});
