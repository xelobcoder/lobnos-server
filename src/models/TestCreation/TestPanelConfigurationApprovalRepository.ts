import KnexConnection from '../../database/KnexConnections';
import { isSuperAdminRole, roleAllowed } from '../../middleware/roles';

const TABLE = 'test_panel_configuration_proposals';
const schemas = new WeakMap<object, Promise<void>>();

export type ConfigurationProposalType = 'parameters' | 'report_validation';
export type ConfigurationProposalDecision = 'approve' | 'reject';

export interface ConfigurationProposalActor {
     employeeId: number;
     role: string;
     branch: number | null;
}

export interface ConfigurationProposal {
     id: number;
     testid: number;
     change_type: ConfigurationProposalType;
     submitted_by: number;
     submitter_role: string;
     submitter_branch: number | null;
     status: 'pending' | 'approved' | 'rejected';
     before_data: string;
     proposed_data: string;
     submitted_at: string;
}

export async function ensureTestPanelConfigurationApprovalSchema(connection: any): Promise<void> {
     if (!connection?.schema?.hasTable) throw new Error('Database schema access is unavailable for configuration approvals');
     let ready = schemas.get(connection);
     if (!ready) {
          ready = (async () => {
               if (await connection.schema.hasTable(TABLE)) return;
               await connection.schema.createTable(TABLE, (table: any) => {
                    table.bigIncrements('id').primary();
                    table.integer('testid').unsigned().notNullable();
                    table.string('change_type', 40).notNullable();
                    table.integer('submitted_by').unsigned().notNullable();
                    table.string('submitter_role', 64).notNullable();
                    table.integer('submitter_branch').nullable();
                    table.string('status', 16).notNullable().defaultTo('pending');
                    table.text('before_data', 'longtext').notNullable();
                    table.text('proposed_data', 'longtext').notNullable();
                    table.integer('reviewed_by').unsigned().nullable();
                    table.string('reviewer_role', 64).nullable();
                    table.text('review_comment').nullable();
                    table.timestamp('submitted_at').notNullable().defaultTo(connection.fn.now());
                    table.timestamp('reviewed_at').nullable();
                    table.index(['testid', 'status', 'id'], 'idx_test_panel_config_proposals_test');
               });
          })().catch(error => {
               schemas.delete(connection);
               throw error;
          });
          schemas.set(connection, ready);
     }
     await ready;
}

function proposalError(message: string, statusCode: number): Error & { statusCode: number } {
     return Object.assign(new Error(message), { statusCode });
}

function decodeJson(value: string, label: string): unknown {
     try {
          return JSON.parse(value);
     } catch {
          throw new Error(`Stored ${label} is invalid`);
     }
}

function sameSnapshot(left: unknown, right: unknown): boolean {
     return JSON.stringify(left) === JSON.stringify(right);
}

async function snapshot(trx: any, testId: number, changeType: ConfigurationProposalType): Promise<unknown> {
     if (changeType === 'parameters') {
          return trx('testcreationrules').where({ testid: testId }).orderBy('id', 'asc').select('*');
     }

     const [parameters, deltaRules] = await Promise.all([
          trx('testcreationrules')
               .where({ testid: testId })
               .orderBy('id', 'asc')
               .select('id', 'name', 'units', 'result_type', 'plan', 'linearity_enabled', 'linearity_lower', 'linearity_upper'),
          trx('pls_delta_rules').where({ testid: testId }).orderBy('id', 'asc'),
     ]);
     return parameters.map((parameter: Record<string, unknown>) => {
          const delta = deltaRules.find((rule: Record<string, unknown>) => Number(rule.fieldid) === Number(parameter.id));
          return {
               ...parameter,
               fieldid: parameter.id,
               delta_enabled: delta?.active ?? false,
               max_absolute: delta?.max_absolute ?? null,
               max_percent: delta?.max_percent ?? null,
               window_hours: delta?.window_hours ?? 720,
               action: delta?.action ?? 'warn',
          };
     });
}

function validateParameterProposal(proposed: unknown, current: Record<string, unknown>[]): asserts proposed is Record<string, unknown>[] {
     if (!Array.isArray(proposed) || proposed.length === 0) throw proposalError('Add at least one parameter before submitting changes', 400);
     const names = new Set<string>();
     const ids = new Set<number>();
     const existingIds = new Set(current.map(row => Number(row.id)));
     for (const [index, item] of proposed.entries()) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw proposalError(`Parameter ${index + 1} is invalid`, 400);
          const rule = item as Record<string, unknown>;
          const name = typeof rule.name === 'string' ? rule.name.trim() : '';
          if (!name || names.has(name.toLocaleLowerCase())) {
               throw proposalError('Parameter names must be present and unique within the panel', 400);
          }
          names.add(name.toLocaleLowerCase());
          if (rule.id !== undefined && rule.id !== null && rule.id !== '') {
               const id = Number(rule.id);
               if (!Number.isSafeInteger(id) || id <= 0 || !existingIds.has(id)) {
                    throw proposalError('A parameter ID does not belong to this test panel. Refresh and retry.', 400);
               }
               if (ids.has(id)) throw proposalError('A parameter ID may appear only once', 400);
               ids.add(id);
          }
     }
}

