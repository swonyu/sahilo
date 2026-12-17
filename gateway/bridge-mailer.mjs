import { openSync, fstatSync, readFileSync, closeSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { X509Certificate } from 'node:crypto';
import nodemailer from 'nodemailer';

const FROM = 'recovery@example.invalid';
const CONFIG_ERROR = 'Recovery mail configuration is invalid. Check the approved Bridge endpoint, certificate and private credential files.';
const SEND_ERROR = 'Recovery email delivery is unavailable.';
const address = value => typeof value === 'string' && value.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(value);

function privateFile(filename, { secret = false } = {}) {
  if (!isAbsolute(filename || '')) throw Error(CONFIG_ERROR);
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 64 * 1024 || (secret && ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())))) throw Error(CONFIG_ERROR);
    if (!secret && ((stat.mode & 0o022) !== 0 || (process.getuid && stat.uid !== process.getuid() && stat.uid !== 0))) throw Error(CONFIG_ERROR);
    const value = readFileSync(fd, 'utf8').trim();
    if (!value || value.includes('\0')) throw Error(CONFIG_ERROR);
    return value;
  } finally { closeSync(fd); }
}
function permittedHost(host, allowPrivate) {
  if (host === '127.0.0.1' || host === '::1') return true;
  if (!allowPrivate || isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// This function never writes configuration or credentials. Disabled means zero file/network I/O.
// Injectable transport/file reader are for synthetic tests, not end-user request parameters.
export function createBridgeMailer({ env = process.env, readFile = privateFile, createTransport = nodemailer.createTransport } = {}) {
  const disabled = message => Object.freeze({ enabled: false, setupMessage: message, close() {} });
  if (env.RECOVERY_MAIL_ENABLED !== 'true') return disabled('Recovery mail is disabled.');
  let settings;
  try {
    if (env.RECOVERY_MAIL_FROM && env.RECOVERY_MAIL_FROM !== FROM) throw Error(CONFIG_ERROR);
    const host = env.RECOVERY_BRIDGE_HOST;
    const port = Number(env.RECOVERY_BRIDGE_PORT);
    const servername = env.RECOVERY_BRIDGE_TLS_SERVERNAME || 'localhost';
    if (!permittedHost(host, env.RECOVERY_BRIDGE_ALLOW_PRIVATE_ENDPOINT === 'true') || !Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(servername)) throw Error(CONFIG_ERROR);
    const ca = readFile(env.RECOVERY_BRIDGE_CA_FILE, { secret: false });
    // Parse before opening any connection. Trust only this explicitly supplied certificate.
    new X509Certificate(ca);
    const user = readFile(env.RECOVERY_BRIDGE_USERNAME_FILE, { secret: true });
    const pass = readFile(env.RECOVERY_BRIDGE_PASSWORD_FILE, { secret: true });
    if (user.length > 1024 || pass.length > 4096 || /[\r\n]/.test(user + pass)) throw Error(CONFIG_ERROR);
    settings = {
      host, port, secure: false, requireTLS: true, ignoreTLS: false,
      auth: { user, pass }, tls: { ca, servername, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10_000,
      pool: false, logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true,
    };
  } catch { return disabled(CONFIG_ERROR); }
  const transports = new Set(); let closed = false;
  return Object.freeze({
    enabled: true,
    // Configured is not proof of connectivity. No network is touched until a send.
    setupMessage: 'Bridge transport is configured; delivery has not been verified.',
    close() { closed = true; for (const transport of transports) { try { transport.close(); } catch {} } transports.clear(); },
    async send(message) {
      if (closed || transports.size >= 2 || message?.from !== FROM || !address(message?.to) || typeof message?.subject !== 'string' || /[\r\n]/.test(message.subject) || message.subject.length > 200 || typeof message?.text !== 'string' || message.text.length > 16_384) throw Error(SEND_ERROR);
      let transport, timeout;
      try {
        transport = createTransport(settings); transports.add(transport);
        const result = await Promise.race([
          transport.sendMail({ from: FROM, to: message.to, subject: message.subject, text: message.text, envelope: { from: FROM, to: [message.to] }, disableFileAccess: true, disableUrlAccess: true }),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(Error(SEND_ERROR)), 15_000); }),
        ]);
        if (!Array.isArray(result?.accepted) || !result.accepted.includes(message.to) || result.rejected?.length) throw Error(SEND_ERROR);
      } catch { throw Error(SEND_ERROR); }
      finally {
        clearTimeout(timeout);
        if (transport) { transports.delete(transport); try { transport.close(); } catch {} }
      }
    },
  });
}
