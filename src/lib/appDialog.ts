export interface AppAlertOptions {
  title?: string;
  variant?: 'info' | 'success' | 'warning' | 'error';
  confirmText?: string;
}

export interface AppConfirmOptions {
  title?: string;
  variant?: 'danger' | 'warning' | 'primary';
  confirmText?: string;
  cancelText?: string;
}

export interface AppDialogRequest {
  id: string;
  type: 'alert' | 'confirm';
  title: string;
  message: string;
  variant: 'info' | 'success' | 'warning' | 'error' | 'danger' | 'primary';
  confirmText: string;
  cancelText?: string;
  resolve: (confirmed: boolean) => void;
}

type DialogListener = (request: AppDialogRequest | null) => void;

let activeListener: DialogListener | null = null;
const queue: AppDialogRequest[] = [];
let currentRequest: AppDialogRequest | null = null;

function notifyNext() {
  if (currentRequest || queue.length === 0) {
    if (!currentRequest && activeListener) {
      activeListener(null);
    }
    return;
  }
  currentRequest = queue.shift() || null;
  if (activeListener) {
    activeListener(currentRequest);
  }
}

export function subscribeAppDialog(listener: DialogListener): () => void {
  activeListener = listener;
  listener(currentRequest);
  return () => {
    if (activeListener === listener) {
      activeListener = null;
    }
  };
}

export function resolveCurrentAppDialog(confirmed: boolean) {
  if (!currentRequest) return;
  const req = currentRequest;
  currentRequest = null;
  req.resolve(confirmed);
  notifyNext();
}

function inferAlertVariant(message: string): 'info' | 'success' | 'warning' | 'error' {
  const lower = message.toLowerCase();
  if (
    lower.includes('fail') ||
    lower.includes('error') ||
    lower.includes('blocked') ||
    lower.includes('denied') ||
    lower.includes('invalid') ||
    lower.includes('could not')
  ) {
    return 'error';
  }
  if (lower.includes('success') || lower.includes('saved') || lower.includes('approved') || lower.includes('exported')) {
    return 'success';
  }
  if (lower.includes('please') || lower.includes('required') || lower.includes('warning') || lower.includes('must')) {
    return 'warning';
  }
  return 'info';
}

function inferAlertTitle(variant: 'info' | 'success' | 'warning' | 'error'): string {
  switch (variant) {
    case 'error':
      return 'Action Could Not Be Completed';
    case 'success':
      return 'Operation Completed';
    case 'warning':
      return 'Attention Required';
    default:
      return 'Portal Notification';
  }
}

export function showAppAlert(message: string, options?: AppAlertOptions): Promise<boolean> {
  const cleanMsg = String(message ?? '');
  const variant = options?.variant || inferAlertVariant(cleanMsg);
  const title = options?.title || inferAlertTitle(variant);
  return new Promise<boolean>((resolve) => {
    queue.push({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type: 'alert',
      title,
      message: cleanMsg,
      variant,
      confirmText: options?.confirmText || 'OK',
      resolve,
    });
    notifyNext();
  });
}

export function showAppConfirm(message: string, options?: AppConfirmOptions): Promise<boolean> {
  const cleanMsg = String(message ?? '');
  const lower = cleanMsg.toLowerCase();
  const isDestructive =
    lower.includes('delete') ||
    lower.includes('remove') ||
    lower.includes('unpublish') ||
    lower.includes('reset') ||
    lower.includes('overwrite') ||
    lower.includes('discard');
  const variant = options?.variant || (isDestructive ? 'danger' : 'primary');
  const defaultTitle = isDestructive ? 'Confirm Action' : 'Please Confirm';
  const defaultConfirmText = lower.includes('delete')
    ? 'Delete'
    : lower.includes('remove')
    ? 'Remove'
    : lower.includes('promote')
    ? 'Confirm Promotion'
    : lower.includes('overwrite')
    ? 'Overwrite'
    : lower.includes('restore')
    ? 'Restore Default'
    : 'Confirm';

  return new Promise<boolean>((resolve) => {
    queue.push({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type: 'confirm',
      title: options?.title || defaultTitle,
      message: cleanMsg,
      variant,
      confirmText: options?.confirmText || defaultConfirmText,
      cancelText: options?.cancelText || 'Cancel',
      resolve,
    });
    notifyNext();
  });
}