export default class TestPanelConfigurationApprovalRepository {
     constructor(private readonly tenantId: number) {}

     async submit(
          testId: number,
          changeType: ConfigurationProposalType,
          proposedData: unknown,
          actor: ConfigurationProposalActor,
     ): Promise<number> {
          const connection = await KnexConnection(this.tenantId);
          await ensureTestPanelConfigurationApprovalSchema(connection);
          return connection.transaction(async (trx: any) => {
               const panel = await trx('test_panels').where({ id: testId }).forUpdate().first('id');
               if (!panel) throw proposalError('Test panel not found', 404);
               const current = await snapshot(trx, testId, changeType);
               if (changeType === 'parameters') validateParameterProposal(proposedData, current as Record<string, unknown>[]);
               const existing = await trx(TABLE)
                    .where({ testid: testId, status: 'pending' })
                    .forUpdate()
                    .first('id');
               if (existing) throw proposalError('A configuration change is already awaiting review for this test', 409);

               let beforeData: string;
               let proposed: string;
               try {
                    beforeData = JSON.stringify(current);
                    proposed = JSON.stringify(proposedData);
               } catch {
                    throw proposalError('The configuration proposal is invalid', 400);
               }
               const inserted = await trx(TABLE).insert({
                    testid: testId,
                    change_type: changeType,
                    submitted_by: actor.employeeId,
                    submitter_role: actor.role,
                    submitter_branch: actor.branch,
                    status: 'pending',
                    before_data: beforeData,
                    proposed_data: proposed,
               });
               return Number(Array.isArray(inserted) ? inserted[0] : inserted);
          });
     }

     async list(testId: number, actor: ConfigurationProposalActor): Promise<Record<string, unknown>[]> {
          const connection = await KnexConnection(this.tenantId);
          await ensureTestPanelConfigurationApprovalSchema(connection);
          const query = connection(TABLE).where({ testid: testId });
          if (!roleAllowed(actor.role, ['admin'])) query.where({ submitter_branch: actor.branch });
          const proposals = await query.orderBy('id', 'desc').limit(50);
          const employeeIds = [...new Set(proposals.flatMap((proposal: any) =>
               [proposal.submitted_by, proposal.reviewed_by].filter((id: unknown): id is number => Number.isSafeInteger(Number(id))).map(Number)))];
          const staff = employeeIds.length
               ? await connection('roles').whereIn('employeeid', employeeIds).select('employeeid', 'username')
               : [];
          const names = new Map<number, string>();
          for (const row of staff) if (!names.has(Number(row.employeeid))) names.set(Number(row.employeeid), String(row.username));
          return proposals.map((proposal: any) => ({
               ...proposal,
               submitter_name: names.get(Number(proposal.submitted_by)) ?? null,
               reviewer_name: proposal.reviewed_by == null ? null : names.get(Number(proposal.reviewed_by)) ?? null,
               before_data: decodeJson(proposal.before_data, 'proposal snapshot'),
               proposed_data: decodeJson(proposal.proposed_data, 'proposed configuration'),
          }));
     }

     async decide(
          proposalId: number,
          decision: ConfigurationProposalDecision,
          actor: ConfigurationProposalActor,
          comment: string,
          apply: (trx: any, proposal: Record<string, any>, proposedData: unknown) => Promise<void>,
     ): Promise<void> {
          const connection = await KnexConnection(this.tenantId);
          await ensureTestPanelConfigurationApprovalSchema(connection);
          const normalizedComment = comment.trim();
          if (decision === 'reject' && normalizedComment.length < 3) {
               throw proposalError('Provide a rejection reason of at least 3 characters', 400);
          }
          if (normalizedComment.length > 2000) throw proposalError('Review comments cannot exceed 2000 characters', 400);
          await connection.transaction(async (trx: any) => {
               const proposal = await trx(TABLE).where({ id: proposalId }).forUpdate().first();
               if (!proposal) throw proposalError('Configuration proposal not found', 404);
               if (proposal.status !== 'pending') throw proposalError('This proposal has already been reviewed', 409);
               if (Number(proposal.submitted_by) === actor.employeeId) {
                    throw proposalError('You cannot review your own configuration proposal', 403);
               }
               if (!roleAllowed(actor.role, ['admin']) && Number(proposal.submitter_branch) !== Number(actor.branch)) {
                    throw proposalError('You can only review proposals from your branch', 403);
               }
               if (decision === 'approve') {
                    const baseline = decodeJson(proposal.before_data, 'proposal snapshot');
                    const current = await snapshot(trx, Number(proposal.testid), proposal.change_type);
                    if (!sameSnapshot(current, baseline)) {
                         throw proposalError('The live configuration changed after submission. Reject this stale proposal and ask the scientist to submit it again.', 409);
                    }
                    const proposedData = decodeJson(proposal.proposed_data, 'proposed configuration');
                    await apply(trx, proposal, proposedData);
               }
               await trx(TABLE).where({ id: proposalId, status: 'pending' }).update({
                    status: decision === 'approve' ? 'approved' : 'rejected',
                    reviewed_by: actor.employeeId,
                    reviewer_role: actor.role,
                    review_comment: normalizedComment || null,
                    reviewed_at: connection.fn.now(),
               });
          });
     }
}
