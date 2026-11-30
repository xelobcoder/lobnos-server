import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	connection: vi.fn(),
	insert: vi.fn(),
	onConflict: vi.fn(),
	merge: vi.fn()
}));

vi.mock('../../database/KnexConnections', () => ({ default: mocks.connection }));
vi.mock('../../hooks/helper', () => ({
	customError: (message: string, statusCode: number, response: any) =>
		response.status(statusCode).send({ status: 'error', statusCode, message }),
	responseError: vi.fn()
}));

import { upsertDiscountLimitRule } from './controllers';

const response = () => ({ status: vi.fn().mockReturnThis(), send: vi.fn() }) as any;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.insert.mockReturnValue({ onConflict: mocks.onConflict });
	mocks.onConflict.mockReturnValue({ merge: mocks.merge });
	mocks.merge.mockResolvedValue(1);
	mocks.connection.mockResolvedValue(Object.assign((table: string) => {
		if (table === 'roles') throw new Error('Role assignments must not be required to configure a rule');
		return { insert: mocks.insert };
	}, { fn: { now: () => 'now' } }));
});

it('allows configuring accountant limits when no employee is currently assigned that role', async () => {
	const res = response();

	await upsertDiscountLimitRule({
		query: { tenantId: '1' },
		body: { role: 'accountant' }
	} as any, res);

	expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ role: 'accountant' }));
	expect(mocks.onConflict).toHaveBeenCalledWith(['role']);
	expect(mocks.merge).toHaveBeenCalled();
	expect(res.send).toHaveBeenCalledWith({ status: true });
});
