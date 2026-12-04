import { up as bootstrapPatientContacts } from "../cron/command-line-tool-database/migrations/20261115_patient_contact_ownership";
import { up as bootstrapPatientPhoneContacts } from "../cron/command-line-tool-database/migrations/20261116_patient_phone_contacts";
import { up as bootstrapPatientDuplicates } from "../cron/command-line-tool-database/migrations/20261114_patient_duplicate_candidates";
import { ensureTenantCollationDefault, normalizeTenantCollation } from "../database/legacy-upgrade/TenantCollation";
import { assertTenantCollation } from "../database/legacy-upgrade/TenantCollationAudit";
import { processDueRecurringExpenses } from "../accountingModule/services/RecurringExpenseService";
import { consultationDb } from "../models/consultation/ConsultationSchema";
import { bootstrapNhisIdentifiers } from "../models/billing/NhisIdentifiers";
import { bootstrapOperationalControls } from "../models/operations/OperationalControlsBootstrapper";
import { startCrmReminderWorker } from "../models/crm/CrmReminderService";
import { bootstrapCrm } from "../models/crm/CrmBootstrapper";
import { bootstrapOperationsWorkflow } from "../models/operations/OperationsWorkflowBootstrapper";
import { bootstrapNotificationDefinitions } from "../models/application/notifications/services/NotificationBootstrapService";
import {
     bootstrapHomeCollectionSeeds,
     bootstrapHomeCollectionTables,
} from "../models/operations/sample/HomeCollection/BootstrapHomeCollection";
import { bootstrapCommissionTables } from "../models/commissions/commission-configurations/services/CommissionBootstrapService";
import { bootstrapBillingTables } from "../models/billing/BillingTableBootstrapper";
import { bootstrapExpenseCategories } from "../models/Expenses/ExpenseCategoryBootstrapper";
import { bootstrapExpenseWorkflow } from "../models/Expenses/ExpenseWorkflowBootstrapper";
import { bootstrapAccountingTables, processPendingOutbox, startAccountingWorker } from "../accountingModule";
import { bootstrapInAppNotificationTables } from "../models/application/in-app-notifications/InAppNotificationBootstrapper";
import { bootstrapResultValueAnalyticsTables } from "../models/result-value-analytics/ResultValueAnalyticsBootstrapper";
import { bootstrapReportTables } from "../models/reports/ReportBootstrapper";
import { ensureResearchSchema } from "../models/research/ResearchSchema";
import { bootstrapResultSafetyTables } from "../models/results/ResultSafetyBootstrapper";
import { bootstrapLoginAccountSchema } from "../models/auth/LoginUsernameBootstrapper";
import { ensureLoginAttemptSecurity } from "../models/auth/LoginAttemptSecurity";
import { ensureStaffAccessSchema } from "../models/auth/StaffAccessSchema";
import KnexConnection from "../database/KnexConnections";
import { ensureOrganizationDirectorySchema } from "../models/organization/OrganizationDirectorySchema";
import { bootstrapPharmacyTables } from "../models/pharmacy/PharmacyBootstrapper";
import { bootstrapInventoryDefaults } from "../models/inventory/InventoryBootstrapper";
import { bootstrapPrescriptionTables } from "../models/prescriptions/PrescriptionBootstrapper";
import { bootstrapEntityOrderTables } from "../models/entityorders/EntityOrderBootstrapper";
import { bootstrapEmailTables } from "../models/application/email/EmailBootstrapper";
import { bootstrapPayrollTables, ensurePayrollMobileMoneyNetwork } from "../models/payroll/PayrollBootstrapper";
import {
     bootstrapTestReportSettingsTable,
     ensureTestReportSettingsTable,
} from "../models/application/appsettings/result-settings/TestReportSettingsBootstrapper";
import { bootstrapRefundTableSanitization } from "../models/billing/RefundBootstrapper";
import { bootstrapStaffFocTables } from "../models/foc/StaffFocBootstrapper";
import { bootstrapApplicationSettings } from "../models/application/appsettings/ApplicationSettingsBootstrapper";
import { bootstrapQuickReferralEntities } from "../models/referral/QuickReferralEntityBootstrapper";
import { bootstrapPatientPortal } from "../models/patient-portal/PatientPortalBootstrapper";
import { bootstrapBackupSecuritySettings } from "../models/security/database-backup/BackupSecurityBootstrapper";
import { bootstrapPhysicalSampleTables } from "../models/samples/PhysicalSampleBootstrapper";
import { bootstrapAmrTables } from "../models/operations/amr/AmrBootstrapper";
import { up as migrateAmrEnabled } from "../cron/command-line-tool-database/migrations/20261207_amr_enabled";
import { bootstrapWalkInQueueTables } from "../models/queue/WalkInQueueBootstrapper";
import { bootstrapSuspendedBillingTables } from "../models/billing/SuspendedBillingBootstrapper";
import { bootstrapCalculationAndQcTables } from "../models/creator/calculations/CalculationBootstrapper";
import { bootstrapInstrumentMaintenance } from "../models/QualityControl/InstrumentMaintenanceBootstrapper";
import { ensureManualParameterRerunSchema } from "../models/operations/ManualParameterRerunSchema";
import { ensureParameterDefinitionSchema } from "../models/TestCreation/parameterSchema";
import { up as bootstrapResultSaveSchema } from "../cron/command-line-tool-database/migrations/20261103_result_save_identity";
import { up as bootstrapAnalyzerResultTransmissions } from "../cron/command-line-tool-database/migrations/20261201_analyzer_result_transmissions";
import { up as bootstrapTestPanelConfigurationAudit } from "../cron/command-line-tool-database/migrations/20261203_test_panel_configuration_audit";
import { up as bootstrapTestPanelConfigurationApproval } from "../cron/command-line-tool-database/migrations/20261204_test_panel_configuration_approval";
import { up as bootstrapPharmacyReturnValue } from "../cron/command-line-tool-database/migrations/20261107_pharmacy_return_value";
import { bootstrapAppointmentTables } from "../models/appointments/AppointmentBootstrapper";
import { bootstrapDefaultBranch } from "../models/application/branches/BranchBootstrapper";
import { bootstrapTenantCompanyProfile } from "../models/settings/CompanyProfileBootstrapper";
import { initializeEmptyTenantDatabase } from "../models/Tenancy/EmptyTenantBootstrapper";
import { startOptionalRedisCache } from "../services/cache/testPanelCache";
import { listServedTenants, TenantRegistry, TENANTS_TABLE } from "../models/Tenancy/TenantRegistry";

