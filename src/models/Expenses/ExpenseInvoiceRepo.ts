import { promisifyQuery, rowAffected, paginationQuery } from "../../hooks/helper";
import logger from "../../hooks/logger";
import User from "../../LobnosAuth/user";
import ExpenseService from "./ExpenseService";
import { PrimeLimsTableexpensesrecord } from "../../interfaces/database";
import KnexConnection from "../../database/KnexConnections";
import { reverseControlledCommissionPayment } from '../commissions/CommissionExpenseSettlement';
import { enqueueExpensePayment, enqueueExpensePaymentReversal } from "../../accountingModule/integrations/ExpenseAccounting";
import { roleAllowed } from "../../middleware/roles";
import { AuthorityService } from "../../accountingModule/services/AuthorityService";
import { FinancialFinalizationGuard } from "../../accountingModule/services/FinancialFinalizationGuard";

export default class ExpenseInvoiceRepo {
     private employeeid: number;
     private branchid: number;
     private tenantId: number;

     constructor(employeeid: number, branchid: number, tenantId: number) {
          this.employeeid = employeeid;
          this.branchid = branchid;
          this.tenantId = tenantId;
     }

     async calculateTotalFromExpenses(expenseIds: number[]): Promise<number> {
          if (!expenseIds || expenseIds.length === 0) {
               return 0;
          }

          const placeholders = expenseIds.map(() => '?').join(',');
          const query = `SELECT SUM(amount) as total FROM expensesrecord WHERE id IN (${placeholders}) AND approved = 1`;
          const result = await promisifyQuery(this.tenantId, query, expenseIds);

          return result[0]?.total || 0;
     }

     async getMerchantFromExpenses(expenseIds: number[]): Promise<number | null> {
          if (!expenseIds || expenseIds.length === 0) {
               return null;
          }

          const placeholders = expenseIds.map(() => '?').join(',');
          const query = `SELECT DISTINCT merchant FROM expensesrecord WHERE id IN (${placeholders}) AND approved = 1`;
          const result = await promisifyQuery(this.tenantId, query, expenseIds);

          if (result.length === 0) {
               return null;
          }

          if (result.length === 1) {
               return result[0].merchant;
          }

          const merchantCounts: { [key: number]: number } = {};
          result.forEach((row: any) => {
               const merchant = row.merchant;
               merchantCounts[merchant] = (merchantCounts[merchant] || 0) + 1;
          });

          const mostCommonMerchant = Object.keys(merchantCounts).reduce((a, b) =>
               merchantCounts[parseInt(a)] > merchantCounts[parseInt(b)] ? a : b
          );

          return parseInt(mostCommonMerchant);
     }

