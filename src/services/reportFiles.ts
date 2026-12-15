import type { Mode, ReportFormat } from '../db/types';
import { shortDate, time24 } from '../lib/dates';
import { csvAmount, toCsv } from '../lib/files';
import { cedis, count, percent } from '../lib/money';
import { buildXlsx } from '../lib/xlsx';
import type { XlsxCell, XlsxKind, XlsxSheet } from '../lib/xlsx';
import type { ColumnKind, ReportCell, ReportSection, ReportTemplate } from './reportData';

/** A report's period: day keys, both ends included. */
export interface Period {
  start: string;
  end: string;
  label: string;
}

/** A built report, ready to be written as a file. */
export interface Report {
  template: ReportTemplate;
  name: string;
  merchantName: string;
  outletName: string | null;
  period: Period;
  /** The data cut-off: nothing after this time is in the report. */
  cutoff: string;
  mode: Mode;
  generatedBy: string;
  sections: ReportSection[];
  payments: number;
}

export interface ReportFile {
  fileName: string;
  format: ReportFormat;
  /** CSV and Excel are downloaded. */
  blob: Blob | null;
  /** PDF is printed from this page; the person chooses "Save as PDF". */
  html: string | null;
}

export const FORMAT_LABEL: Record<ReportFormat, string> = { pdf: 'PDF', xlsx: 'Excel', csv: 'CSV' };
export const FORMAT_CHIP: Record<ReportFormat, string> = { pdf: 'PDF', xlsx: 'XLSX', csv: 'CSV' };
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Table rows that fit on one printed A4 page, with headings. */
const ROWS_PER_PAGE = 42;
const HEADER_LINES = 12;
const SECTION_LINES = 4;
const WIDTH_SAMPLE = 200;

const cutoffText = (report: Report): string => `${shortDate(report.cutoff)}, ${time24(report.cutoff)}`;
const outletText = (report: Report): string => (report.template.byOutlet ? (report.outletName ?? 'All outlets') : 'Whole business');
const printed = (report: Report): ReportSection[] => report.sections.filter((s) => !s.detail);

/** Rows in the file (or printed pages for a PDF), as shown under Recent exports. */
export function fileStats(report: Report, format: ReportFormat): { rows: number; pages: number | null } {
  if (format === 'csv') return { rows: report.sections[0]?.rows.length ?? 0, pages: null };
  if (format === 'xlsx') return { rows: report.sections.reduce((n, s) => n + s.rows.length, 0), pages: null };
  const sections = printed(report);
  const rows = sections.reduce((n, s) => n + s.rows.length, 0);
  const lines = HEADER_LINES + sections.reduce((n, s) => n + SECTION_LINES + Math.max(1, s.rows.length) + (s.total ? 1 : 0), 0);
  return { rows, pages: Math.max(1, Math.ceil(lines / ROWS_PER_PAGE)) };
}

/** "nkabompay-daily-sales-osu-2026-11-01-to-2026-11-30.csv" */
export function reportFileName(report: Report, format: ReportFormat): string {
  const slug = [report.template.short, report.outletName ?? ''].join(' ').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const dates = report.period.start === report.period.end ? report.period.start : `${report.period.start}-to-${report.period.end}`;
  const test = report.mode === 'test' ? '-test' : '';
  return `nkabompay-${slug}-${dates}${test}.${format}`;
}

function csvHeader(label: string, kind: ColumnKind): string {
  if (kind === 'money') return `${label} (GHS)`;
  if (kind === 'percent') return `${label} (%)`;
  return label;
}

function csvValue(cell: ReportCell, kind: ColumnKind): string | number | null {
  if (cell === null || cell === '') return null;
  if (typeof cell === 'string') return cell;
  if (kind === 'money') {
    // Negative amounts go out as numbers, so the formula guard does not prefix them.
    return cell < 0 ? Number((cell / 100).toFixed(2)) : csvAmount(cell);
  }
  if (kind === 'percent') return (cell * 100).toFixed(1);
  return cell;
}

/** The report's first table as CSV, with a total row when there is one. */
export function reportCsv(report: Report): string {
  const section = report.sections[0];
  const kinds = section.columns.map((c) => c.kind);
  const rows = [...section.rows, ...(section.total ? [section.total] : [])].map((row) => row.map((cell, i) => csvValue(cell, kinds[i])));
  return toCsv(section.columns.map((c) => csvHeader(c.label, c.kind)), rows);
}

function xlsxCell(cell: ReportCell, kind: ColumnKind, bold = false): XlsxCell {
  if (cell === null || typeof cell === 'string') return { value: cell, kind: 'text', bold };
  const value = kind === 'money' ? cell / 100 : cell;
  const xlsxKind: XlsxKind = kind === 'text' ? 'count' : kind;
  return { value, kind: xlsxKind, bold };
}

function columnWidths(section: ReportSection): number[] {
  return section.columns.map((column, i) => {
    let longest = column.label.length;
    for (const row of section.rows.slice(0, WIDTH_SAMPLE)) {
      const cell = row[i];
      longest = Math.max(longest, cell === null ? 0 : String(cell).length + (typeof cell === 'number' ? 4 : 0));
    }
    return Math.min(48, Math.max(10, longest + 2));
  });
}

function sectionSheet(section: ReportSection): XlsxSheet {
  const kinds = section.columns.map((c) => c.kind);
  const header = section.columns.map((c): XlsxCell => ({ value: c.kind === 'money' ? `${c.label} (GH₵)` : c.label, kind: 'text', bold: true }));
  const body = section.rows.map((row) => row.map((cell, i) => xlsxCell(cell, kinds[i])));
  const total = section.total ? [section.total.map((cell, i) => xlsxCell(cell, kinds[i], true))] : [];
  const empty = section.rows.length === 0 ? [[{ value: section.empty, kind: 'text' as const }]] : [];
  return { name: section.name, rows: [header, ...body, ...total, ...empty], widths: columnWidths(section), freezeHeader: true };
}

