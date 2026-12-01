import os from 'node:os';
import type { Knex } from 'knex';
import { systemConfigConnection } from '../../database/connection';

const INSTANCES_TABLE = 'system_server_monitoring_instances';
const EVENTS_TABLE = 'system_server_monitoring_events';
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_STALE_AFTER_MS = HEARTBEAT_INTERVAL_MS * 3;

type LoggedError = {
     level?: string;
     message?: unknown;
     code?: unknown;
};

function serverInstanceId(): string {
     const configured = process.env.PLS_SERVER_INSTANCE_ID?.trim();
     if (configured) return configured.slice(0, 160);
     const port = process.env.PRODUCTION_PORT || process.env.PORT || process.env.DEVELOPMENT_PORT || '5000';
     return `${os.hostname()}:${port}`.slice(0, 160);
}

function timestampValue(value: unknown): Date {
     const timestamp = value instanceof Date ? value : new Date(String(value));
     return Number.isFinite(timestamp.getTime()) ? timestamp : new Date(0);
}

function safeErrorSummary(message: unknown): string {
     let summary = String(message ?? 'Server error').trim();
     const sqlStart = summary.search(/\b(?:select|insert|update|delete|replace)\b/i);
     if (sqlStart >= 0) summary = `${summary.slice(0, sqlStart).trim()} [database statement redacted]`;
     summary = summary
          .replace(/\b(password|token|secret|authorization|api[_-]?key)\s*[:=]\s*[^,\s;]+/gi, '$1=[redacted]')
          .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email redacted]')
          .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, '[number redacted]')
          .replace(/\s+/g, ' ')
          .trim();
     return (summary || 'Server error').slice(0, 500);
}

function safeErrorCode(code: unknown): string | null {
     return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : null;
}

export type MonitoringEventFilter = 'all' | 'error' | 'outage';

export class ServerMonitoringService {
     private schemaReady: Promise<void> | null = null;
     private heartbeatTimer: NodeJS.Timeout | null = null;
     private readonly instanceId: string;

     constructor(
          private readonly db: Knex = systemConfigConnection,
          private readonly now: () => Date = () => new Date(),
          instanceId = serverInstanceId(),
     ) {
          this.instanceId = instanceId;
     }

     private async ensureSchema(): Promise<void> {
          if (!this.schemaReady) {
               this.schemaReady = this.createSchema().catch(error => {
                    this.schemaReady = null;
                    throw error;
               });
          }
          await this.schemaReady;
     }

     private async createSchema(): Promise<void> {
          if (!(await this.db.schema.hasTable(INSTANCES_TABLE))) {
               try {
                    await this.db.schema.createTable(INSTANCES_TABLE, table => {
                         table.string('instance_id', 160).primary();
                         table.string('host_name', 255).notNullable();
                         table.string('service_name', 100).notNullable();
                         table.integer('process_id').unsigned().notNullable();
                         table.timestamp('started_at').notNullable();
                         table.timestamp('last_heartbeat_at').notNullable();
                         table.timestamp('created_at').notNullable().defaultTo(this.db.fn.now());
                         table.timestamp('updated_at').notNullable().defaultTo(this.db.fn.now());
                         table.index(['last_heartbeat_at'], 'idx_server_monitor_instances_heartbeat');
                    });
               } catch (error) {
                    if (!(await this.db.schema.hasTable(INSTANCES_TABLE))) throw error;
               }
          }

          if (!(await this.db.schema.hasTable(EVENTS_TABLE))) {
               try {
                    await this.db.schema.createTable(EVENTS_TABLE, table => {
                         table.bigIncrements('id').primary();
                         table.string('instance_id', 160).notNullable();
                         table.string('event_type', 24).notNullable();
                         table.string('severity', 16).notNullable();
                         table.string('error_code', 64).nullable();
                         table.string('summary', 500).notNullable();
                         table.timestamp('event_start').nullable();
                         table.timestamp('event_end').nullable();
                         table.integer('duration_seconds').unsigned().nullable();
                         table.timestamp('created_at').notNullable().defaultTo(this.db.fn.now());
                         table.index(['event_type', 'created_at'], 'idx_server_monitor_events_type_time');
                         table.index(['instance_id', 'created_at'], 'idx_server_monitor_events_instance_time');
                    });
               } catch (error) {
                    if (!(await this.db.schema.hasTable(EVENTS_TABLE))) throw error;
               }
          }
     }

     async recordLoggedError(info: LoggedError): Promise<void> {
          if (info.level !== 'error') return;
          await this.ensureSchema();
          await this.db(EVENTS_TABLE).insert({
               instance_id: this.instanceId,
               event_type: 'error',
               severity: 'error',
               error_code: safeErrorCode(info.code),
               summary: safeErrorSummary(info.message),
               created_at: this.now(),
          });
     }

