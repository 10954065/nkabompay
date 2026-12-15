import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { useNow } from '../components/listing';
import { useOutsideClose } from '../components/Shell';
import { Badge, errorMessage, initials, useToast } from '../components/ui';
import { all } from '../db/core';
import type { Role } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { ago, dayMonth } from '../lib/dates';
import { cancelApproval, decideApproval } from '../services/approvalDecisions';
import { ownerNames, pendingRequests } from '../services/approvals';
import { ACCESS_LABEL, PERMISSION_ROWS, ROLE_LABEL, matrixAccess } from '../services/permissions';
import type { Access } from '../services/permissions';
import { ALERT_LABEL, securitySettings, seesBusinessRecords, timeoutLabel } from '../services/settings';
import { ROLES, cancelInvitation, resendInvitation, teamMembers } from '../services/team';
import type { TeamActor, TeamMember } from '../services/team';
import { AuditLogDialog } from './SettingsSecurity';
import { ChangeRoleDialog, InviteDialog, RemoveDialog } from './SettingsTeamDialogs';

const AVATAR_TONES = ['avatar-green', 'avatar-gold', 'avatar-grey'] as const;
const MATRIX_HEAD: Record<Role, string> = { owner: 'Owner', finance: 'Finance', outlet_manager: 'Outlet mgr', accountant: 'Accountant', developer: 'Developer' };
const ACCESS_CLASS: Record<Access, string> = { yes: 'access-yes', with_approval: 'access-approval', own_outlet: 'access-own', no: 'access-no' };

function roleText(m: TeamMember): string {
  return m.role === 'accountant' ? 'Accountant (read-only)' : ROLE_LABEL[m.role];
}

function outletAccess(m: TeamMember): string {
  if (m.role === 'outlet_manager') return m.outlet_name ?? 'No outlet yet';
  return m.role === 'developer' ? 'None' : 'All outlets';
}

function lastActive(m: TeamMember, now: Date): string {
  if (m.status === 'awaiting_approval') return 'Waiting for approval';
  if (m.status === 'invited') return m.invite_expires_at ? `Invited · link works until ${dayMonth(m.invite_expires_at)}` : 'Invited';
  return m.last_active_at ? ago(m.last_active_at, now) : 'Not yet';
}

type MenuAction = { label: string; danger?: boolean; run: () => void };

const MENU_HEIGHT = 110;

/** Where the menu opens: fixed to the button, so the table's scrolling never clips it. Opens upward near the bottom. */
function menuPosition(button: HTMLElement): CSSProperties {
  const r = button.getBoundingClientRect();
  const right = Math.max(8, window.innerWidth - r.right);
  return r.bottom + MENU_HEIGHT > window.innerHeight ? { position: 'fixed', right, bottom: window.innerHeight - r.top + 6 } : { position: 'fixed', right, top: r.bottom + 6 };
}

