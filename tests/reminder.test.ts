import assert from 'node:assert/strict';
import test from 'node:test';
import type { PermissionState } from '@capacitor/core';
import type { ScheduleOptions } from '@capacitor/local-notifications';
import { inboxAlarm, isInboxTap } from '../src/web/reminder.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function fakePhone() {
  let display: PermissionState = 'granted';
  const calls: string[] = [];
  const scheduled: ScheduleOptions['notifications'] = [];
  const phone = {
    async checkPermissions() { calls.push('check'); return { display }; },
    async requestPermissions() { calls.push('request'); return { display }; },
    async getPending() { return { notifications: scheduled }; },
    async schedule({ notifications }: ScheduleOptions) {
      calls.push('schedule');
      scheduled.push(...notifications);
      return { notifications };
    },
    async cancel(options: { notifications: { id: number }[] }) {
      calls.push('cancel');
      assert.deepEqual(options.notifications, [{ id: 41015 }]);
      scheduled.length = 0;
    },
    async removeDeliveredNotificationsById({ ids }: { ids: number[] }) {
      calls.push('remove');
      assert.deepEqual(ids, [41015]);
    },
  };
  return { phone, calls, scheduled, service: inboxAlarm(async () => ({ LocalNotifications: phone })), allow(value: PermissionState) { display = value; } };
}

test('one inexact local reminder has generic content and only a tap can request the inbox', async () => {
  const { service, calls, scheduled } = fakePhone();
  assert.equal(await service.pending(), false);
  assert.deepEqual(calls, []);
  const now = Date.now();
  await Promise.all([service.schedule(), service.schedule()]);
  assert.equal(scheduled.length, 1);
  assert.equal(await service.pending(), true);
  const { schedule, ...content } = scheduled[0];
  assert.deepEqual(content, { id: 41015, title: 'Swarm HQ', body: 'Check your decisions inbox.', isExactNotification: false });
  assert.ok(schedule?.at && +schedule.at >= now + 900_000 && +schedule.at <= Date.now() + 900_000);
  assert.deepEqual(Object.keys(schedule), ['at']);
  assert.equal(isInboxTap({ actionId: 'tap', notification: content }), true);
  assert.equal(isInboxTap({ actionId: 'dismiss', notification: content }), false);
  assert.equal(isInboxTap({ actionId: 'tap', notification: { id: 42 } }), false);
  assert.equal(isInboxTap({ actionId: 'tap' }), false);
  await service.clear();
  assert.deepEqual(calls.slice(-2), ['cancel', 'remove']);
  assert.equal(await service.pending(), false);
});

test('permission denial and a prompt that outlives phone revocation cannot leave an alarm', async () => {
  const { service, calls, phone, allow } = fakePhone();
  allow('denied');
  assert.equal(await service.schedule(), 'denied');
  assert.deepEqual(calls, ['check']);
  allow('prompt');
  const prompted = deferred<void>();
  const answer = deferred<{ display: PermissionState }>();
  phone.requestPermissions = () => { prompted.resolve(); return answer.promise; };
  const pending = service.schedule();
  await prompted.promise;
  await service.clear();
  answer.resolve({ display: 'granted' });
  assert.equal(await pending, 'cancelled');
  assert.equal(await service.pending(), false);
  assert.ok(!calls.includes('schedule'));
});

test('clearing during native scheduling waits for the write before cancelling it', async () => {
  const { service, calls, phone } = fakePhone();
  const started = deferred<void>();
  const released = deferred<void>();
  const original = phone.schedule;
  phone.schedule = async options => { started.resolve(); await released.promise; return original(options); };
  const pending = service.schedule();
  await started.promise;
  const revoke = service.clear();
  released.resolve();
  assert.equal(await pending, 'cancelled');
  await revoke;
  assert.deepEqual(calls, ['check', 'schedule', 'cancel', 'remove']);
  assert.equal(await service.pending(), false);
});
