import type { Knex } from 'knex';

export const ANALYTICS_FINANCIAL_DATA_MODES = ['locked_only', 'all_records'] as const;
export type AnalyticsFinancialDataMode = typeof ANALYTICS_FINANCIAL_DATA_MODES[number];
export const DEFAULT_ANALYTICS_FINANCIAL_DATA_MODE: AnalyticsFinancialDataMode = 'locked_only';

export function isAnalyticsFinancialDataMode(value: unknown): value is AnalyticsFinancialDataMode {
	return ANALYTICS_FINANCIAL_DATA_MODES.includes(value as AnalyticsFinancialDataMode);
}

export async function readAnalyticsFinancialDataMode(connection: Knex): Promise<AnalyticsFinancialDataMode> {
	if (!await connection.schema.hasTable('applicationsettings') ||
		!await connection.schema.hasColumn('applicationsettings', 'analyticsFinancialDataMode')) {
		return DEFAULT_ANALYTICS_FINANCIAL_DATA_MODE;
	}

	const settings = await connection('applicationsettings').where({ keyid: 1 }).first('analyticsFinancialDataMode');
	return isAnalyticsFinancialDataMode(settings?.analyticsFinancialDataMode)
		? settings.analyticsFinancialDataMode
		: DEFAULT_ANALYTICS_FINANCIAL_DATA_MODE;
}
