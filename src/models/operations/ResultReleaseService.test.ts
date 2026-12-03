import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));
vi.mock('../application/appsettings/result-settings/resultSettings', () => ({ default: { getResultEntrySettings: vi.fn() } }));
import KnexConnection from '../../database/KnexConnections';
import ResultSettings from '../application/appsettings/result-settings/resultSettings';
import { getResultReleaseWorkflow, ResultReleaseService } from './ResultReleaseService';
import { captureReportRevision, assertResultFormallyReleased, assertManagerApprovalForBillingTest, assertResultManagerApproval } from './ResultReleaseGuard';
import { clinicalReportHash, readReportSnapshot } from '../result/LaboratoryReportVersions';

let fixture: ReturnType<typeof accountingSqlDatabase>;
let settings: any;
const actor = { tenantId: 123456, employeeid: 9, role: 'scientist' };
const report = { records: [{ fieldid: 1, field: 'Hemoglobin', value: '145', units: 'g/L' }] };
beforeEach(() => {
    fixture = accountingSqlDatabase();
    fixture.native.exec(`
        CREATE TABLE test_ascension(id INTEGER PRIMARY KEY, billingid INTEGER DEFAULT 11, resultEntryEnd TEXT, testid INTEGER DEFAULT 3);
        CREATE TABLE testcreationrules(id INTEGER PRIMARY KEY,testid INTEGER,linearity_enabled BOOLEAN,linearity_lower REAL,linearity_upper REAL,name TEXT,units TEXT);
        CREATE TABLE dbotestresultapproval(ascensionid INTEGER PRIMARY KEY, approval_revision INTEGER, approvedBy TEXT, minvalidation INTEGER, maxvalidation INTEGER, isapproved INTEGER, requires_revalidation INTEGER);
        CREATE TABLE test_results(ascensionid INTEGER, employeeid INTEGER);
        CREATE TABLE lab_work_assignments(ascensionid INTEGER, device_id TEXT);
        CREATE TABLE devices(id TEXT PRIMARY KEY);
        CREATE TABLE pls_instrument_maintenance_runs(id INTEGER, device_id TEXT, schedule_id INTEGER, status TEXT);
        CREATE TABLE resultsettings(id INTEGER, resultsEntrySettings TEXT);
        CREATE TABLE lab_critical_events(ascensionid INTEGER, resolved_at TEXT);
        CREATE TABLE lab_result_manager_approval_events(id INTEGER PRIMARY KEY, ascensionid INTEGER, revision INTEGER, employeeid INTEGER, reason TEXT, created_at TEXT, UNIQUE(ascensionid, revision));
        CREATE TABLE lab_result_release_events(id INTEGER PRIMARY KEY, ascensionid INTEGER, revision INTEGER, report_version_id INTEGER, employeeid INTEGER, signer_name TEXT, signature_hash TEXT, reason TEXT, created_at TEXT, UNIQUE(ascensionid, revision));
        CREATE TABLE lab_report_versions(id INTEGER PRIMARY KEY, ascensionid INTEGER, revision INTEGER, version_number INTEGER, snapshot TEXT, snapshot_hash TEXT, recorded_at TEXT, reason TEXT, signed_by INTEGER, signer_name TEXT, changes TEXT);
        INSERT INTO test_ascension(id,resultEntryEnd) VALUES (1,'2026-11-20');
        INSERT INTO dbotestresultapproval VALUES (1,0,'7,8',2,3,1,0);
        INSERT INTO test_results VALUES (1,5);
        INSERT INTO resultsettings VALUES (1,'{}');
    `);
    settings = { staffQualifiedToReleaseResult: [9], staffQualifiedToValidationResult: [7,8], allowResultAuthorToRelease: false };
    vi.mocked(KnexConnection).mockResolvedValue(fixture.db);
    vi.mocked(ResultSettings.getResultEntrySettings).mockImplementation(async () => settings);
});
afterEach(async () => fixture.db.destroy());
const workflow = (user = actor) => getResultReleaseWorkflow(fixture.db, actor.tenantId, 1, user);
const release = (user = actor, revision = 0, contents = report, hash = clinicalReportHash(contents)) =>
    new ResultReleaseService(actor.tenantId).signAndRelease(1, user, revision, contents, hash, 'QA signer', 'Reviewed synthetic report');

