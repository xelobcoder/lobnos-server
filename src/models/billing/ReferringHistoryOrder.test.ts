import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'fs';
import vm from 'vm';
import ts from 'typescript';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { ensureReferringHistorySchema, readReferringHistory, saveReferringHistory } from './ReferringHistory';

let db: any, native: any, repo: any, failDelivery: boolean;

beforeEach(async () => {
    ({ db, native } = accountingSqlDatabase());
    const columns = ['billingid', 'trackId', 'cost', 'employeeid', 'serviceCategory', 'categoryTrackId', 'clinicianId',
        'organizationId', 'registrationType', 'branchid', 'isoutsourced', 'outsourceid', 'serviceAddedOn', 'taxList',
        'taxValue', 'amountIncurredDueTax', 'taxIncluded', 'discount', 'totalcost', 'totalpayable', 'isNHIS', 'isPHIS',
        'insuranceid', 'claimCode', 'hasNightAdjustment', 'nightAdjustmentMode', 'nightAdjustmentValue', 'isPackageUsed',
        'packageid', 'paymentstatus', 'paidamount', 'outstanding', 'outsourceprice', 'nhismembershipid', 'claimscheckcode',
        'relatedbillingid', 'userAdjustedValue', 'userAdjustmentType'];
    native.exec(`CREATE TABLE dboservices (serviceid INTEGER PRIMARY KEY, ${columns.map(c => `${c} TEXT`).join(',')})`);
    native.exec('CREATE TABLE test_ascension (id INTEGER PRIMARY KEY, serviceid INTEGER, billingid INTEGER, testid INTEGER)');
    await ensureReferringHistorySchema(db);
    failDelivery = false;
    const exports: any = {};
    const mocks: Record<string, any> = {
        './ReferringHistory': { saveReferringHistory },
        '../../database/appLevelTriggers': { applyDboservicesAfterInsert: async () => {} },
        '../operations/ascension': { TestAscension: { initialdbogeneraltestEdit: async () => {}, systemLaboratoryByPass: async () => {} } },
        '../../controllers/result/resultDelivery': class {
            async setMultipleTestResultDeliveryPreferences() { if (failDelivery) throw new Error('delivery failure'); }
        },
        './resultDeliveryDefaults': { resolveTestDeliveryPreference: () => ({}) },
        './billingclientTypes': { billErrors: { unableToLoadTestAscension: 'failed to create ordered test' } },
        '../operations/types': { OperationsFailures: { unableToLoadService: 'failed to create service' } },
    };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/models/billing/billing_shared.ts', 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText, { exports, console: { log() {} }, require: (name: string) => mocks[name] || {} });
    repo = exports.BillingSharedRepo;
    vi.spyOn(repo, 'AddtoTestAscenstion').mockImplementation(async (_tenant: number, serviceid: number, billingid: number, testid: number, trx: any) => {
        const [id] = await trx('test_ascension').insert({ serviceid, billingid, testid });
        return id;
    });
});
afterEach(async () => { await db.destroy(); });

const item = (trackId: number, categoryTrackId: number) => ({
    billingid: 10, trackId, categoryTrackId, employeeid: 8, branchid: 2,
    serviceCategory: categoryTrackId === 5 ? 'service' : 'test', cost: 10, totalcost: 10, totalpayable: 10,
});

it('attaches the referral only to newly created test ascensions and rolls back on failure', async () => {
    await db.transaction(async (trx: any) => {
        const errors = await new repo().mapAndInsertServices(1, [item(20, 1), item(21, 1), item(30, 5)], 10, 7, null, null, trx, 'Referral');
        expect(errors).toHaveLength(0);
    });
    const histories = await db('order_referring_history').orderBy('ascensionid');
    expect(histories.map((row: any) => [row.ascensionid, readReferringHistory(row.history), row.recorded_by]))
        .toEqual([[1, 'Referral', 8], [2, 'Referral', 8]]);
    failDelivery = true;
    await expect(db.transaction(async (trx: any) => {
        const errors = await new repo().mapAndInsertServices(1, [item(22, 1)], 10, 7, null, null, trx, 'Another referral');
        if (errors.length) throw errors[0];
    })).rejects.toThrow();
    expect(await db('order_referring_history')).toHaveLength(2);
    expect(await db('test_ascension')).toHaveLength(2);
});
