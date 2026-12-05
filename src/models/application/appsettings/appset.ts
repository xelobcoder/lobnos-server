import {
	q_active_tax,
	q_application_setting,
	q_get_email_pref,
	q_update_general_app_set,
	q_TruncateTable,
	q_update_sms_settings,
	q_get_sms_settings,
	q_truncateEmailPreference,
	q_update_email_preference,
	q_general_email_settings,
	q_truncateGeneralSettings,
} from "./queries";

import { AppError, ApplicationBillSettings, ApplicationSettingsData, AppSetting, connectedServices, EmailPreference, jsonify } from "./Type";

import { promisifyQuery, rowAffected } from "../../../hooks/helper";
import KnexConnection from "../../../database/KnexConnections";
import RegionsDistrictsService from "./services/regions-districts-service";
import { isWorkspaceLayout, WorkspaceLayout } from "./workspaceLayout";
import { isBillingLayout } from './billingLayout';
import {isLabCheckoutMode} from '../../billing/LabCashierWorkflow';
import { up as migrateBillingLayout } from '../../../cron/command-line-tool-database/migrations/20261025_billing_layout';
import { bootstrapApplicationSettings } from './ApplicationSettingsBootstrapper';
import { DEFAULT_BILLING_SETTINGS, parseBillingSettings } from './billingSettingsDefaults';
import { DEFAULT_ANALYTICS_FINANCIAL_DATA_MODE, isAnalyticsFinancialDataMode } from './analyticsFinancialDataMode';
import { ensureGeographyColumns } from '../../geography/FacilityLocation';
import { GeographyService } from '../../geography/GeographyService';
import { DEFAULT_COUNTRY_ISO } from '../../geography/WestAfricaGeographyData';
import { up as migrateRegistrationContactRequirement } from '../../../cron/command-line-tool-database/migrations/20261206_registration_contact_requirement';




type numberBoolean = 0 | 1;

export class ApplicationSettingsGeographyError extends Error {}

export default class ApplicationSettings {
	public async getAllAppSettings(tenantId: number): Promise<ApplicationSettingsData | null> {
		let result = await promisifyQuery(tenantId, q_application_setting);
		if (!result.length) {
			await bootstrapApplicationSettings(tenantId);
			result = await promisifyQuery(tenantId, q_application_setting);
			if (!result.length) throw new Error('Unable to initialize application settings for this tenant');
		}
		if (result.length > 0) {
			let record = result[0];
			const configuredCountry = GeographyService.getCountry(record.country_code)?.iso2;
			if (configuredCountry) {
				record.country_code = configuredCountry;
			} else {
				const connection = await KnexConnection(tenantId);
				let profileCountryCode: string | undefined;
				if (await connection.schema.hasTable('companyprofile')) {
					await ensureGeographyColumns(connection, String(tenantId));
					const profile = await connection('companyprofile').first('country_code');
					profileCountryCode = profile?.country_code;
				}
				record.country_code = GeographyService.getCountry(profileCountryCode)?.iso2 ?? DEFAULT_COUNTRY_ISO;
			}
			record.workspaceLayout = isWorkspaceLayout(record.workspaceLayout) ? record.workspaceLayout : 'classic';
			record.billingLayout = isBillingLayout(record.billingLayout) ? record.billingLayout : 'multi-compact';
			record.analyticsFinancialDataMode = isAnalyticsFinancialDataMode(record.analyticsFinancialDataMode)
				? record.analyticsFinancialDataMode
				: DEFAULT_ANALYTICS_FINANCIAL_DATA_MODE;
			record.labCheckoutMode = isLabCheckoutMode(record.labCheckoutMode) ? record.labCheckoutMode : 'direct';
			record.requirePatientContactNumber = Number(record.requirePatientContactNumber ?? 0) === 1 ? 1 : 0;
			record.amrEnabled = Number(record.amrEnabled ?? 1);
			record.services = record?.services != null ? jsonify
				(record.services) : null
			record.smsSettings = record?.smsSettings != null ? jsonify
				(record.smsSettings) : null
			record.billingsettings = parseBillingSettings(record.billingsettings);
			if (!record.billingsettings) {
				const connection = await KnexConnection(tenantId);
				record.billingsettings = await connection.transaction(async trx => {
					const current = await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first('billingsettings');
					if (!current) throw new Error('Application settings no longer exist');
					const settings = parseBillingSettings(current.billingsettings);
					if (settings) return settings;
					await trx('applicationsettings').where({ keyid: 1 }).update({ billingsettings: JSON.stringify(DEFAULT_BILLING_SETTINGS) });
					return { ...DEFAULT_BILLING_SETTINGS };
				});
			}
			return record
		}
		return null
	}