export { listServedTenants };
import { configuration } from "../hooks/configuration";
import { singleTenantKnexInstance, systemConfigConnection } from "../database/connection";
import logger from "../hooks/logger";
import { bootstrapResultSettings } from "../models/application/appsettings/result-settings/ResultSettingsBootstrapper";
import { bootstrapSmsProviderSettings } from "../models/application/sms/SmsProviderBootstrapper";
import { bootstrapMasterControlDatabase, MASTER_CONTROL_CATALOG_TABLES } from "./MasterControlBootstrap";
import {
     hasCurrentTenantBootstrap, recordTenantBootstrapCompletion, tenantStartupMigrationEnabled,
} from './TenantStartupMigration';

export async function verifyMasterCatalog(): Promise<string[]> {
     const missing: string[] = [];
     for (const table of MASTER_CONTROL_CATALOG_TABLES) {
          if (!(await systemConfigConnection.schema.hasTable(table))) missing.push(table);
     }
     if (missing.length > 0) {
          logger.error(
               `[Bootstrap] Master catalog ${configuration.masterControlDatabase} is missing: ${missing.join(", ")}. Run npm run master:merge.`,
          );
     } else {
          logger.info(
               `[Bootstrap] Master catalog ${configuration.masterControlDatabase} ready (${MASTER_CONTROL_CATALOG_TABLES.length} tables)`,
          );
     }
     return missing;
}

