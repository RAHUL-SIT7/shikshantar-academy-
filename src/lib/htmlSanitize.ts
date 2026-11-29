/**
 * Shared HTML Escaping & CSV Formula Injection Neutralization Utilities
 * Used across printable documents, receipts, ledgers, and CSV exports.
 */

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel cells starting with =, +, -, @, \t, \r)
 * and safely double-quotes the cell value.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = String(value ?? '').replace(/\0/g, '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}
