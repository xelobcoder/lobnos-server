import KnexConnection from "../../../database/KnexConnections";
import { FieldConstraintEntity } from "../entities/FieldConstraints.entity";
import zod from "zod";
import { ensureTestPanelConfigurationAuditSchema, recordTestPanelConfigurationAudit } from "../TestPanelConfigurationAuditRepository";

class FieldConstraintsRepository {
     private tenantId: number;
     private connection: any;
     private tablename: string;
     constructor(tenantId: number) {
          this.tenantId = tenantId;
          this.connection = KnexConnection(tenantId);
          this.tablename = 'field_constraints'
     }

     validateFieldContraintsDataForCreation(constraints: FieldConstraintEntity[]): boolean {
          const constraintSchema = zod.object({
               testid: zod.number().int().positive(),
               fieldid: zod.number().int().positive(),
               action: zod.enum(["none", "alert", "ignore", "replace", "lock-result"]),
               constraint_type: zod.enum(["null", "less", "greater", "match", "notmatch", "between", "contains"]),
               replacement_text: zod.string().optional().nullable(),
               value: zod.string().max(255).optional(),
               prefix: zod.string().max(255).optional(),
               suffix: zod.string().max(255).optional(),
          });
          return zod.array(constraintSchema).safeParse(constraints).success;
     }


     async create(constraints: FieldConstraintEntity[], actorEmployeeId?: number | null): Promise<number[]> {
          try {
               const validationResult = this.validateFieldContraintsDataForCreation(constraints);
               if (!validationResult) {
                    throw new Error("Invalid field constraints data");
               }
               const conn = await this.connection;
               await ensureTestPanelConfigurationAuditSchema(conn);
               return conn.transaction(async (trx: any) => {
                    const beforeRows = await Promise.all(constraints.map(constraint =>
                         trx(this.tablename).where({
                              testid: constraint.testid,
                              fieldid: constraint.fieldid,
                              constraint_type: constraint.constraint_type,
                              value: constraint.value ?? null,
                              action: constraint.action,
                         }).first()));
                    const result = await trx(this.tablename)
                         .insert(constraints)
                         .onConflict(['testid', 'fieldid', 'constraint_type', 'value', 'action'])
                         .merge()
                         .returning('id');
                    const ids: number[] = [];
                    for (let index = 0; index < constraints.length; index++) {
                         const constraint = constraints[index];
                         const after = await trx(this.tablename).where({
                              testid: constraint.testid,
                              fieldid: constraint.fieldid,
                              constraint_type: constraint.constraint_type,
                              value: constraint.value ?? null,
                              action: constraint.action,
                         }).first();
                         if (!after) throw new Error('Saved field constraint could not be reloaded for audit');
                         await recordTestPanelConfigurationAudit(trx, {
                              testId: constraint.testid,
                              entityType: 'field_constraint',
                              entityId: after.id,
                              action: beforeRows[index] ? 'update' : 'create',
                              actorEmployeeId,
                              before: beforeRows[index] ?? null,
                              after,
                         });
                         ids.push(Number(after.id));
                    }
                    return Array.isArray(result) && result.length
                         ? result.map((row: any) => Number(typeof row === 'object' ? row.id : row))
                         : ids;
               });
          } catch (error) {
               throw error;
          }
     }

     async findByFieldId(fieldId: number): Promise<FieldConstraintEntity[]> {
          try {
               const conn = await this.connection;
               return await conn(this.tablename).where('fieldid', fieldId);
          } catch (error) {
               throw error;
          }
     }

     async findByTestId(testId: number): Promise<FieldConstraintEntity[]> {
          try {
               const conn = await this.connection;
               return await conn(this.tablename).where('testid', testId);
          } catch (error) {
               throw error;
          }
     }

     async update(id: number, updates: Partial<FieldConstraintEntity>, actorEmployeeId?: number | null): Promise<boolean> {
          try {
               const conn = await this.connection;
               await ensureTestPanelConfigurationAuditSchema(conn);
               return conn.transaction(async (trx: any) => {
                    const before = await trx(this.tablename).where({ id }).forUpdate().first();
                    if (!before) return false;
                    const result = await trx(this.tablename).where('id', id).update(updates);
                    const after = await trx(this.tablename).where({ id }).first();
                    if (result > 0) await recordTestPanelConfigurationAudit(trx, {
                         testId: Number(before.testid), entityType: 'field_constraint', entityId: id,
                         action: 'update', actorEmployeeId, before, after,
                    });
                    return result > 0;
               });
          } catch (error) {
               throw error;
          }
     }

     async delete(id: number, actorEmployeeId?: number | null): Promise<boolean> {
          try {
               const conn = await this.connection;
               await ensureTestPanelConfigurationAuditSchema(conn);
               return conn.transaction(async (trx: any) => {
                    const before = await trx(this.tablename).where({ id }).forUpdate().first();
                    if (!before) return false;
                    const result = await trx(this.tablename).where('id', id).delete();
                    if (result > 0) await recordTestPanelConfigurationAudit(trx, {
                         testId: Number(before.testid), entityType: 'field_constraint', entityId: id,
                         action: 'delete', actorEmployeeId, before, after: null,
                    });
                    return result > 0;
               });
          } catch (error) {
               throw error;
          }
     }

     async deleteByFieldId(fieldId: number, actorEmployeeId?: number | null): Promise<boolean> {
          try {
               const conn = await this.connection;
               await ensureTestPanelConfigurationAuditSchema(conn);
               return conn.transaction(async (trx: any) => {
                    const before = await trx(this.tablename).where('fieldid', fieldId).forUpdate().select('*');
                    const result = await trx(this.tablename).where('fieldid', fieldId).delete();
                    for (const constraint of before) if (result > 0) await recordTestPanelConfigurationAudit(trx, {
                         testId: Number(constraint.testid), entityType: 'field_constraint', entityId: constraint.id,
                         action: 'delete', actorEmployeeId, before: constraint, after: null,
                    });
                    return result > 0;
               });
          } catch (error) {
               throw error;
          }
     }

     async deleteByTestId(testId: number, actorEmployeeId?: number | null): Promise<boolean> {
          try {
               const conn = await this.connection;
               await ensureTestPanelConfigurationAuditSchema(conn);
               return conn.transaction(async (trx: any) => {
                    const before = await trx(this.tablename).where('testid', testId).forUpdate().select('*');
                    const result = await trx(this.tablename).where('testid', testId).delete();
                    for (const constraint of before) if (result > 0) await recordTestPanelConfigurationAudit(trx, {
                         testId, entityType: 'field_constraint', entityId: constraint.id,
                         action: 'delete', actorEmployeeId, before: constraint, after: null,
                    });
                    return result > 0;
               });
          } catch (error) {
               throw error;
          }
     }
}

export default FieldConstraintsRepository;