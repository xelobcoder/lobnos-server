import logger from '../../hooks/logger';
import { bootstrapPatientPortal } from './PatientPortalBootstrapper';
import type { SignInLocation } from '../security/SignInLocation';

export type PortalActorType = 'patient' | 'clinician' | 'staff' | 'public' | 'system';

export interface PortalAuditEntry {
     patientid?: number | null;
     actorType: PortalActorType;
     actorId?: number | null;
     action: string;
     resource?: string | null;
     resourceId?: string | number | null;
     ipAddress?: string | null;
     userAgent?: string | null;
     location?: SignInLocation | null;
}

/**
 * Records portal access and account changes. Auditing must never block the patient's request, so
 * failures are logged and swallowed. Entries never include passwords, tokens or verification codes.
 */
export async function recordPortalAudit(tenantId: number, entry: PortalAuditEntry): Promise<void> {
     try {
          const connection = await bootstrapPatientPortal(tenantId);
          const location = entry.location ?? null;
          await connection('patient_portal_audit').insert({
               patientid: entry.patientid ?? null,
               actor_type: entry.actorType,
               actor_id: entry.actorId ?? null,
               action: entry.action.slice(0, 60),
               resource: entry.resource ? String(entry.resource).slice(0, 60) : null,
               resource_id: entry.resourceId === undefined || entry.resourceId === null ? null : String(entry.resourceId).slice(0, 60),
               ip_address: entry.ipAddress ? String(entry.ipAddress).slice(0, 64) : null,
               location_city: location?.city ?? null,
               location_region: location?.region ?? null,
               location_country: location?.country ?? null,
               location_country_code: location?.countryCode ?? null,
               location_accuracy_km: location?.accuracyRadiusKm ?? null,
               user_agent: entry.userAgent ? String(entry.userAgent).slice(0, 512) : null,
               created_at: new Date(),
          });
     } catch (error) {
          logger.error('[PatientPortalAudit] Failed to record audit entry:', (error as Error)?.message);
     }
}
