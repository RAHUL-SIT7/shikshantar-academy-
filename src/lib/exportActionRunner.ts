export interface ExportFeedback {
  type: 'success' | 'error';
  message: string;
  action?: 'excel' | 'classPdf' | 'studentPdf';
}

export interface GuardedExportCallbacks {
  isLocked: () => boolean;
  setLoading: (loading: boolean) => void;
  setFeedback: (feedback: ExportFeedback | null) => void;
}

/**
 * Coordinates async export actions (Class Excel, Class PDF, Report Card PDF)
 * with strict duplicate-click prevention, visible loading/error/success feedback,
 * and guaranteed state restoration in `finally`.
 */
export async function runGuardedExportAction(
  callbacks: GuardedExportCallbacks,
  work: () => Promise<string>,
  errorPrefix: string,
  actionType?: 'excel' | 'classPdf' | 'studentPdf'
): Promise<boolean> {
  if (callbacks.isLocked()) {
    return false;
  }

  callbacks.setLoading(true);
  callbacks.setFeedback(null);

  try {
    const successMessage = await work();
    callbacks.setFeedback({
      type: 'success',
      message: successMessage,
      action: actionType,
    });
    return true;
  } catch (err: any) {
    const detail = err?.message ? String(err.message) : 'Unexpected error. Please retry.';
    callbacks.setFeedback({
      type: 'error',
      message: `${errorPrefix}: ${detail}`,
      action: actionType,
    });
    return false;
  } finally {
    callbacks.setLoading(false);
  }
}
