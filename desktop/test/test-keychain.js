'use strict';
// Window tests start the app with a throwaway HOME. On macOS that HOME has no login keychain, so the first keychain use (Electron's
// safeStorage creates its key even when only asked whether encryption is available) waits for good on a password prompt nobody can
// answer: in CI the main process simply stops answering. Call right after launch: on macOS the app is told there is no keychain,
// the same answer Linux CI gets (no keyring there), so the walk takes the same "no keychain" path on both; elsewhere nothing changes.
async function testKeychain(app) {
  if (process.platform !== 'darwin') return;
  await app.evaluate(({ safeStorage }) => {
    Object.assign(safeStorage, { isEncryptionAvailable: () => false,
      encryptString: () => { throw new Error('no keychain in this test'); }, decryptString: () => { throw new Error('no keychain in this test'); } });
  });
}
module.exports = { testKeychain };
