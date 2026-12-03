import { afterEach, describe, expect, it, vi } from 'vitest';
import { Workbook } from 'exceljs';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';

vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: () => ({ tenantId: 1, branch: 4 }) }));
vi.mock('../../models/application/appsettings/result-settings/resultSettings', () => ({
    default: { getResultEntrySettings: vi.fn().mockResolvedValue({}) },
}));
import KnexConnection from '../../database/KnexConnections';
import ResultSettings from '../../models/application/appsettings/result-settings/resultSettings';
import { DEFAULT_RESULT_ENTRY_SETTINGS } from '../../models/application/appsettings/result-settings/ResultSettingsBootstrapper';
import { getAmrAntibiogramHandler } from './AmrController';

const databases: ReturnType<typeof accountingSqlDatabase>[] = [];
afterEach(async () => { for (const fixture of databases.splice(0)) await fixture.db.destroy(); });

async function setup() {
    const fixture = accountingSqlDatabase();
    databases.push(fixture);
    const { db, native } = fixture;
    native.exec(`
        CREATE TABLE amr_ast_isolates(id INTEGER, ascension_id INTEGER, revision INTEGER, organism_id INTEGER,
            interpretive_standard TEXT, standard_version TEXT, sample_id INTEGER, specimen_mode TEXT,
            specimen_attested INTEGER, specimen_collected_on TEXT, specimen_type_name TEXT);
        CREATE TABLE amr_ast_results(isolate_id INTEGER, antibiotic_id INTEGER, classification TEXT);
        CREATE TABLE amr_organisms(id INTEGER, name TEXT, gram_class TEXT, organism_group TEXT);
        CREATE TABLE drugs(id INTEGER, drug TEXT);
        CREATE TABLE test_ascension(id INTEGER, billingid INTEGER, serviceid INTEGER, testid INTEGER, resultEntryEnd TEXT);
        CREATE TABLE billing(billingid INTEGER, patientid INTEGER, branchid INTEGER);
        CREATE TABLE dboservices(serviceid INTEGER, status TEXT, isDeleted INTEGER, voidedat TEXT);
        CREATE TABLE dbotestresultapproval(ascensionid INTEGER, isapproved INTEGER, requires_revalidation INTEGER, approval_revision INTEGER);
        CREATE TABLE testdetails(testid INTEGER, hasDrugs INTEGER);
        CREATE TABLE test_ascension_samples(ascension_id INTEGER, sample_id INTEGER);
        CREATE TABLE physical_samples(id INTEGER, status TEXT, collected_at TEXT, accepted_at TEXT, sample_type_name TEXT);
        CREATE TABLE lab_result_manager_approval_events(ascensionid INTEGER, revision INTEGER);
        INSERT INTO amr_organisms VALUES(1, 'Organism', 'negative', 'bacteria');
        INSERT INTO drugs VALUES(1, 'Antibiotic A'),(2, 'Antibiotic B');
        INSERT INTO testdetails VALUES(1, 1);
    `);
    const cases = [
        { id: 1, patient: 1, antibiotic: 2, classification: 'S', status: 'active', deleted: 0 },
        { id: 2, patient: 1, antibiotic: 1, classification: 'R', status: 'active', deleted: 0 },
        { id: 3, patient: 2, antibiotic: 1, classification: 'S', status: 'active', deleted: 0 },
        { id: 4, patient: 3, antibiotic: 1, classification: 'I', status: 'active', deleted: 0 },
        { id: 5, patient: 4, antibiotic: 1, classification: 'R', status: 'cancelled', deleted: 0 },
        { id: 6, patient: 5, antibiotic: 1, classification: 'R', status: 'active', deleted: 1 },
    ];
    for (const row of cases) {
        await db('billing').insert({ billingid: row.id, patientid: row.patient, branchid: 4 });
        await db('dboservices').insert({ serviceid: row.id, status: row.status, isDeleted: row.deleted });
        await db('test_ascension').insert({ id: row.id, billingid: row.id, serviceid: row.id, testid: 1, resultEntryEnd: '2026-01-10' });
        await db('dbotestresultapproval').insert({ ascensionid: row.id, isapproved: 1, requires_revalidation: 0, approval_revision: 1 });
        await db('amr_ast_isolates').insert({
            id: row.id, ascension_id: row.id, revision: 1, organism_id: 1, interpretive_standard: 'CLSI',
            standard_version: '2026', specimen_mode: 'manual_bypassed', specimen_attested: 1,
            specimen_collected_on: `2026-01-0${row.id}`, specimen_type_name: 'STOOL',
        });
        await db('amr_ast_results').insert({ isolate_id: row.id, antibiotic_id: row.antibiotic, classification: row.classification });
    }
    vi.mocked(KnexConnection).mockResolvedValue(db);
    return db;
}