describe('result release authorization', () => {
    it.each([null, '3', [3, '4'], [3, 0], {}, [3, 1.5], [3, 3]])('fails closed on malformed stored selected-test policy %j', async invalid => {
        await fixture.db('resultsettings').where({ id: 1 }).update({
            resultsEntrySettings: JSON.stringify({ managerApprovalRequiredTestIds: invalid, requireExplicitResultRelease: false }),
        });
        settings.managerApprovalRequiredTestIds = invalid;
        await expect(assertResultManagerApproval(fixture.db, 1, 0)).rejects.toMatchObject({ statusCode: 503, code: 'INVALID_MANAGER_APPROVAL_POLICY' });
        await expect(workflow()).rejects.toMatchObject({ statusCode: 503, code: 'INVALID_MANAGER_APPROVAL_POLICY' });
        await expect(captureReportRevision(fixture.db, 1, 'print')).rejects.toMatchObject({ statusCode: 503 });
    });
    it('does not hide malformed selected-test policy when global approval is enabled', async () => {
        settings.managerApprovalRequiredTestIds = null;
        settings.requireManagerApprovalBeforeRelease = true;
        await fixture.db('resultsettings').where({ id: 1 }).update({
            resultsEntrySettings: JSON.stringify({ managerApprovalRequiredTestIds: null, requireManagerApprovalBeforeRelease: true }),
        });
        await expect(workflow()).rejects.toMatchObject({ code: 'INVALID_MANAGER_APPROVAL_POLICY' });
        await expect(assertResultManagerApproval(fixture.db, 1, 0)).rejects.toMatchObject({ code: 'INVALID_MANAGER_APPROVAL_POLICY' });
    });
    it('fails closed when the ordered test or test ID is missing, even if manager approval is disabled', async () => {
        await expect(assertResultManagerApproval(fixture.db, 999, 0)).rejects.toMatchObject({ code: 'INVALID_ORDERED_TEST' });
        await fixture.db('test_ascension').where({ id: 1 }).update({ testid: null });
        await expect(assertResultManagerApproval(fixture.db, 1, 0)).rejects.toMatchObject({ code: 'INVALID_ORDERED_TEST' });
        await expect(workflow()).rejects.toMatchObject({ code: 'INVALID_ORDERED_TEST' });
    });
    it('lets a selected scientist sign after a different manager approves', async () => {
        settings.resultReleasePolicy = 'selected_staff';
        settings.requireManagerApprovalBeforeRelease = true;
        await new ResultReleaseService(actor.tenantId).approveByManager(1, { ...actor, employeeid: 12, role: 'manager' }, 0, 'Manager reviewed');
        await release();
        expect(await fixture.db('lab_result_release_events').first()).toMatchObject({employeeid: 9});
        expect(await fixture.db('lab_result_manager_approval_events').first()).toMatchObject({employeeid: 12});
    });
    it('enforces managers-only mode even for a scientist in the selected list', async () => {
        settings.resultReleasePolicy = 'managers_only';
        expect((await workflow()).canRelease).toBe(false);
        await expect(release()).rejects.toMatchObject({statusCode: 403});
        const manager = {...actor, employeeid: 12, role: 'manager'};
        expect((await workflow(manager)).canRelease).toBe(true);
        await release(manager);
        expect(await fixture.db('lab_result_release_events').first()).toMatchObject({employeeid: 12});
    });
    it('reports and rejects release while an assigned scheduled instrument has unresolved failed maintenance', async () => {
        fixture.native.exec(`
            INSERT INTO devices(id) VALUES ('analyzer-1');
            INSERT INTO lab_work_assignments VALUES (1,'analyzer-1');
            INSERT INTO pls_instrument_maintenance_runs(device_id,schedule_id,status) VALUES ('analyzer-1',4,'awaiting_corrective_action');
        `);
        const status = await workflow();
        expect(status).toMatchObject({ canRelease: false, maintenanceBlocked: true });
        expect(status.releaseBlockedReason).toContain('instrument maintenance');
        await expect(release()).rejects.toMatchObject({ statusCode: 423, code: 'INSTRUMENT_MAINTENANCE_BLOCKED' });
        expect(await fixture.db('lab_result_release_events').first()).toBeUndefined();
    });
    it('reports an unresolved maintenance hold even when the run has no legacy schedule', async () => {
        fixture.native.exec(`
            INSERT INTO devices(id) VALUES ('analyzer-1');
            INSERT INTO lab_work_assignments VALUES (1,'analyzer-1');
            INSERT INTO pls_instrument_maintenance_runs(device_id,schedule_id,status) VALUES ('analyzer-1',NULL,'awaiting_corrective_action');
        `);
        expect(await workflow()).toMatchObject({ canRelease: false, maintenanceBlocked: true, availableForPrinting: false });
        await expect(release()).rejects.toMatchObject({ code: 'INSTRUMENT_MAINTENANCE_BLOCKED' });
    });
    it('blocks direct printing when signing is optional and the assigned instrument is held', async () => {
        fixture.native.exec(`
            UPDATE resultsettings SET resultsEntrySettings='{"requireExplicitResultRelease":false}';
            INSERT INTO devices(id) VALUES ('analyzer-1');
            INSERT INTO lab_work_assignments VALUES (1,'analyzer-1');
            INSERT INTO pls_instrument_maintenance_runs(device_id,status) VALUES ('analyzer-1','awaiting_corrective_action');
        `);
        await expect(captureReportRevision(fixture.db, 1, 'print')).rejects.toMatchObject({ code: 'INSTRUMENT_MAINTENANCE_BLOCKED' });
        expect((await workflow()).availableForPrinting).toBe(false);
    });
    it('allows managers to release in selected-staff mode without adding them to the scientist list', async () => {
        settings.resultReleasePolicy = 'selected_staff';
        const manager = {...actor, employeeid: 12, role: 'manager'};
        expect((await workflow(manager)).canRelease).toBe(true);
        await expect(release(manager)).resolves.toMatchObject({released:true});
    });
    it('allows the Head of Laboratory to approve and release without staff-list membership', async () => {
        settings.resultReleasePolicy = 'managers_only';
        settings.requireManagerApprovalBeforeRelease = true;
        const head = { ...actor, employeeid: 12, role: 'head_of_laboratory' };
        expect((await workflow(head))).toMatchObject({ canApproveManager: true, canRelease: false });
        await new ResultReleaseService(actor.tenantId).approveByManager(1, head, 0, 'Head of Laboratory reviewed');
        expect((await workflow(head)).canRelease).toBe(true);
        await expect(release(head)).resolves.toMatchObject({ released: true });
        expect(await fixture.db('lab_result_manager_approval_events').first()).toMatchObject({ employeeid: head.employeeid });
    });
    it.each(['admin','manager','super-admin'])('allows %s to sign a result they entered while scientist self-release is disabled', async role => {
        settings.allowResultAuthorToRelease = false;
        settings.staffQualifiedToReleaseResult = [];
        settings.staffQualifiedToValidationResult = [];
        await fixture.db('test_results').insert({ascensionid:1,employeeid:9});
        const supervisor = {...actor,role};
        expect((await workflow(supervisor)).canRelease).toBe(true);
        await expect(release(supervisor)).resolves.toMatchObject({released:true});
    });
    it.each(['admin','manager'])('still enforces validation and configured validator separation for %s', async role => {
        const supervisor = {...actor,employeeid:7,role};
        settings.requireDifferentReleaserFromValidator = true;
        const status = await workflow(supervisor);
        expect(status.canRelease).toBe(false);
        expect(status.releaseBlockedReason).toContain('did not validate');
        await expect(release(supervisor)).rejects.toMatchObject({statusCode:403});
    });
    it('keeps a fully validated result unavailable for printing until explicitly released', async () => {
        expect((await workflow()).canRelease).toBe(true);
        await expect(captureReportRevision(fixture.db, 1)).rejects.toMatchObject({ code: 'RESULT_NOT_RELEASED' });
        await expect(assertResultFormallyReleased(fixture.db,1,0)).rejects.toMatchObject({code:'RESULT_NOT_RELEASED'});
        await release();
        await expect(assertResultFormallyReleased(fixture.db,1,0)).resolves.toBeUndefined();
        expect(await captureReportRevision(fixture.db, 1)).toBe(0);
        expect((await workflow()).released).toBe(true);
        const event = await fixture.db('lab_result_release_events').first();
        expect(event).toMatchObject({ employeeid: 9, revision: 0, signature_hash: clinicalReportHash(report) });
    });
    it('requires manager approval only when enabled', async () => {
        settings.requireManagerApprovalBeforeRelease = true;
        expect((await workflow()).canRelease).toBe(false);
        await expect(release()).rejects.toThrow('Manager approval');
        await expect(new ResultReleaseService(actor.tenantId).approveByManager(1, actor, 0, 'reviewed')).rejects.toMatchObject({statusCode:403});
        await new ResultReleaseService(actor.tenantId).approveByManager(1, { ...actor, role: 'manager' }, 0, 'reviewed');
        await expect(release()).resolves.toMatchObject({ released:true });
    });
    it('requires selected-test manager approval before releasing or printing even a previously signed revision', async () => {
        settings.managerApprovalRequiredTestIds = [3];
        await fixture.db('resultsettings').where({ id: 1 }).update({
            resultsEntrySettings: JSON.stringify({ managerApprovalRequiredTestIds: [3] }),
        });
        await fixture.db('lab_result_release_events').insert({
            ascensionid: 1, revision: 0, report_version_id: 1, employeeid: 9, signer_name: 'Old signer',
            signature_hash: clinicalReportHash(report), reason: 'Previously released', created_at: new Date(),
        });
        const status = await workflow();
        expect(status).toMatchObject({
            managerApprovalRequired: true, managerApproved: false, released: false,
            releaseStatus: 'awaiting_manager_approval', availableForPrinting: false, canRelease: false,
        });
        await expect(assertResultFormallyReleased(fixture.db, 1, 0)).rejects.toMatchObject({ code: 'RESULT_NOT_RELEASED' });
        await expect(captureReportRevision(fixture.db, 1, 'print')).rejects.toMatchObject({ code: 'RESULT_NOT_RELEASED' });
        await new ResultReleaseService(actor.tenantId).approveByManager(
            1, { ...actor, employeeid: 12, role: 'manager' }, 0, 'Selected-test approval',
        );
        expect(await workflow()).toMatchObject({ managerApproved: true, released: true, availableForPrinting: true });
    });
    it('does not impose per-test approval on unselected tests when global approval is disabled', async () => {
        settings.managerApprovalRequiredTestIds = [3];
        await fixture.db('test_ascension').where({ id: 1 }).update({ testid: 8 });
        expect(await workflow()).toMatchObject({
            managerApprovalRequired: false, managerApproved: false, canRelease: true, availableForPrinting: false,
        });
        await expect(release()).resolves.toMatchObject({ released: true });
        expect(await workflow()).toMatchObject({ released: true, availableForPrinting: true });
    });
    it('applies the same manager gate to the legacy report-preview path by billing and test', async () => {
        await fixture.db('resultsettings').where({ id: 1 }).update({
            resultsEntrySettings: JSON.stringify({ managerApprovalRequiredTestIds: [3] }),
        });
        await expect(assertManagerApprovalForBillingTest(fixture.db, 11, 3))
            .rejects.toMatchObject({ code: 'RESULT_NOT_RELEASED' });
        await fixture.db('lab_result_manager_approval_events').insert({
            ascensionid: 1, revision: 0, employeeid: 12, reason: 'Reviewed', created_at: new Date(),
        });
        await expect(assertManagerApprovalForBillingTest(fixture.db, 11, 3)).resolves.toBeUndefined();
    });
    it('rejects self-validation when another validator is required', async () => {
        settings.requireDifferentValidatorFromResultAuthor = true;
        await fixture.db('test_results').insert({ ascensionid:1, employeeid:7 });
        expect((await workflow()).differentValidatorSatisfied).toBe(false);
        await expect(release()).rejects.toThrow('different validator');
    });
    it.each([false,true])('result author release follows configuration %s, including multiple authors', async allowed => {
        settings.allowResultAuthorToRelease = allowed;
        await fixture.db('test_results').insert({ ascensionid:1, employeeid:9 });
        expect((await workflow()).canRelease).toBe(allowed);
        if (allowed) await expect(release()).resolves.toMatchObject({ released:true });
        else await expect(release()).rejects.toMatchObject({statusCode:403});
    });
    it.each([false,true])('validator release follows optional separation setting %s', async separate => {
        settings.requireDifferentReleaserFromValidator = separate;
        settings.staffQualifiedToReleaseResult = [7];
        const validator = {...actor, employeeid:7};
        expect((await workflow(validator)).canRelease).toBe(!separate);
        if(separate) await expect(release(validator)).rejects.toMatchObject({statusCode:403});
        else await expect(release(validator)).resolves.toMatchObject({released:true});
    });
    it('rejects unauthorized releasers and another facility', async () => {
        await expect(release({...actor,employeeid:11})).rejects.toMatchObject({statusCode:403});
        await expect(release({...actor,tenantId:999999})).rejects.toMatchObject({statusCode:403});
    });
    it('rejects incomplete validation, duplicate validator counts and a stale reviewed revision', async () => {
        await fixture.db('dbotestresultapproval').update({approvedBy:'7,7',isapproved:0});
        await expect(release()).rejects.toThrow('validation');
        await fixture.db('dbotestresultapproval').update({approvedBy:'7,8',isapproved:1});
        await expect(release(actor,1)).rejects.toThrow('changed');
        await expect(release(actor,0,report,'0'.repeat(64))).rejects.toThrow('changed');
    });
    it('invalidates release after amendments and preserves the original signed snapshot', async () => {
        await release();
        const original = await fixture.db('lab_report_versions').first();
        await fixture.db('dbotestresultapproval').update({approval_revision:1,requires_revalidation:1,isapproved:0});
        await expect(captureReportRevision(fixture.db,1)).rejects.toThrow('validation');
        await fixture.db('dbotestresultapproval').update({requires_revalidation:0,isapproved:1});
        await expect(captureReportRevision(fixture.db,1)).rejects.toMatchObject({code:'RESULT_NOT_RELEASED'});
        const amended={records:[{...report.records[0],value:'146'}]};
        await release(actor,1,amended);
        expect(readReportSnapshot(await fixture.db('lab_report_versions').where({id:original.id}).first())).toEqual(report);
        expect(await fixture.db('lab_result_release_events')).toHaveLength(2);
    });
});

