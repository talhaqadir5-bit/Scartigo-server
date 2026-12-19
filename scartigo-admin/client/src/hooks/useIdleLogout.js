import { useEffect } from 'react';

// Signs the user out after N minutes without interaction (screen left unattended).
export function useIdleLogout(minutes, onIdle, enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    let t;
    const reset = () => { clearTimeout(t); t = setTimeout(onIdle, minutes * 60 * 1000); };
    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => { clearTimeout(t); events.forEach((e) => window.removeEventListener(e, reset)); };
  }, [minutes, onIdle, enabled]);
}
