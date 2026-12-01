import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
    if (await db.schema.hasTable('lab_analyzer_result_transmissions')) return;
    await db.schema.createTable('lab_analyzer_result_transmissions', table => {
        table.bigIncrements('id').primary();
        table.string('transmission_id', 36).notNullable();
        table.integer('ascensionid').unsigned().notNullable();
        table.integer('testid').unsigned().notNullable();
        table.integer('billingid').unsigned().notNullable();
        table.integer('patientid').unsigned().notNullable();
        table.integer('fieldid').unsigned().notNullable();
        table.string('field', 255).notNullable();
        table.text('transmitted_value', 'longtext').notNullable();
        table.string('device', 60).notNullable();
        table.integer('received_by').unsigned().notNullable();
        table.timestamp('received_at').notNullable().defaultTo(db.fn.now());
        table.integer('manual_override_by').unsigned().nullable();
        table.timestamp('manual_override_at').nullable();
        table.index(['ascensionid', 'testid', 'fieldid', 'received_at'], 'idx_analyzer_tx_result');
        table.index(['received_at'], 'idx_analyzer_tx_received');
        table.index(['device', 'received_at'], 'idx_analyzer_tx_device');
    });
}

export async function down(): Promise<void> {
    // Keep analyzer transmission history as clinical audit data when rolling back code.
}
