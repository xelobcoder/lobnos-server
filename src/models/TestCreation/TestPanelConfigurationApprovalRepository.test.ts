import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';

const context = vi.hoisted(() => ({ db: null as any }));
vi.mock('../../database/KnexConnections', () => ({ default: async () => context.db }));
import Repository from './TestPanelConfigurationApprovalRepository';

let fixture: ReturnType<typeof accountingSqlDatabase>;
let repository: Repository;
const submitter = { employeeId: 7, role: 'scientist', branch: 1 };
const reviewer = { employeeId: 8, role: 'manager', branch: 1 };

beforeEach(async () => {
     fixture = accountingSqlDatabase();
     context.db = fixture.db;
     await fixture.db.schema.createTable('test_panels', table => {
          table.integer('id').primary();
     });
     await fixture.db('test_panels').insert({ id: 10 });
     await fixture.db.schema.createTable('testcreationrules', table => {
          table.increments('id');
          table.integer('testid');
          table.string('name');
          table.string('lowerlimit');
          table.string('upperlimit');
     });
     await fixture.db.schema.createTable('roles', table => {
          table.integer('employeeid');
          table.string('username');
     });
     await fixture.db('testcreationrules').insert({
          id: 20,
          testid: 10,
          name: 'Hemoglobin',
          lowerlimit: '0',
          upperlimit: '170',
     });
     repository = new Repository(1);
});

afterEach(async () => {
     await fixture.db.destroy();
});

it('keeps proposed parameters pending and applies them only after a different reviewer approves', async () => {
     const proposalId = await repository.submit(10, 'parameters', [{
          id: 20,
          name: 'Hemoglobin',
          lowerlimit: '5',
          upperlimit: '180',
     }], submitter);
     expect(await fixture.db('testcreationrules').where({ id: 20 }).first()).toMatchObject({ lowerlimit: '0', upperlimit: '170' });

     await expect(repository.decide(proposalId, 'approve', submitter, '', async () => {}))
          .rejects.toMatchObject({ statusCode: 403 });
     await repository.decide(proposalId, 'approve', reviewer, '', async (trx, _proposal, proposed) => {
          const [rule] = proposed as Array<Record<string, unknown>>;
          await trx('testcreationrules').where({ id: 20 }).update({
               lowerlimit: rule.lowerlimit,
               upperlimit: rule.upperlimit,
          });
     });

     expect(await fixture.db('testcreationrules').where({ id: 20 }).first()).toMatchObject({ lowerlimit: '5', upperlimit: '180' });
     expect(await fixture.db('test_panel_configuration_proposals').where({ id: proposalId }).first()).toMatchObject({
          status: 'approved',
          reviewed_by: reviewer.employeeId,
     });
});

it('rejects stale proposals without applying them', async () => {
     const proposalId = await repository.submit(10, 'parameters', [{
          id: 20,
          name: 'Hemoglobin',
          lowerlimit: '5',
          upperlimit: '180',
     }], submitter);
     await fixture.db('testcreationrules').where({ id: 20 }).update({ upperlimit: '175' });

     await expect(repository.decide(proposalId, 'approve', reviewer, '', async () => {}))
          .rejects.toMatchObject({ statusCode: 409 });
     expect(await fixture.db('testcreationrules').where({ id: 20 }).first()).toMatchObject({ lowerlimit: '0', upperlimit: '175' });
     expect(await fixture.db('test_panel_configuration_proposals').where({ id: proposalId }).first()).toMatchObject({ status: 'pending' });
});

it('lists proposals only for the reviewer branch unless the reviewer is an administrator', async () => {
     await repository.submit(10, 'parameters', [{
          id: 20,
          name: 'Hemoglobin',
          lowerlimit: '5',
          upperlimit: '180',
     }], submitter);

     expect(await repository.list(10, { ...reviewer, branch: 2 })).toHaveLength(0);
     expect(await repository.list(10, reviewer)).toHaveLength(1);
     expect(await repository.list(10, { employeeId: 8, role: 'admin', branch: null })).toHaveLength(1);
});

it('requires a rejection reason and prevents multiple pending proposals for one test', async () => {
     const proposalId = await repository.submit(10, 'parameters', [{
          id: 20,
          name: 'Hemoglobin',
          lowerlimit: '5',
          upperlimit: '180',
     }], submitter);
     await expect(repository.decide(proposalId, 'reject', reviewer, ' ', async () => {}))
          .rejects.toMatchObject({ statusCode: 400 });
     await expect(repository.submit(10, 'parameters', [{
          id: 20,
          name: 'Hemoglobin',
          lowerlimit: '6',
          upperlimit: '180',
     }], submitter))
          .rejects.toMatchObject({ statusCode: 409 });
});
