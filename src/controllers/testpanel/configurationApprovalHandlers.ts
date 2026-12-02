import { Request, Response } from 'express';
import KnexConnection from '../../database/KnexConnections';
import { getAuthUser } from '../../middleware/authority';
import { ensureParameterDefinitionSchema } from '../../models/TestCreation/parameterSchema';
import TestCreationRulesRepository, { TestCreationRule } from '../../models/TestCreation/TestCreationRulesRepository';
import TestPanelConfigurationApprovalRepository, {
     ConfigurationProposalActor,
     ConfigurationProposalDecision,
     ensureTestPanelConfigurationApprovalSchema,
} from '../../models/TestCreation/TestPanelConfigurationApprovalRepository';
import { ensureTestPanelConfigurationAuditSchema } from '../../models/TestCreation/TestPanelConfigurationAuditRepository';
import { ensureResultSafetySchema } from '../../models/results/ResultSafetySchema';
import { cleanReportValidationRules, saveReportValidationRules } from '../../models/TestCreation/reportValidation';

function actorFor(request: Request): ConfigurationProposalActor | null {
     const actor = getAuthUser(request);
     return actor ? { employeeId: actor.employeeid, role: actor.role, branch: actor.branch } : null;
}

function testIdFrom(value: unknown): number | null {
     const testId = Number(value);
     return Number.isSafeInteger(testId) && testId > 0 ? testId : null;
}

function respondError(response: Response, error: unknown, fallback: string) {
     const statusCode = typeof error === 'object' && error && 'statusCode' in error
          ? Number((error as { statusCode: unknown }).statusCode)
          : 500;
     const message = error instanceof Error && statusCode < 500 ? error.message : fallback;
     if (statusCode >= 500) console.error(`${fallback}:`, error);
     return response.status(statusCode || 500).json({ success: false, message });
}

async function prepareConfigurationTables(tenantId: number) {
     const db = await KnexConnection(tenantId);
     await ensureParameterDefinitionSchema(db);
     await ensureResultSafetySchema(db);
     await ensureTestPanelConfigurationApprovalSchema(db);
     await ensureTestPanelConfigurationAuditSchema(db);
     return db;
}

export async function getTestPanelConfigurationProposals(request: Request, response: Response) {
     const testId = testIdFrom(request.query.testid);
     const actor = actorFor(request);
     if (!testId) return response.status(400).json({ success: false, message: 'A valid test identifier is required' });
     if (!actor) return response.status(401).json({ success: false, message: 'Authentication required' });
     try {
          const tenantId = Number(request.query.tenantId);
          const db = await prepareConfigurationTables(tenantId);
          if (!await db('test_panels').where({ id: testId }).first('id')) {
               return response.status(404).json({ success: false, message: 'Test panel not found' });
          }
          const proposals = await new TestPanelConfigurationApprovalRepository(tenantId).list(testId, actor);
          return response.json({ success: true, data: proposals });
     } catch (error) {
          return respondError(response, error, 'Unable to load configuration proposals');
     }
}

export async function decideTestPanelConfigurationProposal(request: Request, response: Response) {
     const proposalId = testIdFrom(request.params.proposalId);
     const actor = actorFor(request);
     const decision = request.body?.decision;
     if (!proposalId || !actor || (decision !== 'approve' && decision !== 'reject')) {
          return response.status(400).json({ success: false, message: 'A valid proposal and decision are required' });
     }
     try {
          const tenantId = Number(request.query.tenantId);
          const db = await prepareConfigurationTables(tenantId);
          await new TestPanelConfigurationApprovalRepository(tenantId).decide(
               proposalId,
               decision as ConfigurationProposalDecision,
               actor,
               typeof request.body?.comment === 'string' ? request.body.comment : '',
               async (trx, proposal, proposedData) => {
                    if (proposal.change_type === 'parameters') {
                         if (!Array.isArray(proposedData)) throw new Error('Stored parameter proposal is invalid');
                         await new TestCreationRulesRepository(tenantId).create(
                              proposedData as TestCreationRule[],
                              Number(proposal.testid),
                              actor.employeeId,
                              trx,
                         );
                         return;
                    }
                    if (proposal.change_type === 'report_validation') {
                         const rules = cleanReportValidationRules(proposedData);
                         await saveReportValidationRules(trx, Number(proposal.testid), rules, actor.employeeId);
                         return;
                    }
                    throw new Error('Unsupported configuration proposal type');
               },
          );
          return response.json({ success: true, message: `Configuration proposal ${decision}d` });
     } catch (error) {
          return respondError(response, error, 'Unable to review configuration proposal');
     }
}

