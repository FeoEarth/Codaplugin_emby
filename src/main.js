// SPDX-License-Identifier: AGPL-3.0-or-later
import { accounts } from './auth.js';
import { library } from './library.js';
import { playback } from './audio.js';

export function activate(coda) {
  const session = accounts(coda);
  coda.sources.register({
    id: 'emby',
    capabilities: {
      'auth@1': session.auth,
      ...library(coda, session.use),
      'playback.audio@1': playback(coda, session.use)
    }
  });
  return session.dispose;
}