	public async updateWorkspaceLayout(tenantId: number, workspaceLayout: WorkspaceLayout): Promise<boolean> {
		if (!isWorkspaceLayout(workspaceLayout)) throw new Error('Invalid workspaceLayout');
		const connection = await KnexConnection(tenantId);
		return connection.transaction(async trx => {
			const existing = await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first();
			// Settings require regional codes and SMS configuration; do not fabricate a partial row.
			if (!existing) return false;
			await trx('applicationsettings').where({ keyid: 1 }).update({ workspaceLayout });
			return true;
		});
	}

	public async getRegistrationContactRequirement(tenantId: number): Promise<boolean> {
		const settings = await this.getAllAppSettings(tenantId);
		if (!settings) throw new Error('Application settings are unavailable');
		return Number(settings.requirePatientContactNumber ?? 0) === 1;
	}

	public async updateRegistrationContactRequirement(tenantId: number, required: boolean): Promise<boolean> {
		if (typeof required !== 'boolean') throw new Error('requirePatientContactNumber must be a boolean');
		const connection = await KnexConnection(tenantId);
		await migrateRegistrationContactRequirement(connection);
		return connection.transaction(async trx => {
			const existing = await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first('keyid');
			if (!existing) return false;
			await trx('applicationsettings').where({ keyid: 1 }).update({ requirePatientContactNumber: required ? 1 : 0 });
			return true;
		});
	}


	private static regionsDistrictsService = new RegionsDistrictsService();

	public static async getLabRegionalAndDistrictCodeAbbreviations(tenantId: number): Promise<{ region: string, district: string } | null> {
		return ApplicationSettings.regionsDistrictsService.getLabRegionalAndDistrictCodeAbbreviations(tenantId);
	}


	public async getAppBillSettings(tenantId: number): Promise<AppSetting> {
		try {
			const settings: ApplicationSettingsData | null = await this.getAllAppSettings(tenantId);

			if (!settings) return {
				includeTax: 0, PaidBillsBeforeTransaction: 0, taxValue: 0
			}
			const { includeTax, PaidBillsBeforeTransaction } = settings
			if (includeTax === 0) {
				return { includeTax, taxValue: 0, PaidBillsBeforeTransaction };
			}

			const getTax: [] = await promisifyQuery(tenantId, q_active_tax);
			if (getTax.length == 0) {
				return { includeTax, taxValue: 0, PaidBillsBeforeTransaction };
			} else {
				const taxValue = getTax.reduce((a, b: any) => {
					return a + b.value;
				}, 0);
				return {
					includeTax,
					taxValue: taxValue,
					PaidBillsBeforeTransaction,
				};
			}
		} catch (err) {
			throw err;
		}
	}


	public async applicationConnectedServices(tenantId: number): Promise<connectedServices | null> {
		const applicationSettings: ApplicationSettingsData | null = await this.getAllAppSettings(tenantId);
		if (applicationSettings) {
			const settings = applicationSettings
			if (settings && settings.services && settings.services != null) {
				const servicesString = settings['services']
				if (typeof servicesString === "string") {
					return jsonify<connectedServices>(servicesString);
				}
			}
		}
		return null;
	}

	public async getEmailPreference(tenantId: number): Promise<EmailPreference | []> {
		let data: EmailPreference[] | [] = await promisifyQuery(tenantId, q_get_email_pref);
		return data.length > 0 ? data[0] : [];
	}

	async shouldSendRejectionEmail(tenantId: number): Promise<boolean> {
		const settings: ApplicationSettingsData | null = await this.getAllAppSettings(tenantId);
		let isServicesActivated = false;
		let isRejectedPrefered = false;
		if (settings && settings["emailNotification"] == 1) {
			isServicesActivated = true;
		}

		const rejectionPreference: EmailPreference | [] = await this.getEmailPreference(tenantId);
		if (!Array.isArray(rejectionPreference) && rejectionPreference?.rejection == "Yes") {
			isRejectedPrefered = true;
		}

		if (isRejectedPrefered && isServicesActivated) {
			return true;
		}
		return false;
	}

