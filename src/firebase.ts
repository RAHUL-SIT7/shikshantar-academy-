import { initializeApp, getApps, getApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } from 'firebase/app-check';
import { 
  initializeAuth, 
  browserLocalPersistence, 
  browserSessionPersistence, 
  inMemoryPersistence, 
  browserPopupRedirectResolver, 
  getAuth,
  connectAuthEmulator
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  type Firestore
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfigImport from '../firebase-applet-config.json';

const isBrowser = typeof window !== 'undefined';
const isLocalhost = isBrowser && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
const isNodeEnv = !isBrowser && typeof process !== 'undefined' && Boolean(process.env);

const viteEnv = ((import.meta as any).env || {}) as Record<string, string | undefined>;
const emulatorFirestoreHost = (isNodeEnv || isLocalhost)
  ? ((typeof process !== 'undefined' ? process.env?.FIRESTORE_EMULATOR_HOST : undefined) || (isLocalhost ? viteEnv.VITE_FIRESTORE_EMULATOR_HOST : undefined))
  : undefined;
const emulatorAuthHost = (isNodeEnv || isLocalhost)
  ? ((typeof process !== 'undefined' ? process.env?.FIREBASE_AUTH_EMULATOR_HOST : undefined) || (isLocalhost ? viteEnv.VITE_FIREBASE_AUTH_EMULATOR_HOST : undefined))
  : undefined;
const emulatorProject = (isNodeEnv && typeof process !== 'undefined' ? process.env?.GCLOUD_PROJECT : undefined)
  || (isLocalhost ? viteEnv.VITE_FIREBASE_EMULATOR_PROJECT_ID : undefined);

const isEmulator = Boolean(emulatorFirestoreHost || emulatorAuthHost);
const effectiveProjectId = isEmulator ? (emulatorProject || 'demo-shikshantar-test') : firebaseConfigImport.projectId;
const effectiveDatabaseId = isEmulator ? '(default)' : firebaseConfigImport.firestoreDatabaseId;

export const firebaseConfig = {
  apiKey: firebaseConfigImport.apiKey,
  authDomain: firebaseConfigImport.authDomain,
  projectId: effectiveProjectId,
  storageBucket: firebaseConfigImport.storageBucket,
  messagingSenderId: firebaseConfigImport.messagingSenderId,
  appId: firebaseConfigImport.appId,
  measurementId: firebaseConfigImport.measurementId || '',
  firestoreDatabaseId: effectiveDatabaseId
};

export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

if (isBrowser && !isEmulator) {
  const clientEnv = (import.meta as any).env || {};
  const enterpriseKey = (clientEnv.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY || '').trim();
  const appCheckKey = (clientEnv.VITE_APP_CHECK_SITE_KEY || '').trim();
  try {
    if (enterpriseKey) {
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(enterpriseKey),
        isTokenAutoRefreshEnabled: true
      });
    } else if (appCheckKey) {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(appCheckKey),
        isTokenAutoRefreshEnabled: true
      });
    }
  } catch (err) {
    console.warn('Firebase App Check initialization skipped:', err);
  }
}

export const auth = typeof window !== 'undefined' 
  ? initializeAuth(app, {
      persistence: [browserLocalPersistence, browserSessionPersistence, inMemoryPersistence],
      popupRedirectResolver: browserPopupRedirectResolver
    })
  : getAuth(app);

function createFirestoreInstance(): Firestore {
  if (isBrowser && !isEmulator) {
    try {
      return initializeFirestore(
        app,
        { experimentalForceLongPolling: true },
        firebaseConfig.firestoreDatabaseId
      );
    } catch {
      return getFirestore(app, firebaseConfig.firestoreDatabaseId);
    }
  }
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const db = createFirestoreInstance();
export const storage = getStorage(app);

if (isBrowser && !isEmulator) {
  getDocFromServer(doc(db, 'settings', 'global')).catch((err) => {
    if (err instanceof Error && err.message.includes('the client is offline')) {
      console.warn('Firestore connection check: client appears offline or network is restricted.');
    }
  });
}

if (isEmulator) {
  if (emulatorAuthHost) {
    try {
      connectAuthEmulator(auth, `http://${emulatorAuthHost}`, { disableWarnings: true });
    } catch (_) {}
  }
  if (emulatorFirestoreHost) {
    try {
      const [host, portStr] = emulatorFirestoreHost.split(':');
      connectFirestoreEmulator(db, host || '127.0.0.1', parseInt(portStr || '8085', 10));
    } catch (_) {}
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  if (errInfo.error && errInfo.error.toLowerCase().includes('permissions')) {
    console.warn('Firestore Permission Check: ', JSON.stringify(errInfo));
  } else {
    console.warn('Firestore Error: ', JSON.stringify(errInfo));
  }
  // do not throw to prevent crashing snapshot listeners
}