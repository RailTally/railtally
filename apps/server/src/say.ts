// Error messages the server itself sends (not from core). The words are in core's message file
// under `server.*` (packages/core/src/locales/<language>/core.json), so the screen translates
// them by key exactly like core errors: spread the result into the JSON body.
//   c.json({ error: 'not_found', ...say('server.invites.notValid') }, 404)

import { type MessageKey, type MessageParams, msg } from '@railtally/core';

export function say(key: MessageKey, params: MessageParams = {}) {
  const m = msg(key, params);
  return { message: m.text, messageKey: m.key, params: m.params };
}
