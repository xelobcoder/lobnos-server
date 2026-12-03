export function managerApprovalTestIds(settings: any): number[] {
     if (settings == null || !Object.prototype.hasOwnProperty.call(settings, 'managerApprovalRequiredTestIds')) return [];
     const configured = settings.managerApprovalRequiredTestIds;
     if (!Array.isArray(configured) || configured.some((id: unknown) =>
          typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) ||
          new Set(configured).size !== configured.length) {
          throw Object.assign(new Error('Manager approval settings are invalid. Contact your administrator.'), {
               statusCode: 503, code: 'INVALID_MANAGER_APPROVAL_POLICY',
          });
     }
     return configured.slice();
}

export function requiresManagerApproval(settings: any, testId: unknown): boolean {
     const selected = managerApprovalTestIds(settings);
     const id = Number(testId);
     if (!Number.isSafeInteger(id) || id <= 0) {
          throw Object.assign(new Error('The ordered test could not be verified.'), { statusCode: 409, code: 'INVALID_ORDERED_TEST' });
     }
     return managerApprovalIsGlobal(settings) || selected.includes(id);
}

export function managerApprovalIsGlobal(settings: any): boolean {
     return settings?.requireManagerApprovalBeforeRelease === true ||
          Number(settings?.requireManagerApprovalBeforeRelease) === 1;
}

export function hasManagerApprovalPolicy(settings: any): boolean {
     const selected = managerApprovalTestIds(settings);
     return managerApprovalIsGlobal(settings) || selected.length > 0;
}
