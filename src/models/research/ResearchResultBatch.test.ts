import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { encrypt_value } from '../../utils/encryptionModels';
import { loadResearchResultBatch } from './ResearchResultBatch';
import { listResearchTests, researchQuery } from './ResearchQuery';

let fixture: ReturnType<typeof accountingSqlDatabase>;
const input = { tenantId: 1, branchId: 4, testId: 3, startDate: '2026-01-01', endDate: '2026-12-31', limit: 1 };

beforeEach(() => {
     fixture = accountingSqlDatabase();
     fixture.native.exec(`
          CREATE TABLE testcreationrules(id INTEGER, testid INTEGER, name TEXT, ordering INTEGER, units TEXT, plan TEXT, reference_mode TEXT,
               lowerlimit TEXT, upperlimit TEXT, lowerLimitFemale TEXT, upperLimitFemale TEXT, lowerLimitMale TEXT, upperLimitMale TEXT,
               lowerLimitChildren TEXT, upperLimitChildren TEXT, lowerLimitNeonates TEXT, upperLimitNeonates TEXT);
          CREATE TABLE applicationsettings(keyid INTEGER, ageVariationLimits TEXT);
          INSERT INTO applicationsettings VALUES (1, NULL);
          CREATE TABLE departments(id INTEGER, department TEXT);
          CREATE TABLE test_panels(id INTEGER, name TEXT, shorttext TEXT, category INTEGER);
          CREATE TABLE pls_research_audit(employeeid INTEGER, branchid INTEGER, action TEXT, status TEXT, filters_json TEXT);
          CREATE TABLE test_ascension(id INTEGER PRIMARY KEY, testid INTEGER, billingid INTEGER, ascension_date TEXT);
          CREATE TABLE billing(billingid INTEGER, branchid INTEGER, patientid INTEGER);
          CREATE TABLE new_patients(patientid INTEGER, gender TEXT, dob TEXT, fullpatientid TEXT, age INTEGER, agetype TEXT);
          CREATE TABLE test_results(ascensionid INTEGER, testid INTEGER, fieldid INTEGER, billingid INTEGER, patientid INTEGER, value TEXT);
          INSERT INTO testcreationrules(id,testid,name,ordering,units) VALUES (7,3,'Urea',1,NULL),(8,3,'Creatinine',2,NULL);
          INSERT INTO test_panels VALUES (3,'Renal','REN',NULL);
          INSERT INTO billing VALUES (11,4,50),(12,4,50),(13,5,51),(14,4,52),(15,4,53);
          INSERT INTO new_patients VALUES (50,'Female','1992-06-15','PAT-50',33,'years'),(51,'Male','1990-01-01','PAT-51',36,'years'),(52,'Male',NULL,'PAT-52',18,'months'),(53,'Male','2010-01-01','PAT-53',16,'years');
          INSERT INTO test_ascension VALUES (1,3,11,'2026-01-01'),(2,3,12,'2026-12-31 23:59:59'),
               (3,3,13,'2026-02-01'),(4,3,14,'2026-03-01'),(5,3,15,'2026-03-01');
     `);
});
afterEach(async () => { vi.unstubAllEnvs(); await fixture.db.destroy(); });

async function saved(ascensionid: number, billingid: number, patientid: number, value: string) {
     await fixture.db('test_results').insert({ ascensionid, billingid, patientid, testid: 3, fieldid: 7, value: encrypt_value(value) });
}

