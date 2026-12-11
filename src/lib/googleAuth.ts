import { GoogleAuthProvider, signInWithPopup, User, browserPopupRedirectResolver } from 'firebase/auth';
import { auth } from '../firebase';

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/spreadsheets');
provider.addScope('https://www.googleapis.com/auth/drive.file');
provider.setCustomParameters({
  prompt: 'consent select_account'
});

let cachedAccessToken: string | null = null;
let isSigningIn = false;

export const getCachedAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  if (isSigningIn) {
    throw new Error('Google sign-in popup is already open. Please finish or close it and try again.');
  }
  try {
    isSigningIn = true;

    if (!auth) {
      throw new Error('Firebase Auth instance is not initialized yet');
    }

    const result = await Promise.race([
      signInWithPopup(auth, provider, browserPopupRedirectResolver),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          const timeoutErr: any = new Error('Google OAuth popup timed out or was blocked by the browser.');
          timeoutErr.code = 'auth/popup-timeout';
          reject(timeoutErr);
        }, 90000)
      )
    ]);

    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to get Google Sheets access token from Firebase Auth.');
    }

    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    console.error('Sign in error:', error);
    const code = String(error?.code || '');
    if (code === 'auth/popup-blocked') {
      throw new Error('Google OAuth popup was blocked by your browser. Please allow popups for this site and retry.');
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Google OAuth popup was closed before granting Google Sheets permission.');
    }
    if (code === 'auth/popup-timeout') {
      throw new Error('Google OAuth popup timed out or was blocked. Allow popups and try again.');
    }
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const clearAccessToken = () => {
  cachedAccessToken = null;
};
