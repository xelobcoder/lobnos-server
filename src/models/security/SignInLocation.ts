import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { open } from 'maxmind';
import type { CityResponse, Reader } from 'maxmind';
import logger from '../../hooks/logger';

export interface SignInLocation {
     city: string | null;
     region: string | null;
     country: string | null;
     countryCode: string | null;
     accuracyRadiusKm: number | null;
}

let readerPath: string | null = null;
let readerPromise: Promise<Reader<CityResponse> | null> | null = null;
let missingDatabaseWarningLogged = false;

export async function resolveSignInLocation(ipAddress: string | null | undefined): Promise<SignInLocation | null> {
     const normalizedIp = String(ipAddress || '').trim().replace(/^::ffff:/i, '');
     if (!normalizedIp || !isIP(normalizedIp)) return null;

     const configuredPath = process.env.GEOIP_DATABASE_PATH?.trim();
     if (!configuredPath) {
          if (!missingDatabaseWarningLogged) {
               logger.warn('[SignInLocation] GEOIP_DATABASE_PATH is not configured; sign-in IPs will be stored without location.');
               missingDatabaseWarningLogged = true;
          }
          return null;
     }

     const databasePath = resolve(configuredPath);
     if (readerPath !== databasePath) {
          readerPath = databasePath;
          readerPromise = open<CityResponse>(databasePath, {
               watchForUpdates: true,
               watchForUpdatesNonPersistent: true,
          }).catch((error: unknown) => {
               logger.error(`[SignInLocation] Could not open local GeoIP database at ${databasePath}:`, error);
               if (readerPath === databasePath) {
                    readerPath = null;
                    readerPromise = null;
               }
               return null;
          });
     }

     const reader = await readerPromise;
     if (!reader) return null;

     try {
          const record = reader.get(normalizedIp);
          if (!record) return null;
          const accuracyRadiusKm = record.location?.accuracy_radius;
          const location: SignInLocation = {
               city: record.city?.names?.en ?? null,
               region: record.subdivisions?.[0]?.names?.en ?? null,
               country: record.country?.names?.en ?? null,
               countryCode: record.country?.iso_code ?? null,
               accuracyRadiusKm: typeof accuracyRadiusKm === 'number' && Number.isSafeInteger(accuracyRadiusKm)
                    ? accuracyRadiusKm
                    : null,
          };
          return Object.values(location).some(value => value !== null) ? location : null;
     } catch (error) {
          logger.error('[SignInLocation] Local GeoIP lookup failed:', error);
          return null;
     }
}
