import { validUsername } from './store.mjs';

// Email sign-in is case-insensitive, without provider-specific alias rewriting.
export function normalizeEmail(value) {
  if (typeof value !== 'string') throw new Error('Enter an email address or leave it blank.');
  const email = value.trim().toLowerCase();
  if (!email) return '';
  const parts = email.split('@');
  if (email.length > 254 || parts.length !== 2 || parts[0].length > 64 ||
      !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(parts[0]) ||
      parts[0].startsWith('.') || parts[0].endsWith('.') || parts[0].includes('..') ||
      !parts[1].includes('.') || !parts[1].split('.').every(label =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw new Error('Enter a valid email address, such as name@example.com.');
  return email;
}

export function verifiedEmail(user) {
  const verified = user?.recoveryData?.verified;
  if (!user?.profileMarker || verified?.identity !== user.profileMarker) return '';
  try { return normalizeEmail(verified.email); } catch { return ''; }
}

// Called while holding the users file lock, including at final verification.
export function assertEmailAvailable(users, username, email) {
  const normalized = normalizeEmail(email);
  if (Object.entries(users).some(([name, user]) => name !== username && verifiedEmail(user) === normalized))
    throw Object.assign(new Error('This email is already verified for another account. Use a different address.'), { status: 409 });
}

export async function findSignInAccount(store, identifier) {
  if (typeof identifier !== 'string') return null;
  const value = identifier.trim().toLowerCase();
  if (validUsername(value)) {
    const user = await store.get(value);
    return user ? { username: value, user } : null;
  }
  let email;
  try { email = normalizeEmail(value); } catch { return null; }
  if (!email) return null;
  const matches = Object.entries((await store.read()).users)
    .filter(([username, user]) => validUsername(username) && verifiedEmail(user) === email);
  // Fail closed for any pre-existing ambiguous addresses.
  return matches.length === 1 ? { username: matches[0][0], user: matches[0][1] } : null;
}
