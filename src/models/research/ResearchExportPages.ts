import type { Knex } from 'knex';
import { ZodError } from 'zod';
import type { AuthUser } from '../../middleware/authority';
import { decodeResearchCursor, parseResearchQuery, researchQuery } from './ResearchQuery';

type ResearchPage = Awaited<ReturnType<typeof researchQuery>>;

/**
 * Internal page pump, not an export service or an authorization boundary.
 * The caller must reauthorize the actor, arrange source consistency and consume
 * each page without retaining it and discard all partial output on any error.
 * researchQuery may itself buffer data while producing a page; this helper
 * does not impose a bound on that data.
 */
export async function consumeResearchExportPages(
     db: Knex,
     actor: AuthUser,
     body: unknown,
     consume: (page: ResearchPage) => Promise<void>,
): Promise<void> {
     let parsed: ReturnType<typeof parseResearchQuery>;
     try {
          parsed = parseResearchQuery(body, actor);
     } catch (error) {
          if (error instanceof ZodError || (error as { statusCode?: number })?.statusCode === 400)
               throw Object.assign(new Error('Invalid research export request'), { statusCode: 400 });
          if ((error as { statusCode?: number })?.statusCode === 403)
               throw Object.assign(new Error('Research export access denied'), { statusCode: 403 });
          throw new Error('Research export request failed');
     }
     if (parsed.cursor != null)
          throw Object.assign(new Error('An export must start at the beginning'), { statusCode: 400 });

     let cursor: string | null = null;
     let previousPosition = 0;
     let metadata: string | undefined;
     do {
          let page: ResearchPage;
          try {
               page = await researchQuery(db, actor, { ...parsed.filters, pageSize: 100, cursor });
          } catch {
               // Query errors can contain SQL values or other sensitive material.
               // Audit failures also reach here: never consume an unaudited page.
               throw new Error('Research export page failed');
          }
          const currentMetadata = JSON.stringify([page.test, page.columns]);
          if (metadata !== undefined && currentMetadata !== metadata)
               throw new Error('Research columns changed during export');
          metadata = currentMetadata;

          if (page.nextCursor !== null) {
               const position = decodeResearchCursor(page.nextCursor, actor, parsed.filters);
               if (position === undefined || position <= previousPosition)
                    throw new Error('Research cursor did not advance');
               previousPosition = position;
          }
          try {
               await consume(page);
          } catch {
               throw new Error('Research export output failed');
          }
          cursor = page.nextCursor;
     } while (cursor !== null);
}