	public async updateApplicationSettings(tenantId: number, data: ApplicationSettingsData): Promise<boolean> {
		if (data.labCheckoutMode !== undefined && !isLabCheckoutMode(data.labCheckoutMode)) throw new Error('Invalid laboratory checkout mode');
		if (data.billingLayout !== undefined && !isBillingLayout(data.billingLayout)) throw new Error('Invalid billing layout');
		if (data.analyticsFinancialDataMode !== undefined && !isAnalyticsFinancialDataMode(data.analyticsFinancialDataMode)) {
			throw new Error('Invalid analytics financial data mode');
		}
		const connection = await KnexConnection(tenantId);
		await migrateBillingLayout(connection);
		const {
			bulkregistration,
			emailNotification,
			fontsize,
			textcolor,
			DeactivateBilling24hrs,
			BackgroundColor,
			headerColor,
			sidebarColor,
			pageBackgroundColor,
			headerTextColor,
			sidebarTextColor,
			primaryColor,
			secondaryColor,
			PaidBillsBeforeTransaction,
			show_watermark,
			completeFlow,
			approvalbeforeprinting,
			smsActivated,
			includeTax,
			allowScientistToRegisterClient,
			services,
			AllowCrmToGiveDisocunt,
			withnessRefund,
			emailModuleActivated,
			billingidPrefix,
			patientIdGenerationMethod,
			regioncode,
			country_code,
			billingsettings,
			districtcode,
			fontFamily,
			allowValidationUpaid,
			allowPrintingUnpaid,
			allowResultEnteringUpaid,
			byPassCollection,
			byPassSampleValidation,
			byPassValidation,
			byPassProcessing,
			automakesupplierpaymentsexpense,
			automakeemployeepayrollpaymentsexpense,
			automakeoutsourcepaymentsexpense,
			automakecommissionpaymentsexpense,
			pinOnResultEntry,
			pinOnResultValidation,
			useamountpaidforcommissioncalculation,
			allowManagerToApproveExpenses,
			allowManagerToRefund,
			allowManagerToProcessPayroll,
			allowManagerToProcessCommission,
			isCommissionEarnedOnClinicianBilling,
			commissionRecipientPolicy,
			isCommissionEarnedOnOrganizationalBilling,
			isCommissionEarnedOnNHISBilling,
			isCommissionEarnedOnPHISBilling,
			makepdfprintingcompulsory,
			allowCrmToPrintResult,
			ageVariationLimits,
			homeCollectionPromptEnabled,
			resultDeliveryPromptEnabled
		} = data;

		try {
			const result = await connection.transaction(async (trx) => {
				const existing = await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first();
				const submittedCountry = country_code === undefined
					? GeographyService.getCountry(existing?.country_code)?.iso2
					: GeographyService.getCountry(country_code)?.iso2;
				if (country_code !== undefined && !submittedCountry) {
					throw new ApplicationSettingsGeographyError('Select a supported country');
				}
				let persistedCountry = submittedCountry ?? existing?.country_code ?? null;
				let persistedRegion = regioncode ?? existing?.regioncode ?? 9;
				let persistedDistrict = districtcode ?? existing?.districtcode ?? 173;
				if (persistedCountry) {
					const selectedRegion = await trx('regions')
						.where({ id: persistedRegion, country_code: persistedCountry })
						.first('id');
					if (!selectedRegion) throw new ApplicationSettingsGeographyError('Select a region within the selected country');
					const selectedDistrict = await trx('districts')
						.where({ id: persistedDistrict, regionid: selectedRegion.id })
						.first('id');
					if (!selectedDistrict) throw new ApplicationSettingsGeographyError('Select a district within the selected region');
					persistedRegion = selectedRegion.id;
					persistedDistrict = selectedDistrict.id;
				}
				const normalizedSmsActivated = smsActivated === undefined
					? (Number(existing?.smsActivated) === 1 ? 1 : 0)
					: (Number(smsActivated) === 1 ? 1 : 0);
				const submittedServices = typeof services === 'string' ? JSON.parse(services) : services;
				const persistedServices = typeof existing?.services === 'string'
					? JSON.parse(existing.services)
					: existing?.services;
				const serviceSettings = submittedServices && typeof submittedServices === 'object'
					? submittedServices
					: (persistedServices && typeof persistedServices === 'object' ? persistedServices : {});
				const record = {
					labCheckoutMode: data.labCheckoutMode ?? (isLabCheckoutMode(existing?.labCheckoutMode) ? existing.labCheckoutMode : 'direct'),
					billingLayout: data.billingLayout ?? (isBillingLayout(existing?.billingLayout) ? existing.billingLayout : 'multi-compact'),
					analyticsFinancialDataMode: data.analyticsFinancialDataMode ??
						(isAnalyticsFinancialDataMode(existing?.analyticsFinancialDataMode)
							? existing.analyticsFinancialDataMode
							: DEFAULT_ANALYTICS_FINANCIAL_DATA_MODE),
					bulkregistration,
					fontsize,
					textcolor,
					show_watermark: show_watermark ?? existing?.show_watermark ?? 0,
					BackgroundColor,
					headerColor: headerColor ?? existing?.headerColor ?? '#ffffff',
					sidebarColor: sidebarColor ?? existing?.sidebarColor ?? '#27ae60',
					pageBackgroundColor: pageBackgroundColor ?? existing?.pageBackgroundColor ?? BackgroundColor ?? '#f8f9fa',
					headerTextColor: headerTextColor ?? existing?.headerTextColor ?? '#2c3e50',
					sidebarTextColor: sidebarTextColor ?? existing?.sidebarTextColor ?? '#ffffff',
					primaryColor: primaryColor ?? existing?.primaryColor ?? '#27ae60',
					secondaryColor: secondaryColor ?? existing?.secondaryColor ?? '#6c757d',
					DeactivateBilling24hrs,
					PaidBillsBeforeTransaction,
					completeFlow,
					allowCrmToPrintResult: allowCrmToPrintResult ?? existing?.allowCrmToPrintResult ?? 0,
					approvalbeforeprinting,
					smsActivated: normalizedSmsActivated,
					emailNotification,
					emailModuleActivated: emailModuleActivated ?? existing?.emailModuleActivated ?? 0,
					includeTax,
					services: JSON.stringify({
						...serviceSettings,
						isSmsServicesConnected: normalizedSmsActivated,
					}),
					AllowCrmToGiveDisocunt,
					withnessRefund: withnessRefund,
					billingidPrefix,
					patientIdGenerationMethod,
					// Both columns are NOT NULL; keep the stored value when the form omits them.
					regioncode: persistedRegion,
					districtcode: persistedDistrict,
					country_code: persistedCountry,
					billingsettings: JSON.stringify(parseBillingSettings(billingsettings) ?? parseBillingSettings(existing?.billingsettings) ?? DEFAULT_BILLING_SETTINGS),
					fontFamily: fontFamily || data.fontFamily || 'Arial',
					allowResultEnteringUpaid: allowResultEnteringUpaid ?? 0,
					allowPrintingUnpaid: allowPrintingUnpaid ?? 0,
					allowValidationUpaid: allowValidationUpaid ?? 0,
					byPassCollection: byPassCollection ?? 0,
					byPassSampleValidation: byPassSampleValidation ?? 0,
					byPassValidation: byPassValidation ?? 0,
					byPassProcessing: byPassProcessing ?? 0,
					automakesupplierpaymentsexpense: automakesupplierpaymentsexpense ?? 0,
					automakeemployeepayrollpaymentsexpense: automakeemployeepayrollpaymentsexpense ?? 0,
					automakeoutsourcepaymentsexpense: automakeoutsourcepaymentsexpense ?? 0,
					automakecommissionpaymentsexpense: automakecommissionpaymentsexpense ?? 0,
					useamountpaidforcommissioncalculation: useamountpaidforcommissioncalculation ?? 0,
					pinOnResultEntry: pinOnResultEntry ?? 0,
					pinOnResultValidation: pinOnResultValidation ?? 0,
					allowScientistToRegisterClient: allowScientistToRegisterClient ?? 0,
					allowManagerToApproveExpenses: allowManagerToApproveExpenses ?? 0,
					allowManagerToRefund: allowManagerToRefund ?? 0,
					allowManagerToProcessPayroll: allowManagerToProcessPayroll ?? 0,
					allowManagerToProcessCommission: allowManagerToProcessCommission ?? 0,
					isCommissionEarnedOnClinicianBilling: isCommissionEarnedOnClinicianBilling ?? 0,
					isCommissionEarnedOnOrganizationalBilling: isCommissionEarnedOnOrganizationalBilling ?? 0,
					isCommissionEarnedOnNHISBilling: isCommissionEarnedOnNHISBilling ?? 0,
					isCommissionEarnedOnPHISBilling: isCommissionEarnedOnPHISBilling ?? 0,
					commissionRecipientPolicy: commissionRecipientPolicy ?? existing?.commissionRecipientPolicy ?? 'clinician',
					ageVariationLimits: ageVariationLimits ? JSON.stringify(ageVariationLimits) : null,
					makepdfprintingcompulsory: makepdfprintingcompulsory ?? 0,
					homeCollectionPromptEnabled: Number(homeCollectionPromptEnabled ?? existing?.homeCollectionPromptEnabled ?? 0) === 1 ? 1 : 0,
					resultDeliveryPromptEnabled: Number(resultDeliveryPromptEnabled ?? existing?.resultDeliveryPromptEnabled ?? 0) === 1 ? 1 : 0,
				};
				if (existing) {
					await trx('applicationsettings').where({ keyid: 1 }).update(record);
					return true;
				}
				await trx('applicationsettings').insert({ ...record, keyid: 1 });
				return true;
			});
			return result;
		} catch (err) {
			console.log(err);
			throw err;
		}
	}

