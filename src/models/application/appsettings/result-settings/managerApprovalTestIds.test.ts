import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../../../testSupport/accountingSqlDatabase';
import { transactionalDatabase } from '../../../../testSupport/transactionalDatabase';

vi.mock('../../../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../../../hooks/helper', async (importOriginal) => ({
     ...await importOriginal<typeof import('../../../../hooks/helper')>(),
     promisifyQuery: vi.fn(),
}));
import KnexConnection from '../../../../database/KnexConnections';
import { promisifyQuery } from '../../../../hooks/helper';
import ResultSettings from './resultSettings';

let fixture: ReturnType<typeof accountingSqlDatabase>;
beforeEach(() => {
     fixture = accountingSqlDatabase();
     fixture.native.exec(`
          CREATE TABLE resultsettings(id INTEGER PRIMARY KEY, resultsEntrySettings TEXT);
          CREATE TABLE test_panels(id INTEGER PRIMARY KEY, name TEXT);
          INSERT INTO resultsettings VALUES (1, '{"requireManagerApprovalBeforeRelease":true,"minimumResultValidation":2}');
          INSERT INTO test_panels VALUES (4, 'Test A'), (9, 'Test B');
     `);
     vi.mocked(KnexConnection).mockResolvedValue(fixture.db);
});
afterEach(async () => fixture.db.destroy());

describe('facility selected-test manager approval settings', () => {
     it('does not interpret malformed stored settings as an empty approval policy', async () => {
          for (const invalid of ['null', '[]', '"invalid"']) {
               vi.mocked(promisifyQuery).mockResolvedValueOnce([{ resultsEntrySettings: invalid }]);
               await expect(ResultSettings.getManagerApprovalTestIds(42))
                    .rejects.toMatchObject({ statusCode: 503, code: 'INVALID_MANAGER_APPROVAL_POLICY' });
          }
          vi.mocked(promisifyQuery).mockResolvedValueOnce([{ resultsEntrySettings: '{}' }]);
          await expect(ResultSettings.getManagerApprovalTestIds(42)).resolves.toEqual([]);
     });

     it('replaces only the selected IDs and preserves global and validation settings', async () => {
          expect(await ResultSettings.updateManagerApprovalTestIds(42, [9, 4], [])).toEqual([9, 4]);
          expect(KnexConnection).toHaveBeenCalledWith(42);
          expect(JSON.parse((await fixture.db('resultsettings').first())!.resultsEntrySettings)).toMatchObject({
               requireManagerApprovalBeforeRelease: true,
               minimumResultValidation: 2,
               managerApprovalRequiredTestIds: [9, 4],
          });
          expect(await ResultSettings.updateManagerApprovalTestIds(42, [], [4, 9])).toEqual([]);
          expect(JSON.parse((await fixture.db('resultsettings').first())!.resultsEntrySettings).managerApprovalRequiredTestIds).toEqual([]);
     });

     it('rejects IDs not in the tenant catalogue and invalid values without changing saved configuration', async () => {
          expect(await ResultSettings.updateManagerApprovalTestIds(42, [4, 99], [])).toBeNull();
          expect(await ResultSettings.updateManagerApprovalTestIds(42, [4, 4.5] as number[], [])).toBeNull();
          expect(await ResultSettings.updateManagerApprovalTestIds(42, [4, 4], [])).toBeNull();
          expect(JSON.parse((await fixture.db('resultsettings').first())!.resultsEntrySettings)).not.toHaveProperty('managerApprovalRequiredTestIds');
     });

     it('ignores stale or forged selected IDs in ordinary result settings updates', async () => {
          await ResultSettings.updateManagerApprovalTestIds(42, [4], []);
          expect(await ResultSettings.updateResultEntrySettings(42, {
               managerApprovalRequiredTestIds: [9], minimumResultValidation: 3,
          } as any)).toBe(true);
          expect(JSON.parse((await fixture.db('resultsettings').first())!.resultsEntrySettings))
               .toMatchObject({ managerApprovalRequiredTestIds: [4], minimumResultValidation: 3 });
     });

     it('rejects a stale manager snapshot without overwriting the first manager', async () => {
          await ResultSettings.updateManagerApprovalTestIds(42, [4], []);
          await expect(ResultSettings.updateManagerApprovalTestIds(42, [9], []))
               .rejects.toMatchObject({ statusCode: 409, code: 'MANAGER_APPROVAL_SETTINGS_CONFLICT' });
          expect(JSON.parse((await fixture.db('resultsettings').first())!.resultsEntrySettings).managerApprovalRequiredTestIds).toEqual([4]);
     });

     it('serializes competing manager and ordinary settings saves on the same row', async () => {
          const store = transactionalDatabase({
               resultsettings: [{ id: 1, resultsEntrySettings: JSON.stringify({ managerApprovalRequiredTestIds: [], minimumResultValidation: 1 }) }],
               test_panels: [{ id: 4 }, { id: 9 }],
          });
          vi.mocked(KnexConnection).mockResolvedValue(store.db);
          const results = await Promise.allSettled([
               ResultSettings.updateManagerApprovalTestIds(42, [4], []),
               ResultSettings.updateManagerApprovalTestIds(42, [9], []),
               ResultSettings.updateResultEntrySettings(42, { managerApprovalRequiredTestIds: [], minimumResultValidation: 2 } as any),
          ]);
          expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2);
          expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
          const saved = JSON.parse(store.rows('resultsettings')[0].resultsEntrySettings);
          expect(saved.minimumResultValidation).toBe(2);
          expect(saved.managerApprovalRequiredTestIds).toEqual([4]);
          expect(store.events.filter(event => event === 'lock:resultsettings')).toHaveLength(3);
     });
});