     async createInvoice(
          invoiceData: {
               invoice_number?: string;
               invoice_date: string;
               due_date?: string;
               merchant_id?: number;
               total_amount?: number;
               tax_amount?: number;
               status?: 'Pending' | 'Approved' | 'Rejected' | 'Paid';
               expense_ids: number[];
          },
          trx?: any
     ): Promise<any> {
          const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
          if (!record || record.length === 0) {
               throw new Error('User not found');
          }

          const role = record[0]['role'];
          const isAdminOrManager = roleAllowed(role, ['admin', 'manager']);

          const { invoice_date, expense_ids } = invoiceData;
          if (!invoice_date || !expense_ids || expense_ids.length === 0) {
               throw new Error('Required fields are missing');
          }

          let merchant_id = invoiceData.merchant_id as any
          if (!merchant_id) {
               merchant_id = await this.getMerchantFromExpenses(expense_ids);
               if (!merchant_id) {
                    throw new Error('Could not determine merchant from approved expenses');
               }
          }

          let total_amount = invoiceData.total_amount;
          if (!total_amount || total_amount === 0) {
               total_amount = await this.calculateTotalFromExpenses(expense_ids);
          }

          let invoice_number = invoiceData.invoice_number;
          if (!invoice_number) {
               const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
               const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
               invoice_number = `INV-${timestamp}-${random}`;
          } else {
               const checkQuery = 'SELECT id FROM invoices WHERE invoice_number = ?';
               const existing = trx ? await trx.raw(checkQuery, [invoice_number]) : await promisifyQuery(this.tenantId, checkQuery, [invoice_number]);
               const existingData = trx ? existing[0] : existing;
               if (existingData && existingData.length > 0) {
                    throw new Error('Invoice number must be unique');
               }
          }

          const merchantQuery = 'SELECT id FROM expense_merchants WHERE id = ?';
          const merchant = trx ? await trx.raw(merchantQuery, [merchant_id]) : await promisifyQuery(this.tenantId, merchantQuery, [merchant_id]);
          const merchantData = trx ? merchant[0] : merchant;
          if (!merchantData || merchantData.length === 0) {
               throw new Error('Merchant not found');
          }

          for (const expenseId of expense_ids) {
               const expenseQuery = 'SELECT id, employeeid, approved, branchid, amount FROM expensesrecord WHERE id = ?';
               const expense = trx ? await trx.raw(expenseQuery, [expenseId]) : await promisifyQuery(this.tenantId, expenseQuery, [expenseId]);
               const expenseData = trx ? expense[0] : expense;
               if (!expenseData || expenseData.length === 0) {
                    throw new Error(`Expense with ID ${expenseId} not found`);
               }
               const expenseRecord = trx ? expenseData[0] : expenseData[0];
               if (Number(expenseRecord.branchid) !== Number(this.branchid)) throw new Error(`Expense ${expenseId} is outside your branch`);
               if (!isAdminOrManager && Number(expenseRecord.employeeid) !== this.employeeid) {
                    const decision = await new AuthorityService(this.tenantId).can(this.employeeid, 'expense.approve', Number(expenseRecord.amount), this.branchid);
                    if (!decision.allowed) throw new Error(`Unauthorized to include expense ${expenseId}: ${decision.reason}`);
               }
               if (expenseRecord.approved !== 1) {
                    throw new Error(`Expense ${expenseId} must be approved before it can be invoiced`);
               }
          }

          const insertQuery = `
            INSERT INTO invoices (invoice_number, invoice_date, due_date, merchant_id, employee_id, branch_id, total_amount, tax_amount, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;
          const values = [
               invoice_number,
               invoice_date,
               invoiceData.due_date || null,
               merchant_id,
               this.employeeid,
               this.branchid,
               total_amount,
               invoiceData.tax_amount || 0.00,
               invoiceData.status || 'Pending'
          ];
          const result = trx ? await trx.raw(insertQuery, values) : await promisifyQuery(this.tenantId, insertQuery, values);
          const invoiceId = trx ? result[0].insertId : result.insertId;

          for (const expenseId of expense_ids) {
               const linkQuery = 'INSERT INTO invoice_expenses (invoice_id, expense_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE invoice_id = invoice_id';
               if (trx) {
                    await trx.raw(linkQuery, [invoiceId, expenseId]);
               } else {
                    await promisifyQuery(this.tenantId, linkQuery, [invoiceId, expenseId]);
               }
          }

          return { invoiceId, invoice_number };
     }

     async getInvoices(
          filters: {
               page?: number;
               count?: number;
               status?: string;
               from?: string;
               to?: string;
               search?: string;
               invoiceId?: number;
               expenseId?: number;
               sortby?: 'DESC' | 'ASC';
          } = {}
     ): Promise<any> {
          const connection = await KnexConnection(this.tenantId);

          const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
          if (!record || record.length === 0) {
               throw new Error('User not found');
          }

          const role = record[0]['role'];
          const isAdminOrManager = roleAllowed(role, ['admin', 'manager'])
               || (await new AuthorityService(this.tenantId).can(this.employeeid, 'expense.view', null, this.branchid)).allowed;

          let baseQuery = connection('invoices as i')
               .leftJoin('expense_merchants as em', 'i.merchant_id', 'em.id')
               .leftJoin('invoice_expenses as ie', 'i.id', 'ie.invoice_id')
               .leftJoin('expensesrecord as er', 'ie.expense_id', 'er.id')
               .leftJoin('expense_payments as ep', 'er.id', 'ep.expense_id')
               .leftJoin('expense_payment_reversals as epr', 'ep.id', 'epr.payment_id')
               .leftJoin('roles as r', 'epr.reversed_by', 'r.employeeid')
               .select(
                    'i.*',
                    'er.id as expense_id',
                    'em.name as merchant_name',
                    'ep.id as payment_id',
                    'ep.amount as payment_amount',
                    'ep.status as payment_status',
                    'ep.is_reversed',
                    connection.raw('CASE WHEN ep.is_reversed = 1 THEN "Reversed" ELSE ep.status END as final_payment_status'),
                    'epr.id as reversal_id',
                    'epr.reversed_amount',
                    'epr.reversed_by',
                    'epr.reversal_reason',
                    'epr.reversed_on',
                    'r.username as reversed_by_name',
                    connection.raw('COUNT(DISTINCT ie.expense_id) as expense_count'),
                    connection.raw('MIN(er.groupId) as groupId')
               );

          if (!isAdminOrManager) {
               baseQuery.where('i.employee_id', this.employeeid);
          }

          if (filters.status) {
               baseQuery.where('i.status', filters.status);
          }

          baseQuery.where('i.branch_id', this.branchid);
          if (filters.invoiceId) baseQuery.where('i.id', filters.invoiceId);
          if (filters.expenseId) baseQuery.where('er.id', filters.expenseId);

          if (filters.from && filters.to) {
               baseQuery.whereBetween('i.invoice_date', [filters.from, filters.to]);
          }

          if (filters.search) {
               baseQuery.where(function () {
                    this.where('i.invoice_number', 'like', `%${filters.search}%`)
                         .orWhere('em.name', 'like', `%${filters.search}%`);
               });
          }

          baseQuery.groupBy('i.id').orderBy('i.created_on', filters.sortby?.toLowerCase() || 'desc');

          const countQuery = connection('invoices as i')
               .leftJoin('expense_merchants as em', 'i.merchant_id', 'em.id')
               .leftJoin('invoice_expenses as ie', 'i.id', 'ie.invoice_id')
               .leftJoin('expensesrecord as er', 'ie.expense_id', 'er.id')
               .select(connection.raw('COUNT(DISTINCT i.id) as total'));

          if (!isAdminOrManager) {
               countQuery.where('i.employee_id', this.employeeid);
          }

          if (filters.status) {
               countQuery.where('i.status', filters.status);
          }

          countQuery.where('i.branch_id', this.branchid);
          if (filters.invoiceId) countQuery.where('i.id', filters.invoiceId);
          if (filters.expenseId) countQuery.where('er.id', filters.expenseId);

          if (filters.from && filters.to) {
               countQuery.whereBetween('i.invoice_date', [filters.from, filters.to]);
          }

          if (filters.search) {
               countQuery.where(function () {
                    this.where('i.invoice_number', 'like', `%${filters.search}%`)
                         .orWhere('em.name', 'like', `%${filters.search}%`);
               });
          }

          const totalResult = await countQuery.first() as any;
          const total = totalResult?.total || 0;

          const page = filters.page || 1;
          const count = filters.count || 10;
          const results = await baseQuery.limit(count).offset((page - 1) * count);

          return {
               data: results,
               total,
               page,
               count,
               totalPages: Math.ceil(total / count)
          };
     }

     async getInvoiceById(invoiceId: number): Promise<any> {
          const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
          if (!record || record.length === 0) {
               throw new Error('User not found');
          }

          const role = record[0]['role'];
          const isAdminOrManager = roleAllowed(role, ['admin', 'manager'])
               || (await new AuthorityService(this.tenantId).can(this.employeeid, 'expense.view', null, this.branchid)).allowed;

          const query = `
            SELECT i.*, em.name as merchant_name
            FROM invoices i
            LEFT JOIN expense_merchants em ON i.merchant_id = em.id
            WHERE i.id = ? AND i.branch_id = ?
        `;
          const invoice = await promisifyQuery(this.tenantId, query, [invoiceId, this.branchid]);
          if (invoice.length === 0) {
               throw new Error('Invoice not found');
          }

          if (!isAdminOrManager && invoice[0].employee_id !== this.employeeid) {
               throw new Error('Unauthorized');
          }

          const expensesQuery = `
            SELECT er.*, ie.invoice_id
            FROM expensesrecord er
            JOIN invoice_expenses ie ON er.id = ie.expense_id
            WHERE ie.invoice_id = ?
        `;
          const expenses = await promisifyQuery(this.tenantId, expensesQuery, [invoiceId]);

          return { ...invoice[0], expenses };
     }

     async updateInvoiceStatus(invoiceId: number, status: 'Pending' | 'Approved' | 'Rejected' | 'Paid'): Promise<boolean> {
          const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
          if (!record || record.length === 0) {
               throw new Error('User not found');
          }

          const role = record[0]['role'];
          const isAdminOrManager = roleAllowed(role, ['admin', 'manager']);

          const invoiceQuery = 'SELECT employee_id FROM invoices WHERE id = ?';
          const invoice = await promisifyQuery(this.tenantId, invoiceQuery, [invoiceId]);
          if (invoice.length === 0) {
               throw new Error('Invoice not found');
          }

          if (!isAdminOrManager && invoice[0].employee_id !== this.employeeid) {
               throw new Error('Unauthorized');
          }

          const updateQuery = 'UPDATE invoices SET status = ?, updated_on = NOW() WHERE id = ?';
          const result = await promisifyQuery(this.tenantId, updateQuery, [status, invoiceId]);
          return rowAffected(result);
     }

     async updateInvoiceStatusIfFullyPaid(invoiceId: number, trx?: any): Promise<void> {
          const invoiceQuery = 'SELECT total_amount, status FROM invoices WHERE id = ?';
          const invoice = trx ? await trx.raw(invoiceQuery, [invoiceId]) : await promisifyQuery(this.tenantId, invoiceQuery, [invoiceId]);
          const invoiceData = trx ? invoice[0] : invoice;

          if (!invoiceData || invoiceData.length === 0) {
               return;
          }

          const invoiceRecord = trx ? invoiceData[0] : invoiceData[0];
          const invoiceTotal = parseFloat(invoiceRecord.total_amount);

          const paymentsQuery = `
               SELECT SUM(amount) as total_paid
               FROM expense_payments
               WHERE invoice_id = ? AND status = 'Paid' AND (is_reversed = 0 OR is_reversed IS NULL)
          `;
          const payments = trx ? await trx.raw(paymentsQuery, [invoiceId]) : await promisifyQuery(this.tenantId, paymentsQuery, [invoiceId]);
          const paymentsData = trx ? payments[0] : payments;
          const totalPaid = parseFloat((trx ? paymentsData[0] : paymentsData[0])?.total_paid || 0);

          if (invoiceRecord.status === 'Rejected') {
               return;
          }

          let nextStatus: 'Paid' | 'Pending' | null = null;
          if (totalPaid >= invoiceTotal) {
               nextStatus = 'Paid';
          } else if (invoiceRecord.status === 'Paid') {
               nextStatus = 'Pending';
          }

          if (!nextStatus || nextStatus === invoiceRecord.status) {
               return;
          }

          const updateQuery = 'UPDATE invoices SET status = ?, updated_on = NOW() WHERE id = ?';
          if (trx) {
               await trx.raw(updateQuery, [nextStatus, invoiceId]);
          } else {
               await promisifyQuery(this.tenantId, updateQuery, [nextStatus, invoiceId]);
          }
     }

     async addPayment(
          paymentData: {
               expense_id: number;
               invoice_id?: number;
               payment_date: string;
               amount: number;
               method: string;
               status?: 'Paid' | 'Pending' | 'Failed';
          },
          trx?: any
     ): Promise<any> {
          try {
               const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
               if (!record || record.length === 0) {
                    throw new Error('User not found');
               }

               const role = record[0]['role'];
               const isAdminOrManager = roleAllowed(role, ['admin', 'manager']);

               const { expense_id, payment_date, amount, method } = paymentData;
               if (!expense_id || !payment_date || !amount || !method) {
                    throw new Error('Required fields are missing');
               }

               const expenseQuery = 'SELECT id, employeeid, approved FROM expensesrecord WHERE id = ?';
               const expense = trx ? await trx.raw(expenseQuery, [expense_id]) : await promisifyQuery(this.tenantId, expenseQuery, [expense_id]);
               const expenseData = trx ? expense[0] : expense;
               if (!expenseData || expenseData.length === 0) {
                    throw new Error(`Expense with ID ${expense_id} not found in the system`);
               }

               const expenseRecord = trx ? expenseData[0] : expenseData[0];
               if (expenseRecord.approved !== 1) {
                    throw new Error(`Cannot add payment for expense ${expense_id} - expense must be approved first`);
               }

               if (!isAdminOrManager && expenseRecord.employeeid !== this.employeeid) {
                    throw new Error('Unauthorized');
               }

               if (paymentData.invoice_id) {
                    const invoiceQuery = 'SELECT id, employee_id FROM invoices WHERE id = ?';
                    const invoice = trx ? await trx.raw(invoiceQuery, [paymentData.invoice_id]) : await promisifyQuery(this.tenantId, invoiceQuery, [paymentData.invoice_id]);
                    const invoiceData = trx ? invoice[0] : invoice;
                    if (!invoiceData || invoiceData.length === 0) {
                         throw new Error('Invoice not found');
                    }
                    const invoiceRecord = trx ? invoiceData[0] : invoiceData[0];
                    if (!isAdminOrManager && invoiceRecord.employee_id !== this.employeeid) {
                         throw new Error('Unauthorized');
                    }

               }

               const existingPaymentQuery = `
               SELECT id FROM expense_payments
               WHERE expense_id = ? AND invoice_id = ? AND status = 'Paid'
          `;
               const existingPayment = trx ? await trx.raw(existingPaymentQuery, [expense_id, paymentData.invoice_id || null]) : await promisifyQuery(this.tenantId, existingPaymentQuery, [expense_id, paymentData.invoice_id || null]);
               const existingPaymentData = trx ? existingPayment[0] : existingPayment;
               if (existingPaymentData && existingPaymentData.length > 0) {
                    throw new Error(`Payment already exists for expense ${expense_id}${paymentData.invoice_id ? ` and invoice ${paymentData.invoice_id}` : ''}. Duplicate payments are not allowed.`);
               }

               const insertQuery = `
            INSERT INTO expense_payments (expense_id, invoice_id, payment_date, amount, method, status, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `;
               const values = [
                    expense_id,
                    paymentData.invoice_id || null,
                    payment_date,
                    amount,
                    method,
                    paymentData.status || 'Paid',
                    this.employeeid
               ];
               const result = trx ? await trx.raw(insertQuery, values) : await promisifyQuery(this.tenantId, insertQuery, values);
               const paymentId = trx ? result[0].insertId : result.insertId;

               if (paymentData.invoice_id) {
                    await this.updateInvoiceStatusIfFullyPaid(paymentData.invoice_id, trx);
               }

               await enqueueExpensePayment(this.tenantId, Number(paymentId), trx);

               return { paymentId };
          } catch (error) {
               console.error('Error in addPayment:', error);
               throw error;
          }
     }

     async getPayments(
          filters: {
               expense_id?: number;
               invoice_id?: number;
               status?: string;
               page?: number;
               count?: number;
          } = {}
     ): Promise<any> {
          const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
          if (!record || record.length === 0) {
               throw new Error('User not found');
          }
          const role = record[0]['role'];
          const isAdminOrManager = roleAllowed(role, ['admin', 'manager'])
               || (await new AuthorityService(this.tenantId).can(this.employeeid, 'expense.view', null, this.branchid)).allowed;

          let query = 'SELECT * FROM expense_payments';
          let values: (number | string)[] = [];
          let hasWhere = false;

          const addCondition = (condition: string, params: (number | string)[] = []) => {
               query += ` ${hasWhere ? 'AND' : 'WHERE'} ${condition}`;
               values.push(...params);
               hasWhere = true;
          };
          addCondition('expense_id IN (SELECT id FROM expensesrecord WHERE branchid = ?)', [this.branchid]);

          if (!isAdminOrManager) {
               const subQuery = `
                SELECT id FROM expensesrecord WHERE employeeid = ?
                UNION
                SELECT ie.expense_id FROM invoice_expenses ie
                JOIN invoices i ON ie.invoice_id = i.id
                WHERE i.employee_id = ?
            `;
               addCondition(`expense_id IN (${subQuery})`, [this.employeeid, this.employeeid]);
          }

          if (filters.expense_id) {
               addCondition('expense_id = ?', [filters.expense_id]);
          }

          if (filters.invoice_id) {
               console.log('Filtering by invoice_id:', filters.invoice_id);
               addCondition('invoice_id = ?', [filters.invoice_id]);
          }

          if (filters.status) {
               addCondition('status = ?', [filters.status]);
          }

          query += ' ORDER BY created_on DESC';

          const pageQuery = { count: filters.count || 10, page: filters.page || 1 };
          return await paginationQuery(pageQuery, query, values, this.tenantId);
     }

     async createExpensesAndInvoice(
          expensesData: Array<Omit<PrimeLimsTableexpensesrecord, 'id'>>,
          invoiceData: {
               invoice_number?: string;
               invoice_date: string;
               due_date?: string;
               merchant_id: number;
               total_amount: number;
               tax_amount?: number;
               status?: 'Pending' | 'Approved' | 'Rejected' | 'Paid';
          },
          trx?: any
     ): Promise<any> {
          try {
               const expenseService = new ExpenseService(this.employeeid, this.branchid, this.tenantId, null, trx);

               const groupId = expenseService['generateGroupId']();

               const expenseIds: number[] = [];
               for (const expense of expensesData) {
                    const expenseId = await expenseService.generateNewExpense(expense, groupId, trx);
                    if (expenseId) {
                         expenseIds.push(expenseId);
                    } else {
                         throw new Error('Failed to create expense');
                    }
               }

               let invoice_number = invoiceData.invoice_number;
               if (!invoice_number) {
                    const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
                    const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
                    invoice_number = `INV-${timestamp}-${random}`;
               }

               let invoiceInsertData = {
                    invoice_number,
                    invoice_date: invoiceData.invoice_date,
                    due_date: invoiceData.due_date || null,
                    merchant_id: invoiceData.merchant_id,
                    employee_id: this.employeeid,
                    branch_id: this.branchid,
                    total_amount: invoiceData.total_amount,
                    tax_amount: invoiceData.tax_amount || 0.00,
                    status: invoiceData.status || 'Pending'
               };

               let invoiceId;
               if (trx) {
                    const result = await trx('invoices').insert(invoiceInsertData);
                    invoiceId = result[0];
               } else {
                    const connection = await KnexConnection(this.tenantId);
                    const result = await connection('invoices').insert(invoiceInsertData);
                    invoiceId = result[0];
               }


               // Link expenses to invoice
               for (const expenseId of expenseIds) {
                    if (trx) {
                         await trx('invoice_expenses').insert({
                              invoice_id: invoiceId,
                              expense_id: expenseId
                         }).onConflict(['invoice_id', 'expense_id']).merge();
                    } else {
                         const connection = await KnexConnection(this.tenantId);
                         await connection('invoice_expenses').insert({
                              invoice_id: invoiceId,
                              expense_id: expenseId
                         }).onConflict(['invoice_id', 'expense_id']).merge();
                    }
               }

               return {
                    message: 'Expenses and invoice created successfully',
                    expenseIds,
                    invoiceId,
                    invoice_number,
                    groupId,
                    requiresApproval: false // Since we're creating the invoice immediately
               };
          } catch (error) {
               logger.error('Error in createExpensesAndInvoice:', error);
               throw error;
          }
     }

     async addExpensesToInvoice(invoiceId: number, newExpenseIds: number[]): Promise<any> {
          const record = await new User(null, null, null, null, null).userExistWithId(this.employeeid, this.tenantId);
          if (!record || record.length === 0) {
               throw new Error('User not found');
          }

          const role = record[0]['role'];
          const isAdminOrManager = roleAllowed(role, ['admin', 'manager']);

          const invoiceQuery = 'SELECT id, employee_id, merchant_id FROM invoices WHERE id = ? AND branch_id = ?';
          const invoice = await promisifyQuery(this.tenantId, invoiceQuery, [invoiceId, this.branchid]);
          if (invoice.length === 0) {
               throw new Error('Invoice not found');
          }

          for (const expenseId of newExpenseIds) {
               const expenseQuery = 'SELECT id, employeeid, approved, branchid, amount FROM expensesrecord WHERE id = ?';
               const expense = await promisifyQuery(this.tenantId, expenseQuery, [expenseId]);
               if (expense.length === 0) {
                    throw new Error(`Expense with ID ${expenseId} not found`);
               }
               if (Number(expense[0].branchid) !== Number(this.branchid)) throw new Error(`Expense ${expenseId} is outside your branch`);
               if (!isAdminOrManager && (Number(expense[0].employeeid) !== this.employeeid || Number(invoice[0].employee_id) !== this.employeeid)) {
                    const decision = await new AuthorityService(this.tenantId).can(this.employeeid, 'expense.approve', Number(expense[0].amount), this.branchid);
                    if (!decision.allowed) throw new Error(`Unauthorized to include expense ${expenseId}: ${decision.reason}`);
               }
               if (expense[0].approved !== 1) {
                    throw new Error(`Expense ${expenseId} must be approved before it can be added to an invoice`);
               }

               const existingLinkQuery = 'SELECT invoice_id FROM invoice_expenses WHERE expense_id = ?';
               const existingLink = await promisifyQuery(this.tenantId, existingLinkQuery, [expenseId]);
               if (existingLink.length > 0) {
                    throw new Error(`Expense ${expenseId} is already linked to an invoice`);
               }
          }

          for (const expenseId of newExpenseIds) {
               const linkQuery = 'INSERT INTO invoice_expenses (invoice_id, expense_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE invoice_id = invoice_id';
               await promisifyQuery(this.tenantId, linkQuery, [invoiceId, expenseId]);
          }

          const allExpenseIdsQuery = 'SELECT expense_id FROM invoice_expenses WHERE invoice_id = ?';
          const allExpenseLinks = await promisifyQuery(this.tenantId, allExpenseIdsQuery, [invoiceId]);
          const allExpenseIds = allExpenseLinks.map((link: { expense_id: number }) => link.expense_id);

          const newTotalAmount = await this.calculateTotalFromExpenses(allExpenseIds);

          const updateQuery = 'UPDATE invoices SET total_amount = ?, updated_on = NOW() WHERE id = ?';
          await promisifyQuery(this.tenantId, updateQuery, [newTotalAmount, invoiceId]);

          return { invoiceId, totalAmount: newTotalAmount, addedExpenses: newExpenseIds };
     }

     async calculateTotalAmount(expenseIds: number[]): Promise<number> {
          if (!Array.isArray(expenseIds) || expenseIds.length === 0) {
               throw new Error('Invalid expense IDs');
          }

          const query = `
            SELECT SUM(total_amount) as total_amount
            FROM expensesrecord
            WHERE id IN (?)
        `;
          const result = await promisifyQuery(this.tenantId, query, [expenseIds]);
          return result[0]?.total_amount || 0;
     }


     async getPaymentsBetweenDates(tenantId: number, from: string, to: string): Promise<any[]> {
          const query = `
               SELECT 
               expense_payments.*,
               expensesrecord.*,
               expense_merchants.*,
               roles.username AS paid_by
               FROM expense_payments
               LEFT JOIN expensesrecord ON expense_payments.expense_id = expensesrecord.id
               LEFT JOIN expense_merchants ON expensesrecord.merchant = expense_merchants.id
               LEFT JOIN roles ON expense_payments.created_by = roles.employeeid

               WHERE payment_date BETWEEN ? AND ? AND (expense_payments.is_reversed = 0 OR expense_payments.is_reversed IS NULL)
          `;
          return promisifyQuery(tenantId, query, [from, to]);
     }


     async getSumOfPayments(tenantId: number, start: string, end: string): Promise<number> {
          const query = `
               SELECT SUM(amount) as total_payments FROM expense_payments
               WHERE payment_date BETWEEN ? AND ? AND status = 'Paid' AND (is_reversed = 0 OR is_reversed IS NULL)
          `;
          const result = await promisifyQuery(tenantId, query, [start, end]);
          return result[0]?.total_payments || 0;
     }

     async reversePayment(paymentId: number, reversalReason?: string): Promise<any> {
          const fail = (message: string, statusCode = 409): never => {
               throw Object.assign(new Error(message), { statusCode });
          };
          if (!Number.isSafeInteger(paymentId) || paymentId <= 0) fail('A valid payment is required', 400);
          const reason = String(reversalReason || '').trim();
          if (reason.length < 3) fail('Enter a reversal reason of at least 3 characters', 400);
          if (!Number.isSafeInteger(this.branchid) || this.branchid <= 0) fail('Select a valid operating branch before reversing a payment', 400);

          // Keep the commission-specific reversal workflow (its own authority, row locks,
          // finalization checks and transaction) separate from ordinary expense reversals.
          const connection = await KnexConnection(this.tenantId);
          const preliminaryPayment = await connection('expense_payments').where({ id: paymentId }).first();
          if (!preliminaryPayment) fail(`Payment with ID ${paymentId} not found`, 404);
          if (!preliminaryPayment.expense_id) fail('This payment is not linked to an ordinary expense', 409);
          const controlled = await connection.schema.hasTable('commission_batch_payments')
               ? await reverseControlledCommissionPayment(this.tenantId, this.employeeid, this.branchid, preliminaryPayment, reason)
               : null;
          if (controlled) return controlled;

          return connection.transaction(async (trx: any) => {
               const payment = await trx('expense_payments').where({ id: paymentId }).forUpdate().first();
               if (!payment) fail(`Payment with ID ${paymentId} not found`, 404);
               if (Number(payment.expense_id) <= 0) fail('This payment is not linked to an ordinary expense', 409);

               const expense = await trx('expensesrecord').where({ id: payment.expense_id }).forUpdate().first();
               if (!expense || Number(expense.branchid) !== this.branchid) fail('Payment was not found in your operating branch', 404);
               if (payment.branchid != null && Number(payment.branchid) !== this.branchid) fail('Payment was not found in your operating branch', 404);
               if (Number(payment.is_reversed) === 1) fail('This payment has already been reversed', 409);
               if (String(payment.status).toLowerCase() !== 'paid') fail('Only a finalized paid expense payment can be reversed', 409);
               if (Number(expense.approved) !== 1) fail('Only an approved ordinary expense payment can be reversed', 409);
               const expenseStatus = String(expense.workflow_status || '').toLowerCase();
               if (expenseStatus && !['approved', 'payment_pending', 'paid'].includes(expenseStatus)) {
                    fail('The expense is not in a reversible payment state', 409);
               }
               const amount = Number(payment.amount);
               if (!Number.isFinite(amount) || amount <= 0) fail('The payment amount is invalid; contact an administrator', 409);
               const expenseAmount = Number(expense.amount);
               if (!Number.isFinite(expenseAmount) || expenseAmount <= 0) fail('The expense amount is invalid; contact an administrator', 409);

               const authority = await new AuthorityService(this.tenantId).can(
                    this.employeeid, 'expense.reverse', amount, Number(expense.branchid)
               );
               if (!authority.allowed) fail(authority.reason, 403);

               let invoice: any = null;
               if (payment.invoice_id != null) {
                    invoice = await trx('invoices').where({ id: payment.invoice_id }).forUpdate().first();
                    if (!invoice || Number(invoice.branch_id) !== this.branchid) fail('Linked invoice was not found in your operating branch', 404);
                    if (!Number.isFinite(Number(invoice.total_amount)) || Number(invoice.total_amount) <= 0) fail('The linked invoice total is invalid; contact an administrator', 409);
                    const membership = await trx('invoice_expenses')
                         .where({ invoice_id: payment.invoice_id, expense_id: payment.expense_id }).first();
                    if (!membership) fail('The payment invoice is no longer linked to its expense; contact an administrator', 409);
                    if (!['approved', 'paid'].includes(String(invoice.status || '').toLowerCase())) {
                         fail('The linked invoice is not in an approved payment state and cannot be reversed', 409);
                    }
               }

               // Supplier and non-controlled commission payments have independent
               // accounting/workflow ownership; never partially reverse or delete them here.
               if (trx.schema && await trx.schema.hasTable('inv_supplier_payments')) {
                    const supplierPayment = await trx('inv_supplier_payments').where((query: any) => {
                         query.where({ expense_id: payment.expense_id });
                         if (payment.invoice_id != null) query.orWhere({ expense_invoice_id: payment.invoice_id });
                    }).forUpdate().first();
                    if (supplierPayment) fail('This payment is managed by Supplier Payments. Reverse or refund it from the supplier payment workflow; ordinary expense reversal is not permitted.', 409);
               }
               if (trx.schema && await trx.schema.hasTable('commission_batch_payments')) {
                    const commissionPayment = await trx('commission_batch_payments').where((query: any) => {
                         query.where({ expense_id: payment.expense_id });
                         if (payment.invoice_id != null) query.orWhere({ expense_invoice_id: payment.invoice_id });
                    }).forUpdate().first();
                    if (commissionPayment) fail('This payment is linked to a commission batch. Use the commission payment reversal workflow; ordinary expense reversal is not permitted.', 409);
               }

               const finalization = new FinancialFinalizationGuard(this.tenantId, trx);
               await finalization.assertRecordMutable('expensesrecord', expense.id);
               await finalization.assertRecordMutable('expense_payments', payment.id);
               await finalization.assertDateOpen(Number(expense.branchid), payment.payment_date);
               await finalization.assertDateOpen(Number(expense.branchid), new Date());
               if (invoice) await finalization.assertRecordMutable('invoices', invoice.id);

               const reversalRows = await trx('expense_payment_reversals').where({ payment_id: payment.id }).forUpdate();
               if (reversalRows.length) fail('This payment already has a reversal record', 409);
               const [reversalId] = await trx('expense_payment_reversals').insert({
                    payment_id: payment.id,
                    expense_id: payment.expense_id,
                    invoice_id: payment.invoice_id || null,
                    reversed_amount: amount,
                    reversed_by: this.employeeid,
                    reversal_reason: reason,
                    reversal_method: payment.method || null,
                    reversed_on: trx.fn.now(),
                    created_at: trx.fn.now(),
               });
               const updatedPayment = await trx('expense_payments').where({ id: payment.id })
                    .update({ is_reversed: true, reversal_id: reversalId, reversed_on: trx.fn.now() });
               if (!updatedPayment) fail('This payment was already reversed by another request', 409);

               const paidTotal = await trx('expense_payments').where({ expense_id: payment.expense_id, status: 'Paid' })
                    .whereRaw('COALESCE(is_reversed, 0) = 0').sum('amount as total').first();
               const remainingPaid = Number(paidTotal?.total || 0);
               const fullyPaid = Number.isFinite(expenseAmount) && remainingPaid >= expenseAmount;
               const nextExpenseStatus = fullyPaid ? 'paid' : 'payment_pending';
               await trx('expensesrecord').where({ id: expense.id }).update({
                    workflow_status: nextExpenseStatus,
                    workflow_version: Number(expense.workflow_version || 1) + 1,
                    paid_by: fullyPaid ? expense.paid_by || null : null,
                    paid_at: fullyPaid ? expense.paid_at || null : null,
              });

               if (invoice) {
                    const invoicePaid = await trx('expense_payments').where({ invoice_id: invoice.id, status: 'Paid' })
                         .whereRaw('COALESCE(is_reversed, 0) = 0').sum('amount as total').first();
                    await trx('invoices').where({ id: invoice.id }).update({
                         status: Number(invoicePaid?.total || 0) >= Number(invoice.total_amount) ? 'Paid' : 'Approved',
                         updated_on: trx.fn.now(),
                    });
               }

               await trx('expense_approval_actions').insert({
                    expense_id: expense.id,
                    action: 'payment_reversed',
                    from_status: expenseStatus || (Number(expense.approved) === 1 ? 'approved' : 'pending_approval'),
                    to_status: nextExpenseStatus,
                    actor_employeeid: this.employeeid,
                    actor_branchid: this.branchid,
                    amount,
                    reason,
                    authority_delegation_id: authority.delegationId,
                    authority_source: authority.source,
                    workflow_version: Number(expense.workflow_version || 1) + 1,
                    metadata: JSON.stringify({ paymentId: payment.id, reversalId }),
                    created_at: trx.fn.now(),
               });

               // The accounting integration inserts only into its outbox in this same
               // transaction; actual ledger posting remains asynchronous and retryable.
               await enqueueExpensePaymentReversal(this.tenantId, Number(payment.id), trx);
               return {
                    success: true,
                    message: `Payment of ${amount} has been successfully reversed`,
                    payment_id: Number(payment.id),
                    reversal_id: Number(reversalId),
                    expense_id: Number(expense.id),
                    amount_reversed: amount,
                    reversed_by: this.employeeid,
                    reversed_on: new Date().toISOString(),
               };
          });
     }
}