	async updateSmsSettings(tenantId: number, data: string): Promise<boolean> {
		return rowAffected(await promisifyQuery(tenantId, q_update_sms_settings, [data]));
	}

	async getSmsSettings(tenantId: number): Promise<boolean | string | null> {
		const result = await promisifyQuery(tenantId, q_get_sms_settings);
		if (result.length == 0) return null;
		const { smsSettings } = result[0];
		return JSON.parse(smsSettings);
	}

	async updateEmailPreference(tenantId: number, data: EmailPreference): Promise<string> {
		const { registration, rejection, result, approval, transactions, birthday, billing } = data;
		const truncate = rowAffected(await promisifyQuery(tenantId, q_truncateEmailPreference));
		if (!truncate) return AppError.failed;
		const values: string[] = [registration, result, rejection, approval, transactions, birthday, billing];
		const outcome = rowAffected(await promisifyQuery(tenantId, q_update_email_preference, values));
		return outcome ? AppError.success : AppError.failed;
	}

	async getGeneralEmailSettings(tenantId: number) {
		return await promisifyQuery(tenantId, q_general_email_settings);
	}

	async updateGeneralEmailSettings(tenantId: number, records: Object) {
		if (typeof records != "object") return false;
		const fields = await promisifyQuery(tenantId, q_truncateGeneralSettings);
		return rowAffected(fields)
	}

	async isApprovalSetTrue(tenantId: number) {
		const result = await this.getAllAppSettings(tenantId);
		if (result) {
			const approval_status = result.approvalbeforeprinting as numberBoolean;
			return !(parseInt(approval_status as unknown as string) === 0);
		}
		return false;
	}

	static updateApplicationBillSettings = async (tenantId: number, data: ApplicationBillSettings) => {
		const settings = parseBillingSettings(data);
		if (!settings) throw new Error('Billing settings are required');
		const connection = await KnexConnection(tenantId);
		if (!await connection('applicationsettings').where({ keyid: 1 }).first('keyid')) {
			await bootstrapApplicationSettings(tenantId);
		}
		return connection.transaction(async trx => {
			const existing = await trx('applicationsettings').where({ keyid: 1 }).forUpdate().first('keyid');
			if (!existing) throw new Error('Unable to initialize application settings for this tenant');
			await trx('applicationsettings').where({ keyid: 1 }).update({ billingsettings: JSON.stringify(settings) });
			return 1;
		});
	}
}
