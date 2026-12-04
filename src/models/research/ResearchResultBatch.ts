import type { Knex } from 'knex';
import { decrypt_value } from '../../utils/encryptionModels';
import { mapResearchResults, ResearchParameter, ResearchResultValue } from './ResearchResultMapping';
import { applyDemographicLimits, getAgeGroup, type DemographicLimitRule } from '../creator/demographic-limits';

type ResearchRule = ResearchParameter & DemographicLimitRule;
type RangeAssessment = { status: 'low' | 'within' | 'high'; lower: number; upper: number };

function parseNumeric(value: string | null | undefined): number | null {
     const text = value == null ? '' : String(value).trim();
     if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
     const result = Number(text);
     return Number.isFinite(result) ? result : null;
}

function assessResult(rule: ResearchRule, value: string | null, gender: string | null, ageYears: number | null, ageDays: number | null, ageSettings: string | null): RangeAssessment | null {
     const numeric = parseNumeric(value);
     if (numeric === null || rule.plan !== 'limits' || (rule.reference_mode && !['interval', 'demographic'].includes(rule.reference_mode))) return null;
     const has = (v: string | null | undefined) => v != null && String(v).trim() !== '';
     const pediatric = [rule.lowerLimitChildren, rule.upperLimitChildren, rule.lowerLimitNeonates, rule.upperLimitNeonates].some(has);
     const genderSpecific = [rule.lowerLimitFemale, rule.upperLimitFemale, rule.lowerLimitMale, rule.upperLimitMale].some(has);
     const demographic = rule.reference_mode !== 'interval';
     if (demographic && (pediatric || (rule.reference_mode === 'demographic' && genderSpecific)) && (ageYears === null || ageDays === null)) return null;
     const group = ageYears !== null && ageDays !== null
          ? ageYears < 1 ? getAgeGroup(ageDays, 'days', ageSettings) : getAgeGroup(ageYears, 'years', ageSettings)
          : 'adult';
     const normalizedGender = (gender || '').trim().toLowerCase();
     const needsGender = demographic && (genderSpecific || (rule.reference_mode !== 'demographic' && group !== 'adult' && pediatric)) &&
          !(rule.reference_mode === 'demographic' && group !== 'adult');
     if (needsGender && !['male', 'female'].includes(normalizedGender)) return null;
     if (demographic) {
          const pair = rule.reference_mode === 'demographic' && group !== 'adult'
               ? group === 'child' ? [rule.lowerLimitChildren, rule.upperLimitChildren] : [rule.lowerLimitNeonates, rule.upperLimitNeonates]
               : normalizedGender === 'female' ? [rule.lowerLimitFemale, rule.upperLimitFemale]
               : normalizedGender === 'male' && group === 'child' ? [rule.lowerLimitChildren, rule.upperLimitChildren]
               : normalizedGender === 'male' && group === 'neonate' ? [rule.lowerLimitNeonates, rule.upperLimitNeonates]
               : normalizedGender === 'male' ? [rule.lowerLimitMale, rule.upperLimitMale] : [];
          if (pair.some(has) && !pair.every(has)) return null;
     }
     const resolved = demographic ? applyDemographicLimits(rule, normalizedGender, group) : rule;
     const lower = parseNumeric(resolved.lowerlimit);
     const upper = parseNumeric(resolved.upperlimit);
     if (lower === null || upper === null || lower > upper) return null;
     return { status: numeric < lower ? 'low' : numeric > upper ? 'high' : 'within', lower, upper };
}

export interface ResearchBatchRequest {
     tenantId: number;
     branchId: number;
     testId: number;
     startDate: string;
     endDate: string;
     afterId?: number;
     limit: number;
     gender?: 'male' | 'female';
     minAge?: number;
     maxAge?: number;
     includePatientId?: boolean;
}

