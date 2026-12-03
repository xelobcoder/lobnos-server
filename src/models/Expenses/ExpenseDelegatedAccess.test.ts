import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ can: vi.fn(), query: vi.fn(), pagination: vi.fn() }));
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../accountingModule/services/AuthorityService', () => ({ AuthorityService: class { can = mocks.can; } }));
vi.mock('../../LobnosAuth/user', () => ({ default: class { userExistWithId = vi.fn(async () => [{ role: 'scientist' }]); } }));
vi.mock('../../hooks/helper', async importOriginal => ({
     ...await importOriginal<typeof import('../../hooks/helper')>(),
     promisifyQuery: mocks.query,
     paginationQuery: mocks.pagination,
}));

import Expenses from './ExpenseService';
import ExpenseInvoiceRepo from './ExpenseInvoiceRepo';

beforeEach(() => {
     mocks.can.mockReset().mockResolvedValue({ allowed: false, reason: 'Not delegated' });
     mocks.query.mockReset();
     mocks.pagination.mockReset().mockResolvedValue([]);
});

describe('delegated expense access', () => {
     it('scopes lists and groups to the branch and allows delegated viewers to see other employees', async () => {
          mocks.can.mockImplementation(async (_id, permission, _amount, branch) => ({ allowed: permission === 'expense.view' && branch === 4 }));
          mocks.query.mockResolvedValue([]);
          const service = new Expenses(7, 4, 1);
          await service.getExpensesRecord(1, 7, 4, undefined);
          expect(mocks.pagination.mock.calls[0][1]).not.toContain('er.employeeid = ?');
          expect(mocks.pagination.mock.calls[0][2]).toContain(4);
          await service.getExpensesByGroup(1, 'group');
          expect(mocks.query.mock.calls[0][1]).toContain('branchid = ?');
          expect(mocks.query.mock.calls[0][2]).toEqual(['group', 4]);
     });

     it('limits non-delegated users to their own records in their branch', async () => {
          mocks.query.mockResolvedValue([]);
          const service = new Expenses(7, 4, 1);
          await service.getExpensesRecord(1, 7, 4, undefined);
          expect(mocks.pagination.mock.calls[0][1]).toContain('er.employeeid = ?');
          expect(mocks.pagination.mock.calls[0][2]).toEqual([7, 4]);
          await service.getExpensesByGroup(1, 'group');
          expect(mocks.query.mock.calls[0][2]).toEqual(['group', 4, 7]);
     });

     it('lets a delegated approver create the invoice for an approved expense in the same branch', async () => {
          mocks.can.mockImplementation(async (_id, permission, amount, branch) => ({ allowed: permission === 'expense.approve' && amount === 120 && branch === 4 }));
          mocks.query.mockImplementation(async (_tenant, sql) => {
               if (sql.includes('FROM expense_merchants')) return [{ id: 2 }];
               if (sql.includes('FROM expensesrecord')) return [{ id: 10, employeeid: 8, approved: 1, branchid: 4, amount: 120 }];
               if (sql.includes('INSERT INTO invoices')) return { insertId: 99 };
               if (sql.includes('INSERT INTO invoice_expenses')) return {};
               throw new Error(`Unexpected query: ${sql}`);
          });
          await expect(new ExpenseInvoiceRepo(7, 4, 1).createInvoice({ invoice_date: '2026-12-03', expense_ids: [10], merchant_id: 2, total_amount: 120 })).resolves.toMatchObject({ invoiceId: 99 });
          expect(mocks.can).toHaveBeenCalledWith(7, 'expense.approve', 120, 4);
     });

     it('does not invoice another employee’s expense without approval authority', async () => {
          mocks.query.mockImplementation(async (_tenant, sql) => sql.includes('FROM expense_merchants') ? [{ id: 2 }] : [{ id: 10, employeeid: 8, approved: 1, branchid: 4, amount: 120 }]);
          await expect(new ExpenseInvoiceRepo(7, 4, 1).createInvoice({ invoice_date: '2026-12-03', expense_ids: [10], merchant_id: 2, total_amount: 120 })).rejects.toThrow('Unauthorized');
     });
});
