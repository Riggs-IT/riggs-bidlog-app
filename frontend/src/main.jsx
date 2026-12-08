import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';

import '@fontsource-variable/public-sans';

import App from './App.jsx';
import './styles.css';
import './theme.css';

const AccountingWorkspace = lazy(() => import('./accounting/AccountingWorkspace.jsx'));
const accountingPath = /^\/accounting(?:\/contracts)?\/?$/.test(window.location.pathname);

createRoot(
  document.getElementById('root'),
).render(
  <StrictMode>
    <Suspense fallback={<div className="loading-screen">Loading Riggs workspace…</div>}>
      {accountingPath ? <AccountingWorkspace /> : <App />}
    </Suspense>
  </StrictMode>,
);
