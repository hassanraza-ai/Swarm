import type { LocalNotificationsPlugin } from '@capacitor/local-notifications';

// One phone-local reminder. The OS receives no workspace, project, task,
// address, credential or deep link. A tap can only request a fresh inbox.
const id = 41015;
type Alarm = Pick<LocalNotificationsPlugin, 'checkPermissions' | 'requestPermissions' | 'schedule' |
  'getPending' | 'cancel' | 'removeDeliveredNotificationsById'>;

// A Capacitor plugin is a Proxy. Returning it directly from an async
// function makes Promise resolution try to call the native method "then".
export const phoneAlarm = () => import('@capacitor/local-notifications');

export function isInboxTap(event: { actionId?: string; notification?: { id?: number } }) {
  return event?.actionId === 'tap' && event.notification?.id === id;
}

export function inboxAlarm(load: () => Promise<{ LocalNotifications: Alarm }>) {
  // Serialize schedule/cancel across component remounts. Permission prompts
  // can outlive a session, so invalidate them before waiting for the plugin.
  let version = 0;
  let work = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const result = work.then(operation);
    work = result.then(() => {}, () => {});
    return result;
  }
  async function pending(alarm: Alarm) {
    return (await alarm.getPending()).notifications.some(item => item.id === id);
  }
  return {
    pending: () => enqueue(async () => pending((await load()).LocalNotifications)),
    async schedule() {
      const session = version;
      const { LocalNotifications: alarm } = await load();
      let { display } = await alarm.checkPermissions();
      if (display === 'prompt' || display === 'prompt-with-rationale') {
        if (session !== version) return 'cancelled';
        ({ display } = await alarm.requestPermissions());
      }
      if (display !== 'granted') return 'denied';
      return enqueue(async () => {
        if (version !== session) return 'cancelled';
        if (!await pending(alarm)) {
          if (version !== session) return 'cancelled';
          const result = await alarm.schedule({ notifications: [{
            id, title: 'Swarm HQ', body: 'Check your decisions inbox.',
            schedule: { at: new Date(Date.now() + 15 * 60_000) }, isExactNotification: false,
          }] });
          if (!result.notifications.some(item => item.id === id)) throw new Error('Reminder unavailable');
        }
        return version === session ? 'scheduled' : 'cancelled';
      });
    },
    clear() {
      version++;
      return enqueue(async () => {
        const { LocalNotifications: alarm } = await load();
        await Promise.all([alarm.cancel({ notifications: [{ id }] }),
          alarm.removeDeliveredNotificationsById({ ids: [id] })]);
      });
    },
  };
}

export const reminders = inboxAlarm(phoneAlarm);
