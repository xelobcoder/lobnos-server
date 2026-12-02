import type { Knex } from 'knex';
import { ensureTestPanelConfigurationAuditSchema } from '../../../models/TestCreation/TestPanelConfigurationAuditRepository';

export async function up(db: Knex): Promise<void> {
     await ensureTestPanelConfigurationAuditSchema(db);
}

export async function down(): Promise<void> {
     // Keep configuration audit history if application code is rolled back.
}
