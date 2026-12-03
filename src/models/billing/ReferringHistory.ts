import { Knex } from 'knex';
import { decrypt_value, encrypt_value } from '../../utils/encryptionModels';

export function normalizeReferringHistory(value: unknown): string | null {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value.length > 5000) {
        throw new Error('Referring doctor history must be text of at most 5000 characters');
    }
    return value.trim() || null;
}

export async function ensureReferringHistorySchema(db: Knex): Promise<void> {
    if (!await db.schema.hasTable('order_referring_history')) {
        await db.schema.createTable('order_referring_history', table => {
            table.integer('ascensionid').unsigned().primary();
            table.text('history', 'longtext').notNullable();
            table.integer('recorded_by').unsigned().notNullable();
            table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        });
    }
}

export async function saveReferringHistory(trx: Knex.Transaction, ascensionid: number, history: string, actor: number): Promise<void> {
    await trx('order_referring_history').insert({
        ascensionid, history: encrypt_value(history), recorded_by: actor,
    });
}

export function readReferringHistory(value: string | null | undefined): string | null {
    return value ? decrypt_value(value) : null;
}
