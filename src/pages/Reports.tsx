import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, Field, errorMessage, useToast } from '../components/ui';
import type { Mode, ReportExportRow, ReportFormat, ReportScheduleRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant, useSession } from '../hooks/useSession';
import { now as clockNow } from '../lib/clock';
import { dayKey, dayMonth, dayMonthTime } from '../lib/dates';
import { downloadBlob, printHtml } from '../lib/files';
import { count } from '../lib/money';
import { templateById } from '../services/reportData';
import type { ReportTemplate, TemplateId } from '../services/reportData';
import { FORMAT_CHIP, FORMAT_LABEL } from '../services/reportFiles';
import type { ReportFile } from '../services/reportFiles';
import { listSchedules, runLabel, scheduleTiming } from '../services/reportSchedules';
import { accountants, defaultPeriodChoice, downloadExport, generateReport, periodChoices, recentExports, reportAccess, resolvePeriod } from '../services/reports';
import type { ReportActor } from '../services/reports';
import { merchantOutlets } from '../services/transactions';
import { ScheduleDialog } from './ReportDialogs';

const SUBTITLE = 'Business payment reports for you and your accountant';
const FORMATS: ReportFormat[] = ['pdf', 'xlsx', 'csv'];
const CUT_OFF_NOTE = 'Figures come from partner confirmations received up to the time you generate. Each report states its data cut-off.';
const SCHEDULED_BY = 'Scheduled report';

/** CSV and Excel download; a PDF opens the print window, where the person chooses Save as PDF. */
function deliver(file: ReportFile): void {
  if (file.html) printHtml(file.html);
  else if (file.blob) downloadBlob(file.fileName, file.blob);
}

const deliveredMessage = (format: ReportFormat, name: string): string =>
  format === 'pdf' ? `Choose "Save as PDF" in the print window to keep ${name}.` : `Downloaded ${name}.`;

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <>
      <Topbar title="Reports" subtitle={SUBTITLE} />
      <main className="page">
        <section className="card">
          <EmptyState title={title}>{children}</EmptyState>
        </section>
      </main>
    </>
  );
}

