import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import type { AuthUser } from '../../middleware/authority';
import * as query from './ResearchQuery';
import { consumeResearchExportPages } from './ResearchExportPages';

vi.mock('./ResearchQuery', async importOriginal => {
     const original = await importOriginal<typeof import('./ResearchQuery')>();
     return { ...original, researchQuery: vi.fn() };
});

const actor: AuthUser = { employeeid: 7, tenantId: 2, branch: 3, role: 'admin', email: 'test@example.invalid' };
const body = { testId: 10, startDate: '2026-01-01', endDate: '2026-01-31', includePatientId: false };
const db = {} as Knex;
const page = (nextCursor: string | null, rows: any[] = []) => ({
     test: { id: 10, name: 'Synthetic test' }, columns: [], rows, total: rows.length, nextCursor,
});
const originalSecret = process.env.ACCESS_TOKEN_SECRET;

afterEach(() => {
     vi.resetAllMocks();
     if (originalSecret === undefined) delete process.env.ACCESS_TOKEN_SECRET;
     else process.env.ACCESS_TOKEN_SECRET = originalSecret;
});

describe('research export page pump', () => {
     it('continues past empty filtered pages, consuming all pages sequentially', async () => {
          process.env.ACCESS_TOKEN_SECRET = 'synthetic-test-secret';
          const filters = query.parseResearchQuery(body, actor).filters;
          const first = query.encodeResearchCursor(100, actor, filters);
          const second = query.encodeResearchCursor(200, actor, filters);
          vi.mocked(query.researchQuery)
               .mockResolvedValueOnce(page(first))
               .mockResolvedValueOnce(page(second, [{ accession: 150 }]))
               .mockResolvedValueOnce(page(null));
          const seen: number[] = [];
          await consumeResearchExportPages(db, actor, body, async result => { seen.push(result.rows.length); });
          expect(seen).toEqual([0, 1, 0]);
          expect(vi.mocked(query.researchQuery).mock.calls.map(call => (call[2] as any).cursor))
               .toEqual([null, first, second]);
     });

     it('rejects repeated cursors before consuming a duplicate page', async () => {
          process.env.ACCESS_TOKEN_SECRET = 'synthetic-test-secret';
          const filters = query.parseResearchQuery(body, actor).filters;
          const cursor = query.encodeResearchCursor(100, actor, filters);
          vi.mocked(query.researchQuery).mockResolvedValueOnce(page(cursor)).mockResolvedValueOnce(page(cursor));
          const consume = vi.fn(async () => {});
          await expect(consumeResearchExportPages(db, actor, body, consume)).rejects.toThrow('cursor did not advance');
          expect(consume).toHaveBeenCalledTimes(1);
     });

     it('rejects column drift and externally supplied cursors', async () => {
          process.env.ACCESS_TOKEN_SECRET = 'synthetic-test-secret';
          const filters = query.parseResearchQuery(body, actor).filters;
          const cursor = query.encodeResearchCursor(100, actor, filters);
          vi.mocked(query.researchQuery).mockResolvedValueOnce(page(cursor))
               .mockResolvedValueOnce({ ...page(null), test: { id: 10, name: 'Changed' } });
          const consume = vi.fn(async () => {});
          await expect(consumeResearchExportPages(db, actor, body, consume)).rejects.toThrow('columns changed');
          expect(consume).toHaveBeenCalledTimes(1);
          await expect(consumeResearchExportPages(db, actor, { ...body, cursor }, consume)).rejects.toThrow('start at the beginning');
     });

     it('enforces patient ID authorization and rejects a cursor from another actor', async () => {
          process.env.ACCESS_TOKEN_SECRET = 'synthetic-test-secret';
          const manager = { ...actor, role: 'manager' };
          const consume = vi.fn(async () => {});
          await expect(consumeResearchExportPages(db, manager, { ...body, includePatientId: true }, consume))
               .rejects.toThrow('Research export access denied');
          expect(query.researchQuery).not.toHaveBeenCalled();

          const filters = query.parseResearchQuery(body, actor).filters;
          const cursor = query.encodeResearchCursor(100, { ...actor, employeeid: 8 }, filters);
          vi.mocked(query.researchQuery).mockResolvedValueOnce(page(cursor));
          await expect(consumeResearchExportPages(db, actor, body, consume)).rejects.toThrow('does not match');
          expect(consume).not.toHaveBeenCalled();
     });

     it('aborts on a page or audit failure without exposing its contents', async () => {
          process.env.ACCESS_TOKEN_SECRET = 'synthetic-test-secret';
          const filters = query.parseResearchQuery(body, actor).filters;
          const cursor = query.encodeResearchCursor(100, actor, filters);
          vi.mocked(query.researchQuery).mockResolvedValueOnce(page(cursor))
               .mockRejectedValueOnce(new Error('synthetic sensitive database error'));
          const consume = vi.fn(async () => {});
          await expect(consumeResearchExportPages(db, actor, body, consume)).rejects.toThrow(/^Research export page failed$/);
          expect(consume).toHaveBeenCalledTimes(1);
          expect(query.researchQuery).toHaveBeenCalledTimes(2);
     });

     it('does not expose validation or output failure contents', async () => {
          const consume = vi.fn(async () => { throw new Error('synthetic sensitive output error'); });
          await expect(consumeResearchExportPages(db, actor, { ...body, gender: 'synthetic sensitive value' }, consume))
               .rejects.toThrow(/^Invalid research export request$/);
          vi.mocked(query.researchQuery).mockResolvedValueOnce(page(null));
          await expect(consumeResearchExportPages(db, actor, body, consume)).rejects.toThrow(/^Research export output failed$/);
     });
});
