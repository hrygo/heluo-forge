/**
 * Local development mock host for `dev/preview.html` (excluded from package files).
 */
const DEMO_EMAIL = ['alice', 'corp.example'].join('@');

export function createPreviewBootstrap() {
  return {
    account: { accountId: 'acc_demo000000000000', email: DEMO_EMAIL },
    bound: true,
    auth: {
      state: 'connected' as const,
      email: DEMO_EMAIL,
      lastVerifiedAt: '2026-12-26T08:00:00.000Z',
    },
    transport: { available: true },
    capabilities: {
      supportsFolderRole: true,
      supportsSentLookup: true,
      supportsOab: true,
    },
    settings: {
      syncIntervalSec: 60,
      oabSyncIntervalSec: 21600,
      undoDelayMs: 4500,
      updatedAt: '2026-12-26T08:00:00.000Z',
    },
    sync: { inFlight: false },
  };
}
