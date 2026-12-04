import type { Knex } from 'knex';

export async function ensureResearchSchema(db: Knex): Promise<void> {
     if (!await db.schema.hasTable('pls_research_audit')) {
          await db.schema.createTable('pls_research_audit', table => {
               table.bigIncrements('id').primary();
               table.integer('employeeid').notNullable();
               table.integer('branchid').notNullable();
               table.string('action', 40).notNullable();
               table.string('status', 30).notNullable();
               table.text('filters_json').notNullable();
               table.string('job_id', 36).nullable();
               table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
               table.index(['employeeid', 'created_at'], 'idx_research_audit_actor');
          });
     }
     if (!await db.schema.hasTable('pls_research_exports')) {
          await db.schema.createTable('pls_research_exports', table => {
               table.string('id', 36).primary();
               table.integer('employeeid').notNullable();
               table.integer('branchid').notNullable();
               table.string('status', 20).notNullable();
               table.text('filters_json').notNullable();
               table.integer('processed_rows').notNullable().defaultTo(0);
               table.string('error', 500).nullable();
               table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
               table.timestamp('updated_at').notNullable().defaultTo(db.fn.now());
               table.timestamp('expires_at').notNullable();
               table.index(['employeeid', 'created_at'], 'idx_research_export_actor');
               table.index(['status', 'expires_at'], 'idx_research_export_expiry');
          });
     }
}
