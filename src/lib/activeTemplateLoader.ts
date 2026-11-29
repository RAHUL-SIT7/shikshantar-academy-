import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';

/**
 * Read-only loader for the active report card template (`settings/result_template`).
 * Kept isolated from ViewManageTab so view components never import Firestore SDK primitives directly.
 */
export async function fetchActiveResultTemplateReadOnly(): Promise<{ exists: boolean; data: any }> {
  const snap = await getDoc(doc(db, 'settings', 'result_template'));
  return {
    exists: snap.exists(),
    data: snap.exists() ? snap.data() : null,
  };
}
