import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    encrypt: vi.fn((value: string) => `encrypted:${value}`),
    decrypt: vi.fn((value: string) => value.replace(/^encrypted:/, '')),
}));

vi.mock('../../utils/encryptionModels', () => ({
    encrypt_value: mocks.encrypt,
    decrypt_value: mocks.decrypt,
}));

import { AnalyzerResultTransmissionRepository } from './AnalyzerResultTransmissionRepository';

afterEach(() => vi.clearAllMocks());

const context = { ascensionid: 14, testid: 9, billingid: 30, patientid: 51, employeeid: 7 };

describe('AnalyzerResultTransmissionRepository', () => {
    it('records encrypted received values with the authenticated actor and device', async () => {
        const inserted: any[] = [];
        const trx = vi.fn(() => ({
            insert: async (rows: any[]) => inserted.push(...rows),
        }));

        await AnalyzerResultTransmissionRepository.record(trx, context, 'MindRay', [
            { fieldid: 22, field: 'White cells', value: '6.1' },
        ]);

        expect(inserted).toHaveLength(1);
        expect(inserted[0]).toMatchObject({
            ascensionid: 14,
            testid: 9,
            billingid: 30,
            patientid: 51,
            fieldid: 22,
            field: 'White cells',
            transmitted_value: 'encrypted:6.1',
            device: 'MindRay',
            received_by: 7,
        });
        expect(inserted[0].transmission_id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
    });

    it('marks matching transmissions only when a later save is manual', async () => {
        const calls: any[] = [];
        const trx = vi.fn((table: string) => ({
            where: function (filter: any) { calls.push({ table, filter }); return this; },
            whereIn: function (column: string, values: any[]) { calls.push({ table, column, values }); return this; },
            whereNull: function (column: string) { calls.push({ table, column }); return this; },
            update: async (values: any) => calls.push({ table, values }),
        }));

        await AnalyzerResultTransmissionRepository.markManualOverrides(trx, context, [
            { fieldid: 22, entrymode: 'manual' },
            { fieldid: 23, entrymode: 'automatic' },
            { fieldid: 24, entrymode: 'calculated' },
        ], 8);

        expect(trx).toHaveBeenCalledTimes(1);
        expect(calls[0]).toEqual({
            table: 'lab_analyzer_result_transmissions',
            filter: { ascensionid: 14, testid: 9 },
        });
        expect(calls[1]).toEqual({ table: 'lab_analyzer_result_transmissions', column: 'fieldid', values: [22] });
        expect(calls[3]).toMatchObject({
            table: 'lab_analyzer_result_transmissions',
            values: { manual_override_by: 8, manual_override_at: expect.any(Date) },
        });
    });

    it('returns the original analyzer value and override indicator in paginated results', async () => {
        const rows = [{
            id: 1,
            transmitted_value: 'encrypted:6.1',
            manual_override_at: '2026-12-01 10:00:00',
        }];
        const query: any = {
            leftJoin: vi.fn(() => query),
            select: vi.fn(() => query),
            clone: vi.fn(() => query),
            clearSelect: vi.fn(() => query),
            count: vi.fn(() => query),
            first: vi.fn(async () => ({ count: 1 })),
            orderBy: vi.fn(() => query),
            limit: vi.fn(() => query),
            offset: vi.fn(async () => rows),
        };
        const db = vi.fn(() => query);

        const result = await AnalyzerResultTransmissionRepository.findPaginated(db, 1, 20, {});

        expect(result).toMatchObject({
            total: 1,
            page: 1,
            pageSize: 20,
            data: [{ transmitted_value: '6.1', was_manually_overridden: true }],
        });
    });
});
