import { reminders } from './reminder.js';
import { Capacitor } from '@capacitor/core';

export const native = Capacitor.isNativePlatform();
const key = 'swarm-phone-v1';
type Session = { origin: string; credential: string };
let current: Session | null = null;
let loading: Promise<Session | null> | undefined;

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function coordinator(address: string) {
  const url = new URL(address.trim());
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password ||
      url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) throw new Error('Enter only your HTTPS workspace address.');
  return url.origin;
}

async function vault() {
  if (!native || !Capacitor.isPluginAvailable('SecureStorage')) throw new Error('Secure device storage unavailable.');
  return import('@aparajita/capacitor-secure-storage');
}

async function restore() {
  const { SecureStorage } = await vault();
  const data = await SecureStorage.get(key);
  if (!data) return null;
  const session = data as Session;
  if (coordinator(session.origin) !== session.origin || !/^[\w-]{43}$/.test(session.credential)) {
    await SecureStorage.remove(key);
    return null;
  }
  return current = session;
}

export async function forgetPhone() {
  // A notification failure must never keep a revoked credential alive.
  if (native) void reminders.clear().catch(() => {});
  current = null;
  loading = undefined;
  const { SecureStorage } = await vault();
  await SecureStorage.remove(key);
}

async function send(origin: string, path: string, body?: object, credential?: string, signal?: AbortSignal) {
  return fetch(origin + '/api/v1' + (native ? '/phone' : '') + path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: native ? 'omit' : 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(credential && { Authorization: 'Bearer ' + credential }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? (native && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined),
  });
}

export async function connectPhone(address: string, name: string, input: string) {
  const origin = coordinator(address);
  const code = input.replace(/[ -]/g, '').toUpperCase();
  if (!/^[A-F0-9]{20}$/.test(code)) throw new Error('Enter all five groups of the phone code.');
  const { SecureStorage, KeychainAccess } = await vault();
  const response = await send(origin, '/connect', { name, code });
  if (!response.ok) throw new Error('Could not connect. Check the workspace address and generate a fresh code.');
  const { credential } = await response.json();
  if (typeof credential !== 'string' || !/^[\w-]{43}$/.test(credential)) throw new Error('Invalid workspace response.');
  const session = { origin, credential };
  try {
    await SecureStorage.set(key, session, false, false, KeychainAccess.whenUnlockedThisDeviceOnly);
  } catch {
    await send(origin, '/logout', {}, credential).catch(() => {});
    throw new Error('Could not store this session. Revoke the device from your browser.');
  }
  current = session;
  loading = undefined;
}

export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const session = native ? current ?? await (loading ??= restore()) : null;
  if (native && !session) throw new ApiError(401, 'Connect this phone');
  const response = await send(session?.origin ?? '', path, body, session?.credential, signal);
  const data = await response.json();
  if (native && !current) throw new ApiError(401, 'Phone access ended.');
  if (native && current !== session) throw new Error('Session changed.');
  if (native && (response.status === 401 || (path === '/logout' && response.ok))) await forgetPhone();
  if (!response.ok) throw new ApiError(response.status, data.error ?? 'Request failed');
  return data as T;
}
