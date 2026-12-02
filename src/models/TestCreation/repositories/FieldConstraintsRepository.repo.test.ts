import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../../testSupport/accountingSqlDatabase';
import { ConstraintAction, ConstraintType } from '../entities/FieldConstraints.entity';

const context = vi.hoisted(() => ({ db: null as any }));
vi.mock('../../../database/KnexConnections', () => ({ default: async () => context.db }));

import FieldConstraintsRepository from './FieldConstraintsRepository.repo';

let fixture: ReturnType<typeof accountingSqlDatabase>;
let repository: FieldConstraintsRepository;

beforeEach(async () => {
     fixture = accountingSqlDatabase();
     context.db = fixture.db;
     await fixture.db.schema.createTable('field_constraints', table => {
          table.increments('id');
          table.integer('testid').notNullable();
          table.integer('fieldid').notNullable();
          table.string('action').notNullable();
          table.string('constraint_type').notNullable();
          table.string('replacement_text').nullable();
          table.string('value').nullable();
          table.string('prefix').nullable();
          table.string('suffix').nullable();
          table.unique(['testid', 'fieldid', 'constraint_type', 'value', 'action']);
     });
     repository = new FieldConstraintsRepository(4);
});

afterEach(() => fixture.db.destroy());

it('audits created and updated parameter constraints in the same tenant', async () => {
     const initial = {
          testid: 12, fieldid: 7, action: ConstraintAction.REPLACE, constraint_type: ConstraintType.MATCH,
          replacement_text: 'N/A', value: 'pending', prefix: '', suffix: '',
     };
     await repository.create([initial], 81);
     await repository.create([{ ...initial, replacement_text: 'Not available' }], 82);

     const audit = await fixture.db('test_panel_configuration_audit').where({ testid: 12 }).orderBy('id');
     expect(audit).toHaveLength(2);
     expect(audit[0]).toMatchObject({ entity_type: 'field_constraint', action: 'create', actor_employeeid: 81 });
     expect(audit[0].before_data).toBeNull();
     expect(JSON.parse(audit[0].after_data)).toMatchObject({ replacement_text: 'N/A' });
     expect(audit[1]).toMatchObject({ entity_type: 'field_constraint', action: 'update', actor_employeeid: 82 });
     expect(JSON.parse(audit[1].before_data)).toMatchObject({ replacement_text: 'N/A' });
     expect(JSON.parse(audit[1].after_data)).toMatchObject({ replacement_text: 'Not available' });
});
