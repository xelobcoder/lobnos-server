import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../../testSupport/accountingSqlDatabase';
import { up as migrateAmrEnabled } from '../../../cron/command-line-tool-database/migrations/20261207_amr_enabled';
import { isAmrEnabled, setAmrEnabled } from './AmrSettings';

vi.mock('../../../database/KnexConnections', () => ({ default: vi.fn() }));
import KnexConnection from '../../../database/KnexConnections';
import { requireAmrEnabled } from '../../../middleware/amrEnabled';
import { getAmrSettings, updateAmrSettings } from '../../../controllers/applicationsettings/amrSettingsHandler';

const fixtures: ReturnType<typeof accountingSqlDatabase>[] = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.db.destroy(); });

function setup() {
     const fixture = accountingSqlDatabase();
     fixtures.push(fixture);
     fixture.native.exec('CREATE TABLE applicationsettings(keyid INTEGER PRIMARY KEY); INSERT INTO applicationsettings VALUES(1);');
     vi.mocked(KnexConnection).mockResolvedValue(fixture.db);
     return fixture.db;
}

function response() {
     return { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn().mockReturnThis() };
}

describe('AMR feature setting', () => {
     it('defaults legacy and new settings to enabled and preserves the chosen setting across migration', async () => {
          const db = setup();
          expect(await isAmrEnabled(db)).toBe(true);
          await migrateAmrEnabled(db);
          expect(await isAmrEnabled(db)).toBe(true);
          await setAmrEnabled(db, false);
          await migrateAmrEnabled(db);
          expect(await isAmrEnabled(db)).toBe(false);
          await setAmrEnabled(db, true);
          expect(await isAmrEnabled(db)).toBe(true);
     });

     it('uses the authenticated tenant, validates boolean inputs, and blocks AMR APIs when disabled', async () => {
          const db = setup();
          const actor = { tenantId: 14, employeeid: 9, role: 'admin', branch: 1 };
          const req: any = { authUser: actor, query: { tenantId: '99' }, body: { enabled: false } };
          const res = response();
          await updateAmrSettings(req, res as any);
          expect(KnexConnection).toHaveBeenLastCalledWith(14);
          expect(res.json).toHaveBeenCalledWith({ success: true, enabled: false });
          const next = vi.fn();
          const blocked = response();
          await requireAmrEnabled(req, blocked as any, next);
          expect(blocked.status).toHaveBeenCalledWith(403);
          expect(blocked.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'AMR_DISABLED' }));
          expect(next).not.toHaveBeenCalled();
          const read = response();
          await getAmrSettings(req, read as any);
          expect(read.json).toHaveBeenCalledWith({ success: true, enabled: false });
          req.body.enabled = 'true';
          const invalid = response();
          await updateAmrSettings(req, invalid as any);
          expect(invalid.status).toHaveBeenCalledWith(400);
          expect(await isAmrEnabled(db)).toBe(false);
          req.body.enabled = true;
          const enabled = response();
          await updateAmrSettings(req, enabled as any);
          expect(enabled.json).toHaveBeenCalledWith({ success: true, enabled: true });
          await requireAmrEnabled(req, response() as any, next);
          expect(next).toHaveBeenCalledOnce();
     });

     it('reports an unavailable configuration rather than silently enabling it', async () => {
          const db = setup();
          await db('applicationsettings').where({ keyid: 1 }).delete();
          const res = response();
          const next = vi.fn();
          await requireAmrEnabled({ authUser: { tenantId: 14 } } as any, res as any, next);
          expect(res.status).toHaveBeenCalledWith(500);
          expect(next).not.toHaveBeenCalled();
     });
});
