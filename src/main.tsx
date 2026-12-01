import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { completeRedirectSignIn } from './lib/google-auth';
import { listenForInstallPrompt, registerServiceWorker } from './lib/pwa';
import './styles.css';

// Before the first render: pick up a Google redirect sign-in and strip the token from the URL.
completeRedirectSignIn();
listenForInstallPrompt();
registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
