import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import type { AuthUser } from '../../middleware/authority';

vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../accountingModule/integrations/ExpenseAccounting', () => ({ enqueueExpenseAccrual: vi.fn() }));
vi.mock('../../accountingModule/services/FinancialFinalizationGuard', () => ({
     FinancialFinalizationGuard: class { assertRecordMutable = vi.fn(); assertDateOpen = vi.fn(); },
}));
import { ExpenseWorkflowService } from './ExpenseWorkflowService';
import { ExpenseAnalyticsQueries } from './ExpenseAnalyticsQueries';
import KnexConnection from '../../database/KnexConnections';

const actor: AuthUser = { employeeid: 22, branch: 4, tenantId: 1, role: 'accountant', email: '' };
const fixtures: ReturnType<typeof accountingSqlDatabase>[] = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.db.destroy(); });

async function setup(options: { status?: string; approved?: number; linked?: string; branch?: number; allowed?: boolean } = {}) {
     const fixture = accountingSqlDatabase();
     fixtures.push(fixture);
     fixture.native.exec(`
          CREATE TABLE expensesrecord(id INTEGER PRIMARY KEY, employeeid INTEGER, branchid INTEGER, amount NUMERIC, date TEXT,
               approved INTEGER, workflow_status TEXT, workflow_version INTEGER, isassociatedservice INTEGER,
               cancelled_by INTEGER, cancelled_at TEXT, cancellation_reason TEXT);
          CREATE TABLE expense_approval_actions(id INTEGER PRIMARY KEY, expense_id INTEGER, action TEXT, from_status TEXT,
               to_status TEXT, actor_employeeid INTEGER, actor_branchid INTEGER, amount NUMERIC, reason TEXT,
               authority_delegation_id INTEGER, authority_source TEXT, workflow_version INTEGER, metadata TEXT, created_at TEXT);
          CREATE TABLE invoice_expenses(expense_id INTEGER);
          CREATE TABLE expense_payments(expense_id INTEGER, status TEXT, amount NUMERIC, is_reversed INTEGER);
          CREATE TABLE commission_batch_payments(expense_id INTEGER);
          CREATE TABLE inv_supplier_payments(expense_id INTEGER);
          CREATE TABLE payroll_periods(expense_id INTEGER);
     `);
     await fixture.db('expensesrecord').insert({ id: 10, employeeid: 11, branchid: options.branch ?? 4, amount: 125, date: '2026-12-03', approved: options.approved ?? 0, workflow_status: options.status ?? 'pending_approval', workflow_version: 1, isassociatedservice: 0 });
     if (options.linked) await fixture.db(options.linked).insert({ expense_id: 10 });
     const can = vi.fn(async () => ({ allowed: options.allowed !== false, reason: 'No cancellation authority', delegationId: 8, source: 'delegation' as const }));
     const workflow = new ExpenseWorkflowService(1, { connectionFactory: async () => fixture.db, authorityFactory: () => ({ can }) });
     return { ...fixture, workflow, can };
}

describe('delegated expense cancellation', () => {
     it.each([{ status: 'draft', approved: 0 }, { status: 'pending_approval', approved: 0 }, { status: 'rejected', approved: 2 }])('records an auditable cancellation of a $status expense', async state => {
          const test = await setup(state);
          await test.workflow.cancel(actor, 10, 'Duplicate request');
          expect(await test.db('expensesrecord').where({ id: 10 }).first()).toMatchObject({ workflow_status: 'cancelled', workflow_version: 2, cancelled_by: 22, cancellation_reason: 'Duplicate request', approved: state.approved });
          expect(await test.db('expense_approval_actions').first()).toMatchObject({ action: 'cancelled', from_status: state.status, to_status: 'cancelled', actor_employeeid: 22, reason: 'Duplicate request', authority_delegation_id: 8 });
          expect(test.can).toHaveBeenCalledWith(22, 'expense.cancel', null, 4);
          await expect(test.workflow.cancel(actor, 10, 'Duplicate request')).rejects.toMatchObject({ statusCode: 409 });
     });

     it('denies missing authority, wrong branch and invalid reasons without changing the expense', async () => {
          const test = await setup({ allowed: false });
          await expect(test.workflow.cancel(actor, 10, 'Duplicate request')).rejects.toMatchObject({ statusCode: 403 });
          await expect(test.workflow.cancel({ ...actor, branch: 5 }, 10, 'Duplicate request')).rejects.toMatchObject({ statusCode: 403 });
          await expect(test.workflow.cancel(actor, 10, '  ')).rejects.toMatchObject({ statusCode: 400 });
          expect((await test.db('expensesrecord').first()).workflow_status).toBe('pending_approval');
          expect(await test.db('expense_approval_actions')).toHaveLength(0);
     });

     it('does not cancel approved expenses', async () => {
          const test = await setup({ status: 'approved', approved: 1 });
          await expect(test.workflow.cancel(actor, 10, 'Duplicate request')).rejects.toMatchObject({ statusCode: 409 });
     });

     it.each(['invoice_expenses', 'expense_payments', 'commission_batch_payments', 'inv_supplier_payments', 'payroll_periods'])('protects expenses linked to %s', async linked => {
          const test = await setup({ linked });
          await expect(test.workflow.cancel(actor, 10, 'Duplicate request')).rejects.toMatchObject({ statusCode: 409 });
          expect((await test.db('expensesrecord').first()).workflow_status).toBe('pending_approval');
     });

     it('rolls the state back if the audit action cannot be written', async () => {
          const test = await setup();
          test.native.exec("CREATE TRIGGER deny_expense_action BEFORE INSERT ON expense_approval_actions BEGIN SELECT RAISE(FAIL, 'audit unavailable'); END");
          await expect(test.workflow.cancel(actor, 10, 'Duplicate request')).rejects.toThrow('audit unavailable');
          expect((await test.db('expensesrecord').first()).workflow_status).toBe('pending_approval');
     });

     it('excludes cancelled expenses from pending and rejected analytics', async () => {
          const test = await setup({ status: 'rejected', approved: 2 });
          test.native.function('GREATEST', (left: number, right: number) => Math.max(left, right));
          vi.mocked(KnexConnection).mockResolvedValue(test.db);
          const report = new ExpenseAnalyticsQueries(1);
          expect((await report.getRejectedExpenseAnalytics('2026-01-01', '2026-12-31'))[0].rejected_count).toBe(1);
          await test.workflow.cancel(actor, 10, 'Duplicate request');
          expect((await report.getRejectedExpenseAnalytics('2026-01-01', '2026-12-31'))[0].rejected_count).toBe(0);
          expect(await report.getExpensePaymentStatusAnalytics('2026-01-01', '2026-12-31')).toHaveLength(0);
     });
});
