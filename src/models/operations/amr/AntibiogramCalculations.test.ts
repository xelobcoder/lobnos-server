import { describe, expect, it } from 'vitest';
import { AntibiogramIsolate, AntibiogramPolicy, calculateAntibiogram } from './AntibiogramCalculations';

const policy: AntibiogramPolicy = {
    deduplication: 'first_patient_organism',
    intermediate: 'include_in_denominator',
    minimumTested: 1,
};
const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
const isolate = (id: number, patientId: number, changes: Partial<AntibiogramIsolate> = {}): AntibiogramIsolate => ({
    id, patientId, organismId: 10, collectedAt: `2026-01-${String(id).padStart(2, '0')}T12:00:00Z`,
    finalAndValidated: true, cancelled: false, specimenStatus: 'accepted', results: [],
    ...changes,
});

describe('antibiogram calculation', () => {
    it('uses each antibiotic’s tested denominator, preserving I separately and excluding missing results', () => {
        const rows = [
            isolate(1, 1, { results: [{ antibioticId: 1, classification: 'S' }, { antibioticId: 2, classification: 'not_tested' }] }),
            isolate(2, 2, { results: [{ antibioticId: 1, classification: 'I' }, { antibioticId: 2, classification: 'S' }] }),
            isolate(3, 3, { results: [{ antibioticId: 1, classification: 'R' }, { antibioticId: 2, classification: 'pending' }] }),
            isolate(4, 4, { results: [{ antibioticId: 1, classification: 'invalid' }, { antibioticId: 2, classification: 'not_applicable' }] }),
        ];
        const report = calculateAntibiogram(rows, policy, period);
        expect(report.eligibleIsolates).toBe(4);
        expect(report.cells[0]).toMatchObject({ susceptible: 1, intermediate: 1, resistant: 1, tested: 3, susceptiblePercent: 100 / 3 });
        expect(report.cells[1]).toMatchObject({ susceptible: 1, tested: 1, susceptiblePercent: 100 });
        expect(calculateAntibiogram(rows, { ...policy, intermediate: 'exclude' }, period).cells[0])
            .toMatchObject({ intermediate: 1, tested: 3, denominator: 2, susceptiblePercent: 50 });
    });

    it('deduplicates first by patient and organism before selecting antibiotic results', () => {
        const rows = [
            isolate(2, 1, { results: [{ antibioticId: 1, classification: 'S' }] }),
            isolate(1, 1, { results: [{ antibioticId: 1, classification: 'not_tested' }] }),
            isolate(3, 1, { organismId: 20, results: [{ antibioticId: 1, classification: 'R' }] }),
        ];
        const report = calculateAntibiogram(rows, policy, period);
        expect(report).toMatchObject({ eligibleIsolates: 2, excludedDuplicates: 1 });
        expect(report.cells[0]).toMatchObject({ organismId: 10, tested: 0, susceptiblePercent: null });
        expect(report.cells[1]).toMatchObject({ organismId: 20, tested: 1, susceptiblePercent: 0 });
        expect(calculateAntibiogram(rows, { ...policy, deduplication: 'none' }, period).eligibleIsolates).toBe(3);
    });

    it('excludes drafts, cancelled orders and rejected specimens and suppresses small denominators', () => {
        const results: AntibiogramIsolate['results'] = [{ antibioticId: 1, classification: 'S' }];
        const rows = [
            isolate(1, 1, { results }),
            isolate(2, 2, { results, finalAndValidated: false }),
            isolate(3, 3, { results, cancelled: true }),
            isolate(4, 4, { results, specimenStatus: 'rejected' }),
        ];
        const report = calculateAntibiogram(rows, { ...policy, minimumTested: 2 }, period);
        expect(report.eligibleIsolates).toBe(1);
        expect(report.cells[0]).toMatchObject({ tested: 1, susceptible: 1, susceptiblePercent: null, belowThreshold: true });
    });

    it('does not let an earlier unvalidated isolate suppress a later validated one', () => {
        const rows = [
            isolate(1, 1, { finalAndValidated: false, results: [{ antibioticId: 1, classification: 'R' }] }),
            isolate(2, 1, { results: [{ antibioticId: 1, classification: 'S' }] }),
        ];
        expect(calculateAntibiogram(rows, policy, period).cells[0])
            .toMatchObject({ susceptible: 1, resistant: 0, tested: 1 });
    });

    it('includes explicitly attested specimens when facility sample workflow is bypassed', () => {
        const row = isolate(1, 1, {
            specimenStatus: 'bypass_attested',
            results: [{ antibioticId: 1, classification: 'S' }],
        });
        expect(calculateAntibiogram([row], policy, period)).toMatchObject({
            eligibleIsolates: 1,
            cells: [{ susceptible: 1, tested: 1 }],
        });
    });

    it('rejects malformed, ambiguous or incomplete input rather than inventing results', () => {
        expect(() => calculateAntibiogram([], { ...policy, minimumTested: 0 }, period)).toThrow();
        expect(() => calculateAntibiogram([isolate(1, 1, { collectedAt: '2026-02-30T12:00:00Z' })], policy, period)).toThrow();
        expect(() => calculateAntibiogram([isolate(1, 1), isolate(1, 2)], policy, period)).toThrow(/Duplicate isolate/);
        expect(() => calculateAntibiogram([isolate(1, 1, { results: [
            { antibioticId: 1, classification: 'S' }, { antibioticId: 1, classification: 'R' },
        ] })], policy, period)).toThrow(/duplicate antibiotic/);
    });

    it('uses inclusive date boundaries and rejects invalid or overlong reporting periods', () => {
        const rows = [
            isolate(1, 1, { collectedAt: '2026-01-01T00:00:00Z' }),
            isolate(2, 2, { collectedAt: '2026-12-31T23:59:59Z' }),
            isolate(3, 3, { collectedAt: '2027-01-01T00:00:00Z' }),
        ];
        expect(calculateAntibiogram(rows, policy, period).eligibleIsolates).toBe(2);
        expect(() => calculateAntibiogram(rows, policy, { ...period, endDate: '2027-01-01' })).toThrow(/12 months/);
        expect(() => calculateAntibiogram(rows, policy, { startDate: '2026-02-30', endDate: '2026-03-01' })).toThrow(/Invalid report date/);
        expect(() => calculateAntibiogram(rows, policy, { startDate: '2026-02-01', endDate: '2026-01-31' })).toThrow(/end date/);
        expect(() => calculateAntibiogram([], policy, { startDate: '2024-02-29', endDate: '2025-02-28' })).toThrow(/12 months/);
    });
});
