import KnexConnection from '../database/KnexConnections';
import type { TestCatalogRepository, TestPriceChange } from './application/TestCatalogManagement';
import { ensureTestPanelConfigurationAuditSchema, recordTestPanelConfigurationAudit } from '../models/TestCreation/TestPanelConfigurationAuditRepository';

export class TestPanelRepository implements TestCatalogRepository {
     async updateQcRequirement(tenantId: number, testId: number, requiresQc: boolean, actorEmployeeId?: number | null): Promise<{ found: boolean; updated: number }> {
          const connection = await KnexConnection(tenantId);
          await ensureTestPanelConfigurationAuditSchema(connection);
          return connection.transaction(async (trx: any) => {
               const before = await trx('test_panels').where({ id: testId }).forUpdate().first();
               if (!before) return { found: false, updated: 0 };
               const updated = await trx('test_panels').where({ id: testId }).update({ requires_qc: requiresQc ? 1 : 0 });
               const after = await trx('test_panels').where({ id: testId }).first();
               await recordTestPanelConfigurationAudit(trx, {
                    testId, entityType: 'test_panel', entityId: testId, action: 'update',
                    actorEmployeeId, before, after,
               });
               return { found: true, updated };
          });
     }

     async updateBulkPricing(tenantId: number, tests: TestPriceChange[], actorEmployeeId?: number | null): Promise<void> {
          const connection = await KnexConnection(tenantId);
          await ensureTestPanelConfigurationAuditSchema(connection);
          const transaction = await connection.transaction();
          try {
               for (const { testid, price, cost } of tests) {
                    const beforePanel = await transaction('test_panels').where({ id: testid }).forUpdate().first();
                    const beforeDetails = await transaction('testdetails').where({ testid }).forUpdate().first();
                    await transaction('test_panels').where({ id: testid }).update({ price });
                    await transaction('testdetails').where({ testid }).update({
                         testprice: price,
                         testcost: cost,
                         updatedon: transaction.fn.now(),
                    });
                    const afterPanel = await transaction('test_panels').where({ id: testid }).first();
                    const afterDetails = await transaction('testdetails').where({ testid }).first();
                    await recordTestPanelConfigurationAudit(transaction, {
                         testId: testid, entityType: 'test_panel', entityId: testid, action: 'update',
                         actorEmployeeId,
                         before: { panel: beforePanel ?? null, details: beforeDetails ?? null },
                         after: { panel: afterPanel ?? null, details: afterDetails ?? null },
                    });
               }
               await transaction.commit();
          } catch (error) {
               await transaction.rollback();
               throw error;
          }
     }

     async findTestName(tenantId: number, testId: number): Promise<string | null> {
          const connection = await KnexConnection(tenantId);
          const panel = await connection('test_panels').select('name').where({ id: testId }).first();
          return panel?.name ?? null;
     }

     async testNameExists(tenantId: number, name: string): Promise<boolean> {
          const connection = await KnexConnection(tenantId);
          const result = await connection('test_panels').where('name', name.trim()).count('* as count').first();
          return Number(result?.count || 0) > 0;
     }

     async renameTest(tenantId: number, testId: number, name: string, actorEmployeeId?: number | null): Promise<boolean> {
          const connection = await KnexConnection(tenantId);
          await ensureTestPanelConfigurationAuditSchema(connection);
          return connection.transaction(async (trx: any) => {
               const before = await trx('test_panels').where({ id: testId }).forUpdate().first();
               if (!before) return false;
               const updated = await trx('test_panels').where({ id: testId }).update({ name });
               const after = await trx('test_panels').where({ id: testId }).first();
               if (updated > 0) {
                    await recordTestPanelConfigurationAudit(trx, {
                         testId, entityType: 'test_panel', entityId: testId, action: 'update',
                         actorEmployeeId, before, after,
                    });
               }
               return updated > 0;
          });
     }
}
