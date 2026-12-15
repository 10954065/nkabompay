import { passwordRules } from '../services/auth';
import { Icon } from './Icon';

/** The four password rules, ticked off as the person types. */
export function PasswordChecklist({ password }: { password: string }) {
  return (
    <ul className="rules">
      {passwordRules(password).map((r) => (
        <li key={r.label} className={r.met ? 'met' : ''}>
          <Icon name={r.met ? 'check' : 'info'} size={14} strokeWidth={2.2} />
          {r.label}
        </li>
      ))}
    </ul>
  );
}
