import type { Knex } from 'knex';
import { ensureResearchSchema } from '../../../models/research/ResearchSchema';

export async function up(db: Knex): Promise<void> {
     await ensureResearchSchema(db);
}

export async function down(_db: Knex): Promise<void> {
     // Research audit and export metadata are retained.
}