describe('research saved result batches', () => {
     it('excludes ultrasound departments without excluding tests based on their field plans', async () => {
          vi.stubEnv('ACCESS_TOKEN_SECRET', 'synthetic-research-test-secret');
          fixture.native.exec(`
               INSERT INTO departments VALUES (1, '  ULTRASOUND '), (2, 'Diagnostic Sonography'), (3, 'Haematology');
               UPDATE test_panels SET category = 3 WHERE id = 3;
               INSERT INTO test_panels VALUES
                    (4,'Scan A','SCAN',1), (5,'Scan B','SCAN',2),
                    (6,'Scan C','SCAN',3), (7,'Scan D','SCAN',NULL),
                    (8,'Blood film','BF',NULL);
               INSERT INTO testcreationrules(id,testid,name,plan) VALUES
                    (9,6,'Findings','ultrasoundFields'), (10,7,'Biometry','fetalBiometry');
          `);
          expect((await listResearchTests(fixture.db, '')).map(test => test.id)).toEqual([8, 3, 6, 7]);
          expect((await listResearchTests(fixture.db, 'SCAN')).map(test => test.id)).toEqual([6, 7]);
          expect((await listResearchTests(fixture.db, 'REN')).map(test => test.id)).toEqual([3]);
          const actor = { tenantId: 1, branch: 4, employeeid: 9, role: 'manager', email: 'staff@example.test' };
          for (const testId of [4, 5]) {
               await expect(researchQuery(fixture.db, actor, { testId, startDate: input.startDate, endDate: input.endDate }))
                    .rejects.toMatchObject({ statusCode: 404 });
          }
          expect((await researchQuery(fixture.db, actor, { testId: 3, startDate: input.startDate, endDate: input.endDate })).test.id).toBe(3);
          for (const testId of [6, 7]) {
               expect((await researchQuery(fixture.db, actor, { testId, startDate: input.startDate, endDate: input.endDate })).test.id).toBe(testId);
          }
     });

     it('filters ultrasound before applying the catalogue limit', async () => {
          await fixture.db('departments').insert({ id: 1, department: 'Ultrasound' });
          await fixture.db('test_panels').insert(Array.from({ length: 55 }, (_, index) => ({
               id: 100 + index, name: `A scan ${index}`, shorttext: 'scan', category: 1,
          })));
          expect((await listResearchTests(fixture.db, '')).map(test => test.id)).toEqual([3]);
     });

     it('returns saved values without release or validation tables, scoped and paginated by order', async () => {
          await saved(1, 11, 50, '5.2'); await saved(2, 12, 50, '6.1'); await saved(3, 13, 51, 'other');
          const first = await loadResearchResultBatch(fixture.db, input);
          expect(first.total).toBe(2);
          expect(first.rows.map(row => [row.ascensionid, row.values['7'], row.values['8']])).toEqual([[1, '5.2', null]]);
          expect(first.nextCursor).toBe(1);
          const second = await loadResearchResultBatch(fixture.db, { ...input, afterId: first.nextCursor! });
          expect(second.total).toBe(2);
          expect(second.rows.map(row => [row.ascensionid, row.values['7']])).toEqual([[2, '6.1']]);
          expect(second.nextCursor).toBeNull();
     });

     it('filters calculated and recorded ages before counting and paging', async () => {
          await saved(1, 11, 50, '5.2'); await saved(2, 12, 50, '6.1'); await saved(4, 14, 52, '7');
          const result = await loadResearchResultBatch(fixture.db, { ...input, gender: 'female', minAge: 34 });
          expect(result.total).toBe(1);
          expect(result.rows[0]).toMatchObject({ ascensionid: 2, age: 34, ageUnit: 'years', ageSource: 'birth_date' });
          expect(result.nextCursor).toBeNull();
          const male = await loadResearchResultBatch(fixture.db, { ...input, gender: 'male', minAge: 1, maxAge: 1 });
          expect(male.total).toBe(1);
          expect(male.rows[0]).toMatchObject({ age: 18, ageUnit: 'months', ageSource: 'recorded' });
          expect((await loadResearchResultBatch(fixture.db, { ...input, gender: 'male', minAge: 2 })).total).toBe(0);
          await fixture.db('new_patients').where({ patientid: 52 }).update({ age: 365, agetype: 'day' });
          expect((await loadResearchResultBatch(fixture.db, { ...input, gender: 'male', minAge: 1, maxAge: 1 })).rows[0])
               .toMatchObject({ age: 365, ageUnit: 'days', ageSource: 'recorded' });
          await fixture.db('new_patients').where({ patientid: 52 }).update({ age: 0, agetype: 'years' });
          expect((await loadResearchResultBatch(fixture.db, { ...input, gender: 'male', minAge: 0, maxAge: 0 })).rows[0])
               .toMatchObject({ age: 0, ageUnit: 'years', ageSource: 'recorded' });
          await fixture.db('new_patients').where({ patientid: 52 }).update({ age: null, agetype: 'years' });
          expect((await loadResearchResultBatch(fixture.db, { ...input, gender: 'male' })).rows[0])
               .toMatchObject({ age: null, ageUnit: null, ageSource: null });
          expect((await loadResearchResultBatch(fixture.db, { ...input, gender: 'male', minAge: 0 })).total).toBe(0);
          const identified = await loadResearchResultBatch(fixture.db, { ...input, includePatientId: true });
          expect(identified.rows[0].fullpatientid).toBe('PAT-50');
     });

     it('assesses each numeric result against inclusive limits and leaves unsupported values unclassified', async () => {
          await fixture.db('testcreationrules').where({ id: 7 }).update({ plan: 'limits', reference_mode: 'interval', lowerlimit: '10', upperlimit: '20' });
          await saved(1, 11, 50, '9'); await saved(2, 12, 50, '20'); await saved(4, 14, 52, '21');
          const batch = await loadResearchResultBatch(fixture.db, { ...input, limit: 10 });
          expect(batch.rows.map(row => row.rangeAssessments['7'])).toEqual([
               { status: 'low', lower: 10, upper: 20 },
               { status: 'within', lower: 10, upper: 20 },
               { status: 'high', lower: 10, upper: 20 },
          ]);
          await fixture.db('test_results').where({ ascensionid: 1 }).update({ value: encrypt_value('10') });
          expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments['7']?.status).toBe('within');
          await fixture.db('test_results').where({ ascensionid: 1 }).update({ value: encrypt_value('<10') });
          expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments).toEqual({});
          for (const value of ['1e1', '10.']) {
               await fixture.db('test_results').where({ ascensionid: 1 }).update({ value: encrypt_value(value) });
               expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments['7']?.status).toBe('within');
          }
          await fixture.db('test_results').where({ ascensionid: 1 }).update({ value: encrypt_value('.5') });
          expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments['7']?.status).toBe('low');
          await fixture.db('test_results').where({ ascensionid: 1 }).update({ value: encrypt_value('12') });
          for (const changes of [{ upperlimit: null }, { upperlimit: '9' }, { plan: 'textReference' }]) {
               await fixture.db('testcreationrules').where({ id: 7 }).update({ plan: 'limits', upperlimit: '20', ...changes });
               expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments).toEqual({});
          }
     });

     it('uses demographic limits only when the necessary demographics are reliable', async () => {
          await fixture.db('testcreationrules').where({ id: 7 }).update({
               plan: 'limits', reference_mode: 'demographic', lowerlimit: '1', upperlimit: '30',
               lowerLimitFemale: '10', upperLimitFemale: '20', lowerLimitMale: '15', upperLimitMale: '25',
               lowerLimitChildren: '2', upperLimitChildren: '5', lowerLimitNeonates: '1', upperLimitNeonates: '3',
          });
          await saved(1, 11, 50, '12'); await saved(4, 14, 52, '12');
          let batch = await loadResearchResultBatch(fixture.db, { ...input, limit: 10 });
          expect(batch.rows[0].rangeAssessments['7']).toEqual({ status: 'within', lower: 10, upper: 20 });
          expect(batch.rows[1].rangeAssessments).toEqual({});
          await fixture.db('new_patients').where({ patientid: 52 }).update({ dob: '2026-02-20' });
          batch = await loadResearchResultBatch(fixture.db, { ...input, limit: 10 });
          expect(batch.rows[1].rangeAssessments['7']).toEqual({ status: 'high', lower: 1, upper: 3 });
          await fixture.db('new_patients').where({ patientid: 52 }).update({ dob: '2025-12-01' });
          batch = await loadResearchResultBatch(fixture.db, { ...input, limit: 10 });
          expect(batch.rows[1].rangeAssessments['7']).toEqual({ status: 'high', lower: 2, upper: 5 });
          await fixture.db('applicationsettings').where({ keyid: 1 }).update({ ageVariationLimits: JSON.stringify({ neonates: { minAge: 0, maxAge: 4, specifier: 'months' } }) });
          batch = await loadResearchResultBatch(fixture.db, { ...input, limit: 10 });
          expect(batch.rows[1].rangeAssessments['7']).toEqual({ status: 'high', lower: 1, upper: 3 });
          await fixture.db('new_patients').where({ patientid: 50 }).update({ gender: null });
          expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments).toEqual({});
          await fixture.db('new_patients').where({ patientid: 50 }).update({ gender: 'Female' });
          await fixture.db('testcreationrules').where({ id: 7 }).update({ upperLimitFemale: null });
          expect((await loadResearchResultBatch(fixture.db, input)).rows[0].rangeAssessments).toEqual({});
     });

     it('rejects mismatched patient data and invalid dates rather than misattributing results', async () => {
          await saved(1, 11, 50, '5.2');
          await saved(1, 11, 51, 'wrong patient');
          await expect(loadResearchResultBatch(fixture.db, input)).rejects.toThrow(/does not belong/);
          await expect(loadResearchResultBatch(fixture.db, { ...input, startDate: '2026-02-30' })).rejects.toThrow(/date/i);
          await expect(loadResearchResultBatch(fixture.db, { ...input, startDate: '2027-01-01' })).rejects.toThrow(/Start date/);
     });

     it('audits pseudonymized results and prevents unauthorized patient IDs and cursor reuse', async () => {
          vi.stubEnv('ACCESS_TOKEN_SECRET', 'synthetic-research-test-secret');
          await fixture.db('testcreationrules').where({ id: 7 }).update({ plan: 'limits', reference_mode: 'interval', lowerlimit: '5', upperlimit: '6' });
          await saved(1, 11, 50, '5.2'); await saved(2, 12, 50, '6.1');
          const actor = { tenantId: 1, branch: 4, employeeid: 9, role: 'manager', email: 'staff@example.test' };
          const request = { testId: 3, startDate: input.startDate, endDate: input.endDate, pageSize: 1 };
          const first = await researchQuery(fixture.db, actor, request);
          expect(first.total).toBe(2);
          expect(first.rows[0].clientId).toMatch(/^Client [a-f0-9]{20}$/);
          expect(first.rows[0].rangeAssessments['7']).toEqual({ status: 'within', lower: 5, upper: 6 });
          expect(first.rows[0]).not.toHaveProperty('patientid');
          expect(await fixture.db('pls_research_audit').count({ count: '*' }).first()).toMatchObject({ count: 1 });
          await expect(researchQuery(fixture.db, actor, { ...request, includePatientId: true })).rejects.toMatchObject({ statusCode: 403 });
          const identified = await researchQuery(fixture.db, { ...actor, role: 'admin' }, { ...request, includePatientId: true });
          expect(identified.rows[0].clientId).toBe('PAT-50');
          await expect(researchQuery(fixture.db, actor, { ...request, gender: 'male', cursor: first.nextCursor })).rejects.toMatchObject({ statusCode: 400 });
          await expect(researchQuery(fixture.db, actor, { ...request, cursor: first.nextCursor + 'x' })).rejects.toMatchObject({ statusCode: 400 });
          await expect(researchQuery(fixture.db, { ...actor, employeeid: 10 }, { ...request, cursor: first.nextCursor })).rejects.toMatchObject({ statusCode: 400 });
          await expect(researchQuery(fixture.db, { ...actor, branch: 5 }, { ...request, cursor: first.nextCursor })).rejects.toMatchObject({ statusCode: 400 });
          await expect(researchQuery(fixture.db, { ...actor, role: 'scientist' }, request)).rejects.toMatchObject({ statusCode: 403 });
          const next = await researchQuery(fixture.db, actor, { ...request, cursor: first.nextCursor });
          expect(next.rows[0].clientId).toBe(first.rows[0].clientId);
     });
});
