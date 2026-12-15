import type { ComponentType, KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { Topbar } from '../components/Shell';
import { Badge, EmptyState, errorMessage, useToast } from '../components/ui';
import type { Tone } from '../components/ui';
import type { Role, SettlementAccountRow } from '../db/types';
import { useQuery } from '../hooks/useDb';
import { useMerchant } from '../hooks/useSession';
import { dayMonth } from '../lib/dates';
import { accountHistory, maskedAccount } from '../services/accountChange';
import { alertChoices, setAlertChoice } from '../services/alerts';
import type { AlertChannel, AlertEvent } from '../services/alerts';
import { allowed } from '../services/permissions';
import { seesBusinessRecords } from '../services/settings';
import { SettlementAccountCard } from './SettlementAccount';
import { BillingTab, DocumentsTab, ProfileTab } from './SettingsBusiness';
import { SecurityTab } from './SettingsSecurity';
import { TeamTab } from './SettingsTeam';

type TabId = 'profile' | 'team' | 'security' | 'notifications' | 'account' | 'documents' | 'billing';

interface TabInfo {
  id: TabId;
  label: string;
  visible: (role: Role | undefined) => boolean;
}

const TABS: TabInfo[] = [
  { id: 'profile', label: 'Business profile', visible: () => true },
  { id: 'team', label: 'Team & roles', visible: () => true },
  { id: 'security', label: 'Security', visible: () => true },
  { id: 'notifications', label: 'Notifications', visible: () => true },
  { id: 'account', label: 'Settlement account', visible: (role) => allowed(role ? { role } : null, 'view_settlements') },
  { id: 'documents', label: 'Documents & agreements', visible: seesBusinessRecords },
  { id: 'billing', label: 'Plan & billing', visible: seesBusinessRecords },
];

function NotificationsTab() {
  const { merchant, membership, user } = useMerchant();
  const toast = useToast();
  const role = membership?.role;
  const choices = useQuery(() => (role ? alertChoices(user.id, merchant.id, role) : []), [user.id, merchant.id, role]);
  const toggle = (event: AlertEvent, channel: AlertChannel, on: boolean): void => {
    if (!role) return;
    try {
      setAlertChoice(user.id, merchant.id, role, event, channel, on);
      toast.show('Saved.');
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  return (
    <div className="settings-pair settings-pair-wide">
      <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="alerts-title">
        <div className="card-head stack" style={{ gap: 2 }}>
          <h2 id="alerts-title" className="card-title">
            Email and SMS alerts
          </h2>
          <span className="small muted">
            Just for you, {user.first_name}. Emails go to {user.email}
            {user.phone ? ' and texts to the phone you sign in with' : ''}.
          </span>
        </div>
        <div className="table-wrap">
          <table className="table" style={{ minWidth: 520 }}>
            <thead>
              <tr>
                <th>Alert</th>
                <th className="center">Email</th>
                <th className="center">SMS</th>
              </tr>
            </thead>
            <tbody>
              {choices.map((c) => (
                <tr key={c.event}>
                  <td>
                    <div className="cell-main">{c.label}</div>
                    <div className="cell-sub">{c.description}</div>
                  </td>
                  {(['email', 'sms'] as const).map((channel) => (
                    <td key={channel} className="center">
                      <input
                        type="checkbox"
                        className="switch"
                        role="switch"
                        aria-label={`${c.label} by ${channel === 'email' ? 'email' : 'SMS'}`}
                        checked={c[channel]}
                        onChange={(e) => toggle(c.event, channel, e.target.checked)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card card-pad stack" style={{ gap: 12 }} aria-labelledby="always-title">
        <h2 id="always-title" className="card-title">
          Always on
        </h2>
        <ul className="plain-list small">
          <li>Everything also shows under the bell at the top of the dashboard.</li>
          <li>Sign-in codes and sign-in alerts. An owner sets the alerts under Security.</li>
          {role === 'owner' ? <li>Requests that need you as the second owner, such as team or settlement account changes.</li> : null}
          <li>Receipts and refund messages go to your customers, not to you.</li>
        </ul>
      </section>
    </div>
  );
}

const ACCOUNT_STATUS: Record<SettlementAccountRow['status'], { label: string; tone: Tone }> = {
  verified: { label: 'In use', tone: 'success' },
  pending: { label: 'Being checked', tone: 'pending' },
  replaced: { label: 'Replaced', tone: 'neutral' },
  rejected: { label: 'Not used', tone: 'neutral' },
};

function AccountTab() {
  const { merchant } = useMerchant();
  const history = useQuery(() => accountHistory(merchant.id), [merchant.id]);
  return (
    <div className="settings-pair">
      <SettlementAccountCard />
      <section className="card" style={{ overflow: 'hidden' }} aria-labelledby="history-title">
        <div className="card-head">
          <h2 id="history-title" className="card-title">
            Account history
          </h2>
        </div>
        <ul className="list-rows">
          {history.map((a) => (
            <li key={a.id} className="list-row">
              <span className="stack" style={{ gap: 2 }}>
                <span className="small strong">{maskedAccount(a)}</span>
                <span className="tiny muted">
                  Added {dayMonth(a.created_at)}
                  {a.verified_at ? ` · confirmed by the bank partner ${dayMonth(a.verified_at)}` : ''}
                </span>
              </span>
              <Badge tone={ACCOUNT_STATUS[a.status].tone} plain>
                {a.status === 'verified' && !a.is_active ? 'Replaced' : ACCOUNT_STATUS[a.status].label}
              </Badge>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

const PANELS: Record<TabId, ComponentType> = {
  profile: ProfileTab,
  team: TeamTab,
  security: SecurityTab,
  notifications: NotificationsTab,
  account: AccountTab,
  documents: DocumentsTab,
  billing: BillingTab,
};

export function Settings() {
  const { membership } = useMerchant();
  const [params, setParams] = useSearchParams();
  const tabs = TABS.filter((t) => t.visible(membership?.role));
  const asked = params.get('tab');
  const active = tabs.find((t) => t.id === asked) ?? tabs.find((t) => t.id === 'team') ?? tabs[0];
  const choose = (id: TabId): void => setParams({ tab: id }, { replace: true });
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const index = tabs.findIndex((t) => t.id === active.id);
    const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    choose(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };
  const Panel = PANELS[active.id];
  return (
    <>
      <Topbar title="Settings" subtitle="Business profile, people, security and approvals" />
      <main className="page">
        <div role="tablist" aria-label="Settings" className="settings-tabs" onKeyDown={onKey}>
          {tabs.map((t) => (
            <button
              key={t.id}
              id={`tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={t.id === active.id}
              aria-controls="settings-panel"
              tabIndex={t.id === active.id ? 0 : -1}
              className="settings-tab"
              onClick={() => choose(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div id="settings-panel" role="tabpanel" aria-labelledby={`tab-${active.id}`}>
          {membership ? <Panel /> : <EmptyState title="You are not a member of this business" />}
        </div>
      </main>
    </>
  );
}
