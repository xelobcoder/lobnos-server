import KnexConnection from '../../database/KnexConnections';

const TABLE = 'test_panel_configuration_audit';
const schemas = new WeakMap<object, Promise<void>>();
const volatileFields = new Set(['created_at', 'createdon', 'created_on', 'updated_at', 'updatedon', 'updated_on', 'updatedby', 'updated_by']);

export type TestPanelAuditAction = 'create' | 'update' | 'delete';

export interface TestPanelConfigurationAuditInput {
     testId: number;
     entityType: string;
     entityId?: number | string | null;
     action: TestPanelAuditAction;
     actorEmployeeId?: number | null;
     changedFields?: string[];
     before: unknown | null;
     after: unknown | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
     return !!value && typeof value === 'object' && !Array.isArray(value);
}

function changedFields(before: unknown, after: unknown, prefix = ''): string[] {
     if (JSON.stringify(before) === JSON.stringify(after)) return [];
     if (isRecord(before) && isRecord(after)) {
          const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
          return [...keys].flatMap(key => {
               if (!prefix && volatileFields.has(key.toLowerCase())) return [];
               return changedFields(before[key], after[key], prefix ? `${prefix}.${key}` : key);
          });
     }
     if (prefix && volatileFields.has(prefix.split('.').pop()!.toLowerCase())) return [];
     if (isRecord(before)) return Object.keys(before).flatMap(key =>
          changedFields(before[key], undefined, prefix ? `${prefix}.${key}` : key));
     if (isRecord(after)) return Object.keys(after).flatMap(key =>
          changedFields(undefined, after[key], prefix ? `${prefix}.${key}` : key));
     return [prefix || 'configuration'];
}

export function getTestPanelConfigurationChangedFields(before: unknown, after: unknown): string[] {
     return changedFields(before, after);
}

export async function ensureTestPanelConfigurationAuditSchema(connection: any): Promise<void> {
     if (!connection?.schema?.hasTable) throw new Error('Database schema access is unavailable for test-panel audit');
     let ready = schemas.get(connection);
     if (!ready) {
          ready = (async () => {
               if (await connection.schema.hasTable(TABLE)) return;
               await connection.schema.createTable(TABLE, (table: any) => {
                    table.bigIncrements('id').primary();
                    table.integer('testid').unsigned().notNullable();
                    table.string('entity_type', 40).notNullable();
                    table.string('entity_id', 100).nullable();
                    table.string('action', 16).notNullable();
                    table.integer('actor_employeeid').nullable();
                    table.text('changed_fields', 'longtext').notNullable();
                    table.text('before_data', 'longtext').nullable();
                    table.text('after_data', 'longtext').nullable();
                    table.timestamp('changed_at').notNullable().defaultTo(connection.fn.now());
                    table.index(['testid', 'id'], 'idx_test_panel_config_audit_test');
               });
          })().catch(error => {
               schemas.delete(connection);
               throw error;
          });
          schemas.set(connection, ready);
     }
     await ready;
}

export async function recordTestPanelConfigurationAudit(
     trx: any,
     input: TestPanelConfigurationAuditInput,
): Promise<void> {
     const fields = input.changedFields ?? changedFields(input.before, input.after);
     if (input.action === 'update' && fields.length === 0) return;
     await trx(TABLE).insert({
          testid: input.testId,
          entity_type: input.entityType,
          entity_id: input.entityId == null ? null : String(input.entityId),
          action: input.action,
          actor_employeeid: input.actorEmployeeId ?? null,
          changed_fields: JSON.stringify(fields),
          before_data: input.before == null ? null : JSON.stringify(input.before),
          after_data: input.after == null ? null : JSON.stringify(input.after),
     });
}

export interface TestPanelConfigurationAuditEntry {
     id: number;
     testid: number;
     entity_type: string;
     entity_id: string | null;
     action: TestPanelAuditAction;
     actor_employeeid: number | null;
     actor_name: string | null;
     changed_fields: string;
     before_data: string | null;
     after_data: string | null;
     changed_at: string;
}

export default class TestPanelConfigurationAuditRepository {
     constructor(private tenantId: number) {}

     async list(testId: number, page: number, count: number): Promise<{ entries: TestPanelConfigurationAuditEntry[]; total: number }> {
          const connection = await KnexConnection(this.tenantId);
          await ensureTestPanelConfigurationAuditSchema(connection);
          const scoped = () => connection(`${TABLE} as audit`).where('audit.testid', testId);
          const totalRow = await scoped().clone().count({ total: '*' }).first();
          const entries = await scoped()
               .leftJoin('roles as actor', 'actor.employeeid', 'audit.actor_employeeid')
               .select(
                    'audit.id',
                    'audit.testid',
                    'audit.entity_type',
                    'audit.entity_id',
                    'audit.action',
                    'audit.actor_employeeid',
                    'actor.username as actor_name',
                    'audit.changed_fields',
                    'audit.before_data',
                    'audit.after_data',
                    'audit.changed_at',
               )
               .orderBy('audit.id', 'desc')
               .limit(count)
               .offset((page - 1) * count);
          return { entries, total: Number(totalRow?.total ?? 0) };
     }
}