async function report(format?: string, filters: Record<string, string> = {}) {
    let body: any, error: unknown;
    const req: any = { query: { startDate: '2026-01-01', endDate: '2026-12-31', minimumTested: '1',
        deduplication: 'first_patient_organism', intermediate: 'exclude', antibioticId: '1', format, ...filters } };
    const res: any = {
        setHeader: vi.fn(),
        json(value: unknown) { body = value; return this; },
        send(value: unknown) { body = value; return this; },
    };
    await getAmrAntibiogramHandler(req, res, (value: unknown) => { error = value; });
    if (error) throw error;
    return body;
}

describe('AMR antibiogram reporting', () => {
    it('deduplicates before antibiotic filtering and excludes cancelled and deleted orders', async () => {
        await setup();
        const result = await report();
        expect(result.data.cohorts[0]).toMatchObject({
            eligibleIsolates: 3, excludedDuplicates: 1,
            cells: [{ antibioticId: 1, susceptible: 1, intermediate: 1, resistant: 0, tested: 2, denominator: 1, susceptiblePercent: 100 }],
        });
    });

    it('exports the tested count and the actual susceptibility denominator separately', async () => {
        await setup();
        const workbook = new Workbook();
        await workbook.xlsx.load(await report('xlsx'));
        const sheet = workbook.getWorksheet('Antibiogram')!;
        const headers = sheet.getRow(1).values as string[];
        const row = sheet.getRow(2);
        expect(row.getCell(headers.indexOf('Tested (S + I + R)')).value).toBe(2);
        expect(row.getCell(headers.indexOf('Susceptibility denominator')).value).toBe(1);
        expect(row.getCell(headers.indexOf('Susceptible %')).value).toBe(100);
    });

    it('reports current isolates awaiting revalidation without including them in the antibiogram', async () => {
        const db = await setup();
        await db('dbotestresultapproval').where({ ascensionid: 3 }).update({ isapproved: 0, requires_revalidation: 1 });
        await db('dbotestresultapproval').whereIn('ascensionid', [5, 6]).update({ isapproved: 0, requires_revalidation: 1 });
        await db('amr_ast_isolates').where({ id: 4 }).update({ revision: 0 });
        const result = await report();
        expect(result.data.awaitingValidation).toBe(1);
        expect(result.data.awaitingManagerApproval).toBe(0);
        expect(result.data.cohorts[0].cells).toEqual([]);
        const otherOrganism = await report(undefined, { organismId: '99' });
        expect(otherOrganism.data.awaitingValidation).toBe(0);
        const otherAntibiotic = await report(undefined, { antibioticId: '2' });
        expect(otherAntibiotic.data.awaitingValidation).toBe(0);
        await db('dbotestresultapproval').where({ ascensionid: 3 }).update({ isapproved: 1, requires_revalidation: 0 });
        const afterValidation = await report();
        expect(afterValidation.data.awaitingValidation).toBe(0);
        expect(afterValidation.data.cohorts[0].cells[0]).toMatchObject({ susceptible: 1, intermediate: 0, resistant: 0, tested: 1 });
    });

    it('reports isolates awaiting required manager approval separately', async () => {
        await setup();
        vi.mocked(ResultSettings.getResultEntrySettings).mockResolvedValueOnce({
            ...DEFAULT_RESULT_ENTRY_SETTINGS, requireManagerApprovalBeforeRelease: true,
        });
        const result = await report();
        expect(result.data).toMatchObject({ count: 0, awaitingValidation: 0, awaitingManagerApproval: 3, cohorts: [] });
    });

    it('does not disclose pending isolates from another branch', async () => {
        const db = await setup();
        await db('dbotestresultapproval').where({ ascensionid: 3 }).update({ isapproved: 0, requires_revalidation: 1 });
        await db('billing').where({ billingid: 3 }).update({ branchid: 5 });
        const result = await report();
        expect(result.data.awaitingValidation).toBe(0);
    });

    it('matches pending isolates against their recorded specimen type', async () => {
        const db = await setup();
        await db('dbotestresultapproval').where({ ascensionid: 3 }).update({ isapproved: 0, requires_revalidation: 1 });
        await db('amr_ast_isolates').where({ id: 3 }).update({ specimen_type_name: 'SCRAP' });
        expect((await report(undefined, { sampleType: 'STOOL' })).data.awaitingValidation).toBe(0);
        expect((await report(undefined, { sampleType: 'SCRAP' })).data.awaitingValidation).toBe(1);
    });
});
