import type { Knex } from 'knex';

export async function bootstrapAmrTables(db: Knex): Promise<void> {
    if (!(await db.schema.hasTable('amr_organisms'))) {
        await db.schema.createTable('amr_organisms', table => {
            table.increments('id').primary().unsigned();
            table.string('code', 60).notNullable().unique('uq_amr_organism_code');
            table.string('name', 180).notNullable().unique('uq_amr_organism_name');
            table.enum('gram_class', ['positive', 'negative', 'other', 'unknown']).notNullable().defaultTo('unknown');
            table.enum('organism_group', ['bacteria', 'fungi', 'other']).notNullable().defaultTo('bacteria');
            table.boolean('active').notNullable().defaultTo(true);
            table.integer('created_by').unsigned().notNullable();
            table.datetime('created_at').notNullable().defaultTo(db.fn.now());
            table.index(['active', 'organism_group'], 'idx_amr_organism_active_group');
        });
    }

    if (!(await db.schema.hasTable('amr_ast_isolates'))) {
        await db.schema.createTable('amr_ast_isolates', table => {
            table.bigIncrements('id').primary().unsigned();
            table.integer('ascension_id').unsigned().notNullable();
            table.integer('revision').unsigned().notNullable();
            table.integer('isolate_number').unsigned().notNullable();
            table.bigInteger('sample_id').unsigned().nullable();
            table.enum('specimen_mode', ['tracked', 'tracked_bypassed', 'manual_bypassed']).notNullable().defaultTo('tracked');
            table.integer('specimen_type_id').unsigned().nullable();
            table.string('specimen_type_name', 100).nullable();
            table.date('specimen_collected_on').nullable();
            table.boolean('specimen_attested').notNullable().defaultTo(false);
            table.integer('organism_id').unsigned().notNullable();
            table.string('identification_method', 100).notNullable();
            table.string('ast_method', 100).notNullable();
            table.string('interpretive_standard', 60).notNullable();
            table.string('standard_version', 60).notNullable();
            table.integer('recorded_by').unsigned().notNullable();
            table.datetime('created_at').notNullable().defaultTo(db.fn.now());
            table.unique(['ascension_id', 'revision', 'isolate_number'], 'uq_amr_isolate_order_revision_number');
            table.foreign('ascension_id').references('id').inTable('test_ascension').onDelete('RESTRICT').onUpdate('CASCADE');
            table.foreign('sample_id').references('id').inTable('physical_samples').onDelete('RESTRICT').onUpdate('CASCADE');
            table.foreign('organism_id').references('id').inTable('amr_organisms').onDelete('RESTRICT').onUpdate('CASCADE');
        });
    }
    if (await db.schema.hasTable('amr_ast_isolates')) {
        const sampleIdColumn = await db('amr_ast_isolates').columnInfo('sample_id');
        if (sampleIdColumn &&
            (sampleIdColumn.nullable === false || String(sampleIdColumn.nullable).toLowerCase() === 'no')) {
            await db.schema.alterTable('amr_ast_isolates', table => {
                table.bigInteger('sample_id').unsigned().nullable().alter();
            });
        }
        if (!(await db.schema.hasColumn('amr_ast_isolates', 'specimen_mode'))) {
            await db.schema.alterTable('amr_ast_isolates', table => {
                table.enum('specimen_mode', ['tracked', 'tracked_bypassed', 'manual_bypassed']).notNullable().defaultTo('tracked');
                table.integer('specimen_type_id').unsigned().nullable();
                table.string('specimen_type_name', 100).nullable();
                table.date('specimen_collected_on').nullable();
                table.boolean('specimen_attested').notNullable().defaultTo(false);
                table.index(['specimen_mode', 'specimen_collected_on'], 'idx_amr_specimen_mode_date');
            });
        } else {
            if (!(await db.schema.hasColumn('amr_ast_isolates', 'specimen_type_id'))) {
                await db.schema.alterTable('amr_ast_isolates', table => table.integer('specimen_type_id').unsigned().nullable());
            }
            if (!(await db.schema.hasColumn('amr_ast_isolates', 'specimen_type_name'))) {
                await db.schema.alterTable('amr_ast_isolates', table => table.string('specimen_type_name', 100).nullable());
            }
            if (!(await db.schema.hasColumn('amr_ast_isolates', 'specimen_collected_on'))) {
                await db.schema.alterTable('amr_ast_isolates', table => table.date('specimen_collected_on').nullable());
            }
            if (!(await db.schema.hasColumn('amr_ast_isolates', 'specimen_attested'))) {
                await db.schema.alterTable('amr_ast_isolates', table => table.boolean('specimen_attested').notNullable().defaultTo(false));
            }
        }
    }

    if (!(await db.schema.hasTable('amr_ast_results'))) {
        await db.schema.createTable('amr_ast_results', table => {
            table.bigIncrements('id').primary().unsigned();
            table.bigInteger('isolate_id').unsigned().notNullable();
            table.integer('antibiotic_id').unsigned().notNullable();
            table.decimal('mic_value', 12, 4).nullable();
            table.string('mic_operator', 2).nullable();
            table.string('mic_unit', 20).nullable();
            table.decimal('zone_diameter_mm', 7, 2).nullable();
            table.enum('classification', ['S', 'I', 'R', 'not_tested', 'not_applicable', 'pending']).notNullable();
            table.datetime('created_at').notNullable().defaultTo(db.fn.now());
            table.unique(['isolate_id', 'antibiotic_id'], 'uq_amr_isolate_antibiotic');
            table.index(['antibiotic_id', 'classification'], 'idx_amr_result_antibiotic_class');
            table.foreign('isolate_id').references('id').inTable('amr_ast_isolates').onDelete('RESTRICT').onUpdate('CASCADE');
            table.foreign('antibiotic_id').references('id').inTable('drugs').onDelete('RESTRICT').onUpdate('CASCADE');
        });
    }

    if (!(await db.schema.hasTable('amr_ast_audit'))) {
        await db.schema.createTable('amr_ast_audit', table => {
            table.bigIncrements('id').primary().unsigned();
            table.integer('ascension_id').unsigned().notNullable();
            table.integer('revision').unsigned().notNullable();
            table.integer('actor_employeeid').unsigned().notNullable();
            table.enum('action', ['saved', 'carried_forward']).notNullable();
            table.json('snapshot').notNullable();
            table.datetime('created_at').notNullable().defaultTo(db.fn.now());
            table.unique(['ascension_id', 'revision'], 'uq_amr_audit_order_revision');
        });
    }

    if (!(await db.schema.hasTable('amr_organism_audit'))) {
        await db.schema.createTable('amr_organism_audit', table => {
            table.bigIncrements('id').primary().unsigned();
            table.integer('organism_id').unsigned().notNullable();
            table.integer('actor_employeeid').unsigned().notNullable();
            table.enum('action', ['created', 'activated', 'deactivated']).notNullable();
            table.json('snapshot').notNullable();
            table.datetime('created_at').notNullable().defaultTo(db.fn.now());
            table.index(['organism_id', 'created_at'], 'idx_amr_organism_audit_history');
            table.foreign('organism_id').references('id').inTable('amr_organisms').onDelete('RESTRICT').onUpdate('CASCADE');
        });
    }
}
