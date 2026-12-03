import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { ensureReferringHistorySchema, normalizeReferringHistory, saveReferringHistory } from '../../models/billing/ReferringHistory';
import { getReferringHistory } from './ReferringHistoryHandler';

const state = vi.hoisted(() => ({ db: null as any }));
vi.mock('../../database/KnexConnections', () => ({ default: async () => state.db }));

async function request(actor: any, id = 1, tenantId = 1) {
    let status = 200, body: any, failure: any;
    const res: any = { status(code: number) { status = code; return this; }, json(value: any) { body = value; return this; } };
    await getReferringHistory({ authUser: actor, params: { ascensionid: String(id) }, query: { tenantId: String(tenantId) } } as any, res, ((error: any) => { failure = error; }) as any);
    if (failure) throw failure;
    return { status, body };
}
const actor = { tenantId: 1, branch: 2, role: 'sonographer', employeeid: 4 };

beforeEach(async () => {
    const { db, native } = accountingSqlDatabase();
    state.db = db;
    native.exec(`
        CREATE TABLE billing (billingid INTEGER PRIMARY KEY, branchid INTEGER, patientid INTEGER);
        CREATE TABLE test_ascension (id INTEGER PRIMARY KEY, billingid INTEGER, testid INTEGER);
        CREATE TABLE test_panels (id INTEGER PRIMARY KEY, category INTEGER);
        CREATE TABLE departments (id INTEGER PRIMARY KEY, department TEXT);
        INSERT INTO billing VALUES (10,2,100),(11,3,101);
        INSERT INTO departments VALUES (1,'Ultrasound'),(2,'Haematology');
        INSERT INTO test_panels VALUES (20,1),(21,2);
        INSERT INTO test_ascension VALUES (1,10,20),(2,11,20),(3,10,21),(4,10,20);
    `);
    await ensureReferringHistorySchema(db);
});
afterEach(async () => { await state.db.destroy(); });

describe('referring history', () => {
    it('stores encrypted history for the ordered test and reads it only in its ultrasound branch', async () => {
        await state.db.transaction(async (trx: any) => saveReferringHistory(trx, 1, 'Referral note', 4));
        const stored = await state.db('order_referring_history').where({ ascensionid: 1 }).first();
        expect(stored.history).not.toContain('Referral note');
        expect((await request(actor)).body).toMatchObject({ history: 'Referral note', testid: 20, billingid: 10, patientid: 100 });
        expect((await request({ ...actor, branch: 3 })).status).toBe(404);
        expect((await request(actor, 3)).status).toBe(404);
        expect((await request(actor, 4)).body.history).toBeNull();
        expect((await request({ ...actor, role: 'cashier' })).status).toBe(403);
        expect((await request(actor, 1, 2)).status).toBe(403);
    });
    it('rolls back history with the order and rejects invalid text', async () => {
        await expect(state.db.transaction(async (trx: any) => {
            await saveReferringHistory(trx, 1, 'Rolled back', 4);
            throw new Error('order failed');
        })).rejects.toThrow('order failed');
        expect(await state.db('order_referring_history')).toHaveLength(0);
        expect(normalizeReferringHistory('  ')).toBeNull();
        expect(normalizeReferringHistory('  referral  ')).toBe('referral');
        expect(() => normalizeReferringHistory({ text: 'invalid' })).toThrow();
        expect(() => normalizeReferringHistory('x'.repeat(5001))).toThrow();
    });
});
