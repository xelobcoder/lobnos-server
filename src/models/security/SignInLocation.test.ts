import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CityResponse, Reader } from 'maxmind';

const mocks = vi.hoisted(() => ({ open: vi.fn(), loggerWarn: vi.fn(), loggerError: vi.fn() }));
vi.mock('maxmind', () => ({ open: mocks.open }));
vi.mock('../../hooks/logger', () => ({
     default: { warn: mocks.loggerWarn, error: mocks.loggerError },
}));

import { resolveSignInLocation } from './SignInLocation';

const originalDatabasePath = process.env.GEOIP_DATABASE_PATH;

describe('resolveSignInLocation', () => {
     beforeEach(() => {
          vi.clearAllMocks();
          process.env.GEOIP_DATABASE_PATH = './geo-city-test.mmdb';
     });

     afterEach(() => {
          if (originalDatabasePath === undefined) delete process.env.GEOIP_DATABASE_PATH;
          else process.env.GEOIP_DATABASE_PATH = originalDatabasePath;
     });

     it('resolves approximate city, region, country, and radius using the local database', async () => {
          const get = vi.fn().mockReturnValue({
               city: { names: { en: 'Accra' } },
               subdivisions: [{ names: { en: 'Greater Accra' } }],
               country: { iso_code: 'GH', names: { en: 'Ghana' } },
               location: { accuracy_radius: 40 },
          });
          mocks.open.mockResolvedValue({ get } as unknown as Reader<CityResponse>);

          await expect(resolveSignInLocation('::ffff:8.8.8.8')).resolves.toEqual({
               city: 'Accra',
               region: 'Greater Accra',
               country: 'Ghana',
               countryCode: 'GH',
               accuracyRadiusKm: 40,
          });
          expect(get).toHaveBeenCalledWith('8.8.8.8');
          expect(mocks.open).toHaveBeenCalledOnce();
     });

     it('does not open the database for malformed addresses', async () => {
          await expect(resolveSignInLocation('not-an-ip')).resolves.toBeNull();
          expect(mocks.open).not.toHaveBeenCalled();
     });

     it('stores no inferred location when the database path is unset', async () => {
          delete process.env.GEOIP_DATABASE_PATH;
          await expect(resolveSignInLocation('8.8.8.8')).resolves.toBeNull();
          expect(mocks.loggerWarn).toHaveBeenCalledOnce();
          expect(mocks.open).not.toHaveBeenCalled();
     });
});
