import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
     promisifyQuery: vi.fn(),
     findByTestId: vi.fn(),
     getPatientBasicData: vi.fn(),
     getAllAppSettings: vi.fn(),
}));

vi.mock('../../hooks/helper', () => ({
     promisifyQuery: mocks.promisifyQuery,
     rowAffected: vi.fn(),
     paginationQuery: vi.fn(),
}));
vi.mock('../TestCreation/TestCreationRulesRepository', () => ({
     default: class {
          findByTestId = mocks.findByTestId;
     },
}));
vi.mock('../registration/registration', () => ({
     default: class {
          getPatientBasicData = mocks.getPatientBasicData;
     },
}));
vi.mock('../application/appsettings/appset', () => ({
     default: class {
          getAllAppSettings = mocks.getAllAppSettings;
     },
}));

import Creator from './creator';

describe('result-entry current ordered-test read', () => {
     beforeEach(() => {
          const fieldIds = Array.from({ length: 23 }, (_, index) => 143 + index);
          mocks.promisifyQuery.mockResolvedValue(fieldIds.map(fieldid => ({
               ascensionid: 811, testid: 100106, billingid: 189, patientid: 129,
               fieldid: String(fieldid), field: `Parameter ${fieldid}`, value: `encrypted-${fieldid}`,
               originalvalue: `encrypted-original-${fieldid}`, entrymode: 'automatic',
          })));
          mocks.findByTestId.mockResolvedValue(fieldIds.map(id => ({ id, name: `Parameter ${id}`, plan: 'input' })));
          mocks.getPatientBasicData.mockResolvedValue({ gender: 'M', age: 30, ageType: 'years' });
          mocks.getAllAppSettings.mockResolvedValue({});
     });

     afterEach(() => vi.resetAllMocks());

     it('scopes the lookup to the current ascension and matches numeric database IDs consistently', async () => {
          const result = await new Creator(100106)
               .getPreviousRecordsOrCreationRule(3, 100106, 189, 129, 811);

          expect(mocks.promisifyQuery).toHaveBeenCalledWith(
               3,
               'SELECT * FROM test_results WHERE ascensionid = ? AND billingid = ? AND patientid = ? AND testid = ?',
               [811, 189, 129, 100106],
          );
          expect(result).toHaveLength(23);
          expect(result?.map(parameter => parameter.value)).toEqual(
               Array.from({ length: 23 }, (_, index) => `encrypted-${143 + index}`),
          );
     });
});
