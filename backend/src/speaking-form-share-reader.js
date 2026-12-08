import { createHash, timingSafeEqual } from 'node:crypto';
import { parseSpeakingShareUrl } from './speaking-homework.js';
import { readSpeakingShare, SHARE_OPENING_ATTACHMENT, SHARE_NON_TEXT_TURN } from './speaking-share-reader.js';
import { assertSpeakingConversationLength } from './speaking-conversation-snapshot.js';

const digest = value => createHash('sha256').update(value).digest();

// Đọc một Share công khai cho Form → Lark. Quyền riêng này chỉ cho phép đọc,
// tách khỏi quyền ghi Speaking của các worker đang có.
export function createSpeakingFormShareReader({ token, readShare = readSpeakingShare }) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/u.test(token)) return null;
  const expected = digest('Bearer ' + token);
  let active = 0;
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const authorization = req.get('authorization');
    if (typeof authorization !== 'string' || !timingSafeEqual(expected, digest(authorization))) {
      return res.status(401).json({ code: 'FORM_SHARE_READER_UNAUTHORIZED' });
    }
    let share;
    try {
      share = parseSpeakingShareUrl(req.body?.url);
    } catch {
      return res.status(422).json({ code: 'FORM_SHARE_URL_INVALID' });
    }
    if (active >= 2) return res.status(429).json({ code: 'FORM_SHARE_READER_BUSY' });
    active++;
    try {
      const conversation = await readShare(share.url);
      const messages = conversation.messages
        .filter(message => ['user', 'assistant'].includes(message.role) && typeof message.text === 'string' && message.text.trim())
        .map(({ role, text }) => ({ role, text }));
      assertSpeakingConversationLength(messages);
      if (!messages.some(message => message.role === 'user') || !messages.some(message => message.role === 'assistant')) {
        return res.status(422).json({ code: 'FORM_SHARE_TRANSCRIPT_EMPTY' });
      }
      return res.json({
        conversationTitle: String(conversation.conversationTitle || '').slice(0, 500),
        messages,
      });
    } catch (failure) {
      if ([SHARE_OPENING_ATTACHMENT, SHARE_NON_TEXT_TURN, 'SHARE_TOO_LONG'].includes(failure?.code)) {
        return res.status(422).json({ code: failure.code });
      }
      return res.status(502).json({ code: 'FORM_SHARE_READ_UNAVAILABLE' });
    } finally {
      active--;
    }
  };
}
