import { useState } from 'react';
import type { FormEvent } from 'react';
import { Field, Modal, errorMessage } from '../components/ui';
import type { ReportFormat, ReportFrequency, ReportScheduleRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { now } from '../lib/clock';
import { iso } from '../lib/dates';
import { ROLE_LABEL } from '../services/permissions';
import { templateById } from '../services/reportData';
import type { ReportTemplate, TemplateId } from '../services/reportData';
import { FORMAT_LABEL } from '../services/reportFiles';
import {
  FREQUENCY_COVERS,
  FREQUENCY_LABEL,
  deleteSchedule,
  nextRunAfter,
  runLabel,
  saveSchedule,
  scheduleRecipients,
  setScheduleActive,
  validateSchedule,
} from '../services/reportSchedules';
import type { ScheduleErrors, ScheduleInput } from '../services/reportSchedules';
import type { ReportActor } from '../services/reports';
import { merchantOutlets } from '../services/transactions';

const FREQUENCIES: ReportFrequency[] = ['daily', 'weekly', 'monthly'];
const FORMATS: ReportFormat[] = ['pdf', 'xlsx', 'csv'];

type Props = {
  merchantId: number;
  actor: ReportActor;
  selfEmail: string;
  /** The schedule being edited, or null for a new one. */
  schedule: ReportScheduleRow | null;
  templates: readonly ReportTemplate[];
  defaultTemplate: TemplateId;
  onClose: () => void;
  onDone: (message: string) => void;
};

function initialForm(schedule: ReportScheduleRow | null, defaultTemplate: TemplateId, selfEmail: string): ScheduleInput {
  if (!schedule) return { templateId: defaultTemplate, frequency: 'weekly', format: 'pdf', outletId: null, emails: [selfEmail.toLowerCase()] };
  return {
    templateId: schedule.template,
    frequency: schedule.frequency,
    format: schedule.format,
    outletId: schedule.outlet_id,
    emails: schedule.recipient_emails.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
  };
}

export function ScheduleDialog({ merchantId, actor, selfEmail, schedule, templates, defaultTemplate, onClose, onDone }: Props) {
  const recipients = useQuery(() => scheduleRecipients(merchantId), [merchantId]);
  const outlets = useQuery(() => merchantOutlets(merchantId), [merchantId]);
  const [form, setForm] = useState<ScheduleInput>(() => initialForm(schedule, defaultTemplate, selfEmail));
  const [errors, setErrors] = useState<ScheduleErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const template = templateById(form.templateId);
  const set = <K extends keyof ScheduleInput>(key: K, value: ScheduleInput[K]): void => setForm((f) => ({ ...f, [key]: value }));

  const attempt = (action: () => void): void => {
    setFailure(null);
    try {
      action();
    } catch (e) {
      setFailure(errorMessage(e));
    }
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateSchedule(merchantId, form);
    setErrors(found);
    if (Object.keys(found).length) return;
    attempt(() => {
      const at = now();
      saveSchedule(merchantId, form, actor, at, schedule?.id);
      onDone(schedule ? 'Schedule saved.' : `Scheduled. The first report goes out ${runLabel(iso(nextRunAfter(form.frequency, at)))}.`);
    });
  };
  const toggleEmail = (email: string, on: boolean): void => {
    const key = email.toLowerCase();
    setForm((f) => ({ ...f, emails: on ? [...f.emails.filter((e) => e !== key), key] : f.emails.filter((e) => e !== key) }));
  };

  return (
    <Modal
      title={schedule ? 'Edit schedule' : 'New schedule'}
      description="The report is built with the data up to the time it is sent, and emailed to the people you choose."
      onClose={onClose}
      width={540}
    >
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="Report" error={errors.templateId}>
          {(id, describedBy) => (
            <select id={id} className="select" aria-describedby={describedBy} value={form.templateId} onChange={(e) => set('templateId', e.target.value)}>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="form-pair">
          <Field label="How often" error={errors.frequency} hint={FREQUENCY_COVERS[form.frequency]}>
            {(id, describedBy) => (
              <select id={id} className="select" aria-describedby={describedBy} value={form.frequency} onChange={(e) => set('frequency', e.target.value as ReportFrequency)}>
                {FREQUENCIES.map((f) => (
                  <option key={f} value={f}>
                    {FREQUENCY_LABEL[f]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Format" error={errors.format}>
            {(id, describedBy) => (
              <select id={id} className="select" aria-describedby={describedBy} value={form.format} onChange={(e) => set('format', e.target.value as ReportFormat)}>
                {FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABEL[f]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Outlets" error={errors.outletId} hint={template?.byOutlet ? undefined : 'This report covers the whole business.'}>
          {(id, describedBy) => (
            <select
              id={id}
              className="select"
              aria-describedby={describedBy}
              disabled={!template?.byOutlet}
              value={template?.byOutlet && form.outletId !== null ? String(form.outletId) : ''}
              onChange={(e) => set('outletId', e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">{template?.byOutlet ? `All outlets (${outlets.length})` : 'Whole business'}</option>
              {template?.byOutlet
                ? outlets.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))
                : null}
            </select>
          )}
        </Field>
        <fieldset className="stack fieldset" style={{ gap: 10 }} aria-describedby={errors.emails ? 'schedule-emails-error' : undefined}>
          <legend className="fieldset-label">Send to</legend>
          {recipients.map((r) => (
            <label key={r.email} className="check">
              <input type="checkbox" checked={form.emails.includes(r.email.toLowerCase())} onChange={(e) => toggleEmail(r.email, e.target.checked)} />
              <span>
                {r.name} <span className="muted">· {ROLE_LABEL[r.role]}</span>
              </span>
            </label>
          ))}
          {errors.emails ? (
            <span id="schedule-emails-error" className="field-error" role="alert">
              {errors.emails}
            </span>
          ) : null}
        </fieldset>
        {failure ? (
          <p className="field-error" role="alert">
            {failure}
          </p>
        ) : null}
        {confirmDelete && schedule ? (
          <div className="notice notice-bad spread" role="alert" style={{ flexWrap: 'wrap' }}>
            <span>Delete this schedule? Reports already sent stay under Recent exports.</span>
            <span className="row" style={{ gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => setConfirmDelete(false)}>
                Keep it
              </button>
              <button type="button" className="btn btn-sm btn-danger" onClick={() =>
                  attempt(() => {
                    deleteSchedule(schedule.id, merchantId, actor, now());
                    onDone('Schedule deleted.');
                  })
                }>
                Delete
              </button>
            </span>
          </div>
        ) : null}
        <div className="spread" style={{ flexWrap: 'wrap', gap: 12 }}>
          <span className="row" style={{ gap: 14 }}>
            {schedule ? (
              <>
                <button
                  type="button"
                  className="link-btn small"
                  onClick={() =>
                    attempt(() => {
                      setScheduleActive(schedule.id, merchantId, !schedule.active, actor, now());
                      onDone(schedule.active ? 'Schedule paused. Nothing is sent until you resume it.' : 'Schedule resumed.');
                    })
                  }
                >
                  {schedule.active ? 'Pause' : 'Resume'}
                </button>
                <button type="button" className="link-btn small link-danger" onClick={() => setConfirmDelete(true)}>
                  Delete
                </button>
              </>
            ) : null}
          </span>
          <span className="row" style={{ gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              {schedule ? 'Save' : 'Create schedule'}
            </button>
          </span>
        </div>
      </form>
    </Modal>
  );
}
