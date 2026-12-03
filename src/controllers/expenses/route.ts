import express from "express";
import multer from "multer";
import {
  createExpenses,
  getExpensesRecord,
  getSingleExpense,
  getReceiptImage,
  getExpenseImageList,
  deleteReceiptsList,
  updateExpenseDecision,
  createExpenseCategory,
  updateExpenseCategory,
  getAllExpenseCategory,
  updateExpenseRecord,
  getExpenseLog,
  markOutsourceCasesAsExpense,
  markCaseAsDone,
  createExpensesAndInvoice,
  createInvoice,
  getInvoices,
  addPayment,
  getPayments,
  getExpensesByGroup,
  markSupplierPaymentAsExpense,
  reverseExpensePayment,
  getReversedPayments,
} from "./expenseHandlers";
import { ExpenseAnalyticsController } from "./ExpenseAnalyticsController";
import { handleOverLoad } from "../../hooks/helper";
import { checkTokenExists } from "../../middleware/validateTenancy";
import { requireAuthority } from "../../middleware/authority";
import { PaymentAccountController } from "./PaymentAccountController";
import { ExpenseWorkflowController } from "./ExpenseWorkflowController";
import { getAuthUser } from '../../middleware/authority';
import { assertExpenseAccess, ExpenseReceiptService } from '../../models/Expenses/ExpenseReceiptService';
import { ExpenseNextActions } from './ExpenseNextActions';
import { bindExpenseIdentity } from '../../middleware/expenseIdentity';
import { createExpenseMerchant, updateExpenseMerchant, getAllExpenseMerchants } from './ExpenseMerchantController';
import { requireExpenseAnalyticsAccess } from '../../middleware/expenseAnalyticsAccess';
import { ExpenseWorkflowService } from '../../models/Expenses/ExpenseWorkflowService';

const router = express.Router();
router.use('/api/v1/expenses/analytics', requireExpenseAnalyticsAccess);
router.use(['/api/v1/expenses', '/api/v1/expense', '/api/v1/supplier-payments', '/api/v1/outsourced/cases'], bindExpenseIdentity);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 10, fields: 2 } });

router.post("/api/v1/expense/merchant", handleOverLoad(createExpenseMerchant));
router.put("/api/v1/expense/merchant", handleOverLoad(updateExpenseMerchant));
router.get("/api/v1/expense/merchants", handleOverLoad(getAllExpenseMerchants));

router.post("/api/v1/expenses", checkTokenExists, requireAuthority('expense.create'), handleOverLoad(createExpenses));
router.get("/api/v1/expenses/group/:groupId", handleOverLoad(getExpensesByGroup));
router.put('/api/v1/expenses', checkTokenExists, requireAuthority('expense.edit'), handleOverLoad(updateExpenseRecord));
router.get("/api/v1/expenses/records", getExpensesRecord);
router.get('/api/v1/expenses/audit/:expenseId', handleOverLoad(getExpenseLog))
router.get('/api/v1/expenses/:expenseId/workflow-history', checkTokenExists, ExpenseWorkflowController.history);
router.get('/api/v1/expenses/:expenseId/next-actions', checkTokenExists, ExpenseNextActions);
router.post('/api/v1/expenses/:expenseId/cancel', checkTokenExists, ExpenseWorkflowController.cancel);
router.post('/api/v1/expenses/:expenseId/submit', checkTokenExists, async (req, res) => {
  try {
    await new ExpenseWorkflowService(getAuthUser(req)!.tenantId).submit(getAuthUser(req)!, Number(req.params.expenseId));
    res.json({ success: true });
  } catch (error: any) {
    const message = error.message || 'Unable to submit expense';
    res.status(/not found/i.test(message) ? 404 : /authority|delegated|branch/i.test(message) ? 403 : 400).json({ success: false, message });
  }
});
router.get('/api/v1/expenses/workflow/controls', checkTokenExists, requireAuthority('expense.configure'), ExpenseWorkflowController.controls);
router.put('/api/v1/expenses/workflow/controls', checkTokenExists, requireAuthority('expense.configure'), ExpenseWorkflowController.updateControls);
router.get("/api/v1/expenses/record/single", getSingleExpense);
router.put('/api/v1/expense/record/single', checkTokenExists, requireAuthority('expense.edit'), handleOverLoad(updateExpenseRecord));
router.post('/api/v1/expenses/receipt/upload', async (req, res) => {
  try {
    await assertExpenseAccess(getAuthUser(req)!, Number(req.query.id));
    upload.array('images', 10)(req, res, async (error: any) => {
      if (error) return res.status(400).json({ status: 'error', message: error.code === 'LIMIT_FILE_SIZE' ? 'Each receipt must be 5 MB or smaller' : 'Choose up to 10 receipt files' });
      try {
        const files = await new ExpenseReceiptService(getAuthUser(req)!).upload(Number(req.query.id), (req.files || []) as Express.Multer.File[]);
        res.json({ status: 'success', files });
      } catch (failure: any) { res.status(failure.statusCode || 400).json({ status: 'error', message: failure.message }); }
    });
  } catch (error: any) { res.status(error.statusCode || 403).json({ status: 'error', message: error.message }); }
});
router.get("/api/v1/expenses/receipt/upload/images", getReceiptImage);
router.get("/api/v1/expenses/receipt/uploaded/images/list", getExpenseImageList);
router.delete("/api/v1/expenses/receipt/uploaded/images", deleteReceiptsList);
router.post(
  "/api/v1/expense/pending/decision",
  checkTokenExists,
  updateExpenseDecision
);
router.post("/api/v1/expense/new/category", handleOverLoad(createExpenseCategory));
router.put("/api/v1/expense/new/category", updateExpenseCategory);
router.get("/api/v1/expense/get/category", getAllExpenseCategory);