function TemplateCards({ templates, selected, onSelect }: { templates: readonly ReportTemplate[]; selected: TemplateId; onSelect: (id: TemplateId) => void }) {
  return (
    <section className="stack" style={{ gap: 14 }} aria-labelledby="templates-title">
      <h2 id="templates-title" className="card-title">
        Report templates
      </h2>
      <div className="template-grid">
        {templates.map((t) => (
          <button key={t.id} type="button" className="template-card" aria-pressed={t.id === selected} onClick={() => onSelect(t.id)}>
            <span className="template-name">{t.name}</span>
            <span className="template-desc">{t.description}</span>
            <span className="template-audience">{t.audience}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

type GenerateProps = { template: ReportTemplate; merchantId: number; mode: Mode; actor: ReportActor; outletLimit: number | null };

function GeneratePanel({ template, merchantId, mode, actor, outletLimit }: GenerateProps) {
  const toast = useToast();
  const now = useNow();
  const today = dayKey(now);
  const outlets = useQuery(() => merchantOutlets(merchantId), [merchantId]);
  const hasAccountant = useQuery(() => accountants(merchantId).some((a) => a.name !== actor.name), [merchantId, actor.name]);
  const [period, setPeriod] = useState(() => defaultPeriodChoice(now));
  const [custom, setCustom] = useState({ from: `${today.slice(0, 8)}01`, to: today });
  const [outlet, setOutlet] = useState('');
  const [format, setFormat] = useState<ReportFormat>('pdf');
  const [emailCopy, setEmailCopy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canEmail = mode === 'live' && hasAccountant;
  const shownOutlets = outletLimit === null ? outlets : outlets.filter((o) => o.id === outletLimit);
  const outletLocked = !template.byOutlet || outletLimit !== null;

  const generate = (): void => {
    setError(null);
    try {
      const at = clockNow();
      const chosen = resolvePeriod(period, at, custom);
      const outletId = template.byOutlet && outlet ? Number(outlet) : null;
      const result = generateReport({ merchantId, templateId: template.id, period: chosen, outletId, mode, format, emailAccountant: canEmail && emailCopy }, actor, at);
      deliver(result.file);
      const copy = result.emailedTo.length ? ` A copy was emailed to ${result.emailedTo.join(' and ')}.` : '';
      toast.show(`${deliveredMessage(format, result.report.name)}${copy}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <section className="card card-pad stack generate-panel" style={{ gap: 18 }} aria-labelledby="generate-title">
      <div className="stack" style={{ gap: 2 }}>
        <h2 id="generate-title" className="card-title" style={{ fontSize: 18 }}>
          Generate report
        </h2>
        <p className="small muted">{template.name}</p>
      </div>
      <Field label="Period">
        {(id) => (
          <select id={id} className="select" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {periodChoices(now).map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      {period === 'custom' ? (
        <div className="form-pair">
          <Field label="From">
            {(id) => <input id={id} type="date" className="input" max={today} value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />}
          </Field>
          <Field label="To">
            {(id) => <input id={id} type="date" className="input" max={today} value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />}
          </Field>
        </div>
      ) : null}
      <Field label="Outlets" hint={!template.byOutlet ? 'This report covers the whole business.' : outletLimit !== null ? 'Your role covers your own outlet.' : undefined}>
        {(id, describedBy) => (
          <select
            id={id}
            className="select"
            aria-describedby={describedBy}
            disabled={outletLocked}
            value={outletLimit !== null ? String(outletLimit) : template.byOutlet ? outlet : ''}
            onChange={(e) => setOutlet(e.target.value)}
          >
            {!template.byOutlet ? <option value="">Whole business</option> : null}
            {template.byOutlet && outletLimit === null ? <option value="">All outlets ({outlets.length})</option> : null}
            {template.byOutlet
              ? shownOutlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))
              : null}
          </select>
        )}
      </Field>
      <fieldset className="stack fieldset" style={{ gap: 8 }}>
        <legend className="fieldset-label">Format</legend>
        <div className="format-options">
          {FORMATS.map((f) => (
            <label key={f} className={`format-option${format === f ? ' is-on' : ''}`}>
              <input type="radio" name="report-format" value={f} checked={format === f} onChange={() => setFormat(f)} />
              {FORMAT_LABEL[f]}
            </label>
          ))}
        </div>
      </fieldset>
      {canEmail ? (
        <label className="check">
          <input type="checkbox" checked={emailCopy} onChange={(e) => setEmailCopy(e.target.checked)} />
          <span>Email a copy to my accountant</span>
        </label>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="btn btn-primary btn-lg btn-block" onClick={generate}>
        Generate
      </button>
      <p className="tiny muted">{CUT_OFF_NOTE}</p>
    </section>
  );
}

function ScheduleRow({ schedule, onEdit }: { schedule: ReportScheduleRow; onEdit: (() => void) | null }) {
  const template = templateById(schedule.template);
  const outlet = useQuery(() => (schedule.outlet_id ? merchantOutlets(schedule.merchant_id).find((o) => o.id === schedule.outlet_id)?.name ?? null : null), [schedule.outlet_id, schedule.merchant_id]);
  const content = (
    <>
      <span className="stack" style={{ gap: 2, minWidth: 0 }}>
        <span className="strong">{template?.name ?? schedule.template}</span>
        <span className="small muted">
          {scheduleTiming(schedule.frequency)}
          {outlet ? ` · ${outlet}` : ''} · {FORMAT_LABEL[schedule.format]} · to {schedule.recipients}
        </span>
      </span>
      <span className="stack nowrap" style={{ gap: 2, alignItems: 'flex-end', textAlign: 'right' }}>
        {schedule.active ? (
          <>
            <span className="small muted">Next run</span>
            <span className="small strong">{runLabel(schedule.next_run_at)}</span>
          </>
        ) : (
          <Badge tone="neutral">Paused</Badge>
        )}
      </span>
    </>
  );
  return (
    <li>
      {onEdit ? (
        <button type="button" className="list-row" onClick={onEdit} aria-label={`Edit schedule: ${template?.name ?? schedule.template}`}>
          {content}
        </button>
      ) : (
        <div className="list-row">{content}</div>
      )}
    </li>
  );
}

function exportMeta(row: ReportExportRow): string {
  const size = row.pages ? `${count(row.pages)} ${row.pages === 1 ? 'page' : 'pages'}` : `${count(row.row_count)} ${row.row_count === 1 ? 'row' : 'rows'}`;
  if (row.created_by === SCHEDULED_BY) return `Generated ${dayMonthTime(row.created_at)} · ${size}`;
  return `Generated by ${row.created_by} · ${dayMonth(row.created_at)} · ${size}`;
}

function ExportsCard({ exports, onDownload }: { exports: ReportExportRow[]; onDownload: (row: ReportExportRow) => void }) {
  return (
    <section className="card" aria-labelledby="exports-title">
      <div className="card-head">
        <h2 id="exports-title" className="card-title">
          Recent exports
        </h2>
      </div>
      {exports.length === 0 ? (
        <EmptyState title="No exports yet">
          <p className="small">Reports you generate appear here, so you can download them again.</p>
        </EmptyState>
      ) : (
        <ul className="list-rows">
          {exports.map((row) => (
            <li key={row.id} className="list-row">
              <span className="row" style={{ gap: 12, minWidth: 0 }}>
                <span className="file-chip" aria-hidden="true">
                  {FORMAT_CHIP[row.format]}
                </span>
                <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                  <span className="strong ellipsis">{row.name}</span>
                  <span className="small muted">{exportMeta(row)}</span>
                </span>
              </span>
              <button type="button" className="btn btn-sm icon-btn" aria-label={`Download ${row.name}`} title="Download again" onClick={() => onDownload(row)}>
                <Icon name="download" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Editing = { schedule: ReportScheduleRow | null } | null;

export function Reports() {
  const { merchant, membership, user, mode } = useMerchant();
  const { setMode } = useSession();
  const toast = useToast();
  const actor: ReportActor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  const rights = reportAccess(membership, mode);
  const allowedIds = rights.templates.map((t) => t.id);
  const [picked, setPicked] = useState<TemplateId>('recon');
  const selected = allowedIds.includes(picked) ? picked : allowedIds[0];
  const [editing, setEditing] = useState<Editing>(null);
  const businessWide = rights.allowed && rights.outletId === null;
  const schedules = useQuery(() => (businessWide ? listSchedules(merchant.id) : []), [merchant.id, businessWide]);
  const exports = useQuery(() => (rights.allowed ? recentExports(merchant.id, mode, rights.outletId) : []), [merchant.id, mode, rights.allowed, rights.outletId]);
  const closeDialog = useCallback(() => setEditing(null), []);

  if (!rights.allowed || !selected) {
    return (
      <Notice title={membership?.role === 'developer' ? 'Live reports are for the business team' : 'Your role cannot export reports'}>
        {membership?.role === 'developer' ? (
          <>
            <p className="small">Switch to Test to build reports from your test payments.</p>
            <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={() => setMode('test')}>
              Switch to Test
            </button>
          </>
        ) : (
          <p className="small">Ask an owner if you need a report.</p>
        )}
      </Notice>
    );
  }

  const template = rights.templates.find((t) => t.id === selected) as ReportTemplate;
  const download = (row: ReportExportRow): void => {
    try {
      deliver(downloadExport(row.id, merchant.id, actor, mode));
      toast.show(deliveredMessage(row.format, row.name));
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const done = (message: string): void => {
    setEditing(null);
    toast.show(message);
  };

  return (
    <>
      <Topbar title="Reports" subtitle={SUBTITLE} />
      <main className="page" style={{ gap: 20 }}>
        {mode === 'test' ? (
          <div className="notice" role="note">
            Test mode: reports are built from test payments only. No real money moved.
          </div>
        ) : null}
        <div className="reports-top">
          <TemplateCards templates={rights.templates} selected={selected} onSelect={setPicked} />
          <GeneratePanel template={template} merchantId={merchant.id} mode={mode} actor={actor} outletLimit={rights.outletId} />
        </div>
        <div className={businessWide ? 'reports-bottom' : 'stack'}>
          {businessWide ? (
            <section className="card" aria-labelledby="schedules-title">
              <div className="spread card-head">
                <h2 id="schedules-title" className="card-title">
                  Scheduled reports
                </h2>
                {rights.canSchedule ? (
                  <button type="button" className="btn btn-sm" onClick={() => setEditing({ schedule: null })}>
                    New schedule
                  </button>
                ) : null}
              </div>
              {mode === 'test' ? <p className="small muted card-note">Schedules always send live reports.</p> : null}
              {schedules.length === 0 ? (
                <EmptyState title="No scheduled reports">
                  <p className="small">Send a report to your team or accountant every day, week or month.</p>
                </EmptyState>
              ) : (
                <ul className="list-rows">
                  {schedules.map((s) => (
                    <ScheduleRow key={s.id} schedule={s} onEdit={rights.canSchedule ? () => setEditing({ schedule: s }) : null} />
                  ))}
                </ul>
              )}
            </section>
          ) : null}
          <ExportsCard exports={exports} onDownload={download} />
        </div>
      </main>
      {editing ? (
        <ScheduleDialog
          merchantId={merchant.id}
          actor={actor}
          selfEmail={user.email}
          schedule={editing.schedule}
          templates={rights.templates}
          defaultTemplate={selected}
          onClose={closeDialog}
          onDone={done}
        />
      ) : null}
    </>
  );
}
