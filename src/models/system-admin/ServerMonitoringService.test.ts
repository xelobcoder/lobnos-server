import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountingSqlDatabase } from '../../testSupport/accountingSqlDatabase';
import { ServerMonitoringService } from './ServerMonitoringService';

let db: any;
const services: ServerMonitoringService[] = [];

beforeEach(() => {
     ({ db } = accountingSqlDatabase());
});

afterEach(async () => {
     for (const service of services.splice(0)) service.stopHeartbeatLoop();
     await db.destroy();
});

describe('ServerMonitoringService', () => {
     it('stores redacted errors without persisting metadata or stack details', async () => {
          const service = new ServerMonitoringService(db, () => new Date('2026-12-01T00:00:00.000Z'), 'test-server:5000');
          await service.recordLoggedError({
               level: 'error',
               code: 'ER_SIGNAL_EXCEPTION',
               message: 'Failure for person@example.org at 0241234567; UPDATE expensesrecord SET approved = 2',
          });

          const result = await service.dashboard();
          expect(result.errorCount24h).toBe(1);
          expect(result.events).toHaveLength(1);
          expect(result.events[0]).toMatchObject({
               event_type: 'error',
               error_code: 'ER_SIGNAL_EXCEPTION',
               summary: 'Failure for [email redacted] at [number redacted]; [database statement redacted]',
          });
          expect(JSON.stringify(result.events)).not.toContain('person@example.org');
          expect(JSON.stringify(result.events)).not.toContain('0241234567');
     });

     it('records an outage interval when an instance restarts after stale heartbeats', async () => {
          let now = new Date('2026-12-01T00:00:00.000Z');
          const firstStart = new ServerMonitoringService(db, () => new Date(now), 'test-server:5000');
          services.push(firstStart);
          await firstStart.recordProcessStart();

          now = new Date('2026-12-01T00:04:00.000Z');
          const restarted = new ServerMonitoringService(db, () => new Date(now), 'test-server:5000');
          services.push(restarted);
          await restarted.recordProcessStart();

          const result = await restarted.dashboard();
          expect(result.instances).toHaveLength(1);
          expect(result.instances[0].status).toBe('online');
          expect(result.outageCount30d).toBe(1);
          expect(result.events[0]).toMatchObject({
               event_type: 'outage',
               duration_seconds: 240,
               event_start: '2026-12-01T00:00:00.000Z',
               event_end: '2026-12-01T00:04:00.000Z',
          });
     });

     it('records short server restarts instead of discarding heartbeat gaps under 90 seconds', async () => {
          let now = new Date('2026-12-01T00:00:00.000Z');
          const firstStart = new ServerMonitoringService(db, () => new Date(now), 'test-server:short-restart');
          services.push(firstStart);
          await firstStart.recordProcessStart();

          now = new Date('2026-12-01T00:00:20.000Z');
          const restarted = new ServerMonitoringService(db, () => new Date(now), 'test-server:short-restart');
          services.push(restarted);
          await restarted.recordProcessStart();

          const result = await restarted.dashboard();
          expect(result.outageCount30d).toBe(1);
          expect(result.events[0]).toMatchObject({
               event_type: 'outage',
               severity: 'warning',
               duration_seconds: 20,
               event_start: '2026-12-01T00:00:00.000Z',
               event_end: '2026-12-01T00:00:20.000Z',
          });
     });

     it('paginates events by type and returns global event counts', async () => {
          const now = new Date('2026-12-01T00:01:00.000Z');
          const service = new ServerMonitoringService(db, () => new Date(now), 'test-server:pagination');
          await service.dashboard();
          await db('system_server_monitoring_events').insert(
               Array.from({ length: 25 }, (_, index) => ({
                    instance_id: 'test-server:pagination',
                    event_type: index % 2 === 0 ? 'error' : 'outage',
                    severity: 'warning',
                    summary: `Event ${index}`,
                    created_at: new Date(Date.parse('2026-12-01T00:00:00.000Z') + index * 1000),
               })),
          );

          const firstPage = await service.dashboard(1, 10, 'all');
          const secondPage = await service.dashboard(2, 10, 'all');
          const filteredErrors = await service.dashboard(1, 10, 'error');

          expect(firstPage.events).toHaveLength(10);
          expect(secondPage.events).toHaveLength(10);
          expect(firstPage.pagination).toEqual({ page: 1, pageSize: 10, totalEvents: 25, totalPages: 3 });
          expect(secondPage.pagination.page).toBe(2);
          expect(firstPage.eventCounts).toEqual({ all: 25, error: 13, outage: 12 });
          expect(filteredErrors.pagination).toEqual({ page: 1, pageSize: 10, totalEvents: 13, totalPages: 2 });
          expect(filteredErrors.events.every(event => event.event_type === 'error')).toBe(true);
          expect(new Set([...firstPage.events, ...secondPage.events].map(event => event.id)).size).toBe(20);

          expect((await service.dashboard(99, 10, 'all')).pagination.page).toBe(3);
     });
});