/** Prepares every served tenant database. A tenant that cannot be reached is logged and skipped. */
export async function bootstrapTenants(): Promise<{ readyTenants: number[]; accountingTenants: number[] }> {
     const forceMigration = tenantStartupMigrationEnabled();
     await bootstrapMasterControlDatabase();
     await verifyMasterCatalog();
     await TenantRegistry.ensureReady();
     let initializedLocalTenant: { tenantId: number; accountingReady: boolean } | undefined;
     const localRegistration = await new TenantRegistry().getLocalTenantRegistration();
     if (localRegistration?.status === "provisioning"
          && !localRegistration.deletedAt
          && !localRegistration.suspendedAt
          && !localRegistration.archivedAt) {
          await initializeEmptyTenantDatabase(localRegistration);
          const runtime = await runApplicationBootstrappers(localRegistration.tenantId, true, { startWorkers: false });
          if (!runtime.accountingReady) throw new Error("Empty local tenant runtime bootstrap is incomplete");
          const activated = await systemConfigConnection(TENANTS_TABLE)
               .where({ tenant_number: localRegistration.tenantId, status: "provisioning" })
               .update({ status: "active", provisioned_at: systemConfigConnection.fn.now() });
          if (activated !== 1) throw new Error("Empty local tenant could not be activated after initialization");
          TenantRegistry.invalidate();
          initializedLocalTenant = {
               tenantId: localRegistration.tenantId,
               accountingReady: runtime.accountingReady,
          };
          logger.info(
               `[Bootstrap] Empty database initialized and registered as tenant ${localRegistration.tenantId}`,
          );
     }
     if (forceMigration) await ensureTestReportSettingsTable(singleTenantKnexInstance);
     const readyTenants: number[] = [];
     const accountingTenants: number[] = [];
     for (const tenant of await listServedTenants()) {
          if (initializedLocalTenant?.tenantId === tenant.tenantId) {
               readyTenants.push(tenant.tenantId);
               if (initializedLocalTenant.accountingReady) accountingTenants.push(tenant.tenantId);
               logger.info(
                    `[Bootstrap] Tenant ${tenant.tenantId} (${tenant.facilityCode} - ${tenant.name}) ready on ${tenant.databaseName}`,
               );
               continue;
          }
          const tenantConnection = await KnexConnection(tenant.tenantId);
          await ensurePayrollMobileMoneyNetwork(tenantConnection);
          const currentBootstrap = await hasCurrentTenantBootstrap(tenantConnection);
          if (!forceMigration && currentBootstrap) {
               try {
                    await bootstrapInstrumentMaintenance(tenant.tenantId);
                    await bootstrapAnalyzerResultTransmissions(await KnexConnection(tenant.tenantId));
                    await bootstrapTestPanelConfigurationAudit(await KnexConnection(tenant.tenantId));
                    await bootstrapTestPanelConfigurationApproval(await KnexConnection(tenant.tenantId));
                    await bootstrapAmrTables(tenantConnection);
                    await migrateAmrEnabled(tenantConnection);
                    await ensureResearchSchema(tenantConnection);
               } catch (error: any) {
                    logger.error(`[Bootstrap] Tenant ${tenant.tenantId} (${tenant.facilityCode}) maintenance schema upgrade failed for database ${tenant.databaseName}: ${error?.message || error}`);
                    throw error;
               }
               readyTenants.push(tenant.tenantId);
               accountingTenants.push(tenant.tenantId);
               logger.info(
                    `[Bootstrap] Tenant ${tenant.tenantId} (${tenant.facilityCode} - ${tenant.name}) startup migration skipped; schema version is current, maintenance schema verified`,
               );
               continue;
          }
          try {
               const { accountingReady } = await runApplicationBootstrappers(tenant.tenantId, true, { startWorkers: false });
               readyTenants.push(tenant.tenantId);
               if (accountingReady) accountingTenants.push(tenant.tenantId);
               logger.info(
                    `[Bootstrap] Tenant ${tenant.tenantId} (${tenant.facilityCode} - ${tenant.name}) ready on ${tenant.databaseName}`,
               );
          } catch (error: any) {
               logger.error(
                    `[Bootstrap] Tenant ${tenant.tenantId} (${tenant.facilityCode}) strict migration failed for database ${tenant.databaseName}: ${error?.message || error}`,
               );
               throw error;
          }
     }
     return { readyTenants, accountingTenants };
}

