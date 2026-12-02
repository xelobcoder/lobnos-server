import type { Knex } from 'knex';
import { ensureTestPanelConfigurationApprovalSchema } from '../../../models/TestCreation/TestPanelConfigurationApprovalRepository';

export async function up(db: Knex): Promise<void> {
     await ensureTestPanelConfigurationApprovalSchema(db);
}

export async function down(): Promise<void> {
     // Keep configuration approval history if application code is rolled back.
}
