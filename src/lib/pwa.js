import { toast } from 'react-toastify';

/** Trigger the PWA install prompt captured in main.jsx, or explain how to install manually. */
export function promptInstall() {
  const prompt = window.deferredPrompt;
  if (prompt) {
    prompt.prompt();
    prompt.userChoice.finally(() => { window.deferredPrompt = null; });
    return;
  }
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  toast.info(isIOS
    ? 'Tap the Share button in Safari, then "Add to Home Screen".'
    : 'Open the browser menu and choose "Install app" or "Add to Home Screen".');
}
