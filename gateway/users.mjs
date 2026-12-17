import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UserStore, validUsername, passwordHash } from './store.mjs';

const [action, username, credentialPath] = process.argv.slice(2);
try {
  if (
    !['provision', 'rotate', 'remove'].includes(action) ||
    !validUsername(username) ||
    (action !== 'remove' && !credentialPath)
  ) {
    throw new Error(
      'Usage: node users.mjs provision|rotate USERNAME PRIVATE_CREDENTIALS_FILE, or node users.mjs remove USERNAME. Set USERS_FILE to choose the user database.',
    );
  }
  const store = new UserStore(process.env.USERS_FILE || './.local/users.json');
  if (action === 'remove') {
    await store.update(username, () => null);
  } else {
    const password = randomBytes(24).toString('base64url');
    const encoded = await passwordHash(password);
    const filename = path.resolve(credentialPath);
    await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
    await store.update(username, async (previous) => {
      if (action === 'provision' && previous)
        throw new Error('User already exists; use rotate to replace the password.');
      if (action === 'rotate' && !previous)
        throw new Error('User does not exist; use provision first.');
      await writeFile(
        filename,
        JSON.stringify(
          {
            website: process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:8080',
            username,
            password,
            changePasswordAt: '/account',
          },
          null,
          2,
        ) + '\n',
        { mode: 0o600, flag: 'wx' },
      );
      return {
        ...previous,
        ...encoded,
        profileMarker: previous?.profileMarker ?? randomBytes(32).toString('base64url'),
        revision: randomBytes(16).toString('hex'),
        updatedAt: new Date().toISOString(),
      };
    });
  }
  console.log(
    'User database updated. Credentials, if generated, were written only to the specified private file.',
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
