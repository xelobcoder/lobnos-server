/**
 * Internal calculation only. Callers must provide authorized, consistently
 * filtered records and verify that each interpretation belongs to the current
 * validated result revision. This module does not interpret laboratory results.
 */
export type AstClassification = 'S' | 'I' | 'R' | 'not_tested' | 'not_applicable' | 'pending' | 'invalid';

export interface AntibiogramIsolate {
    id: number;
    patientId: number;
    organismId: number;
    collectedAt: string;
    finalAndValidated: boolean;
    cancelled: boolean;
    specimenStatus: 'accepted' | 'rejected' | 'other' | 'bypass_attested';
    results: Array<{ antibioticId: number; classification: AstClassification }>;
}

export interface AntibiogramPolicy {
    deduplication: 'first_patient_organism' | 'none';
    intermediate: 'include_in_denominator' | 'exclude';
    minimumTested: number;
}

export interface AntibiogramPeriod {
    startDate: string;
    endDate: string;
}

export interface AntibiogramCell {
    organismId: number;
    antibioticId: number;
    susceptible: number;
    intermediate: number;
    resistant: number;
    tested: number;
    denominator: number;
    susceptiblePercent: number | null;
    belowThreshold: boolean;
}

function validId(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

function collectedTime(value: string): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
        throw new Error('Isolate collection time must be an ISO UTC timestamp');
    }
    const time = Date.parse(value);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) {
        throw new Error('Invalid isolate collection time');
    }
    return time;
}

function dateOnly(value: string): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Report dates must use YYYY-MM-DD');
    const time = Date.parse(`${value}T00:00:00Z`);
    if (Number(value.slice(0, 4)) < 1000 || !Number.isFinite(time) ||
        new Date(time).toISOString().slice(0, 10) !== value) throw new Error('Invalid report date');
    return time;
}

function periodBounds(period: AntibiogramPeriod): { start: number; endExclusive: number } {
    if (!period) throw new Error('A reporting period is required');
    const start = dateOnly(period.startDate);
    const end = dateOnly(period.endDate);
    if (end < start) throw new Error('Report end date must not precede the start date');
    const initial = new Date(start);
    const nextYear = initial.getUTCFullYear() + 1;
    const month = initial.getUTCMonth();
    const day = initial.getUTCDate();
    const lastDay = new Date(Date.UTC(nextYear, month + 1, 0)).getUTCDate();
    const anniversary = Date.UTC(nextYear, month, Math.min(day, lastDay));
    if (end >= anniversary) throw new Error('An antibiogram reporting period cannot exceed 12 months');
    return { start, endExclusive: end + 86400000 };
}

/** Earliest eligible isolate per patient and organism is selected before considering antibiotics. */
export function calculateAntibiogram(isolates: AntibiogramIsolate[], policy: AntibiogramPolicy, period: AntibiogramPeriod): {
    eligibleIsolates: number;
    excludedDuplicates: number;
    cells: AntibiogramCell[];
} {
    if (!Array.isArray(isolates) || !policy ||
        !['first_patient_organism', 'none'].includes(policy.deduplication) ||
        !['include_in_denominator', 'exclude'].includes(policy.intermediate) ||
        !Number.isSafeInteger(policy.minimumTested) || policy.minimumTested < 1) {
        throw new Error('A valid explicit antibiogram policy is required');
    }
    const bounds = periodBounds(period);
    const ids = new Set<number>();
    const eligible: Array<{ isolate: AntibiogramIsolate; time: number }> = [];
    for (const isolate of isolates) {
        if (!isolate || !validId(isolate.id) || !validId(isolate.patientId) || !validId(isolate.organismId) ||
            typeof isolate.finalAndValidated !== 'boolean' || typeof isolate.cancelled !== 'boolean' ||
            !['accepted', 'rejected', 'other', 'bypass_attested'].includes(isolate.specimenStatus) || !Array.isArray(isolate.results)) {
            throw new Error('Invalid isolate data');
        }
        if (ids.has(isolate.id)) throw new Error('Duplicate isolate identity');
        ids.add(isolate.id);
        const time = collectedTime(isolate.collectedAt);
        const antibioticIds = new Set<number>();
        for (const result of isolate.results) {
            if (!result || !validId(result.antibioticId) ||
                !['S', 'I', 'R', 'not_tested', 'not_applicable', 'pending', 'invalid'].includes(result.classification) ||
                antibioticIds.has(result.antibioticId)) {
                throw new Error('Invalid or duplicate antibiotic result');
            }
            antibioticIds.add(result.antibioticId);
        }
        if (isolate.finalAndValidated && !isolate.cancelled &&
            ['accepted', 'bypass_attested'].includes(isolate.specimenStatus) &&
            time >= bounds.start && time < bounds.endExclusive) {
            eligible.push({ isolate, time });
        }
    }
    eligible.sort((a, b) => a.time - b.time || a.isolate.id - b.isolate.id);
    const seen = new Set<string>();
    const selected = eligible.filter(({ isolate }) => {
        const key = `${isolate.patientId}:${isolate.organismId}`;
        if (policy.deduplication === 'first_patient_organism' && seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const cells = new Map<string, AntibiogramCell>();
    for (const { isolate } of selected) {
        for (const result of isolate.results) {
            const key = `${isolate.organismId}:${result.antibioticId}`;
            let cell = cells.get(key);
            if (!cell) {
                cell = { organismId: isolate.organismId, antibioticId: result.antibioticId, susceptible: 0,
                    intermediate: 0, resistant: 0, tested: 0, denominator: 0, susceptiblePercent: null, belowThreshold: true };
                cells.set(key, cell);
            }
            if (result.classification === 'S') cell.susceptible++;
            if (result.classification === 'I') cell.intermediate++;
            if (result.classification === 'R') cell.resistant++;
        }
    }
    for (const cell of cells.values()) {
        cell.tested = cell.susceptible + cell.intermediate + cell.resistant;
        cell.denominator = cell.susceptible + cell.resistant +
            (policy.intermediate === 'include_in_denominator' ? cell.intermediate : 0);
        cell.belowThreshold = cell.tested < policy.minimumTested;
        if (!cell.belowThreshold && cell.denominator > 0) cell.susceptiblePercent = 100 * cell.susceptible / cell.denominator;
    }
    return {
        eligibleIsolates: selected.length,
        excludedDuplicates: eligible.length - selected.length,
        cells: [...cells.values()].sort((a, b) => a.organismId - b.organismId || a.antibioticId - b.antibioticId),
    };
}
