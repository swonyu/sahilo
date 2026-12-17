import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';
import { createBridgeMailer } from './bridge-mailer.mjs';

// Ephemeral synthetic TLS identity, never a user's key or actual Bridge credential.
const dir = mkdtempSync(join(tmpdir(), 'streamio-bridge-test-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'ca.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
writeFileSync(join(dir, 'user'), 'synthetic-user', { mode: 0o600 });
writeFileSync(join(dir, 'pass'), 'synthetic-password', { mode: 0o600 });
const ca = readFileSync(join(dir, 'ca.pem'), 'utf8');
const env = { RECOVERY_MAIL_ENABLED: 'true', RECOVERY_MAIL_FROM: 'recovery@example.invalid', RECOVERY_BRIDGE_HOST: '127.0.0.1', RECOVERY_BRIDGE_PORT: '1025', RECOVERY_BRIDGE_CA_FILE: join(dir, 'ca.pem'), RECOVERY_BRIDGE_USERNAME_FILE: join(dir, 'user'), RECOVERY_BRIDGE_PASSWORD_FILE: join(dir, 'pass') };
const message = { from: 'recovery@example.invalid', to: 'test@example.com', subject: 'Synthetic test', text: 'Synthetic recovery code' };
after(() => rmSync(dir, { recursive: true, force: true }));

test('disabled loader has zero file and transport activity', () => {
  const fail = () => { throw Error('must not be called'); };
  const mailer = createBridgeMailer({ env: {}, readFile: fail, createTransport: fail });
  assert.equal(mailer.enabled, false); assert.match(mailer.setupMessage, /disabled/); mailer.close();
});
test('enabled invalid config fails closed with fixed redacted message', () => {
  for (const changes of [
    { RECOVERY_BRIDGE_HOST: 'smtp.evil.example' }, { RECOVERY_BRIDGE_HOST: '8.8.8.8' },
    { RECOVERY_BRIDGE_HOST: '169.254.169.254' }, { RECOVERY_BRIDGE_HOST: '192.168.1.2' },
    { RECOVERY_BRIDGE_HOST: '0.0.0.0' }, { RECOVERY_BRIDGE_PORT: '25' },
    { RECOVERY_BRIDGE_PORT: '1025/path' }, { RECOVERY_MAIL_FROM: 'different@example.com' },
    { RECOVERY_BRIDGE_TLS_SERVERNAME: 'bad\r\nname' }, { RECOVERY_BRIDGE_CA_FILE: '/nonexistent/synthetic-secret' },
  ]) {
    const mailer = createBridgeMailer({ env: { ...env, ...changes } });
    assert.equal(mailer.enabled, false); assert.ok(!mailer.setupMessage.includes('synthetic-secret'));
  }
  const brokenReader = createBridgeMailer({ env, readFile: () => { throw Error('PRIVATE PASSWORD DETAILS'); } });
  assert.ok(!brokenReader.setupMessage.includes('PRIVATE'));
});
test('credential file symlinks and unsafe permissions are rejected', () => {
  const file = join(dir, 'unsafe'); writeFileSync(file, 'synthetic', { mode: 0o644 }); chmodSync(file, 0o644);
  const link = join(dir, 'linked'); symlinkSync(join(dir, 'pass'), link);
  for (const path of [file, link]) assert.equal(createBridgeMailer({ env: { ...env, RECOVERY_BRIDGE_PASSWORD_FILE: path } }).enabled, false);
});
test('CA trust file rejects group/other write permissions while accepting 0644', () => {
  const path = join(dir, 'mutable-ca.pem'); writeFileSync(path, ca);
  for (const mode of [0o666, 0o664, 0o646]) {
    chmodSync(path, mode);
    assert.equal(createBridgeMailer({ env: { ...env, RECOVERY_BRIDGE_CA_FILE: path } }).enabled, false);
  }
  chmodSync(path, 0o644);
  assert.equal(createBridgeMailer({ env: { ...env, RECOVERY_BRIDGE_CA_FILE: path } }).enabled, true);
});
test('configured adapter enforces STARTTLS, fixed envelope, deadlines, redaction and explicit accepted recipient', async () => {
  let config, payload, closed = 0;
  const mailer = createBridgeMailer({ env, createTransport: options => {
    config = options; return { sendMail: async value => { payload = value; return { accepted: [message.to], rejected: [] }; }, close: () => closed++ };
  } });
  assert.equal(mailer.enabled, true); assert.equal(config, undefined);
  await mailer.send(message);
  assert.equal(config.requireTLS, true); assert.equal(config.ignoreTLS, false); assert.equal(config.secure, false);
  assert.equal(config.tls.rejectUnauthorized, true); assert.equal(config.tls.ca, ca.trim()); assert.equal(config.tls.minVersion, 'TLSv1.2');
  assert.equal(config.connectionTimeout, 5000); assert.equal(config.socketTimeout, 10000);
  assert.equal(config.logger, false); assert.equal(config.debug, false);
  assert.deepEqual(payload.envelope, { from: message.from, to: [message.to] }); assert.equal(closed, 1);
  await assert.rejects(mailer.send({ ...message, from: 'other@example.com' }), /delivery is unavailable/);
  await assert.rejects(mailer.send({ ...message, to: 'test@example.com\r\nBcc: other@example.com' }));
  mailer.close(); await assert.rejects(mailer.send(message));
  for (const result of [{ accepted: [] }, { accepted: [message.to], rejected: ['other@example.com'] }]) {
    const rejected = createBridgeMailer({ env, createTransport: () => ({ sendMail: async () => result, close() {} }) });
    await assert.rejects(rejected.send(message), /delivery is unavailable/);
  }
  const failed = createBridgeMailer({ env, createTransport: () => ({ sendMail: async () => { throw Error('SECRET TOKEN'); }, close() {} }) });
  await assert.rejects(failed.send(message), error => error.message === 'Recovery email delivery is unavailable.');
});
test('explicit private endpoint opt-in and concurrency cap do not silently queue', async () => {
  const resolves = [];
  const mailer = createBridgeMailer({ env: { ...env, RECOVERY_BRIDGE_HOST: '192.168.1.20', RECOVERY_BRIDGE_ALLOW_PRIVATE_ENDPOINT: 'true' }, createTransport: () => ({ sendMail: () => new Promise(resolve => resolves.push(resolve)), close() {} }) });
  assert.equal(mailer.enabled, true);
  const first = mailer.send(message), second = mailer.send(message);
  await assert.rejects(mailer.send(message));
  resolves.forEach(resolve => resolve({ accepted: [message.to] })); await Promise.all([first, second]); mailer.close();
});
test('total deadline closes a stalled transport and frees its concurrency slot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let closed = 0;
  const mailer = createBridgeMailer({ env, createTransport: () => ({ sendMail: () => new Promise(() => {}), close: () => { closed++; } }) });
  const pending = assert.rejects(mailer.send(message), error => error.message === 'Recovery email delivery is unavailable.');
  t.mock.timers.tick(15000); await pending; assert.equal(closed, 1);
  mailer.close();
});

// Tiny test-only SMTP peer verifies actual Nodemailer wire/TLS behavior. Not a production client.
async function smtpFixture(t, { offerTLS = true } = {}) {
  const sockets = new Set(), commands = [], state = { plaintextAuth: false, delivered: false };
  const context = tls.createSecureContext({ key: readFileSync(join(dir, 'key.pem')), cert: ca });
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
    socket.write('220 synthetic.local ESMTP\r\n');
    const listen = (connection, encrypted) => {
      let buffer = '', data = false;
      const handler = chunk => {
        buffer += chunk.toString();
        while (buffer.includes('\r\n')) {
          const index = buffer.indexOf('\r\n'), line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          if (data) { if (line === '.') { data = false; state.delivered = true; connection.write('250 accepted\r\n'); } continue; }
          const verb = line.split(' ')[0]; commands.push(verb);
          if (verb === 'EHLO') connection.write(`250-synthetic.local\r\n${!encrypted && offerTLS ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN\r\n`);
          else if (verb === 'STARTTLS' && offerTLS) {
            connection.removeListener('data', handler); connection.write('220 TLS ready\r\n');
            const secured = new tls.TLSSocket(connection, { isServer: true, secureContext: context });
            sockets.add(secured); secured.on('error', () => {}); secured.on('close', () => sockets.delete(secured)); listen(secured, true); return;
          } else if (verb === 'AUTH') { if (!encrypted) state.plaintextAuth = true; connection.write('235 authenticated\r\n'); }
          else if (verb === 'MAIL' || verb === 'RCPT') connection.write('250 ok\r\n');
          else if (verb === 'DATA') { data = true; connection.write('354 data\r\n'); }
          else if (verb === 'QUIT') connection.end('221 bye\r\n');
          else connection.write('500 unsupported\r\n');
        }
      };
      connection.on('data', handler);
    };
    listen(socket, false);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { sockets.forEach(socket => socket.destroy()); await new Promise(resolve => server.close(resolve)); });
  return { env: { ...env, RECOVERY_BRIDGE_PORT: String(server.address().port) }, state, commands };
}
test('actual Nodemailer delivers only after validated STARTTLS to a synthetic local peer', async t => {
  const fixture = await smtpFixture(t); const mailer = createBridgeMailer({ env: fixture.env }); t.after(() => mailer.close());
  await mailer.send(message); assert.equal(fixture.state.delivered, true); assert.equal(fixture.state.plaintextAuth, false);
  assert.ok(fixture.commands.indexOf('STARTTLS') < fixture.commands.indexOf('AUTH'));
});
test('actual Nodemailer rejects missing STARTTLS and wrong certificate name without sending credentials', async t => {
  for (const useTLS of [false, true]) {
    const fixture = await smtpFixture(t, { offerTLS: useTLS });
    const mailer = createBridgeMailer({ env: { ...fixture.env, RECOVERY_BRIDGE_TLS_SERVERNAME: useTLS ? 'wrong.example' : 'localhost' } }); t.after(() => mailer.close());
    await assert.rejects(mailer.send(message), error => error.message === 'Recovery email delivery is unavailable.');
    assert.equal(fixture.state.delivered, false); assert.equal(fixture.state.plaintextAuth, false); assert.ok(!fixture.commands.includes('AUTH'));
  }
});
