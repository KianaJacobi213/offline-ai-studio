import { registerSW } from 'virtual:pwa-register';
import { OfflineStudioApp } from './ui/app';

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app root element.');
}

const studio = new OfflineStudioApp(root);

if ('serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onOfflineReady() {
      studio.setServiceWorkerReady(true);
    },
    onRegisteredSW() {
      // Mark ready once an active controller is present on subsequent visits or after activation.
      void navigator.serviceWorker.ready.then(() => {
        studio.setServiceWorkerReady(true);
      });
    },
    onRegisterError() {
      studio.setServiceWorkerReady(false);
    },
  });
}

void studio.mount();
