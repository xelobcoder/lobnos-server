import { describe, expect, it } from 'vitest';
import { decrypt_value, encrypt_value } from '../../utils/encryptionModels';
import { mapResearchResults } from './ResearchResultMapping';

describe('research result mapping', () => {
     const columns = [
          { id: 8, testid: 3, name: 'Creatinine', ordering: 2 },
          { id: 7, testid: 3, name: 'Urea', ordering: 1 },
     ];
     const orders = [{ ascensionid: 10, testid: 3 }, { ascensionid: 11, testid: 3 }];

     it('maps encrypted values by accession and parameter without mixing repeated orders', () => {
          const result = mapResearchResults(3, columns, orders, [
               { ascensionid: 10, testid: 3, fieldid: 7, value: encrypt_value('5.2') },
               { ascensionid: 11, testid: 3, fieldid: 7, value: encrypt_value('6.1') },
               { ascensionid: 11, testid: 3, fieldid: 8, value: encrypt_value('102') },
          ], decrypt_value);
          expect(result.columns.map(column => column.id)).toEqual([7, 8]);
          expect(result.rows).toEqual([
               { ascensionid: 10, values: { '7': '5.2', '8': null } },
               { ascensionid: 11, values: { '7': '6.1', '8': '102' } },
          ]);
     });

     it('rejects unknown, cross-test and duplicate values instead of misattributing them', () => {
          const value = { ascensionid: 10, testid: 3, fieldid: 7, value: 'encrypted' };
          for (const invalid of [
               [{ ...value, testid: 4 }],
               [{ ...value, ascensionid: 12 }],
               [{ ...value, fieldid: 99 }],
               [value, value],
          ]) expect(() => mapResearchResults(3, columns, orders, invalid, text => text)).toThrow();
     });

     it('propagates decryption failures rather than silently returning a blank', () => {
          expect(() => mapResearchResults(3, columns, orders, [
               { ascensionid: 10, testid: 3, fieldid: 7, value: 'invalid' },
          ], () => { throw new Error('Decrypt failed'); })).toThrow('Decrypt failed');
     });
});
