import type { Request, Response } from 'express';
import { getAuthUser } from '../../middleware/authority';
import { assertExpenseAccess } from '../../models/Expenses/ExpenseReceiptService';
import { AuthorityService } from '../../accountingModule/services/AuthorityService';
import { ExpenseWorkflowService } from '../../models/Expenses/ExpenseWorkflowService';
import KnexConnection from '../../database/KnexConnections';

export async function ExpenseNextActions(req: Request, res: Response) {
     try {
          const actor = getAuthUser(req)!;
          const expense = await assertExpenseAccess(actor, Number(req.params.expenseId));
          const authority = new AuthorityService(actor.tenantId);
          const db = await KnexConnection(actor.tenantId);
          const paid = await db('expense_payments').where({ expense_id: expense.id, status: 'Paid' }).whereRaw('COALESCE(is_reversed, 0) = 0').sum('amount as total').first();
          const outstanding = Math.max(0, Number((Number(expense.amount) - Number(paid?.total || 0)).toFixed(2)));
          const [approval, rejection, payment, editing, submission, cancellation, controls] = await Promise.all([
               authority.can(actor.employeeid, 'expense.approve', Number(expense.amount), Number(expense.branchid)),
               authority.can(actor.employeeid, 'expense.reject', Number(expense.amount), Number(expense.branchid)),
               authority.canPayUpTo(actor.employeeid, outstanding, Number(expense.branchid)),
               authority.can(actor.employeeid, 'expense.edit', null, Number(expense.branchid)),
               authority.can(actor.employeeid, 'expense.submit', null, Number(expense.branchid)),
               authority.can(actor.employeeid, 'expense.cancel', null, Number(expense.branchid)),
               new ExpenseWorkflowService(actor.tenantId).controls(Number(expense.branchid)),
          ]);
          let canApprove = approval.allowed;
          let canReject = rejection.allowed;
          let reason = approval.reason;
          let rejectReason = rejection.reason;
          if (Number(expense.submitted_by ?? expense.employeeid) === actor.employeeid && !controls?.allow_self_approval) {
               const override = controls?.allow_approval_override ? await authority.can(actor.employeeid, 'expense.override_approval', Number(expense.amount), Number(expense.branchid)) : { allowed: false };
               if (!override.allowed) {
                    canApprove = false;
                    canReject = false;
                    reason = 'Self-approval is disabled for this branch. Another authorized reviewer must decide this expense.';
                    rejectReason = reason;
               }
          }
          let canPay = payment.allowed;
          let payReason = payment.reason;
          if ((controls?.require_separate_payer ?? true) && Number(expense.approvedby) === actor.employeeid) {
               if (canPay && !(await authority.can(actor.employeeid, 'expense.override_sod', Number(expense.amount), Number(expense.branchid))).allowed) {
                    canPay = false;
                    payReason = 'A separate authorized payer is required for this expense.';
               }
          }
          const recordedStatus = String(expense.workflow_status || 'pending_approval');
          const approved = Number(expense.approved);
          const status = recordedStatus === 'pending_approval' && approved !== 0
               ? (approved === 1 ? 'approved' : 'rejected')
               : recordedStatus;
          res.json({ success: true, canApprove: canApprove && status === 'pending_approval', canReject: canReject && status === 'pending_approval', canSubmit: submission.allowed && status === 'draft', canCancel: cancellation.allowed && ['draft', 'pending_approval', 'rejected'].includes(status) && [0, 2].includes(approved), canEdit: editing.allowed && ['draft', 'pending_approval', 'rejected'].includes(status), canPay: canPay && ['approved', 'payment_pending'].includes(status), canDeleteReceipts: (Number(expense.employeeid) === actor.employeeid || editing.allowed) && ['draft', 'pending_approval', 'rejected'].includes(status), reason, rejectReason, payReason });
     } catch (error: any) { res.status(error.statusCode || 400).json({ success: false, message: error.message }); }
}