function aboutSheet(report: Report): XlsxSheet {
  const pairs: [string, string][] = [
    ['Report', report.name],
    ['Template', report.template.name],
    ['Business', report.merchantName],
    ['Period', `${report.period.label} (${report.period.start} to ${report.period.end})`],
    ['Outlets', outletText(report)],
    ['Data cut-off', cutoffText(report)],
    ['Generated by', report.generatedBy],
    ['Data', report.mode === 'test' ? 'Test mode: no real money moved' : 'Live payments'],
    ['Amounts', 'Ghana cedis (GH₵)'],
    ['Note', 'Figures come from partner confirmations received up to the data cut-off.'],
  ];
  return { name: 'About this report', rows: pairs.map(([k, v]) => [{ value: k, kind: 'text', bold: true }, { value: v, kind: 'text' }]), widths: [16, 70] };
}

/** One sheet per table, then a sheet that says what the report covers. */
export function reportWorkbook(report: Report): Uint8Array {
  return buildXlsx([...report.sections.map(sectionSheet), aboutSheet(report)]);
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

function printedValue(cell: ReportCell, kind: ColumnKind): string {
  if (cell === null || cell === '') return '';
  if (typeof cell === 'string') return cell;
  if (kind === 'money') return cedis(cell);
  if (kind === 'percent') return percent(cell);
  return count(cell);
}

function tableHtml(section: ReportSection): string {
  const kinds = section.columns.map((c) => c.kind);
  const cls = (kind: ColumnKind): string => (kind === 'text' ? '' : ' class="num"');
  const row = (cells: readonly ReportCell[]): string => cells.map((cell, i) => `<td${cls(kinds[i])}>${escapeHtml(printedValue(cell, kinds[i]))}</td>`).join('');
  const head = section.columns.map((c) => `<th${cls(c.kind)}>${escapeHtml(c.label)}</th>`).join('');
  const body = section.rows.map((r) => `<tr>${row(r)}</tr>`).join('');
  const total = section.total ? `<tr class="total">${row(section.total)}</tr>` : '';
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}${total}</tbody></table>`;
}

function sectionHtml(section: ReportSection): string {
  const title = `<h2>${escapeHtml(section.name)}</h2>`;
  if (section.detail) {
    return `${title}<p class="muted">The ${count(section.rows.length)} rows of this table are in the Excel version of this report.</p>`;
  }
  if (section.rows.length === 0) return `${title}<p class="muted">${escapeHtml(section.empty)}</p>`;
  return title + tableHtml(section);
}

const PRINT_STYLE = `@page { size: A4; margin: 14mm; }
* { box-sizing: border-box; }
body { margin: 0; font: 10px/1.45 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #0e1726; }
header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0b6e4f; padding-bottom: 10px; margin-bottom: 14px; }
.brand { font-weight: 700; font-size: 14px; color: #0b6e4f; }
.muted { color: #586174; }
h1 { font-size: 18px; margin: 0 0 8px; }
h2 { font-size: 12px; margin: 18px 0 6px; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 14px; margin: 0 0 8px; }
dt { color: #586174; }
dd { margin: 0; }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th { text-align: left; font-weight: 600; color: #3e4c63; border-bottom: 1px solid #d0d5dd; padding: 4px 6px; }
td { border-bottom: 1px solid #eef0f3; padding: 4px 6px; vertical-align: top; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
tr.total td { font-weight: 600; border-top: 1px solid #d0d5dd; }
.test { display: inline-block; background: #fef0c7; color: #93370d; padding: 1px 6px; border-radius: 4px; font-weight: 600; }
footer { margin-top: 20px; padding-top: 8px; border-top: 1px solid #e4e7ec; color: #586174; }`;

/** The printable page behind a PDF export. Every value is escaped. */
export function reportHtml(report: Report): string {
  const meta: [string, string][] = [
    ['Report', report.template.name],
    ['Period', report.period.label],
    ['Outlets', outletText(report)],
    ['Generated by', report.generatedBy],
    ['Amounts', 'Ghana cedis (GH₵)'],
  ];
  const test = report.mode === 'test' ? ' <span class="test">Test data</span>' : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(report.name)}</title><style>${PRINT_STYLE}</style></head><body>
<header><div><div class="brand">NkabomPay</div><div class="muted">${escapeHtml(report.merchantName)}</div></div><div class="muted">Data cut-off ${escapeHtml(cutoffText(report))}${test}</div></header>
<h1>${escapeHtml(report.name)}</h1>
<dl>${meta.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>
${report.sections.map(sectionHtml).join('\n')}
<footer>Figures come from partner confirmations received up to the data cut-off. NkabomPay is not a bank. Payments are processed by a licensed PSP partner and settled by your partner bank.</footer>
</body></html>`;
}

/** Writes the report in the chosen format. */
export function renderReport(report: Report, format: ReportFormat): ReportFile {
  const fileName = reportFileName(report, format);
  if (format === 'pdf') return { fileName, format, blob: null, html: reportHtml(report) };
  if (format === 'xlsx') return { fileName, format, blob: new Blob([reportWorkbook(report) as BlobPart], { type: XLSX_TYPE }), html: null };
  return { fileName, format, blob: new Blob(['﻿', reportCsv(report)], { type: 'text/csv;charset=utf-8' }), html: null };
}
