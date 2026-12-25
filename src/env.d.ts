/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_FIREBASE_API_KEY?: string;
  readonly PUBLIC_FIREBASE_AUTH_DOMAIN?: string;
  readonly PUBLIC_FIREBASE_PROJECT_ID?: string;
  readonly PUBLIC_FIREBASE_STORAGE_BUCKET?: string;
  readonly PUBLIC_FIREBASE_MESSAGING_SENDER_ID?: string;
  readonly PUBLIC_FIREBASE_APP_ID?: string;
  readonly PUBLIC_FIREBASE_VAPID_KEY?: string;
  readonly PUBLIC_FIREBASE_USE_EMULATORS?: string;
  readonly PUBLIC_ORGANIZATION_OPERATIONS?: string;
  readonly PUBLIC_MCP_AUTH_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  __1907ApplyTheme?: (mode: string) => void;
  __1907OrganizationRevalidate?: () => void;
  __1907InterestDelay?: {
    hold: Partial<Record<import('./scripts/interest-test-delay').InterestDelayPoint, boolean>>;
    fail?: Partial<Record<import('./scripts/interest-test-delay').InterestDelayPoint, boolean>>;
    waiting: Partial<Record<import('./scripts/interest-test-delay').InterestDelayPoint, number>>;
    release: (point: import('./scripts/interest-test-delay').InterestDelayPoint) => void;
    releaseOne: (point: import('./scripts/interest-test-delay').InterestDelayPoint) => void;
  };
  __1907OrganizationAccessDelay?: {
    holdChecks: boolean;
    checkWaiting: boolean;
    releaseChecks: () => void;
  };
  __1907OrganizationEvidenceDelay?: {
    holdReads: boolean;
    holdWrites: boolean;
    holdTargetWrites: boolean;
    holdTargetResponses: boolean;
    readWaiting: boolean;
    writeWaiting: boolean;
    targetWriteWaiting: boolean;
    targetResponseWaiting: boolean;
    releaseReads: () => void;
    releaseWrites: () => void;
    releaseTargetWrites: () => void;
      releaseTargetResponses: () => void;
      /** Remaining simulated transport failures per fault point (emulator builds only). */
      faults: Partial<
        Record<
          | 'evidenceAppendBefore'
          | 'evidenceAppendAfter'
          | 'targetWriteBefore'
          | 'targetWriteAfter'
          | 'evidenceRead'
          | 'targetRead'
          | 'auditRead',
          number
        >
      >;
  };
  __1907AuthSession?: {
    configured: boolean;
    signedIn: boolean;
    role: string | null;
    displayName: string | null;
    status?: string;
    error?: string | null;
  };
}
