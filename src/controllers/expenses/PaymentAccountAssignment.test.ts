import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';

vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: (request: any) => request.authUser }));

import KnexConnection from '../../database/KnexConnections';
import { bindExpenseIdentity } from '../../middleware/expenseIdentity';
import { PaymentAccountService } from '../../models/Expenses/PaymentAccountService';
import { ExpensePaymentWorkflowService } from '../../models/Expenses/ExpensePaymentWorkflowService';
import { PaymentAccountController } from './PaymentAccountController';

const admin = { employeeid: 7, role: 'admin', branch: 4, tenantId: 3, email: 'admin@example.com' };
const payer = { employeeid: 22, role: 'accountant', branch: 4, tenantId: 3, email: 'payer@example.com' };

describe('payment account assignment through expense identity middleware', () => {
     const databases: ReturnType<typeof accountingSqlDatabase>[] = [];
     afterEach(async () => {
          for (const { db } of databases.splice(0)) await db.destroy();
          vi.clearAllMocks();
     });

     function setup() {
          const database = accountingSqlDatabase();
          databases.push(database);
          database.native.exec(`
               CREATE TABLE roles(employeeid INTEGER PRIMARY KEY, username TEXT, role TEXT, branch INTEGER);
               CREATE TABLE payment_accounts(id INTEGER PRIMARY KEY, name TEXT, account_type TEXT, currency TEXT, branchid INTEGER, gl_account_code TEXT, bank_account_id INTEGER, is_active INTEGER);
               CREATE TABLE payment_account_users(id INTEGER PRIMARY KEY, payment_account_id INTEGER, employeeid INTEGER, can_pay INTEGER, can_view INTEGER, can_reconcile INTEGER, granted_by INTEGER, granted_at TEXT, revoked_by INTEGER, revoked_at TEXT, is_active INTEGER, UNIQUE(payment_account_id, employeeid));
               CREATE TABLE expense_control_settings(id INTEGER PRIMARY KEY, branchid INTEGER, accounting_enabled INTEGER);
               INSERT INTO roles VALUES (7, 'admin', 'admin', 4), (22, 'bruno', 'accountant', 4), (23, 'other', 'accountant', 5);
               INSERT INTO payment_accounts VALUES (5, 'Cash', 'cash', 'GHS', 4, 'standalone', NULL, 1);
               INSERT INTO payment_account_users VALUES (1, 5, 7, 1, 1, 0, 7, '2026-01-01', NULL, NULL, 1);
               INSERT INTO expense_control_settings VALUES (1, 4, 0);
          `);
          vi.mocked(KnexConnection).mockResolvedValue(database.db);
          return database;
     }

     async function grant(body: Record<string, unknown>, id = '5') {
          const request: any = { authUser: admin, method: 'PUT', originalUrl: `/api/v1/expenses/payment-accounts/${id}/access?tenantId=3`, query: {}, params: { id }, body };
          const response: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
          bindExpenseIdentity(request, response, vi.fn());
          await PaymentAccountController.grantAccess(request, response);
          return { request, response, result: response.json.mock.calls[0][0] };
     }

     it('assigns the selected employee without replacing the existing user and makes the account available to that payer', async () => {
          const { db, native } = setup();
          const { request, result } = await grant({ employeeid: 22, can_pay: true, can_view: true, can_reconcile: true });
          expect(request.body.employeeid).toBe(7);
          expect(result).toMatchObject({ success: true, data: { employeeid: 22, granted_by: 7 } });
          const service = new PaymentAccountService(3);
          const accounts = await service.listAll(4);
          expect(accounts[0].users.map((user: any) => user.employeeid).sort((a: number, b: number) => a - b)).toEqual([7, 22]);
          expect(await service.listAvailable(payer, 'pay')).toMatchObject([{ id: 5 }]);
          expect(await service.listAvailable({ ...payer, branch: 5 }, 'pay')).toEqual([]);
          native.exec(`
               CREATE TABLE expensesrecord(id INTEGER PRIMARY KEY, branchid INTEGER, amount NUMERIC, approvedby INTEGER, workflow_status TEXT, accounting_integrated INTEGER);
               CREATE TABLE expense_payments(id INTEGER PRIMARY KEY, expense_id INTEGER, amount NUMERIC, status TEXT, is_reversed INTEGER, idempotency_key TEXT, payment_account_id INTEGER, recorded_by INTEGER);
               INSERT INTO expensesrecord VALUES (10, 4, 500, 33, 'payment_pending', 0);
               INSERT INTO expense_payments VALUES (9, 10, 200, 'Paid', 0, 'test-payment', 5, 22);
          `);
          const can = vi.fn(async () => ({ allowed: true, reason: 'Granted', delegationId: 1, source: 'delegation' as const }));
          const workflow = new ExpensePaymentWorkflowService(3, { connectionFactory: async () => db, authorityFactory: () => ({ can }) });
          const input = { expenseId: 10, paymentAccountId: 5, amount: 200, paymentDate: '2026-09-20', paymentMethod: 'cash' as const, idempotencyKey: 'test-payment' };
          await expect(workflow.record(payer, input)).resolves.toMatchObject({ paymentId: 9, outstanding: 300 });
          expect(can).toHaveBeenCalledWith(22, 'expense.pay', 200, 4);
          can.mockResolvedValueOnce({ allowed: false, reason: 'No delegated authority', delegationId: 1, source: 'delegation' });
          await expect(workflow.record(payer, input)).rejects.toThrow('No delegated authority');
     });

     it('rejects a missing target and a target in a different account branch', async () => {
          setup();
          expect((await grant({ can_pay: true })).result).toMatchObject({ success: false, message: 'Valid employee is required' });
          expect((await grant({ employeeid: 23, can_pay: true })).result).toMatchObject({ success: false, message: 'Employee is outside your branch' });
          expect((await new PaymentAccountService(3).listAll(4))[0].users).toHaveLength(1);
     });

     it('updates only the selected grant and removes pay availability when pay is disabled', async () => {
          setup();
          await grant({ employeeid: 22, can_pay: true });
          await grant({ employeeid: 22, can_pay: false, can_view: true });
          const service = new PaymentAccountService(3);
          expect(await service.listAvailable(payer, 'pay')).toEqual([]);
          expect(await service.listAvailable(payer, 'view')).toMatchObject([{ id: 5 }]);
          expect((await service.listAll(4))[0].users).toHaveLength(2);
     });

     it('accepts an explicit target while retaining the authenticated actor and rejecting other branches', async () => {
          const { native } = setup();
          native.exec("INSERT INTO payment_accounts VALUES (6, 'Other Cash', 'cash', 'GHS', 5, 'standalone', NULL, 1)");
          const { result } = await grant({ employeeid: 7, target_employeeid: 22, can_pay: true });
          expect(result).toMatchObject({ success: true, data: { employeeid: 22, granted_by: 7 } });
          expect((await grant({ target_employeeid: 23, can_pay: true }, '6')).result).toMatchObject({ success: false, message: 'Payment account is outside your branch' });
     });
});
