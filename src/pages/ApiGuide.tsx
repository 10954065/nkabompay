import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon } from '../components/Icon';
import { Topbar } from '../components/Shell';
import { TEST_PAYMENT_AMOUNT } from '../services/apiRequests';
import { TEST_INSTRUMENTS } from '../services/payments';
import { SIGNATURE_HEADER } from '../services/webhookPayload';
import { MAX_ATTEMPTS, REPLY_SECONDS, WEBHOOK_EVENTS } from '../services/webhooks';

/** How to connect to NkabomPay: keys, endpoints, test payments, webhooks and errors. */

const BASE_URL = 'https://api.nkabompay.com.gh';
const RATE_LIMIT = 100;

const ENDPOINTS: [method: string, path: string, what: string, keys: string][] = [
  ['GET', '/v1/transactions', 'Payments, newest first. Filter with from and to (YYYY-MM-DD), outlet, status and page.', 'Test and live'],
  ['GET', '/v1/transactions/{reference}', 'One payment, with its fee, net amount and refunds.', 'Test and live'],
  ['GET', '/v1/settlements', 'Settlement batches. Filter with month (YYYY-MM).', 'Test and live'],
  ['GET', '/v1/settlements/{reference}', 'One batch with the payments in it.', 'Test and live'],
  ['POST', '/v1/test/payments', 'Makes a payment with a test number, so you can try your webhooks.', 'Test only'],
];

const ERRORS: [code: string, meaning: string][] = [
  ['400', 'Bad request. A field is missing or wrong, and the message says which.'],
  ['401', 'The key is missing, was rolled, or belongs to the other mode.'],
  ['404', 'Nothing with that reference belongs to your business.'],
  ['429', `Too many requests. Each key can make ${RATE_LIMIT} a minute; wait for the time in the Retry-After header.`],
  ['5xx', 'Something failed on our side. Try again after a short wait.'],
];

const LIST_EXAMPLE = `curl "${BASE_URL}/v1/transactions?from=2026-12-14&outlet=east-legon" \\
  -H "Authorization: Bearer sk_test_..."`;

const TEST_EXAMPLE = `curl ${BASE_URL}/v1/test/payments \\
  -H "Authorization: Bearer sk_test_..." \\
  -H "Content-Type: application/json" \\
  -d '{"channel": "momo_mtn", "number": "${TEST_INSTRUMENTS[0].number}", "amount": ${TEST_PAYMENT_AMOUNT}}'`;

const VERIFY_EXAMPLE = `import crypto from 'node:crypto';

// rawBody is the request body exactly as it arrived, before any JSON parsing
// (in Express, use express.raw({ type: 'application/json' }) on this route).
export function isFromNkabomPay(rawBody, header, secret) {
  if (typeof header !== 'string') return false;
  const parts = Object.fromEntries(header.split(',').map((part) => part.split('=')));
  const recent = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  const expected = crypto.createHmac('sha256', secret).update(parts.t + '.' + rawBody).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return recent && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}`;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="card card-pad stack guide-section" style={{ gap: 14 }} aria-labelledby={id}>
      <h2 id={id} className="card-title">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function ApiGuide() {
  return (
    <>
      <Topbar title="API guide" subtitle="Connect your point-of-sale, website or accounting software" />
      <main className="page guide" style={{ gap: 20 }}>
        <Link to="/developers" className="link-btn small row" style={{ gap: 6, alignSelf: 'flex-start' }}>
          <Icon name="arrowLeft" size={16} />
          Back to Developers
        </Link>

        <Section id="guide-keys" title="Keys and modes">
          <p className="small">
            Every request needs your secret key in the Authorization header. Test keys (starting <span className="mono">sk_test_</span>) only see test data and never move
            money. Live keys (starting <span className="mono">sk_live_</span>) read your real payments and settlements; the live API is read-only.
          </p>
          <p className="small">
            Keep the secret key on your server. The public key (<span className="mono">pk_</span>) is safe in an app or website. If a secret key leaks, roll it on the Developers
            page: the old one stops working at once. Rolling live keys needs an owner to approve.
          </p>
          <p className="small">
            All requests go to <span className="mono">{BASE_URL}</span>. Amounts are whole pesewas (GH₵ 1.00 is 100) and times are in UTC, which is Ghana time.
          </p>
        </Section>

        <Section id="guide-endpoints" title="Endpoints">
          <div className="table-wrap">
            <table className="table table-compact" style={{ minWidth: 640 }}>
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Path</th>
                  <th>What it does</th>
                  <th>Keys</th>
                </tr>
              </thead>
              <tbody>
                {ENDPOINTS.map(([method, path, what, keys]) => (
                  <tr key={`${method} ${path}`}>
                    <td className="mono small strong">{method}</td>
                    <td className="mono small nowrap">{path}</td>
                    <td className="small">{what}</td>
                    <td className="small muted nowrap">{keys}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <pre className="code-block">{LIST_EXAMPLE}</pre>
        </Section>

        <Section id="guide-test" title="Test payments">
          <p className="small">
            With test keys, make a payment with one of the test numbers and it gives the same result every time. The payment appears under Transactions in Test mode, and
            its webhooks go to your test endpoints.
          </p>
          <pre className="code-block">{TEST_EXAMPLE}</pre>
          <ul className="plain-list small">
            {TEST_INSTRUMENTS.map((t) => (
              <li key={t.number}>
                <span className="mono">{t.display}</span> ({t.label}): {t.result.toLowerCase()}
              </li>
            ))}
          </ul>
        </Section>

        <Section id="guide-webhooks" title="Webhooks">
          <p className="small">
            We POST a JSON event to each endpoint that listens for it. Reply with any 2xx status within {REPLY_SECONDS} seconds, then do the work. If you do not, we try again,{' '}
            {MAX_ATTEMPTS} tries in all over about 21 hours, and then pause the endpoint. An event can arrive more than once, so use its <span className="mono">id</span> to
            skip repeats.
          </p>
          <div className="table-wrap">
            <table className="table table-compact" style={{ minWidth: 520 }}>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {WEBHOOK_EVENTS.map((e) => (
                  <tr key={e.type}>
                    <td className="mono small nowrap">{e.type}</td>
                    <td className="small">{e.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small">
            Every request carries <span className="mono">{SIGNATURE_HEADER}: t=&lt;timestamp&gt;,v1=&lt;signature&gt;</span>. The signature is an HMAC-SHA256 of the timestamp, a
            full stop and the raw body, made with the endpoint&apos;s signing secret. Reject a request when it does not match or the timestamp is more than five minutes old.
          </p>
          <pre className="code-block">{VERIFY_EXAMPLE}</pre>
          <p className="small muted">Open any delivery on the Developers page to see the exact headers and body we sent.</p>
        </Section>

        <Section id="guide-errors" title="Errors">
          <div className="table-wrap">
            <table className="table table-compact" style={{ minWidth: 480 }}>
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Meaning</th>
                </tr>
              </thead>
              <tbody>
                {ERRORS.map(([code, meaning]) => (
                  <tr key={code}>
                    <td className="mono small strong">{code}</td>
                    <td className="small">{meaning}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">Every request, with its result, shows under API requests on the Developers page.</p>
        </Section>
      </main>
    </>
  );
}
