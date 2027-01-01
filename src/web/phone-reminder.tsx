import { useEffect, useRef, useState } from 'react';
import { native } from './mobile.js';
import { isInboxTap, phoneAlarm, reminders } from './reminder.js';

export function usePhoneReminder(signedOut: boolean, refresh: () => Promise<void>, goHome: () => void) {
  const requested = useRef(false);
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    if (signedOut) requested.current = false;
    const listener = phoneAlarm().then(({ LocalNotifications }) => LocalNotifications.addListener('localNotificationActionPerformed', event => {
      if (disposed || signedOut || requested.current || !isInboxTap(event)) return;
      requested.current = true;
      void refresh();
    }));
    void listener.catch(() => {});
    return () => {
      disposed = true;
      void listener.then(handle => handle.remove()).catch(() => {});
    };
  }, [signedOut]);
  useEffect(() => {
    if (visit) document.getElementById('attention')?.focus();
  }, [visit]);
  // Called only after a successful workspace poll. Failed reads keep the
  // current screen and retry. Signing out discards the request.
  return () => {
    if (!requested.current) return;
    requested.current = false;
    goHome();
    setVisit(previous => previous + 1);
  };
}

export function PhoneReminder({ stale }: { stale: boolean }) {
  const [scheduled, setScheduled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    function read() {
      void reminders.pending().then(value => {
        if (active) setScheduled(value);
      }, () => { if (active) setMessage('Could not check reminders on this phone.'); });
    }
    read();
    const timer = setInterval(read, 30_000);
    document.addEventListener('visibilitychange', read);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  async function change() {
    setBusy(true);
    setMessage('');
    try {
      if (scheduled) {
        await reminders.clear();
        setScheduled(false);
        setMessage('Reminder cancelled.');
      } else {
        const result = await reminders.schedule();
        if (result === 'denied') setMessage('Enable notifications for Swarm HQ in your phone settings to use reminders.');
        else setScheduled(result === 'scheduled');
      }
    } catch {
      setMessage('Could not update this reminder. Check your notification settings and try again.');
    } finally { setBusy(false); }
  }
  return <section className="panel stack" aria-label="Inbox reminder">
    <strong>{scheduled ? 'Inbox reminder scheduled' : 'Review decisions later'}</strong>
    <small>One reminder on this phone. It says “Check your decisions inbox.” Delivery time may vary.</small>
    <button type="button" className="button secondary" disabled={busy || (!scheduled && stale)}
      onClick={() => void change()}>{scheduled ? 'Cancel reminder' : 'Remind me in 15 minutes'}</button>
    {message && <small role="status">{message}</small>}
  </section>;
}
