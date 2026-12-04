import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { consumeResearchExportPages } from './ResearchExportPages';

vi.mock('../application/appsettings/result-settings/resultSettings', () => ({
     default: { getResultEntrySettings: vi.fn().mockResolvedValue({}) },
}));

afterEach(() => vi.unstubAllEnvs());

describe('research export page audit', () => {
     it('does not deliver a page when its audit insert fails', async () => {
          vi.stubEnv('ACCESS_TOKEN_SECRET', 'synthetic-test-secret');
          const fixture = accountingSqlDatabase();
          try {
               fixture.native.exec(`
                    CREATE TABLE departments(id INTEGER, department TEXT);
                    CREATE TABLE test_panels(id INTEGER, name TEXT, category INTEGER);
                    CREATE TABLE testcreationrules(id INTEGER, testid INTEGER, name TEXT, ordering INTEGER, units TEXT, plan TEXT, reference_mode TEXT,
                         lowerlimit TEXT, upperlimit TEXT, lowerLimitFemale TEXT, upperLimitFemale TEXT, lowerLimitMale TEXT, upperLimitMale TEXT,
                         lowerLimitChildren TEXT, upperLimitChildren TEXT, lowerLimitNeonates TEXT, upperLimitNeonates TEXT);
                    CREATE TABLE test_results(ascensionid INTEGER, testid INTEGER, billingid INTEGER, patientid INTEGER, fieldid INTEGER, value TEXT);
                    CREATE TABLE test_ascension(id INTEGER, testid INTEGER, billingid INTEGER, serviceid INTEGER, ascension_date TEXT, resultEntryEnd TEXT);
                    CREATE TABLE billing(billingid INTEGER, branchid INTEGER, patientid INTEGER);
                    CREATE TABLE dboservices(serviceid INTEGER, billingid INTEGER, voidedat TEXT, isDeleted INTEGER, status TEXT, paymentstatus TEXT);
                    CREATE TABLE new_patients(patientid INTEGER, gender TEXT, dob TEXT, age INTEGER, agetype TEXT);
                    CREATE TABLE applicationsettings(allowPrintingUnpaid INTEGER);
                    CREATE TABLE pls_research_audit(employeeid INTEGER, branchid INTEGER, action TEXT CHECK(action != 'query'), status TEXT, filters_json TEXT);
                    INSERT INTO test_panels VALUES (10, 'Synthetic test', NULL);
               `);
               const statements: string[] = [];
               fixture.db.on('query', event => { statements.push(event.sql); });
               const errors: string[] = [];
               fixture.db.on('query-error', error => { errors.push(error.message); });
               const consume = vi.fn(async () => {});
               await expect(consumeResearchExportPages(fixture.db,
                    { employeeid: 7, tenantId: 2, branch: 3, role: 'admin', email: 'test@example.invalid' },
                    { testId: 10, startDate: '2026-01-01', endDate: '2026-01-31', includePatientId: false },
                    consume)).rejects.toThrow(/^Research export page failed$/);
               expect(consume).not.toHaveBeenCalled();
               expect({ statements, errors }).toMatchObject({
                    statements: expect.arrayContaining([expect.stringMatching(/insert into .pls_research_audit./i)]),
                    errors: expect.arrayContaining([expect.stringMatching(/CHECK constraint failed/i)]),
               });
               expect(fixture.native.prepare('SELECT COUNT(*) AS count FROM pls_research_audit').get().count).toBe(0);
          } finally {
               await fixture.db.destroy();
          }
     });
});