     async recordProcessStart(): Promise<void> {
          await this.ensureSchema();
          const now = this.now();
          const hostName = os.hostname().slice(0, 255);

          await this.db.transaction(async trx => {
               const previous = await trx(INSTANCES_TABLE).where({ instance_id: this.instanceId }).forUpdate().first();
               if (previous) {
                    const lastHeartbeat = timestampValue(previous.last_heartbeat_at);
                    const durationMs = now.getTime() - lastHeartbeat.getTime();
                    await trx(EVENTS_TABLE).insert({
                         instance_id: this.instanceId,
                         event_type: 'outage',
                         severity: durationMs > HEARTBEAT_STALE_AFTER_MS ? 'critical' : 'warning',
                         error_code: null,
                         summary: 'The server restarted; this interval is estimated from its last heartbeat.',
                         event_start: lastHeartbeat,
                         event_end: now,
                         duration_seconds: Math.max(0, Math.floor(durationMs / 1000)),
                         created_at: now,
                    });

                    await trx(INSTANCES_TABLE).where({ instance_id: this.instanceId }).update({
                         host_name: hostName,
                         service_name: 'lobnos-server',
                         process_id: process.pid,
                         started_at: now,
                         last_heartbeat_at: now,
                         updated_at: now,
                    });
               } else {
                    await trx(INSTANCES_TABLE).insert({
                         instance_id: this.instanceId,
                         host_name: hostName,
                         service_name: 'lobnos-server',
                         process_id: process.pid,
                         started_at: now,
                         last_heartbeat_at: now,
                         created_at: now,
                         updated_at: now,
                    });
               }
          });

          this.startHeartbeatLoop();
     }

     private startHeartbeatLoop(): void {
          if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = setInterval(() => {
               void this.recordHeartbeat().catch(error => {
                    process.stderr.write(`[server-monitor] heartbeat failed (${safeErrorCode(error?.code) || 'DATABASE_ERROR'})\n`);
               });
          }, HEARTBEAT_INTERVAL_MS);
          this.heartbeatTimer.unref();
     }

     stopHeartbeatLoop(): void {
          if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
     }

     private async recordHeartbeat(): Promise<void> {
          const now = this.now();
          await this.db(INSTANCES_TABLE).where({ instance_id: this.instanceId }).update({
               last_heartbeat_at: now,
               updated_at: now,
          });
     }

     async dashboard(page = 1, pageSize = 20, eventType: MonitoringEventFilter = 'all'): Promise<{
          instances: Array<Record<string, unknown> & { status: 'online' | 'stale' }>;
          events: Array<Record<string, unknown>>;
          eventCounts: { all: number; error: number; outage: number };
          pagination: { page: number; pageSize: number; totalEvents: number; totalPages: number };
          errorCount24h: number;
          outageCount30d: number;
     }> {
          await this.ensureSchema();
          const now = this.now();
          const eventsPageSize = Math.max(1, Math.min(100, Math.trunc(pageSize) || 20));
          const requestedPage = Math.max(1, Math.trunc(page) || 1);
          const [instances, eventCountRows, errors, outages] = await Promise.all([
               this.db(INSTANCES_TABLE).select(
                    'instance_id', 'host_name', 'service_name', 'process_id', 'started_at', 'last_heartbeat_at',
               ).orderBy('instance_id', 'asc'),
               this.db(EVENTS_TABLE).select('event_type').count({ total: '*' }).groupBy('event_type'),
               this.db(EVENTS_TABLE).where({ event_type: 'error' }).where('created_at', '>=', new Date(now.getTime() - 24 * 60 * 60 * 1000)).count({ total: '*' }).first(),
               this.db(EVENTS_TABLE).where({ event_type: 'outage' }).where('created_at', '>=', new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)).count({ total: '*' }).first(),
          ]);
          const counts = { all: 0, error: 0, outage: 0 };
          for (const row of eventCountRows as Array<{ event_type: string; total: number | string }>) {
               const count = Number(row.total) || 0;
               counts.all += count;
               if (row.event_type === 'error' || row.event_type === 'outage') counts[row.event_type] = count;
          }
          const totalEvents = eventType === 'all' ? counts.all : counts[eventType];
          const totalPages = Math.max(1, Math.ceil(totalEvents / eventsPageSize));
          const currentPage = Math.min(requestedPage, totalPages);
          const eventsQuery = this.db(EVENTS_TABLE).select(
               'id', 'instance_id', 'event_type', 'severity', 'error_code', 'summary',
               'event_start', 'event_end', 'duration_seconds', 'created_at',
          );
          if (eventType !== 'all') eventsQuery.where({ event_type: eventType });
          const events = await eventsQuery.orderBy('created_at', 'desc').orderBy('id', 'desc')
               .limit(eventsPageSize).offset((currentPage - 1) * eventsPageSize);

          return {
               instances: instances.map(instance => ({
                    ...instance,
                    status: now.getTime() - timestampValue(instance.last_heartbeat_at).getTime() <= HEARTBEAT_STALE_AFTER_MS ? 'online' : 'stale',
               })),
               events,
               eventCounts: counts,
               pagination: { page: currentPage, pageSize: eventsPageSize, totalEvents, totalPages },
               errorCount24h: Number(errors?.total || 0),
               outageCount30d: Number(outages?.total || 0),
          };
     }
}

export const serverMonitoringService = new ServerMonitoringService();