function RowMenu({ name, actions }: { name: string; actions: MenuAction[] }) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback((): void => setPlace(null), []);
  const ref = useOutsideClose(place !== null, close);
  useEffect(() => {
    if (!place) return undefined;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onMove = (): void => close();
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [place, close]);
  if (actions.length === 0) return null;
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      close();
      trigger.current?.focus();
    }
  };
  return (
    <div ref={ref} style={{ display: 'inline-block' }}>
      <button
        ref={trigger}
        type="button"
        className="btn btn-sm icon-btn"
        aria-label={`Actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={place !== null}
        onClick={(e) => setPlace(place ? null : menuPosition(e.currentTarget))}
      >
        <Icon name="more" size={16} />
      </button>
      {place ? (
        <div ref={menu} className="popover row-menu" role="menu" aria-label={`Actions for ${name}`} style={place} onKeyDown={onKey}>
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`row-menu-item${a.danger ? ' link-danger' : ''}`}
              onClick={() => {
                close();
                a.run();
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type Dialog = { kind: 'invite' } | { kind: 'role' | 'remove'; member: TeamMember } | { kind: 'audit' } | null;

function MembersCard({ members, isOwner, selfId, onInvite, actionsFor }: {
  members: TeamMember[];
  isOwner: boolean;
  selfId: number;
  onInvite: () => void;
  actionsFor: (m: TeamMember) => MenuAction[];
}) {
  const now = useNow();
  const active = members.filter((m) => m.status === 'active').length;
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="members-title">
      <div className="spread card-head">
        <div className="stack" style={{ gap: 2 }}>
          <h2 id="members-title" className="card-title">
            Team members
          </h2>
          <span className="small muted">
            {active} {active === 1 ? 'person' : 'people'}
            {members.length > active ? ` and ${members.length - active} invited` : ''} · 2-step verification is required for everyone
          </span>
        </div>
        {isOwner ? (
          <button type="button" className="btn btn-primary" onClick={onInvite}>
            Invite member
          </button>
        ) : null}
      </div>
      <div className="table-wrap">
        <table className="table" style={{ minWidth: 760 }}>
          <thead>
            <tr>
              <th>Member</th>
              <th>Role</th>
              <th>Outlet access</th>
              <th>Last active</th>
              {isOwner ? (
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {members.map((m, i) => (
              <tr key={m.id}>
                <td>
                  <div className="row" style={{ gap: 12 }}>
                    <span className={`avatar avatar-sm ${AVATAR_TONES[i % AVATAR_TONES.length]}`} aria-hidden="true">
                      {initials(m.display_name)}
                    </span>
                    <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                      <span className="cell-main">
                        {m.display_name}
                        {m.user_id === selfId ? <span className="tiny muted"> (you)</span> : null}
                      </span>
                      <span className="cell-sub">{m.email}</span>
                    </span>
                  </div>
                </td>
                <td>
                  <div>{roleText(m)}</div>
                  {m.pending_summary && m.status === 'active' ? (
                    <div style={{ marginTop: 4 }}>
                      <Badge tone="pending" plain>
                        Change waiting for approval
                      </Badge>
                    </div>
                  ) : null}
                </td>
                <td>{outletAccess(m)}</td>
                <td className="small muted">{lastActive(m, now)}</td>
                {isOwner ? (
                  <td className="right">
                    <RowMenu name={m.display_name} actions={actionsFor(m)} />
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RoleMatrix() {
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="matrix-title">
      <div className="card-head stack" style={{ gap: 2 }}>
        <h2 id="matrix-title" className="card-title">
          What each role can do
        </h2>
        <span className="small muted">Sensitive actions need a second owner to approve.</span>
      </div>
      <div className="table-wrap">
        <table className="table table-compact matrix" style={{ minWidth: 620 }}>
          <thead>
            <tr>
              <th>Permission</th>
              {ROLES.map((r) => (
                <th key={r} className="center">
                  {MATRIX_HEAD[r]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSION_ROWS.map((row) => (
              <tr key={row.permission}>
                <td>{row.label}</td>
                {ROLES.map((r) => {
                  const level = matrixAccess(row.permission, r);
                  return (
                    <td key={r} className={`center ${ACCESS_CLASS[level]}`}>
                      {ACCESS_LABEL[level]}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PendingApprovals({ merchantId, actor }: { merchantId: number; actor: TeamActor }) {
  const toast = useToast();
  const requests = useQuery(() => pendingRequests(merchantId), [merchantId]);
  const owners = useQuery(() => ownerNames(merchantId), [merchantId]);
  const [error, setError] = useState<string | null>(null);
  const isOwner = actor.membership?.role === 'owner';
  const decide = (id: number, summary: string, decision: 'approve' | 'decline'): void => {
    try {
      decideApproval(id, merchantId, decision, actor);
      setError(null);
      toast.show(`${decision === 'approve' ? 'Approved' : 'Declined'}: ${summary}.`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const withdraw = (id: number): void => {
    try {
      cancelApproval(id, merchantId, actor);
      setError(null);
      toast.show('Request withdrawn.');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <section className="card card-pad stack" style={{ gap: 14 }} aria-labelledby="approvals-title">
      <h2 id="approvals-title" className="card-title">
        Pending approvals
      </h2>
      {requests.length === 0 ? (
        <p className="small muted">Nothing is waiting. Team, settlement account and live API key changes appear here for a second owner.</p>
      ) : (
        <ul className="approval-list">
          {requests.map((r) => {
            const mine = r.requested_by === actor.userId;
            return (
              <li key={r.id} className="stack" style={{ gap: 8 }}>
                <span className="stack" style={{ gap: 2 }}>
                  <span className="small strong">{r.summary}</span>
                  <span className="tiny muted">
                    Requested by {r.requested_by_name} · {dayMonth(r.created_at)}
                  </span>
                </span>
                {mine ? (
                  <span className="row" style={{ gap: 10 }}>
                    <span className="tiny muted">Waiting for another owner</span>
                    <button type="button" className="link-btn small" onClick={() => withdraw(r.id)}>
                      Withdraw
                    </button>
                  </span>
                ) : isOwner ? (
                  <span className="row" style={{ gap: 8 }}>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => decide(r.id, r.summary, 'approve')}>
                      Approve
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => decide(r.id, r.summary, 'decline')}>
                      Decline
                    </button>
                  </span>
                ) : (
                  <span className="tiny muted">Waiting for an owner</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error ? (
        <div className="notice notice-bad small" role="alert">
          {error}
        </div>
      ) : null}
      <p className="tiny muted divider-top">Approvers: {owners.length ? `${owners.join(', ')} (owners)` : 'no owners yet'}</p>
    </section>
  );
}

function SecuritySummary({ merchantId, canSeeAudit, onAudit }: { merchantId: number; canSeeAudit: boolean; onAudit: () => void }) {
  const settings = useQuery(() => securitySettings(merchantId), [merchantId]);
  const rows: [string, string, boolean][] = [
    ['2-step verification', 'Required', true],
    ['Session timeout', timeoutLabel(settings.session_timeout_minutes), false],
    ['Sign-in alerts', ALERT_LABEL[settings.sign_in_alerts], false],
  ];
  return (
    <section className="card card-pad stack" style={{ gap: 12 }} aria-labelledby="security-summary-title">
      <h2 id="security-summary-title" className="card-title">
        Security
      </h2>
      <dl className="summary-rows">
        {rows.map(([label, value, good]) => (
          <div key={label} className="spread">
            <dt className="small">{label}</dt>
            <dd className="small strong" style={good ? { color: 'var(--green)' } : undefined}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <span className="row" style={{ gap: 16 }}>
        {canSeeAudit ? (
          <button type="button" className="link-btn small strong" onClick={onAudit}>
            View audit log
          </button>
        ) : null}
        <Link to="/settings?tab=security" className="small">
          Security settings
        </Link>
      </span>
    </section>
  );
}

export function TeamTab() {
  const { merchant, membership, user } = useMerchant();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const actor: TeamActor = { userId: user.id, name: `${user.first_name} ${user.last_name}`, membership };
  const isOwner = membership?.role === 'owner';
  const members = useQuery(() => teamMembers(merchant.id, actor), [merchant.id, user.id, membership?.role]);
  const outlets = useQuery(() => all<{ id: number; name: string }>("SELECT id, name FROM outlets WHERE merchant_id = ? AND status <> 'closed' ORDER BY id", [merchant.id]), [merchant.id]);
  const hasSecondOwner = members.some((m) => m.role === 'owner' && m.status === 'active' && m.user_id !== user.id);

  const done = (message: string): void => {
    setDialog(null);
    toast.show(message);
  };
  const act = (run: () => void, message: string): void => {
    try {
      run();
      toast.show(message);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  const actionsFor = (m: TeamMember): MenuAction[] => {
    if (m.user_id === user.id) return [];
    if (m.status === 'invited') {
      return [
        { label: 'Resend invitation', run: () => act(() => resendInvitation(merchant.id, m.id, actor), `A new invitation link was sent to ${m.email}.`) },
        { label: 'Cancel invitation', danger: true, run: () => act(() => cancelInvitation(merchant.id, m.id, actor), `The invitation for ${m.display_name} was cancelled.`) },
      ];
    }
    if (m.status === 'awaiting_approval') {
      return [{ label: 'Cancel invitation', danger: true, run: () => act(() => cancelInvitation(merchant.id, m.id, actor), `The invitation for ${m.display_name} was cancelled.`) }];
    }
    if (m.pending_id) return [];
    return [
      { label: 'Change role', run: () => setDialog({ kind: 'role', member: m }) },
      { label: 'Remove from team', danger: true, run: () => setDialog({ kind: 'remove', member: m }) },
    ];
  };
  const common = { merchantId: merchant.id, actor, hasSecondOwner, onClose: () => setDialog(null), onDone: done };

  return (
    <div className="stack" style={{ gap: 20 }}>
      <MembersCard members={members} isOwner={isOwner} selfId={user.id} onInvite={() => setDialog({ kind: 'invite' })} actionsFor={actionsFor} />
      <div className="settings-pair settings-pair-wide">
        <RoleMatrix />
        <div className="stack" style={{ gap: 20 }}>
          <PendingApprovals merchantId={merchant.id} actor={actor} />
          <SecuritySummary merchantId={merchant.id} canSeeAudit={seesBusinessRecords(membership?.role)} onAudit={() => setDialog({ kind: 'audit' })} />
        </div>
      </div>
      {dialog?.kind === 'invite' ? <InviteDialog {...common} outlets={outlets} /> : null}
      {dialog?.kind === 'role' ? <ChangeRoleDialog {...common} outlets={outlets} member={dialog.member} /> : null}
      {dialog?.kind === 'remove' ? <RemoveDialog {...common} member={dialog.member} /> : null}
      {dialog?.kind === 'audit' ? <AuditLogDialog merchantId={merchant.id} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
