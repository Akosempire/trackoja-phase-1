import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './contexts/AuthContext';
import './styles/index.css';
import { ToastProvider } from './components/ui/Toast';
import { ConfirmProvider } from './components/ui/Confirm';
import { applyTheme, readTheme } from './components/ThemeSelect';
import { applyTextSize, readTextSize } from './components/TextSizeSelect';
import { registerAppWorker } from './pwa';
import { loadXPixel } from './utils/x-pixel';
import { initializeInstallApp } from './pwa-install';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { loadSavedScreens } from './utils/screenCache';

applyTheme(readTheme());
applyTextSize(readTextSize());
initializeInstallApp();
registerAppWorker();
loadXPixel();

// the page lists saved on this device, so the first screen can show them at once
// (a quick local read; the app draws anyway after 300 ms)
const saved = Promise.race([loadSavedScreens(), new Promise((r) => setTimeout(r, 300))]);

void saved.then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
    <AppUpdateBanner />
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>
));

// The app started fine: allow one more automatic reload after a future release (see lazyPage in App.tsx).
window.setTimeout(() => { try { sessionStorage.removeItem('trackoja.chunk-reload'); } catch { /* storage blocked */ } }, 10000);
