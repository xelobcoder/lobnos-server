import { AuthUser } from '../../middleware/authority';

export type FinancialDayCloseStatus = 'draft' | 'accountant_submitted' | 'returned_to_accountant' | 'manager_approved' | 'finalized';
export type FinancialCloseType = 'daily' | 'period';

export interface FinancialCloseActionInput {
     pin: string;
     expectedVersion?: number;
     notes?: string;
     timezone?: string;
     overrideSegregationOfDuties?: boolean;
     overrideReason?: string;
     requestContext?: { ipAddress?: string | null; userAgent?: string | null; requestId?: string | null };
}

export interface ManagerCloseDecisionInput extends FinancialCloseActionInput {
     decision: 'approve' | 'reject';
     reason?: string;
}

export interface IFinancialDayCloseService {
     /** Creates or resubmits a branch/day close after PIN verification and reconciliation. */
     submit(actor: AuthUser, branchId: number, financialDate: string, input: FinancialCloseActionInput): Promise<any>;

     /** Creates or resubmits a branch/date-range close after PIN verification and reconciliation. */
     submitPeriod(actor: AuthUser, branchId: number, startDate: string, endDate: string, input: FinancialCloseActionInput): Promise<any>;

     /** Independent review by default; an explicit administrator exception requires PIN and reason. */
     managerDecision(actor: AuthUser, closureId: number, input: ManagerCloseDecisionInput): Promise<any>;

     /** Permanently finalizes a manager-approved day and creates immutable source-record manifests. */
     finalize(actor: AuthUser, closureId: number, input: FinancialCloseActionInput): Promise<any>;

     list(filters?: { branchId?: number; from?: string; to?: string; status?: FinancialDayCloseStatus; closeType?: FinancialCloseType; page?: number; count?: number }): Promise<any>;

     detail(actor: AuthUser, closureId: number): Promise<any>;
}
