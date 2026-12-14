import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Logo } from './components/Icon';
import { startDatabase } from './db/browser';
import { startJobs } from './services/jobs';
import './styles/app.css';

type Boot = { state: 'loading'; message: string } | { state: 'ready' } | { state: 'failed'; message: string };

function Root() {
  const [boot, setBoot] = useState<Boot>({ state: 'loading', message: 'Opening NkabomPay' });
  useEffect(() => {
    let stopJobs: (() => void) | null = null;
    startDatabase((message) => setBoot({ state: 'loading', message }))
      .then(() => {
        stopJobs = startJobs();
        setBoot({ state: 'ready' });
      })
      .catch((error: unknown) => {
        console.error('Could not open the demo database', error);
        setBoot({ state: 'failed', message: error instanceof Error ? error.message : 'Unknown error' });
      });
    return () => stopJobs?.();
  }, []);

  if (boot.state === 'ready') return <App />;
  return (
    <div className="splash">
      <Logo size={40} />
      {boot.state === 'loading' ? (
        <>
          <span className="spinner" />
          <span>{boot.message}</span>
        </>
      ) : (
        <>
          <strong style={{ color: '#fff', fontSize: 16 }}>NkabomPay could not start in this browser</strong>
          <span style={{ maxWidth: 420 }}>
            The demo keeps its data in your browser. Private browsing or blocked site storage can stop it. Try a normal window, then reload. ({boot.message})
          </span>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload
          </button>
        </>
      )}
    </div>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('The #root element is missing from index.html.');
createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