router.post('/api/v1/outsourced/cases/mark-expense', handleOverLoad(markOutsourceCasesAsExpense));
router.put('/api/v1/outsourced/cases/confirm-done', handleOverLoad(markCaseAsDone));
router.post('/api/v1/supplier-payments/mark-expense', handleOverLoad(markSupplierPaymentAsExpense));

router.post('/api/v1/expenses/invoice/create-with-expenses', requireAuthority('expense.create'), handleOverLoad(createExpensesAndInvoice));
router.post('/api/v1/expenses/invoice', handleOverLoad(createInvoice));
router.get('/api/v1/expenses/invoices', handleOverLoad(getInvoices));
router.post(
  '/api/v1/expenses/payment',
  checkTokenExists,
  handleOverLoad(addPayment)
);
router.get('/api/v1/expenses/payment-accounts', checkTokenExists, PaymentAccountController.listAvailable);
router.get('/api/v1/expenses/payment-accounts/options', checkTokenExists, requireAuthority('payment_account.manage'), PaymentAccountController.managementOptions);
router.get('/api/v1/expenses/payment-accounts/manage', checkTokenExists, requireAuthority('payment_account.manage'), PaymentAccountController.listAll);
router.post('/api/v1/expenses/payment-accounts', checkTokenExists, requireAuthority('payment_account.manage'), PaymentAccountController.create);
router.put('/api/v1/expenses/payment-accounts/:id/access', checkTokenExists, requireAuthority('payment_account.manage'), PaymentAccountController.grantAccess);
router.get('/api/v1/expenses/payments', handleOverLoad(getPayments));
router.post('/api/v1/expenses/payment/reverse', handleOverLoad(reverseExpensePayment));
router.get('/api/v1/expenses/payments/reversed', handleOverLoad(getReversedPayments));

// Analytics routes
router.get('/api/v1/expenses/analytics/daily', handleOverLoad(ExpenseAnalyticsController.getDailyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/comparison', handleOverLoad(ExpenseAnalyticsController.getExpenseComparisonByPeriod));
router.get('/api/v1/expenses/analytics/category-item-comparison', handleOverLoad(ExpenseAnalyticsController.getExpenseCategoryItemComparison));
router.get('/api/v1/expenses/analytics/trends/category', handleOverLoad(ExpenseAnalyticsController.getExpenseTrendsByCategory));
router.get('/api/v1/expenses/analytics/trends/employee', handleOverLoad(ExpenseAnalyticsController.getExpenseTrendsByEmployee));
router.get('/api/v1/expenses/analytics/trends/merchant', handleOverLoad(ExpenseAnalyticsController.getExpenseTrendsByMerchant));
router.get('/api/v1/expenses/analytics/hourly', handleOverLoad(ExpenseAnalyticsController.getHourlyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/monthly', handleOverLoad(ExpenseAnalyticsController.getMonthlyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/weekly', handleOverLoad(ExpenseAnalyticsController.getWeeklyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/quarterly', handleOverLoad(ExpenseAnalyticsController.getQuarterlyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/yearly', handleOverLoad(ExpenseAnalyticsController.getYearlyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/branch', handleOverLoad(ExpenseAnalyticsController.getExpenseAnalyticsByBranch));
router.get('/api/v1/expenses/analytics/top-categories', handleOverLoad(ExpenseAnalyticsController.getTopExpenseCategories));
router.get('/api/v1/expenses/analytics/payment-status', handleOverLoad(ExpenseAnalyticsController.getExpensePaymentStatusAnalytics));
router.get('/api/v1/expenses/analytics/rejected/monthly', handleOverLoad(ExpenseAnalyticsController.getRejectedExpenseAnalyticsByMonth));
router.get('/api/v1/expenses/analytics/rejected/monthly/details', handleOverLoad(ExpenseAnalyticsController.getRejectedExpenseDetailsByMonth));
router.get('/api/v1/expenses/analytics/rejected', handleOverLoad(ExpenseAnalyticsController.getRejectedExpenseAnalytics));
router.get('/api/v1/expenses/analytics/branch-monthly', handleOverLoad(ExpenseAnalyticsController.getBranchMonthlyExpenseAnalytics));
router.get('/api/v1/expenses/analytics/buckets', handleOverLoad(ExpenseAnalyticsController.getExpenseBuckets));
router.get('/api/v1/expenses/analytics/growth-rate', handleOverLoad(ExpenseAnalyticsController.getExpenseGrowthRateAnalytics));
router.get('/api/v1/expenses/analytics/approval-timeline', handleOverLoad(ExpenseAnalyticsController.getExpenseApprovalTimelineAnalytics));
router.get("/api/v1/expenses/analytics/breakdown-admin-level", handleOverLoad(ExpenseAnalyticsController.getRecurringExpenseAnalytics))
router.get('/api/v1/expenses/analytics/payments-by-merchant/:merchantId', handleOverLoad(ExpenseAnalyticsController.getPaymentsByMerchant));
export default router;
