/** Saves a file to the person's downloads folder. */
export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves a data URL (such as a PNG from a canvas) as a file. */
export async function downloadDataUrl(fileName: string, dataUrl: string): Promise<void> {
  const blob = await (await fetch(dataUrl)).blob();
  downloadBlob(fileName, blob);
}

/** Copies text to the clipboard. Resolves false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const PRINT_CLEANUP_MS = 60_000;

/**
 * Prints a standalone HTML document through a hidden frame, so no popup window
 * is needed. The caller must escape any text it puts into the document.
 */
export function printHtml(html: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  // No scripts run inside the printed page; same origin lets this page call print() on it.
  frame.setAttribute('sandbox', 'allow-modals allow-same-origin');
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), PRINT_CLEANUP_MS);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

type Cell = string | number | null | undefined;

/**
 * Quotes one CSV cell. Cells that start with = + - @ are prefixed with an
 * apostrophe so spreadsheet apps never run them as formulas.
 */
export function csvCell(value: Cell): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A CSV document with a header row. Uses CRLF line endings, which every spreadsheet app reads. */
export function toCsv(header: readonly string[], rows: readonly (readonly Cell[])[]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** Downloads CSV text with a byte order mark so Excel shows "GH₵" and names correctly. */
export function downloadCsv(fileName: string, csv: string): void {
  downloadBlob(fileName, new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
}

/** Pesewas as a plain decimal for spreadsheets: 24500 becomes "245.00". */
export function csvAmount(pesewas: number): string {
  return (pesewas / 100).toFixed(2);
}