it('blocks release when a numeric measurement is outside its analytical range',async()=>{
 fixture.native.exec(`ALTER TABLE test_results ADD COLUMN testid INTEGER DEFAULT 3; ALTER TABLE test_results ADD COLUMN fieldid INTEGER DEFAULT 1; ALTER TABLE test_results ADD COLUMN value TEXT DEFAULT '145'; INSERT INTO testcreationrules VALUES(1,3,1,0,100,'Hemoglobin','g/L');`);
 await expect(release()).rejects.toMatchObject({code:'LINEARITY_CHECK_BLOCKED',statusCode:409});
 expect(await fixture.db('lab_result_release_events')).toHaveLength(0);
 expect(await fixture.db('lab_report_versions')).toHaveLength(0);
});

it('optional Sign & Release permits a validated print revision without creating a release event',async()=>{
 await fixture.db('resultsettings').where({id:1}).update({resultsEntrySettings:JSON.stringify({requireExplicitResultRelease:false})});
 await expect(assertResultFormallyReleased(fixture.db,1,0)).resolves.toBeUndefined();await expect(captureReportRevision(fixture.db,1,'print')).resolves.toBe(0);expect(await fixture.db('lab_result_release_events')).toHaveLength(0);
 await fixture.db('dbotestresultapproval').where({ascensionid:1}).update({isapproved:0,approvedBy:null});await expect(captureReportRevision(fixture.db,1,'print')).rejects.toThrow('validation');
});
it('treats a string false release setting as disabled',async()=>{
 await fixture.db('resultsettings').where({id:1}).update({resultsEntrySettings:JSON.stringify({requireExplicitResultRelease:'false'})});
 settings.requireExplicitResultRelease='false';
 expect((await workflow()).explicitReleaseRequired).toBe(false);
 expect((await workflow()).availableForPrinting).toBe(true);
 await expect(assertResultFormallyReleased(fixture.db,1,0)).resolves.toBeUndefined();
 await expect(captureReportRevision(fixture.db,1,'print')).resolves.toBe(0);
});
it('optional Sign & Release still respects a separately required manager approval',async()=>{
 await fixture.db('resultsettings').where({id:1}).update({resultsEntrySettings:JSON.stringify({requireExplicitResultRelease:false,requireManagerApprovalBeforeRelease:true})});await expect(assertResultFormallyReleased(fixture.db,1,0)).rejects.toMatchObject({code:'RESULT_NOT_RELEASED'});
});
