import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';

const mocks = vi.hoisted(() => ({
     connection: vi.fn(),
     decision: vi.fn(),
     enqueueReversal: vi.fn(),
     commissionReversal: vi.fn(),
     recordMutable: vi.fn(),
     dateOpen: vi.fn(),
}));

vi.mock('../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../accountingModule/services/AuthorityService', () => ({
     AuthorityService: class {
          can = mocks.decision;
     },
}));
vi.mock('../../accountingModule/services/FinancialFinalizationGuard', () => ({
     FinancialFinalizationGuard: class {
          assertRecordMutable = mocks.recordMutable;
          assertDateOpen = mocks.dateOpen;
     },
}));
vi.mock('../../accountingModule/integrations/ExpenseAccounting', () => ({
     enqueueExpensePayment: vi.fn(),
     enqueueExpensePaymentReversal: mocks.enqueueReversal,
}));
vi.mock('../commissions/CommissionExpenseSettlement', () => ({
     reverseControlledCommissionPayment: mocks.commissionReversal,
}));

import ExpenseInvoiceRepo from './ExpenseInvoiceRepo';

type Row = Record<string, any>;

function makeDb(seed: Record<string, Row[]>) {
     const tables: Record<string, Row[]> = Object.fromEntries(
          Object.entries(seed).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))])
     );
     let nextReversalId = 40;
     const makeQuery = (table: string) => {
          const conditions: Array<(row: Row) => boolean> = [];
          let sumColumn: string | null = null;
          const query: any = {
               where(condition: any, value?: any) {
                    if (typeof condition === 'function') {
                         const orConditions: Array<(row: Row) => boolean> = [];
                         const nested: any = {
                              where: (key: any, val?: any) => {
                                   orConditions.push(typeof key === 'object'
                                        ? (row: Row) => Object.entries(key).every(([k, v]) => row[k] === v)
                                        : (row: Row) => row[key] === val);
                                   return nested;
                              },
                              orWhere: (key: any, val?: any) => {
                                   orConditions.push(typeof key === 'object'
                                        ? (row: Row) => Object.entries(key).every(([k, v]) => row[k] === v)
                                        : (row: Row) => row[key] === val);
                                   return nested;
                              },
                         };
                         condition(nested);
                         conditions.push((row: Row) => orConditions.some((matches) => matches(row)));
                    } else if (typeof condition === 'object') {
                         conditions.push((row: Row) => Object.entries(condition).every(([key, expected]) => row[key] === expected));
                    } else {
                         conditions.push((row: Row) => row[condition] === value);
                    }
                    return query;
               },
               whereRaw(sql: string) {
                    if (sql.includes('COALESCE(is_reversed')) conditions.push((row: Row) => row.is_reversed == null || row.is_reversed === 0 || row.is_reversed === false);
                    return query;
               },
               forUpdate() { return query; },
               async first() {
                    const rows = tables[table] || [];
                    const matching = rows.filter((row) => conditions.every((matches) => matches(row)));
                    if (sumColumn) return { total: matching.reduce((total, row) => total + Number(row[sumColumn!] || 0), 0) };
                    return matching[0] || undefined;
               },
               then(resolve: (value: Row[]) => unknown, reject: (reason: unknown) => unknown) {
                    return Promise.resolve((tables[table] || []).filter((row) => conditions.every((matches) => matches(row))).map((row) => ({ ...row }))).then(resolve, reject);
               },
               async insert(values: Row) {
                    const row = { ...values, id: ++nextReversalId };
                    (tables[table] ||= []).push(row);
                    return [row.id];
               },
               async update(values: Row) {
                    let affected = 0;
                    for (const row of tables[table] || []) {
                         if (conditions.every((matches) => matches(row))) {
                              Object.assign(row, values);
                              affected++;
                         }
                    }
                    return affected;
               },
               sum(expression: string) {
                    sumColumn = expression.split(/\s+as\s+/i)[0];
                    return query;
               },
          };
          return query;
     };
     const db: any = (table: string) => makeQuery(table);
     db.schema = { hasTable: async (table: string) => Object.prototype.hasOwnProperty.call(tables, table) };
     db.fn = { now: () => new Date('2026-12-03T00:00:00.000Z') };
     db.transaction = async (callback: (trx: any) => Promise<any>) => {
          const snapshot = JSON.parse(JSON.stringify(tables));
          try {
               return await callback(db);
          } catch (error) {
               for (const key of Object.keys(tables)) delete tables[key];
               Object.assign(tables, snapshot);
               throw error;
          }
     };
     return { db, tables };
}

