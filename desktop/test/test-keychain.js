'use strict';
// Window tests start the app with a throwaway HOME. On macOS that HOME has no login keychain, so the first keychain use (Electron's
// safeStorage creates its key even when only asked whether encryption is available) waits for good on a password prompt nobody can
// answer: in CI the main process simply stops answering. Call right after launch: on macOS a stand-in keychain for the test that
// still never writes a key in the clear; elsewhere nothing changes (Linux CI has no keyring, so the "no keychain" path is checked).
async function testKeychain(app) {
  if (process.platform !== 'darwin') return;
  await app.evaluate(({ safeStorage }) => {
    Object.assign(safeStorage, { isEncryptionAvailable: () => true,
      encryptString: t => Buffer.from('e2e:' + Buffer.from(String(t)).toString('base64')),
      decryptString: b => Buffer.from(Buffer.from(b).toString().slice(4), 'base64').toString() });
  });
}
module.exports = { testKeychain };
