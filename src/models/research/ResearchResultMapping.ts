export interface ResearchParameter {
     id: number;
     testid: number;
     name: string;
     ordering: number | null;
     units?: string | null;
}

export interface ResearchResultValue {
     ascensionid: number;
     testid: number;
     fieldid: number;
     value: string | null;
}

export interface ResearchOrder {
     ascensionid: number;
     testid: number;
}

function positiveId(value: number, label: string): void {
     if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${label}`);
}

/**
 * Maps one bounded batch of already-authorized orders. Callers must enforce tenant,
 * branch, release and revision access before passing any patient data here.
 */
export function mapResearchResults(
     testId: number,
     parameters: ResearchParameter[],
     orders: ResearchOrder[],
     results: ResearchResultValue[],
     decrypt: (value: string) => string,
): { columns: ResearchParameter[]; rows: Array<{ ascensionid: number; values: Record<string, string | null> }> } {
     positiveId(testId, 'test ID');
     const byParameter = new Set<number>();
     const columns = parameters.map(parameter => {
          positiveId(parameter.id, 'parameter ID');
          if (parameter.testid !== testId || byParameter.has(parameter.id))
               throw new Error('Invalid or duplicate parameter for selected test');
          byParameter.add(parameter.id);
          return parameter;
     }).sort((a, b) => (a.ordering ?? 0) - (b.ordering ?? 0) || a.id - b.id);
     const byOrder = new Map<number, Record<string, string | null>>();
     for (const order of orders) {
          positiveId(order.ascensionid, 'accession ID');
          if (order.testid !== testId || byOrder.has(order.ascensionid))
               throw new Error('Invalid or duplicate order for selected test');
          byOrder.set(order.ascensionid, Object.fromEntries(columns.map(column => [String(column.id), null])));
     }
     const seen = new Set<string>();
     for (const result of results) {
          const values = byOrder.get(result.ascensionid);
          if (result.testid !== testId || !values || !byParameter.has(result.fieldid))
               throw new Error('Result does not belong to the selected orders and parameters');
          const key = `${result.ascensionid}:${result.fieldid}`;
          if (seen.has(key)) throw new Error('Duplicate result for an order and parameter');
          seen.add(key);
          values[String(result.fieldid)] = result.value == null || result.value === '' ? result.value : decrypt(result.value);
     }
     return { columns, rows: orders.map(order => ({ ascensionid: order.ascensionid, values: byOrder.get(order.ascensionid)! })) };
}
