export interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

function read(name: string): string {
  const value = import.meta.env[name];
  return typeof value === 'string' ? value.trim() : '';
}

/** Public web-app config. Safe to expose in the browser when domain-restricted. */
export function getFirebasePublicConfig(): FirebasePublicConfig | null {
  const config: FirebasePublicConfig = {
    apiKey: read('PUBLIC_FIREBASE_API_KEY'),
    authDomain: read('PUBLIC_FIREBASE_AUTH_DOMAIN'),
    projectId: read('PUBLIC_FIREBASE_PROJECT_ID'),
    storageBucket: read('PUBLIC_FIREBASE_STORAGE_BUCKET'),
    messagingSenderId: read('PUBLIC_FIREBASE_MESSAGING_SENDER_ID'),
    appId: read('PUBLIC_FIREBASE_APP_ID'),
  };

  if (!config.apiKey || !config.authDomain || !config.projectId || !config.appId) {
    return null;
  }

  return config;
}

export function isFirebaseConfigured(): boolean {
  return getFirebasePublicConfig() !== null;
}

export function shouldUseFirebaseEmulators(): boolean {
  return import.meta.env.PUBLIC_FIREBASE_USE_EMULATORS === 'true';
}
