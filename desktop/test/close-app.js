'use strict';
// Closing the app asks first when work is in hand (quit-work.js). A test that is over answers 「现在就关」.
module.exports = async app => {
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); }).catch(() => {});
  await app.close().catch(() => {});
};
