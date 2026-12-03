import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ actor: vi.fn(), allowed: vi.fn(), ultrasound: vi.fn(), resultAuthor: vi.fn(), connection: vi.fn(), details: vi.fn(), staff: vi.fn(), approve: vi.fn(), payment: vi.fn(), order: vi.fn(), drugs: vi.fn(), drugWhere: vi.fn(), amr: vi.fn() }));
vi.mock('../../middleware/authority', () => ({ getAuthUser: mocks.actor }));
vi.mock('../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../models/application/appsettings/result-settings/resultSettings', () => ({ default: { canStaffApproveResult: mocks.allowed } }));
vi.mock('../../models/application/in-app-notifications/InAppNotificationService', () => ({ InAppNotificationService: { publish: vi.fn().mockResolvedValue(1) } }));
vi.mock('../../hooks/helper', () => ({ customError: vi.fn(), responseError: vi.fn() }));
vi.mock('../../models/operations/testApprovalClass', () => ({ TestApprovalClass: class { getAscensionApprovedDetail = mocks.details; getAscensionAprovedListDetails = mocks.staff; static updateTestApprovalStatus = mocks.approve; } }));
vi.mock('../../models/operations/ResultPaymentPolicy', () => ({ canPerformResultAction: mocks.payment }));
vi.mock('../../models/operations/imaging/ImagingResultAuditRepository', () => ({ default: { isUltrasoundTest: mocks.ultrasound, isResultAuthor: mocks.resultAuthor } }));
vi.mock('../../models/operations/amr/AmrAstService', () => ({ getAmrEntryData: mocks.amr }));
import { getAscensionApprovalDetailsHandler, updateAscensionApprovalDetailsHandler } from './testApprovalHandler';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
const actor = { employeeid: 7, role: 'scientist', tenantId: 1, branch: 4 };
function response() { const res: any = {}; res.status = vi.fn(() => res); res.json = vi.fn(() => res); res.send = vi.fn(() => res); res.setHeader = vi.fn(); return res; }
beforeEach(() => {
 vi.clearAllMocks(); mocks.payment.mockResolvedValue(true); mocks.actor.mockReturnValue(actor); mocks.allowed.mockResolvedValue(true); mocks.resultAuthor.mockResolvedValue(true);
 mocks.order.mockResolvedValue({ branchid: 4, testid: 3, hasDrugs: 0 }); mocks.drugs.mockResolvedValue([]);
 mocks.amr.mockReset().mockResolvedValue({ isolates: [], auditHistory: [] });
 const query: any = { join() { return query; }, leftJoin() { return query; }, where() { return query; }, select() { return query; }, first: mocks.order };
 const drugQuery: any = { join() { return drugQuery; }, where: mocks.drugWhere.mockImplementation(() => drugQuery), whereNotNull() { return drugQuery; }, whereNot() { return drugQuery; }, select() { return drugQuery; }, orderBy: mocks.drugs };
 mocks.connection.mockResolvedValue((table: string) => table === 'resultentrydrugsreaction as reaction' ? drugQuery : query); mocks.details.mockResolvedValue({ approval_revision: 6, requires_revalidation: 1, isapproved: 0 }); mocks.staff.mockResolvedValue([]); mocks.ultrasound.mockResolvedValue(false);
});
describe('result validation revision API', () => {
 it('returns the signed-in tenant revision before loading validators', async () => {
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '99' } } as any, res);
  expect(mocks.connection).toHaveBeenCalledWith(1);
  expect(res.json).toHaveBeenCalledWith({ staff: [], approval_revision: 6, requires_revalidation: true, payment_allowed: true, hasDrugs: false, drugResults: [], amrIsolates: [] });
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  expect(mocks.details.mock.invocationCallOrder[0]).toBeLessThan(mocks.staff.mock.invocationCallOrder[0]);
 });
 it('lets a branch sonographer load ultrasound approval without reviewer-list membership', async () => {
  mocks.actor.mockReturnValue({ ...actor, role: 'sonographer' }); mocks.allowed.mockResolvedValue(false); mocks.ultrasound.mockResolvedValue(true);
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '1' } } as any, res);
  expect(res.json).toHaveBeenCalledWith({ staff: [], approval_revision: 6, requires_revalidation: true, payment_allowed: true, hasDrugs: false, drugResults: [], amrIsolates: [] });
 });
 it('does not extend the imaging validator exception to non-ultrasound results', async () => {
  mocks.actor.mockReturnValue({ ...actor, role: 'sonographer' }); mocks.allowed.mockResolvedValue(false);
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '1' } } as any, res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(mocks.details).not.toHaveBeenCalled();
 });
 it('does not load an ultrasound review for a sonographer who did not save it', async () => {
  mocks.actor.mockReturnValue({ ...actor, role: 'sonographer' }); mocks.allowed.mockResolvedValue(false); mocks.ultrasound.mockResolvedValue(true); mocks.resultAuthor.mockResolvedValue(false);
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '1' } } as any, res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(mocks.details).not.toHaveBeenCalled();
 });
 it('lets the Head of Laboratory load result validation even when not on the reviewer list', async () => {
  mocks.actor.mockReturnValue({ ...actor, role: 'head_of_laboratory' }); mocks.allowed.mockResolvedValue(false);
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '1' } } as any, res);
  expect(res.json).toHaveBeenCalledWith({ staff: [], approval_revision: 6, requires_revalidation: true, payment_allowed: true, hasDrugs: false, drugResults: [], amrIsolates: [] });
 });
 it('loads only saved drug reactions for the authorized ordered test after capturing its revision', async () => {
  mocks.order.mockResolvedValue({ branchid: 4, testid: 3, hasDrugs: 1 });
  mocks.drugs.mockResolvedValue([{ id: 20, drug: 'Antibiotic A', sensitivity: 'Sensitive' }, { id: 21, drug: 'Antibiotic B', sensitivity: 'Resistant' }]);
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8', testid: '99', tenantId: '99' } } as any, res);
  expect(mocks.drugWhere).toHaveBeenCalledWith({ 'reaction.ascensionid': 8, 'reaction.testid': 3 });
  expect(mocks.details.mock.invocationCallOrder[0]).toBeLessThan(mocks.drugs.mock.invocationCallOrder[0]);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ hasDrugs: true, drugResults: [{ id: 20, drug: 'Antibiotic A', sensitivity: 'Sensitive' }, { id: 21, drug: 'Antibiotic B', sensitivity: 'Resistant' }] }));
 });
 it('queries persisted reactions by both ordered test and test identity, excluding empty and unselected drugs', async () => {
  const { db, native } = accountingSqlDatabase();
  try {
   native.exec(`
    CREATE TABLE test_ascension(id INTEGER, billingid INTEGER, testid INTEGER);
    CREATE TABLE billing(billingid INTEGER, branchid INTEGER);
    CREATE TABLE testdetails(testid INTEGER, hasDrugs INTEGER);
    CREATE TABLE drugs(id INTEGER, drug TEXT);
    CREATE TABLE resultentrydrugsreaction(ascensionid INTEGER, testid INTEGER, drugid INTEGER, reaction TEXT);
    CREATE TABLE dbotestresultapproval(ascensionid INTEGER, approval_revision INTEGER);
    CREATE TABLE amr_organisms(id INTEGER, name TEXT);
    CREATE TABLE physical_samples(id INTEGER, sample_uid TEXT, sample_type_name TEXT);
    CREATE TABLE amr_ast_isolates(id INTEGER, ascension_id INTEGER, revision INTEGER, sample_id INTEGER,
      specimen_mode TEXT, specimen_type_id INTEGER, specimen_type_name TEXT, specimen_collected_on TEXT,
      specimen_attested INTEGER, organism_id INTEGER, identification_method TEXT, ast_method TEXT, interpretive_standard TEXT, standard_version TEXT);
    CREATE TABLE amr_ast_results(isolate_id INTEGER, antibiotic_id INTEGER, mic_value TEXT, mic_operator TEXT,
      mic_unit TEXT, zone_diameter_mm TEXT, classification TEXT);
    INSERT INTO billing VALUES (1, 4);
    INSERT INTO test_ascension VALUES (8, 1, 3), (9, 1, 3);
    INSERT INTO testdetails VALUES (3, 1);
    INSERT INTO drugs VALUES (1, 'Antibiotic A'), (2, 'Antibiotic B'), (3, 'Antibiotic C'), (4, 'Antibiotic D');
    INSERT INTO resultentrydrugsreaction VALUES (8, 3, 1, 'Sensitive'), (8, 3, 2, 'Resistant'),
     (8, 3, 3, ''), (9, 3, 4, 'Sensitive'), (8, 99, 4, 'Resistant');
    INSERT INTO dbotestresultapproval VALUES (8, 6), (9, 6);
    INSERT INTO amr_organisms VALUES (1, 'Organism A'), (2, 'Organism B');
    INSERT INTO physical_samples VALUES (1, 'Specimen A', 'Specimen type A');
    INSERT INTO amr_ast_isolates VALUES
     (1, 8, 6, 1, 'tracked_bypassed', 1, 'Specimen type A', '2026-01-01', 1, 1, 'Method A', 'Method B', 'Standard A', '2026'),
     (2, 8, 5, NULL, 'manual_bypassed', 1, 'Specimen type A', '2026-01-01', 1, 2, 'Method A', 'Method B', 'Standard A', '2025'),
     (3, 9, 6, NULL, 'manual_bypassed', 1, 'Specimen type A', '2026-01-01', 1, 2, 'Method A', 'Method B', 'Standard A', '2026');
    INSERT INTO amr_ast_results VALUES (1, 4, '0.5', '<=', 'mg/L', '12', 'I'), (2, 3, NULL, NULL, NULL, '22', 'S'), (3, 3, NULL, NULL, NULL, '12', 'R');
   `);
   mocks.connection.mockResolvedValue(db);
   const actual = await vi.importActual<typeof import('../../models/operations/amr/AmrAstService')>('../../models/operations/amr/AmrAstService');
   mocks.amr.mockImplementation(actual.getAmrEntryData);
   const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, res);
   expect(mocks.amr).toHaveBeenCalledWith(db, 8, { expectedRevision: 6, includeAuditHistory: false });
   expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ hasDrugs: true, drugResults: [
    { id: 1, drug: 'Antibiotic A', sensitivity: 'Sensitive' }, { id: 2, drug: 'Antibiotic B', sensitivity: 'Resistant' },
   ] }));
   const body = res.json.mock.calls[0][0];
   expect(body.amrIsolates).toHaveLength(1);
   expect(body.amrIsolates[0]).toMatchObject({
    organismName: 'Organism A', sampleId: 1, specimenMode: 'tracked_bypassed', specimenAttested: true,
    specimenTypeName: 'Specimen type A', specimenCollectedOn: '2026-01-01', interpretiveStandard: 'Standard A', standardVersion: '2026',
    results: [{ antibioticName: 'Antibiotic D', micValue: '0.5', micOperator: '<=', micUnit: 'mg/L', zoneDiameterMm: '12', classification: 'I' }],
   });
   expect(body).not.toHaveProperty('auditHistory');
   await db('testdetails').where({ testid: 3 }).update({ hasDrugs: 0 });
   const disabledPanelRes = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, disabledPanelRes);
   expect(disabledPanelRes.json.mock.calls[0][0]).toMatchObject({ hasDrugs: false,
    drugResults: [{ id: 1, drug: 'Antibiotic A', sensitivity: 'Sensitive' }, { id: 2, drug: 'Antibiotic B', sensitivity: 'Resistant' }],
    amrIsolates: [{ organismName: 'Organism A' }] });
   await db('dbotestresultapproval').where({ ascensionid: 8 }).update({ approval_revision: 7 });
   const mismatchRes = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, mismatchRes);
   expect(mismatchRes.status).toHaveBeenCalledWith(409);
   expect(mismatchRes.json).toHaveBeenCalledWith({ status: false, message: 'The result changed while the review was loading. Reload before validating.' });
  } finally { await db.destroy(); }
 });
 it('does not read drug results for another branch or an unauthorized reviewer', async () => {
  mocks.order.mockResolvedValue({ branchid: 5, testid: 3, hasDrugs: 1 });
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, res);
  expect(res.status).toHaveBeenCalledWith(404); expect(mocks.drugs).not.toHaveBeenCalled(); expect(mocks.amr).not.toHaveBeenCalled();
  mocks.order.mockResolvedValue({ branchid: 4, testid: 3, hasDrugs: 1 }); mocks.allowed.mockResolvedValue(false);
  const res2 = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, res2);
  expect(res2.status).toHaveBeenCalledWith(403); expect(mocks.drugs).not.toHaveBeenCalled(); expect(mocks.amr).not.toHaveBeenCalled();
 });
 it('blocks review if structured AST loading fails', async () => {
  mocks.amr.mockRejectedValue(new Error('unavailable'));
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({ status: false, message: 'Unable to load result validation details' });
 });
 it('rejects a revision change while the review is assembled', async () => {
  mocks.details.mockResolvedValueOnce({ approval_revision: 6 }).mockResolvedValueOnce({ approval_revision: 7 });
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json).toHaveBeenCalledWith({ status: false, message: 'The result changed while the review was loading. Reload before validating.' });
  expect(mocks.details.mock.invocationCallOrder[0]).toBeLessThan(mocks.amr.mock.invocationCallOrder[0]);
  expect(mocks.amr.mock.invocationCallOrder[0]).toBeLessThan(mocks.details.mock.invocationCallOrder[1]);
 });
 it('fails the review rather than silently omitting results when the drug query fails', async () => {
  mocks.order.mockResolvedValue({ branchid: 4, testid: 3, hasDrugs: 1 }); mocks.drugs.mockRejectedValue(new Error('database unavailable'));
  const res = response(); await getAscensionApprovalDetailsHandler({ query: { ascensionid: '8' } } as any, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({ status: false, message: 'Unable to load result validation details' });
 });
 it('submits the reviewed revision using canonical actor identity', async () => {
  const res = response(); mocks.approve.mockResolvedValue(true);
  await updateAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '99' }, body: { approval_revision: 6, employeeid: 99 } } as any, res);
  expect(mocks.approve).toHaveBeenCalledWith(1, 7, 1, 4, 6, undefined, 'scientist');
 });
 it('returns a stale result conflict without reporting successful validation', async () => {
  const res = response(); mocks.approve.mockRejectedValue(Object.assign(new Error('Reload the amended result'), { statusCode: 409 }));
  await updateAscensionApprovalDetailsHandler({ query: { ascensionid: '1', tenantId: '1' }, body: { approval_revision: 5 } } as any, res);
  expect(res.status).toHaveBeenCalledWith(409); expect(res.json).toHaveBeenCalledWith({ status: false, message: 'Reload the amended result' });
  expect(res.send).not.toHaveBeenCalled();
 });
});