function fixture(options: { authority?: boolean; supplier?: Row[]; failDate?: boolean } = {}) {
     const seeded = makeDb({
          expense_payments: [{
               id: 8, expense_id: 3, invoice_id: 12, amount: '25.10', method: 'bank_transfer',
               status: 'Paid', is_reversed: null, payment_date: '2026-12-01', branchid: 4,
          }],
          expensesrecord: [{
               id: 3, branchid: 4, approved: 1, amount: '40.00', workflow_status: 'paid',
               workflow_version: 2, paid_by: 7, paid_at: '2026-12-01',
          }],
          invoices: [{ id: 12, branch_id: 4, status: 'Paid', total_amount: '25.10' }],
          invoice_expenses: [{ id: 1, invoice_id: 12, expense_id: 3 }],
          expense_payment_reversals: [],
          expense_approval_actions: [],
          inv_supplier_payments: options.supplier || [],
          commission_batch_payments: [],
     });
     mocks.connection.mockResolvedValue(seeded.db);
     mocks.decision.mockResolvedValue(options.authority === false
          ? { allowed: false, reason: 'No active expense.reverse delegation', delegationId: null, source: 'denied' }
          : { allowed: true, reason: 'Granted by delegation', delegationId: 55, source: 'delegation' });
     mocks.enqueueReversal.mockResolvedValue(undefined);
     mocks.commissionReversal.mockResolvedValue(null);
     mocks.recordMutable.mockResolvedValue(undefined);
     mocks.dateOpen.mockImplementation(async () => {
          if (options.failDate) throw Object.assign(new Error('Closed financial period'), { statusCode: 409 });
     });
     return { ...seeded, repo: new ExpenseInvoiceRepo(21, 4, 6) };
}

