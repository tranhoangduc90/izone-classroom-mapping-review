import { google403Message } from './google-403-message.mjs';
import { google403Kind } from './google-403.mjs';
import { SpeakingHomeworkError } from './speaking-homework.js';

export async function speaking403(response) {
  let kind;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 65536) return;
      chunks.push(chunk);
    }
    kind = google403Kind(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch { return; }
  if (kind === 'UNKNOWN') return;
  const message = google403Message('GOOGLE_' + kind + '_403');
  return new SpeakingHomeworkError('DOC_HTTP_403_' + kind, message, 403);
}
