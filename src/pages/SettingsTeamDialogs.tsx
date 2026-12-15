import { useState } from 'react';
import type { FormEvent } from 'react';
import { Field, Modal, errorMessage } from '../components/ui';
import type { Role } from '../db/types';
import { ROLE_LABEL } from '../services/permissions';
import { ROLES, inviteErrors, inviteMember, requestRemoval, requestRoleChange, roleChangeErrors } from '../services/team';
import type { TeamActor, TeamMember } from '../services/team';

export const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including team and settlement account changes with a second owner.',
  finance: 'Payments, refunds, settlements and reports for every outlet.',
  outlet_manager: 'Payments, payment links and reports for one outlet.',
  accountant: 'Reads payments, settlements and reports. Cannot change anything.',
  developer: 'API keys, webhooks and test payments. No live payment data.',
};

type Outlet = { id: number; name: string };

type RoleFieldsProps = {
  role: Role;
  outletId: number | null;
  outlets: Outlet[];
  errors: Record<string, string>;
  onRole: (role: Role) => void;
  onOutlet: (id: number | null) => void;
};

function RoleFields({ role, outletId, outlets, errors, onRole, onOutlet }: RoleFieldsProps) {
  return (
    <>
      <Field label="Role" error={errors.role} hint={ROLE_HELP[role]}>
        {(id, describedBy) => (
          <select id={id} className="select" value={role} aria-describedby={describedBy} onChange={(e) => onRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        )}
      </Field>
      {role === 'outlet_manager' ? (
        <Field label="Outlet they manage" error={errors.outlet}>
          {(id, describedBy) => (
            <select
              id={id}
              className="select"
              value={outletId ?? ''}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.outlet)}
              onChange={(e) => onOutlet(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Choose an outlet</option>
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
    </>
  );
}

function ApprovalNote({ hasSecondOwner }: { hasSecondOwner: boolean }) {
  return (
    <div className="notice notice-info small" style={{ display: 'block' }}>
      {hasSecondOwner
        ? 'Another owner approves this first. They get an email and see it under Pending approvals.'
        : 'Your business has one owner, so this happens straight away.'}
    </div>
  );
}

type Common = { merchantId: number; actor: TeamActor; outlets: Outlet[]; hasSecondOwner: boolean; onClose: () => void; onDone: (message: string) => void };

export function InviteDialog({ merchantId, actor, outlets, hasSecondOwner, onClose, onDone }: Common) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('finance');
  const [outletId, setOutletId] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const input = { merchantId, name, email, role, outletId };
    const found = inviteErrors(input);
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      const { needsApproval } = inviteMember(input, actor);
      onDone(needsApproval ? `The invitation for ${name.trim()} is waiting for a second owner.` : `Invitation sent to ${email.trim().toLowerCase()}.`);
    } catch (e) {
      setErrors({ email: errorMessage(e) });
    }
  };
  return (
    <Modal title="Invite a team member" description="They get an email with a link to create their login." onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <Field label="Full name" error={errors.name}>
          {(id, describedBy) => (
            <input
              id={id}
              className="input"
              maxLength={60}
              autoComplete="off"
              value={name}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.name)}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Work email" error={errors.email}>
          {(id, describedBy) => (
            <input
              id={id}
              className="input"
              type="email"
              autoComplete="off"
              placeholder="name@business.com.gh"
              value={email}
              aria-describedby={describedBy}
              aria-invalid={Boolean(errors.email)}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </Field>
        <RoleFields role={role} outletId={outletId} outlets={outlets} errors={errors} onRole={setRole} onOutlet={setOutletId} />
        <ApprovalNote hasSecondOwner={hasSecondOwner} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {hasSecondOwner ? 'Ask for approval' : 'Send invitation'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ChangeRoleDialog({ merchantId, actor, outlets, hasSecondOwner, member, onClose, onDone }: Common & { member: TeamMember }) {
  const [role, setRole] = useState<Role>(member.role);
  const [outletId, setOutletId] = useState<number | null>(member.outlet_id);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = roleChangeErrors(merchantId, { role, outletId });
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      const { needsApproval } = requestRoleChange(merchantId, member.id, { role, outletId }, actor);
      onDone(needsApproval ? `The role change for ${member.display_name} is waiting for a second owner.` : `${member.display_name} is now ${ROLE_LABEL[role]}.`);
    } catch (e) {
      setErrors({ role: errorMessage(e) });
    }
  };
  const now = `${ROLE_LABEL[member.role]}${member.outlet_name ? ` at ${member.outlet_name}` : ''}`;
  return (
    <Modal title={`Change ${member.display_name}'s role`} description={`Now: ${now}.`} onClose={onClose}>
      <form className="stack" style={{ gap: 16 }} onSubmit={submit} noValidate>
        <RoleFields role={role} outletId={outletId} outlets={outlets} errors={errors} onRole={setRole} onOutlet={setOutletId} />
        <ApprovalNote hasSecondOwner={hasSecondOwner} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {hasSecondOwner ? 'Ask for approval' : 'Change role'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function RemoveDialog({ merchantId, actor, hasSecondOwner, member, onClose, onDone }: Omit<Common, 'outlets'> & { member: TeamMember }) {
  const [error, setError] = useState<string | null>(null);
  const remove = (): void => {
    try {
      const { needsApproval } = requestRemoval(merchantId, member.id, actor);
      onDone(needsApproval ? `Removing ${member.display_name} is waiting for a second owner.` : `${member.display_name} was removed from the team.`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Remove ${member.display_name}?`} description={member.email} onClose={onClose}>
      <p className="small">
        They lose access to this business straight away once {hasSecondOwner ? 'another owner approves' : 'you confirm'}, and are signed out. Their past actions stay in the audit log.
      </p>
      {error ? (
        <div className="notice notice-bad small" role="alert">
          {error}
        </div>
      ) : null}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn" onClick={onClose}>
          Keep them
        </button>
        <button type="button" className="btn btn-danger" onClick={remove}>
          {hasSecondOwner ? 'Ask to remove' : 'Remove'}
        </button>
      </div>
    </Modal>
  );
}