describe('ExpenseInvoiceRepo.reversePayment', () => {
     beforeEach(() => vi.clearAllMocks());

     it('transactionally reverses a branch payment, recalculates states and enqueues accounting', async () => {
          const f = fixture();
          const result = await f.repo.reversePayment(8, 'Duplicate transfer');
          expect(result).toMatchObject({ success: true, payment_id: 8, expense_id: 3, amount_reversed: 25.1 });
          expect(f.tables.expense_payments[0]).toMatchObject({ is_reversed: true, reversal_id: 41 });
          expect(f.tables.expense_payment_reversals[0]).toMatchObject({
               payment_id: 8, reversed_amount: 25.1, reversed_by: 21, reversal_reason: 'Duplicate transfer',
          });
          expect(f.tables.expensesrecord[0]).toMatchObject({ workflow_status: 'payment_pending', workflow_version: 3, paid_by: null, paid_at: null });
          expect(f.tables.invoices[0].status).toBe('Approved');
          expect(f.tables.expense_approval_actions[0]).toMatchObject({
               action: 'payment_reversed', authority_delegation_id: 55, authority_source: 'delegation',
          });
          expect(mocks.enqueueReversal).toHaveBeenCalledWith(6, 8, f.db);
          expect(mocks.recordMutable).toHaveBeenCalledWith('expense_payments', 8);
     });

     it('rejects without an active reverse grant and writes nothing', async () => {
          const f = fixture({ authority: false });
          await expect(f.repo.reversePayment(8, 'Duplicate transfer')).rejects.toMatchObject({
               message: 'No active expense.reverse delegation', statusCode: 403,
          });
          expect(f.tables.expense_payments[0].is_reversed).toBeNull();
          expect(f.tables.expense_payment_reversals).toHaveLength(0);
          expect(mocks.enqueueReversal).not.toHaveBeenCalled();
     });

     it('blocks repeats, missing reasons, protected supplier payments and finalized dates atomically', async () => {
          const missingReason = fixture();
          await expect(missingReason.repo.reversePayment(8, '  ')).rejects.toMatchObject({ statusCode: 400 });
          expect(missingReason.tables.expense_payment_reversals).toHaveLength(0);

          const alreadyReversed = fixture();
          alreadyReversed.tables.expense_payments[0].is_reversed = true;
          await expect(alreadyReversed.repo.reversePayment(8, 'Duplicate transfer')).rejects.toMatchObject({ statusCode: 409 });
          expect(alreadyReversed.tables.expense_payment_reversals).toHaveLength(0);

          const supplier = fixture({ supplier: [{ id: 9, expense_id: 3, payment_status: 'paid' }] });
          await expect(supplier.repo.reversePayment(8, 'Duplicate transfer')).rejects.toMatchObject({
               message: expect.stringContaining('Supplier Payments'), statusCode: 409,
          });
          expect(supplier.tables.expense_payments[0].is_reversed).toBeNull();

          const finalized = fixture({ failDate: true });
          await expect(finalized.repo.reversePayment(8, 'Duplicate transfer')).rejects.toMatchObject({ statusCode: 409 });
          expect(finalized.tables.expense_payments[0].is_reversed).toBeNull();
          expect(finalized.tables.expense_payment_reversals).toHaveLength(0);
     });

     it('checks the reversal date and rolls back if accounting enqueue fails', async () => {
          const currentDayClosed = fixture();
          mocks.dateOpen.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error('Current day is closed'), { statusCode: 409 }));
          await expect(currentDayClosed.repo.reversePayment(8, 'Duplicate transfer')).rejects.toMatchObject({ statusCode: 409 });
          expect(currentDayClosed.tables.expense_payment_reversals).toHaveLength(0);

          const outboxFailure = fixture();
          mocks.enqueueReversal.mockRejectedValueOnce(new Error('Outbox unavailable'));
          await expect(outboxFailure.repo.reversePayment(8, 'Duplicate transfer')).rejects.toThrow('Outbox unavailable');
          expect(outboxFailure.tables.expense_payments[0].is_reversed).toBeNull();
          expect(outboxFailure.tables.expensesrecord[0].workflow_status).toBe('paid');
          expect(outboxFailure.tables.expense_payment_reversals).toHaveLength(0);
     });

     it('supports installations without a commission payment table', async () => {
          const f = fixture();
          delete f.tables.commission_batch_payments;
          await expect(f.repo.reversePayment(8, 'Duplicate transfer')).resolves.toMatchObject({ success: true });
          expect(mocks.commissionReversal).not.toHaveBeenCalled();
     });

     it('executes reversal updates atomically against a real SQL database', async () => {
          fixture();
          const sql = accountingSqlDatabase();
          try {
               sql.native.exec(`
                    CREATE TABLE expensesrecord(id INTEGER PRIMARY KEY, branchid INTEGER, approved INTEGER, amount NUMERIC,
                         workflow_status TEXT, workflow_version INTEGER, paid_by INTEGER, paid_at TEXT);
                    CREATE TABLE expense_payments(id INTEGER PRIMARY KEY, expense_id INTEGER, invoice_id INTEGER, amount NUMERIC,
                         method TEXT, status TEXT, is_reversed INTEGER, payment_date TEXT, branchid INTEGER, reversal_id INTEGER, reversed_on TEXT);
                    CREATE TABLE invoices(id INTEGER PRIMARY KEY, branch_id INTEGER, status TEXT, total_amount NUMERIC, updated_on TEXT);
                    CREATE TABLE invoice_expenses(invoice_id INTEGER, expense_id INTEGER);
                    CREATE TABLE expense_payment_reversals(id INTEGER PRIMARY KEY, payment_id INTEGER, expense_id INTEGER,
                         invoice_id INTEGER, reversed_amount NUMERIC, reversed_by INTEGER, reversal_reason TEXT,
                         reversal_method TEXT, reversed_on TEXT, created_at TEXT);
                    CREATE TABLE expense_approval_actions(id INTEGER PRIMARY KEY, expense_id INTEGER, action TEXT, from_status TEXT,
                         to_status TEXT, actor_employeeid INTEGER, actor_branchid INTEGER, amount NUMERIC, reason TEXT,
                         authority_delegation_id INTEGER, authority_source TEXT, workflow_version INTEGER, metadata TEXT, created_at TEXT);
                    INSERT INTO expensesrecord VALUES(3, 4, 1, 40, 'paid', 2, 7, '2026-12-01');
                    INSERT INTO expense_payments VALUES(8, 3, 12, 25.10, 'cash', 'Paid', NULL, '2026-12-01', 4, NULL, NULL);
                    INSERT INTO invoices VALUES(12, 4, 'Paid', 25.10, NULL);
                    INSERT INTO invoice_expenses VALUES(12, 3);
               `);
               mocks.connection.mockResolvedValue(sql.db);
               mocks.enqueueReversal.mockRejectedValueOnce(new Error('Outbox unavailable'));
               const repo = new ExpenseInvoiceRepo(21, 4, 6);
               await expect(repo.reversePayment(8, 'Duplicate transfer')).rejects.toThrow('Outbox unavailable');
               expect(await sql.db('expense_payment_reversals')).toHaveLength(0);
               expect((await sql.db('expense_payments').first()).is_reversed).toBeNull();
               await expect(repo.reversePayment(8, 'Duplicate transfer')).resolves.toMatchObject({ success: true });
               expect(await sql.db('expense_payments').first()).toMatchObject({ is_reversed: 1 });
               expect(await sql.db('expensesrecord').first()).toMatchObject({ workflow_status: 'payment_pending', paid_by: null });
               expect(await sql.db('invoices').first()).toMatchObject({ status: 'Approved' });
               expect(await sql.db('expense_approval_actions').first()).toMatchObject({ action: 'payment_reversed' });
          } finally {
               await sql.db.destroy();
          }
     });
});
