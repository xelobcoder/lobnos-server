import { createHash } from 'crypto';
import KnexConnection from '../../database/KnexConnections';
import { FinancialDaySnapshot, IFinancialSnapshotService } from '../interfaces/IFinancialSnapshotService';

export class FinancialSnapshotService implements IFinancialSnapshotService {
     constructor(private readonly tenantId: number, private readonly connectionOverride?: any) { }

     async create(branchId: number, financialDate: string): Promise<FinancialDaySnapshot> {
          return this.createRange(branchId, financialDate, financialDate);
     }

     async createRange(branchId: number, startDate: string, endDate: string): Promise<FinancialDaySnapshot> {
          if (!Number.isInteger(branchId) || branchId <= 0) throw new Error('Valid branch ID is required');
          if (!isDateOnly(startDate) || !isDateOnly(endDate) || startDate > endDate) throw new Error('A valid ordered financial date range is required');
          const db = this.connectionOverride || await KnexConnection(this.tenantId);

          const [billing, payments, expenses, expensePayments, refunds, ledger, outbox, nhis] = await Promise.all([
               db('billing').where({ branchid: branchId }).whereRaw('DATE(billedon) BETWEEN ? AND ?', [startDate, endDate]).select(
                    db.raw('COUNT(*) AS count'), db.raw('COALESCE(SUM(payable), 0) AS payable'), db.raw('COALESCE(SUM(paid), 0) AS paid'),
                    db.raw('COALESCE(SUM(discount), 0) AS discounts'), db.raw('COALESCE(SUM(totalrefunded), 0) AS refunded'), db.raw('COALESCE(SUM(outstanding), 0) AS outstanding')
               ).first(),
               db('billinghx as payment').join('billing', 'billing.billingid', 'payment.Billingid').where('billing.branchid', branchId).whereRaw('DATE(payment.Date) BETWEEN ? AND ?', [startDate, endDate]).select(
                    db.raw('COUNT(*) AS count'), db.raw("COALESCE(SUM(CASE WHEN payment.type = 'credit' THEN payment.Amount ELSE 0 END), 0) AS credits"),
                    db.raw("COALESCE(SUM(CASE WHEN payment.type = 'debit' THEN payment.Amount ELSE 0 END), 0) AS debits")
               ).first(),
               db('expensesrecord').where({ branchid: branchId }).whereRaw('DATE(date) BETWEEN ? AND ?', [startDate, endDate]).select(
                    db.raw('COUNT(*) AS count'), db.raw('COALESCE(SUM(amount), 0) AS amount')
               ).first(),
               db('expense_payments').where({ branchid: branchId }).whereRaw('DATE(payment_date) BETWEEN ? AND ?', [startDate, endDate]).where({ is_reversed: false }).whereNotExists(
                    db('expensesrecord as expense').join('dboexpensecategory as category', 'category.id', 'expense.category')
                         .whereRaw('expense.id = expense_payments.expense_id')
                         .whereIn(db.raw('LOWER(category.category)'), ['bad debt', 'bad_debt', 'bad-debt']).select(db.raw('1'))
               ).select(
                    db.raw('COUNT(*) AS count'), db.raw('COALESCE(SUM(amount), 0) AS amount')
               ).first(),
               db('dbobillingrefundtable as refund').join('dboservices as service', 'service.serviceid', 'refund.serviceid').where('service.branchid', branchId).whereRaw('DATE(refund.approvalDate) BETWEEN ? AND ?', [startDate, endDate]).where('refund.isRefundCompleted', 1).select(
                    db.raw('COUNT(DISTINCT refund.refundid) AS count'), db.raw('COALESCE(SUM(refund.amountRefunded), 0) AS amount')
               ).first(),
               db('acc_journal_lines as line').join('acc_journal_entries as entry', 'entry.id', 'line.journal_entry_id').where('line.branchid', branchId).whereRaw('DATE(entry.occurred_at) BETWEEN ? AND ?', [startDate, endDate]).whereNot('entry.status', 'voided').select(
                    db.raw('COUNT(DISTINCT entry.id) AS entries'), db.raw("COALESCE(SUM(CASE WHEN line.direction = 'debit' THEN line.amount ELSE 0 END), 0) AS debits"),
                    db.raw("COALESCE(SUM(CASE WHEN line.direction = 'credit' THEN line.amount ELSE 0 END), 0) AS credits")
               ).first(),
               db('acc_posting_outbox').whereRaw("COALESCE(DATE(JSON_UNQUOTE(JSON_EXTRACT(payload, '$.occurredAt'))), DATE(created_at)) <= ?", [endDate]).whereIn('status', ['pending', 'failed', 'dead_letter']).select(
                    db.raw("SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending"),
                    db.raw("SUM(CASE WHEN status IN ('failed', 'dead_letter') THEN 1 ELSE 0 END) AS failed")
               ).first(),
               db('acc_nhis_events').where({ branchid: branchId }).whereBetween('event_date', [startDate, endDate]).select(
                    db.raw('COUNT(*) AS count'),
                    db.raw("COALESCE(SUM(CASE WHEN kind = 'receipt' THEN amount ELSE 0 END), 0) AS receipts"),
                    db.raw("COALESCE(SUM(CASE WHEN kind = 'reversal' AND reverses_kind = 'receipt' THEN amount ELSE 0 END), 0) AS receipt_reversals"),
                    db.raw("COALESCE(SUM(CASE WHEN kind = 'revenue_adjustment' THEN amount WHEN kind = 'reversal' AND reverses_kind = 'revenue_adjustment' THEN -amount ELSE 0 END), 0) AS revenue_adjustments"),
                    db.raw("COALESCE(SUM(CASE WHEN kind = 'write_off' THEN amount WHEN kind = 'reversal' AND reverses_kind = 'write_off' THEN -amount ELSE 0 END), 0) AS write_offs")
               ).first(),
          ]);

          let payrollPeriods: any[] = [];
          let payrollTransactions: any[] = [];
          const hasPayrollTables = await db.schema.hasTable('payroll_periods') && await db.schema.hasTable('payroll_transactions');
          if (hasPayrollTables) {
               payrollPeriods = await db('payroll_periods as period')
                    .join('expense_payments as payment', 'payment.id', 'period.expense_payment_id')
                    .where({ 'period.status': 'paid', 'payment.branchid': branchId, 'payment.status': 'Paid' })
                    .whereRaw('DATE(payment.payment_date) BETWEEN ? AND ?', [startDate, endDate])
                    .where((query: any) => query.whereNull('payment.is_reversed').orWhere('payment.is_reversed', false))
                    .select('period.id', 'period.total_net_salary', 'payment.amount');
               if (payrollPeriods.length) {
                    payrollTransactions = await db('payroll_transactions as transaction')
                         .whereIn('transaction.payroll_period_id', payrollPeriods.map(period => Number(period.id)))
                         .where({ 'transaction.status': 'paid' })
                         .whereRaw('DATE(transaction.payment_date) BETWEEN ? AND ?', [startDate, endDate])
                         .groupBy('transaction.payroll_period_id')
                         .select(
                              'transaction.payroll_period_id',
                              db.raw('COUNT(transaction.id) AS count'),
                              db.raw('COALESCE(SUM(transaction.net_salary), 0) AS net_salary')
                         );
               }
          }

          const ledgerDebits = money(ledger?.debits);
          const ledgerCredits = money(ledger?.credits);
          const outboxPending = Number(outbox?.pending || 0);
          const outboxFailed = Number(outbox?.failed || 0);
          const discrepancies: FinancialDaySnapshot['discrepancies'] = [];
          const balanceDifference = money(ledgerDebits - ledgerCredits);
          if (balanceDifference !== 0) discrepancies.push({ code: 'UNBALANCED_LEDGER', message: 'Posted journal debits and credits do not balance', amount: balanceDifference });
          if (outboxPending > 0) discrepancies.push({ code: 'PENDING_OUTBOX', message: `${outboxPending} accounting posting record(s) are pending` });
          if (outboxFailed > 0) discrepancies.push({ code: 'FAILED_OUTBOX', message: `${outboxFailed} accounting posting record(s) failed` });

          for (const period of payrollPeriods) {
               const transactions = payrollTransactions.find(row => Number(row.payroll_period_id) === Number(period.id));
               if (money(period.total_net_salary) !== money(period.amount) || money(period.total_net_salary) !== money(transactions?.net_salary)) {
                    discrepancies.push({ code: 'PAYROLL_PAYMENT_RECONCILIATION', message: `Payroll period ${period.id} does not reconcile to its linked payment and paid transactions.` });
               }
          }

          const totals = {
               billingPayable: money(billing?.payable), billingPaid: money(billing?.paid), billingDiscounts: money(billing?.discounts),
               billingRefunded: money(billing?.refunded), billingOutstanding: money(billing?.outstanding),
               paymentCredits: money(Number(payments?.credits || 0) + Number(nhis?.receipts || 0)),
               paymentDebits: money(Number(payments?.debits || 0) + Number(nhis?.receipt_reversals || 0)),
               nhisReceipts: money(nhis?.receipts), nhisReceiptReversals: money(nhis?.receipt_reversals),
               nhisRevenueAdjustments: money(nhis?.revenue_adjustments), nhisWriteOffs: money(nhis?.write_offs),
               expensesAccrued: money(expenses?.amount), expensesPaid: money(expensePayments?.amount), refundsPaid: money(refunds?.amount),
               payrollNetPaid: money(payrollPeriods.reduce((sum, period) => sum + Number(period.total_net_salary || 0), 0)),
          };
          const recordCounts = {
               billings: Number(billing?.count || 0), payments: Number(payments?.count || 0), expenses: Number(expenses?.count || 0),
               expensePayments: Number(expensePayments?.count || 0), refunds: Number(refunds?.count || 0), journalEntries: Number(ledger?.entries || 0),
               nhisEvents: Number(nhis?.count || 0), payrollPeriods: payrollPeriods.length,
               payrollTransactions: payrollTransactions.reduce((sum, row) => sum + Number(row.count || 0), 0),
          };
          const canonical = { branchId, financialDate: endDate, periodStartDate: startDate, periodEndDate: endDate, totals, recordCounts, discrepancies, outboxPending, outboxFailed, ledgerDebits, ledgerCredits };
          return { ...canonical, hash: createHash('sha256').update(stableJson(canonical)).digest('hex') };
     }
}

function isDateOnly(value: string): boolean {
     if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
     const parsed = new Date(`${value}T00:00:00.000Z`);
     return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function money(value: unknown): number {
     return Math.round(Number(value || 0) * 100) / 100;
}

function stableJson(value: any): string {
     if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
     if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
     return JSON.stringify(value);
}
