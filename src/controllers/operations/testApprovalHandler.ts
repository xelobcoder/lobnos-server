import KnexConnection from '../../database/KnexConnections';
import { getAuthUser } from '../../middleware/authority';
import { TestApprovalClass } from "../../models/operations/testApprovalClass";
import { Request, Response } from "express";
import { OperationsFailures } from "../../models/operations/types";
import ResultSettings from "../../models/application/appsettings/result-settings/resultSettings";
import { customError, responseError } from "../../hooks/helper";
import { InAppNotificationService } from "../../models/application/in-app-notifications/InAppNotificationService";
import { canPerformResultAction } from '../../models/operations/ResultPaymentPolicy';
import ImagingResultAuditRepository from '../../models/operations/imaging/ImagingResultAuditRepository';
import { normalizeRole } from '../../middleware/roles';
import { getAmrEntryData } from '../../models/operations/amr/AmrAstService';

export const getAscensionApprovalDetailsHandler = async (req: Request, res: Response) => {
     try {
          const actor = getAuthUser(req);
          if (!actor) return res.status(401).json({ status: false, message: 'Authentication required' });
          const id = Number(req.query.ascensionid);
          if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ status: false, message: 'Invalid ordered test ID' });
          const db = await KnexConnection(actor.tenantId);
          const row = await db('test_ascension as test').join('billing as bill', 'bill.billingid', 'test.billingid')
               .leftJoin('testdetails as panel', 'panel.testid', 'test.testid')
               .where('test.id', id).select('bill.branchid', 'test.testid', 'panel.hasDrugs').first();
          if (!row || actor.branch != null && Number(row.branchid) !== Number(actor.branch)) return res.status(404).json({ status: false, message: 'Ordered test not found in your branch' });
          const canValidate = normalizeRole(actor.role) === 'headoflaboratory' ||
               await ResultSettings.canStaffApproveResult(actor.tenantId, actor.employeeid);
          const sonographerUltrasound = normalizeRole(actor.role) === 'sonographer' &&
               actor.branch != null && Number(row.branchid) === Number(actor.branch) &&
               await ImagingResultAuditRepository.isUltrasoundTest(db, Number(row.testid)) &&
               await ImagingResultAuditRepository.isResultAuthor(db, id, Number(row.testid), actor.employeeid);
          if (!canValidate && !sonographerUltrasound) return res.status(403).json({ status: false, message: 'You do not have permission to validate results' });
          // Read the revision before the UI renders the result. Any intervening edit invalidates the approval request.
          const approval = await new TestApprovalClass(id).getAscensionApprovedDetail(actor.tenantId);
          if (!approval) return res.status(409).json({ status: false, message: 'Result approval configuration is missing' });
          const staff = await new TestApprovalClass(id).getAscensionAprovedListDetails(actor.tenantId);
          const hasDrugs = Number(row.hasDrugs) === 1;
          const drugResults = await db('resultentrydrugsreaction as reaction')
               .join('drugs as drug', 'drug.id', 'reaction.drugid')
               .where({ 'reaction.ascensionid': id, 'reaction.testid': row.testid })
               .whereNotNull('reaction.reaction').whereNot('reaction.reaction', '')
               .select('reaction.drugid as id', 'drug.drug', 'reaction.reaction as sensitivity')
               .orderBy('drug.drug');
          // Check the AMR reader's revision and verify neither source changed while
          // assembling the review; submission also checks this revision.
          const { isolates } = await getAmrEntryData(db, id, {
               expectedRevision: Number(approval.approval_revision || 0), includeAuditHistory: false,
          });
          if (!Array.isArray(isolates)) throw new Error('Unable to load isolate results');
          const currentApproval = await new TestApprovalClass(id).getAscensionApprovedDetail(actor.tenantId);
          if (!currentApproval || Number(currentApproval.approval_revision || 0) !== Number(approval.approval_revision || 0))
               return res.status(409).json({ status: false, message: 'The result changed while the review was loading. Reload before validating.' });
          res.setHeader('Cache-Control', 'private, no-store');
          return res.json({ staff, approval_revision: Number(approval.approval_revision || 0), requires_revalidation: Number(approval.requires_revalidation) === 1,
               payment_allowed: await canPerformResultAction(db, id, 'validation'), hasDrugs, drugResults, amrIsolates: isolates });
     } catch (error: any) {
          if (Number(error.statusCode) === 409)
               return res.status(409).json({ status: false, message: 'The result changed while the review was loading. Reload before validating.' });
          return res.status(Number(error.statusCode) || 500).json({ status: false, message: 'Unable to load result validation details' });
     }
};

export const updateAscensionApprovalDetailsHandler = async (req: Request, res: Response) => {
	try {
		const { ascensionid, tenantId } = req.query;
          const employeeid = getAuthUser(req)?.employeeid;
		if (!ascensionid || !employeeid || !tenantId) {
			res.send({ statusCode: 404, message: OperationsFailures.invalidResquestQuery + '. Invalid or absent ascensionid, employeeid or tenantId' });
		} else {
			const actor = getAuthUser(req);
          if (!actor) return res.status(401).json({ status: false, message: 'Authentication required' });
          const employeeId = actor.employeeid;
			const ascensionId = parseInt(ascensionid.toString());
			const tId = actor.tenantId;
			const updateTestApproval = await TestApprovalClass.updateTestApprovalStatus(ascensionId, employeeId, tId, actor.branch, req.body?.approval_revision, req.body?.delta_acknowledgement_reason, actor.role);
			if (typeof updateTestApproval === "boolean" && updateTestApproval) {
                const approval = await new TestApprovalClass(ascensionId).getAscensionApprovedDetail(tId);
                const finalized = Number(approval?.isapproved) === 1;
				if (finalized) InAppNotificationService.publish(tId, {
					eventCode: 'RESULT_VALIDATED',
					module: 'result',
					title: 'Result validated',
					message: `Result for ascension #${ascensionId} was validated.`,
					referenceType: 'ascension',
					referenceId: ascensionId,
					actorEmployeeId: employeeId,
				}).catch(() => { });
				res.send({ status: updateTestApproval, finalized, staff: await new TestApprovalClass(ascensionId).getAscensionAprovedListDetails(tId) });
			} else {
				res.send({ status: false, message: updateTestApproval });
			}
		}
	} catch (err: any) {
          if (err?.code === 'DELTA_CHECK_BLOCKED') return res.status(409).json({ status: false, code: 'DELTA_CHECK_BLOCKED', message: err.message, violations: err.violations });
          if (err.statusCode) return res.status(err.statusCode).json({ status: false, message: err.message });
		responseError(res);
	}
};
