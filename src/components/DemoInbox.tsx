import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { all, getMeta, scalar } from '../db/core';
import type { MessageRow } from '../db/types';
import { ago } from '../lib/dates';
import { markMessagesRead } from '../services/notify';
import { useQuery } from '../hooks/useDb';
import { DEMO_CODE_EVENT } from './AuthFrame';
import { Icon } from './Icon';
import { useToast } from './ui';

const CODE_PATTERN = /\b(\d{6})\b/;
/** Invitation emails carry a link into the app; the inbox opens it in place. */
const JOIN_PATTERN = /\/join\/([a-z0-9]{24})\b/;
const CHANNEL_LABEL: Record<MessageRow['channel'], string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp' };

/** Phone numbers are shown masked, the way the rest of the app shows them: "024 ••• 4417". */
function shownRecipient(m: Pick<MessageRow, 'channel' | 'recipient'>): string {
  return m.channel !== 'email' && /^0\d{9}$/.test(m.recipient) ? `${m.recipient.slice(0, 3)} ••• ${m.recipient.slice(-4)}` : m.recipient;
}

/**
 * The demo has no real email or SMS gateway. Everything the platform "sends"
 * (sign-in codes, receipts, notices) lands here so visitors can follow along.
 */
export function DemoInbox() {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const seededAt = useQuery(() => getMeta('seeded_at') ?? '');
  const messages = useQuery(() => all<MessageRow>('SELECT * FROM messages ORDER BY created_at DESC, id DESC LIMIT 30'), []);
  const unread = useQuery(() => scalar<number>('SELECT COUNT(*) FROM messages WHERE read_at IS NULL AND created_at > ?', [seededAt], 0), [seededAt]);

  const toggle = (): void => {
    if (!open) markMessagesRead(messages.filter((m) => !m.read_at && m.created_at > seededAt).map((m) => m.id));
    setOpen((v) => !v);
  };
  const applyCode = (code: string): void => {
    if (document.querySelector('.code-input')) {
      window.dispatchEvent(new CustomEvent(DEMO_CODE_EVENT, { detail: code }));
      setOpen(false);
      toast.show(`Code ${code} entered`);
      return;
    }
    navigator.clipboard
      .writeText(code)
      .then(() => toast.show(`Code ${code} copied`))
      .catch(() => toast.show(`Your code is ${code}`));
  };

  return createPortal(
    <>
      <button type="button" className="inbox-fab" onClick={toggle} aria-expanded={open} aria-label={`Demo inbox, ${unread} new`}>
        <Icon name="inbox" />
        <span className="inbox-fab-label">Demo inbox</span>
        {unread ? <span className="inbox-count">{unread}</span> : null}
      </button>
      {open ? (
        <aside className="drawer" aria-label="Demo inbox">
          <div className="spread" style={{ padding: '18px 20px', borderBottom: '1px solid var(--line)' }}>
            <div className="stack" style={{ gap: 2 }}>
              <span className="strong" style={{ fontSize: 16 }}>
                Demo inbox
              </span>
              <span className="small muted">Emails and SMS the platform sends appear here.</span>
            </div>
            <button type="button" className="btn btn-ghost icon-btn" aria-label="Close inbox" onClick={() => setOpen(false)}>
              <Icon name="close" />
            </button>
          </div>
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {messages.length === 0 ? <p className="small muted" style={{ padding: 20 }}>No messages yet.</p> : null}
            {messages.map((m) => {
              const code = CODE_PATTERN.exec(m.body)?.[1];
              const invite = JOIN_PATTERN.exec(m.body)?.[1];
              const fresh = m.created_at > seededAt && !m.read_at;
              return (
                <article key={m.id} className={`message${fresh ? ' unread' : ''}`}>
                  <div className="spread" style={{ gap: 8 }}>
                    <span className="row" style={{ gap: 8 }}>
                      <Icon name={m.channel === 'email' ? 'mail' : 'phone'} size={16} />
                      <span className="small strong">{CHANNEL_LABEL[m.channel]} to {shownRecipient(m)}</span>
                    </span>
                    <span className="tiny muted">{ago(m.created_at)}</span>
                  </div>
                  {m.subject ? <span className="small strong">{m.subject}</span> : null}
                  <p className="small" style={{ color: 'var(--slate-2)' }}>
                    {m.body}
                  </p>
                  {code ? (
                    <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => applyCode(code)}>
                      Use code {code}
                    </button>
                  ) : null}
                  {invite ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() => {
                        setOpen(false);
                        navigate(`/join/${invite}`);
                      }}
                    >
                      Open invitation
                    </button>
                  ) : null}
                </article>
              );
            })}
          </div>
        </aside>
      ) : null}
    </>,
    document.body,
  );
}
