import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../middleware/authority', () => ({ getAuthUser: (request: any) => request.authUser || null }));
vi.mock('../../database/KnexConnections', () => ({ default: vi.fn() }));

import KnexConnection from '../../database/KnexConnections';
import { PrimeEventsSMSDataSource } from '../../models/application/sms/events/PrimeEventsDataSource';
import { PhysicalSampleService } from '../../models/samples/PhysicalSampleService';
import { PhysicalSampleController } from './PhysicalSampleController';

const request = (overrides: Record<string, any> = {}) => ({
     authUser: { tenantId: 42, employeeid: 7, role: 'scientist', branch: 6 },
     params: { id: '10' },
     ...overrides,
});

const response = () => ({ status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() });
const connectionMock = (sample: any, bill: any) => vi.fn((table: string) => {
     const query = { where: vi.fn().mockReturnThis(), first: vi.fn() };
     query.first.mockResolvedValue(table === 'physical_samples' ? sample : bill);
     return query;
});

beforeEach(() => {
     vi.restoreAllMocks();
     vi.clearAllMocks();
});

describe('physical sample rejection SMS', () => {
     it('queues the configured event for a rejected sample in the actor branch', async () => {
          vi.spyOn(PhysicalSampleService.prototype, 'auditDetail').mockResolvedValue({
               id: 10,
               billingid: 15,
               status: 'rejected',
               tests: [{ ascensionId: 22 }],
          });
          vi.spyOn(PrimeEventsSMSDataSource.prototype, 'sampleRejectionEvent').mockResolvedValue({ status: 'success' });
          vi.mocked(KnexConnection).mockResolvedValue(connectionMock(
               { billingid: 15, status: 'rejected' },
               { branchid: 6 },
          ) as any);
          const res = response();

          await PhysicalSampleController.sendRejectionSms(request() as any, res as any);

          expect(PrimeEventsSMSDataSource.prototype.sampleRejectionEvent).toHaveBeenCalledWith(42, 22, 7);
          expect(res.status).toHaveBeenCalledWith(202);
          expect(res.json).toHaveBeenCalledWith({ success: true, data: { status: 'queued' } });
     });

     it('rejects unauthorized roles before loading the sample', async () => {
          const auditDetail = vi.spyOn(PhysicalSampleService.prototype, 'auditDetail').mockResolvedValue({});
          const res = response();

          await PhysicalSampleController.sendRejectionSms(
               request({ authUser: { tenantId: 42, employeeid: 7, role: 'phlebotomist', branch: 6 } }) as any,
               res as any,
          );

          expect(res.status).toHaveBeenCalledWith(403);
          expect(auditDetail).not.toHaveBeenCalled();
     });

     it('does not send for a sample that is no longer rejected', async () => {
          const auditDetail = vi.spyOn(PhysicalSampleService.prototype, 'auditDetail').mockResolvedValue({ status: 'accepted' });
          const send = vi.spyOn(PrimeEventsSMSDataSource.prototype, 'sampleRejectionEvent').mockResolvedValue({ status: 'success' });
          vi.mocked(KnexConnection).mockResolvedValue(connectionMock(
               { billingid: 15, status: 'accepted' },
               { branchid: 6 },
          ) as any);
          const res = response();

          await PhysicalSampleController.sendRejectionSms(request() as any, res as any);

          expect(res.status).toHaveBeenCalledWith(409);
          expect(send).not.toHaveBeenCalled();
          expect(KnexConnection).toHaveBeenCalledOnce();
          expect(auditDetail).not.toHaveBeenCalled();
     });

     it('does not send outside the actor branch', async () => {
          vi.spyOn(PhysicalSampleService.prototype, 'auditDetail').mockResolvedValue({
               id: 10,
               billingid: 15,
               status: 'rejected',
               tests: [{ ascensionId: 22 }],
          });
          const send = vi.spyOn(PrimeEventsSMSDataSource.prototype, 'sampleRejectionEvent').mockResolvedValue({ status: 'success' });
          vi.mocked(KnexConnection).mockResolvedValue(connectionMock(
               { billingid: 15, status: 'rejected' },
               { branchid: 7 },
          ) as any);
          const res = response();

          await PhysicalSampleController.sendRejectionSms(request() as any, res as any);

          expect(res.status).toHaveBeenCalledWith(404);
          expect(send).not.toHaveBeenCalled();
     });
});