export async function runApplicationBootstrappers(
     tenantId = 1,
     strict = false,
     options: { startWorkers?: boolean } = {},
): Promise<{ accountingReady: boolean }> {
     await ensureTenantCollationDefault(await KnexConnection(tenantId));
     // Convert before module bootstrappers so a later bootstrapper failure cannot leave legacy tables unconverted.
     if (!strict) await enforceExistingTenantCollation(tenantId);
     await bootstrapTenantCompanyProfile(tenantId);
     await bootstrapDefaultBranch(tenantId);
     if (strict) await normalizeTenantCollation(await KnexConnection(tenantId));
     await bootstrapInAppNotificationTables(tenantId);
     // Registration must not depend on unrelated module bootstrappers finishing first.
     const patientContactDb = await KnexConnection(tenantId);
     await bootstrapPatientContacts(patientContactDb);
     await bootstrapPatientPhoneContacts(patientContactDb);
     if (!await patientContactDb.schema.hasTable('patient_phone_contacts')) {
          throw new Error('Patient contact schema is unavailable after startup migration');
     }
     await bootstrapLoginAccountSchema(tenantId);
     await ensureLoginAttemptSecurity(await KnexConnection(tenantId));
     await ensureStaffAccessSchema(await KnexConnection(tenantId));
     await ensureOrganizationDirectorySchema(await KnexConnection(tenantId));
     await bootstrapInventoryDefaults(tenantId);
     await bootstrapPharmacyTables(tenantId);
     await bootstrapPharmacyReturnValue(await KnexConnection(tenantId));
     await bootstrapPrescriptionTables(tenantId);
     await bootstrapEntityOrderTables(tenantId);
     await bootstrapBillingTables(tenantId);
     await bootstrapNhisIdentifiers(tenantId);
     await bootstrapCalculationAndQcTables(tenantId);
     await bootstrapInstrumentMaintenance(tenantId);
     await bootstrapResultSaveSchema(await KnexConnection(tenantId));
     await bootstrapAnalyzerResultTransmissions(await KnexConnection(tenantId));
     await ensureManualParameterRerunSchema(await KnexConnection(tenantId));
     await ensureParameterDefinitionSchema(await KnexConnection(tenantId));
     await bootstrapTestPanelConfigurationAudit(await KnexConnection(tenantId));
     await bootstrapTestPanelConfigurationApproval(await KnexConnection(tenantId));
     await bootstrapOperationsWorkflow(tenantId);
     await bootstrapOperationalControls(tenantId);
     await consultationDb(tenantId);
     await bootstrapSuspendedBillingTables(tenantId);
     await bootstrapPhysicalSampleTables(tenantId);
     await bootstrapAmrTables(await KnexConnection(tenantId));
     await bootstrapWalkInQueueTables(tenantId);
     await bootstrapRefundTableSanitization(tenantId, strict);
     await bootstrapStaffFocTables(tenantId, strict);
     await bootstrapCommissionTables(tenantId);
     await bootstrapCrm(tenantId);
     await bootstrapExpenseCategories(tenantId);
     await bootstrapExpenseWorkflow(tenantId);
     await bootstrapPayrollTables(tenantId);
     await bootstrapNotificationDefinitions(tenantId);
     await bootstrapEmailTables(tenantId);
     await bootstrapSmsProviderSettings(tenantId);
     await bootstrapResultValueAnalyticsTables(tenantId, strict);
     await bootstrapReportTables(tenantId);
     await ensureResearchSchema(await KnexConnection(tenantId));
     await bootstrapResultSafetyTables(tenantId);
     await bootstrapTestReportSettingsTable(tenantId);
     await bootstrapResultSettings(tenantId);
     await bootstrapApplicationSettings(tenantId);
     await bootstrapBackupSecuritySettings(tenantId);
     await bootstrapQuickReferralEntities(tenantId);
     await bootstrapHomeCollectionTables(tenantId);
     await bootstrapAppointmentTables(tenantId);
     await bootstrapPatientPortal(tenantId);
     await bootstrapPatientDuplicates(await KnexConnection(tenantId));
     // Legacy seeds create checklist rows for demo order 1, not reference data.
     // A new facility must start with no home-collection transactions.
     if (!strict) await bootstrapHomeCollectionSeeds(tenantId);

     let accountingReady = false;

     try {
          await bootstrapAccountingTables(tenantId);
          accountingReady = true;
     } catch (error) {
          if (strict) throw error;
          console.error("[Bootstrap] Accounting module bootstrap failed (isolated, non-fatal):", error);
     }

     // Bootstrappers can add tables after the initial conversion. Gate maintenance/provisioning completion on the final schema.
     if (strict) await normalizeTenantCollation(await KnexConnection(tenantId));
     else await enforceExistingTenantCollation(tenantId);
     if (strict) await recordTenantBootstrapCompletion(await KnexConnection(tenantId));
     if (options.startWorkers !== false) startCrmReminderWorker(tenantId);
     return { accountingReady };
}

/** Non-strict fallback for direct bootstrap callers; normal startup uses the versioned strict migration. */
async function enforceExistingTenantCollation(tenantId: number): Promise<void> {
     const db = await KnexConnection(tenantId);
     try {
          if (process.env.TENANT_COLLATION_AUTOFIX === "false") {
               await assertTenantCollation(db);
          } else {
               const result = await normalizeTenantCollation(db);
               if (result.changedTables.length) {
                    logger.warn(`[Bootstrap] Tenant ${tenantId}: converted ${result.changedTables.length} table(s) to utf8mb4_unicode_ci`);
               }
          }
     } catch (error: any) {
          logger.error(`[Bootstrap] Tenant ${tenantId}: collation is not compliant and could not be fixed automatically: ${error?.message || error}`);
     }
}

export function startApplicationBackgroundWorkers(tenantIds: number[], options: { accountingReady: boolean }): void {
     startOptionalRedisCache();
     for (const tenantId of tenantIds) startCrmReminderWorker(tenantId);
     if (!options.accountingReady || tenantIds.length === 0) return;

     try {
          startAccountingWorker();
     } catch (error) {
          console.error("[Bootstrap] Accounting worker failed to start (isolated, non-fatal):", error);
     }

     const sweep = (label: string) => {
          for (const tenantId of tenantIds) {
               processDueRecurringExpenses(tenantId).catch((error) =>
                    console.error(`[Accounting] recurring expense sweep failed for tenant ${tenantId}:`, error),
               );
               processPendingOutbox(tenantId).catch((error) => {
                    console.error(`[Accounting] ${label} outbox sweep failed for tenant ${tenantId}:`, error);
               });
          }
     };
     sweep("Initial");
     setInterval(() => sweep("Periodic"), 15_000);
}