function positiveId(value: number, label: string) {
     if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${label}`);
}

function nextDay(value: string): string {
     if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid date');
     const parsed = new Date(`${value}T00:00:00Z`);
     if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error('Invalid date');
     parsed.setUTCDate(parsed.getUTCDate() + 1);
     return parsed.toISOString().slice(0, 10);
}

/** Callers must enforce research authorization and use a transaction for a consistent page. */
export async function loadResearchResultBatch(db: Knex, input: ResearchBatchRequest) {
     positiveId(input.tenantId, 'tenant ID');
     positiveId(input.branchId, 'branch ID');
     positiveId(input.testId, 'test ID');
     if (input.afterId !== undefined) positiveId(input.afterId, 'cursor');
     if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100)
          throw new Error('Batch size must be between 1 and 100');
     for (const age of [input.minAge, input.maxAge]) {
          if (age !== undefined && (!Number.isInteger(age) || age < 0 || age > 150)) throw new Error('Invalid age filter');
     }
     if (input.minAge !== undefined && input.maxAge !== undefined && input.minAge > input.maxAge)
          throw new Error('Minimum age must not exceed maximum age');
     if (input.gender !== undefined && !['male', 'female'].includes(input.gender)) throw new Error('Invalid gender filter');
     const startNext = nextDay(input.startDate);
     const endNext = nextDay(input.endDate);
     if (startNext > endNext) throw new Error('Start date must not be after end date');

     const parameters = await db('testcreationrules').where({ testid: input.testId })
          .select('id', 'testid', 'name', 'ordering', 'units', 'plan', 'reference_mode', 'lowerlimit', 'upperlimit',
               'lowerLimitFemale', 'upperLimitFemale', 'lowerLimitMale', 'upperLimitMale',
               'lowerLimitChildren', 'upperLimitChildren', 'lowerLimitNeonates', 'upperLimitNeonates').limit(513) as ResearchRule[];
     if (parameters.length > 512) throw new Error('Investigation exceeds the research parameter safety limit');
     const usesAgeRanges = parameters.some(rule => rule.plan === 'limits' && rule.reference_mode !== 'interval' &&
          [rule.lowerLimitChildren, rule.upperLimitChildren, rule.lowerLimitNeonates, rule.upperLimitNeonates,
               ...(rule.reference_mode === 'demographic' ? [rule.lowerLimitFemale, rule.upperLimitFemale, rule.lowerLimitMale, rule.upperLimitMale] : [])]
               .some(value => value != null && String(value).trim() !== ''));
     const settings = usesAgeRanges ? await db('applicationsettings').where({ keyid: 1 }).first('ageVariationLimits') : null;
     const ageSettings = settings?.ageVariationLimits == null ? null : typeof settings.ageVariationLimits === 'string'
          ? settings.ageVariationLimits : JSON.stringify(settings.ageVariationLimits);

     const base = db('test_ascension as ta')
          .join('billing as bill', 'bill.billingid', 'ta.billingid')
          .join('new_patients as patient', 'patient.patientid', 'bill.patientid')
          .where({ 'ta.testid': input.testId, 'bill.branchid': input.branchId })
          .where('ta.ascension_date', '>=', input.startDate)
          .where('ta.ascension_date', '<', endNext)
          .whereExists(db('test_results as r').select(db.raw('1'))
               .whereRaw('?? = ??', ['r.ascensionid', 'ta.id']).whereRaw('?? = ??', ['r.testid', 'ta.testid'])
               .whereRaw('?? = ??', ['r.billingid', 'ta.billingid']).whereRaw('?? = ??', ['r.patientid', 'bill.patientid']));
     if (input.gender) base.whereRaw('LOWER(??) = ?', ['patient.gender', input.gender]);
     if (input.minAge !== undefined || input.maxAge !== undefined) {
          const ageExpression = '(CAST(SUBSTR(??, 1, 4) AS SIGNED) - CAST(SUBSTR(??, 1, 4) AS SIGNED) - (SUBSTR(??, 6, 5) < SUBSTR(??, 6, 5)))';
          const columns = ['ta.ascension_date', 'patient.dob', 'ta.ascension_date', 'patient.dob'];
          const min = input.minAge ?? 0, max = input.maxAge ?? 150;
          base.where(group => group.where(dob => dob.whereNotNull('patient.dob')
               .whereRaw(`${ageExpression} BETWEEN ? AND ?`, [...columns, min, max]))
               .orWhere(recorded => recorded.whereNull('patient.dob').where('patient.age', '>=', 0).where(units => units
                    .where(years => years.where('patient.agetype', 'years').whereBetween('patient.age', [min, max]))
                    .orWhere(months => months.where('patient.agetype', 'months').where('patient.age', '>=', min * 12).where('patient.age', '<', (max + 1) * 12))
                    .orWhere(days => days.whereIn('patient.agetype', ['day', 'days']).where('patient.age', '>=', min * 365).where('patient.age', '<', (max + 1) * 365)))));
     }
     const count = await base.clone().count({ total: 'ta.id' }).first();
     const query = base.clone()
          .select('ta.id as ascensionid', 'ta.testid', 'ta.ascension_date', 'bill.patientid', 'bill.billingid', 'patient.gender', 'patient.dob', 'patient.age', 'patient.agetype')
          .orderBy('ta.id', 'asc').limit(input.limit + 1);
     if (input.includePatientId) query.select('patient.fullpatientid');
     if (input.afterId !== undefined) query.where('ta.id', '>', input.afterId);
     const candidates = await query as Array<{ ascensionid: number; testid: number; ascension_date: Date | string; patientid: number; billingid: number; gender: string | null; dob: Date | string | null; age: number | null; agetype: string | null; fullpatientid?: string | null }>;
     const page = candidates.slice(0, input.limit);
     const currentById = new Map(page.map(order => [Number(order.ascensionid), order]));
     const values: ResearchResultValue[] = [];
     if (page.length) {
          const currentQuery = () => db('test_results').whereIn('ascensionid', page.map(order => order.ascensionid));
          const totals = await currentQuery().count({ count: '*' }).sum({ bytes: db.raw('LENGTH(??)', ['value']) }).first();
          if (Number(totals?.count) > input.limit * 512 || Number(totals?.bytes || 0) > 4 * 1024 * 1024)
               throw new Error('Result values exceed the research batch safety limit');
          const currentValues = await currentQuery().select('ascensionid', 'testid', 'fieldid', 'patientid', 'billingid', 'value');
          for (const result of currentValues) {
               const order = currentById.get(Number(result.ascensionid));
               if (!order || Number(result.testid) !== input.testId ||
                    Number(result.patientid) !== Number(order.patientid) || Number(result.billingid) !== Number(order.billingid))
                    throw new Error('Saved result does not belong to the ordered test');
               if (result.value != null && typeof result.value !== 'string')
                    throw new Error('Saved result contains an invalid parameter value');
               values.push({
                    ascensionid: Number(result.ascensionid), testid: Number(result.testid), fieldid: Number(result.fieldid),
                    value: result.value == null ? null : decrypt_value(result.value),
               });
          }
     }
     const mapped = mapResearchResults(input.testId, parameters.map(item => ({
          ...item, id: Number(item.id), testid: Number(item.testid),
          ordering: item.ordering == null ? null : Number(item.ordering),
     })), page.map(order => ({ ascensionid: Number(order.ascensionid), testid: Number(order.testid) })), values, value => value);
     const rows = mapped.rows.map(row => {
          const order = currentById.get(row.ascensionid)!;
          const calculatedAge = ageAtOrder(order.dob, order.ascension_date);
          const ageDays = ageDaysAtOrder(order.dob, order.ascension_date);
          const ageYears = ageYearsAtOrder(order.dob, order.ascension_date, calculatedAge);
          const unit = order.agetype === 'day' ? 'days' : order.agetype;
          const recordedAge = order.dob == null && order.age != null && Number.isInteger(Number(order.age)) &&
               Number(order.age) >= 0 && ((unit === 'years' && Number(order.age) <= 150) ||
                    (unit === 'months' && Number(order.age) < 151 * 12) ||
                    (unit === 'days' && Number(order.age) < 151 * 365)) ? Number(order.age) : null;
          const rangeAssessments: Record<string, RangeAssessment> = {};
          for (const rule of parameters) {
               const assessment = assessResult(rule, row.values[String(rule.id)], order.gender, ageYears, ageDays, ageSettings);
               if (assessment) rangeAssessments[String(rule.id)] = assessment;
          }
          return {
               ...row, patientid: Number(order.patientid), billingid: Number(order.billingid), orderedAt: order.ascension_date,
               rangeAssessments,
               gender: order.gender, age: calculatedAge ?? recordedAge,
               ageUnit: calculatedAge !== null ? 'years' : recordedAge !== null ? unit : null,
               ageSource: calculatedAge !== null ? 'birth_date' : recordedAge !== null ? 'recorded' : null,
               fullpatientid: input.includePatientId ? order.fullpatientid : undefined,
          };
     });
     return { columns: mapped.columns, rows, total: Number(count?.total || 0), nextCursor: candidates.length > input.limit ? Number(page[page.length - 1].ascensionid) : null };
}

function dateParts(value: Date | string): [number, number, number] | null {
     if (value instanceof Date) return Number.isFinite(value.getTime()) ? [value.getFullYear(), value.getMonth() + 1, value.getDate()] : null;
     const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
     if (!match) return null;
     const result: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
     const date = new Date(Date.UTC(result[0], result[1] - 1, result[2]));
     return date.getUTCFullYear() === result[0] && date.getUTCMonth() + 1 === result[1] && date.getUTCDate() === result[2] ? result : null;
}

function ageAtOrder(dob: Date | string | null, orderedAt: Date | string): number | null {
     if (!dob) return null;
     const birthday = dateParts(dob), date = dateParts(orderedAt);
     if (!birthday || !date) return null;
     let age = date[0] - birthday[0];
     if (date[1] < birthday[1] || (date[1] === birthday[1] && date[2] < birthday[2])) age--;
     if (age < 0) return null;
     return age <= 150 ? age : null;
}

function ageDaysAtOrder(dob: Date | string | null, orderedAt: Date | string): number | null {
     if (!dob) return null;
     const birthday = dateParts(dob), date = dateParts(orderedAt);
     if (!birthday || !date) return null;
     const days = (Date.UTC(date[0], date[1] - 1, date[2]) - Date.UTC(birthday[0], birthday[1] - 1, birthday[2])) / 86400000;
     return days >= 0 ? days : null;
}

function ageYearsAtOrder(dob: Date | string | null, orderedAt: Date | string, age: number | null): number | null {
     if (!dob || age === null) return null;
     const birthday = dateParts(dob), date = dateParts(orderedAt);
     if (!birthday || !date) return null;
     const lastBirthday = Date.UTC(birthday[0] + age, birthday[1] - 1, birthday[2]);
     const nextBirthday = Date.UTC(birthday[0] + age + 1, birthday[1] - 1, birthday[2]);
     return age + (Date.UTC(date[0], date[1] - 1, date[2]) - lastBirthday) / (nextBirthday - lastBirthday);
}
