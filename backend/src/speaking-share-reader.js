import {tutorReply,componentKey,hasPreface,transferMarker} from './speaking-handoff.js';
export {tutorReply};
import { conversationSnapshot,assertSpeakingConversationLength } from './speaking-conversation-snapshot.js';
import https from 'node:https';
import {beginSpeakingProviderRequest,speakingProviderCall} from './speaking-provider-journal.js';
import { createGunzip, createBrotliDecompress, createInflate } from 'node:zlib';

const DEFAULT_ENDPOINT = 'https://ducizone.ddns.net/dispatcher/webhook/phan_phoi_get_chatgpt';
const MAX_HTML_BYTES = 12 * 1024 * 1024;
export const SHARE_OPENING_ATTACHMENT = 'SHARE_OPENING_ATTACHMENT_ONLY';
export const SHARE_NON_TEXT_TURN = 'SHARE_NON_TEXT_TURN';

function validateShareUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Link share không hợp lệ.');
  }

  const allowedHosts = new Set(['chatgpt.com', 'www.chatgpt.com', 'chat.openai.com']);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || !allowedHosts.has(url.hostname) || !url.pathname.startsWith('/share/')) {
    throw new Error('Chỉ chấp nhận link HTTPS dạng chatgpt.com/share/...');
  }
  return url.toString();
}

function pickHtml(body) {
  if (typeof body?.data === 'string' && body.data.includes('<!DOCTYPE html')) return body.data;
  if (typeof body?.html === 'string' && body.html.includes('<!DOCTYPE html')) return body.html;
  if (typeof body?.body === 'string' && body.body.includes('<!DOCTYPE html')) return body.body;

  if (Array.isArray(body?.data)) {
    for (const step of body.data) {
      const result = step?.results?.[0];
      if (typeof result?.html === 'string' && result.html.includes('<!DOCTYPE html')) return result.html;
      if (typeof result?.text === 'string' && result.text.includes('<!DOCTYPE html')) return result.text;
    }
  }

  throw new Error('Webhook không trả HTML ChatGPT hợp lệ.');
}

function extractEnqueueArgs(html) {
  const output = [];
  const needle = 'streamController.enqueue("';
  let cursor = 0;

  while (true) {
    const start = html.indexOf(needle, cursor);
    if (start === -1) break;

    let index = start + needle.length;
    let buffer = '';
    let escaped = false;

    while (index < html.length) {
      const char = html[index];
      if (escaped) {
        buffer += char;
        escaped = false;
      } else if (char === '\\') {
        buffer += char;
        escaped = true;
      } else if (char === '"') {
        break;
      } else {
        buffer += char;
      }
      index += 1;
    }

    output.push(buffer);
    cursor = index + 1;
  }

  return output;
}

function pickMainPayload(strings) {
  return strings.find((value) =>
    value.trim().startsWith('[') &&
    value.includes('"mapping"') &&
    (value.includes('"linear_conversation"') || value.includes('"current_node"'))
  ) || strings.find((value) =>
    value.trim().startsWith('[') && value.includes('"mapping"')
  ) || null;
}

function findConversationIndex(payload) {
  const titleIndex = payload.indexOf('title');
  const mappingIndex = payload.indexOf('mapping');
  const currentNodeIndex = payload.indexOf('current_node');
  const linearIndex = payload.indexOf('linear_conversation');

  for (let index = 0; index < payload.length; index += 1) {
    const value = payload[index];
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;

    const has = (target) => target !== -1 && Object.prototype.hasOwnProperty.call(value, `_${target}`);
    if (has(mappingIndex) && (has(titleIndex) || has(currentNodeIndex) || has(linearIndex))) {
      return index;
    }
  }

  return -1;
}

function decodeDevalue(payload, rootIndex) {
  const memo = new Map();

  function decodeAt(index) {
    if (typeof index !== 'number' || index < 0) return index;
    if (memo.has(index)) return memo.get(index);

    const value = payload[index];
    if (!value || typeof value !== 'object') return value;

    if (Array.isArray(value)) {
      const array = [];
      memo.set(index, array);
      for (const entry of value) {
        array.push(typeof entry === 'number' ? decodeAt(entry) : entry);
      }
      return array;
    }

    const object = {};
    memo.set(index, object);
    for (const [encodedKey, encodedValue] of Object.entries(value)) {
      const key = /^_\d+$/.test(encodedKey)
        ? payload[Number.parseInt(encodedKey.slice(1), 10)]
        : encodedKey;
      object[key] = typeof encodedValue === 'number' && encodedValue >= 0
        ? decodeAt(encodedValue)
        : encodedValue;
    }
    return object;
  }

  return decodeAt(rootIndex);
}

function messageText(message) {
  const content = message?.content || {};
  if (content.content_type === 'text' && Array.isArray(content.parts)) {
    return content.parts.join('\n');
  }
  return JSON.stringify(content);
}

function isVisibleMessage(message) {
  if (!message || !['user', 'assistant'].includes(message?.author?.role)) return false;
  if (message?.metadata?.is_visually_hidden_from_conversation) return false;
  if (message?.content?.content_type === 'model_editable_context') return false;
  return messageText(message).trim().length > 0;
}

function buildOrderedMessages(conversation) {
  const mapping = conversation?.mapping || {};
  const seen = new Set();

  function push(nodeId, target) {
    if (!nodeId || seen.has(nodeId)) return;
    const message = mapping[nodeId]?.message;
    if (!isVisibleMessage(message)) return;
    seen.add(nodeId);
    target.push({
      id: message.id,
      node_id: nodeId,
      role: message.author.role,
      create_time: message.create_time ?? null,
      update_time: message.update_time ?? null,
      text: messageText(message),
    });
  }

  const linearMessages = [];
  const linear = Array.isArray(conversation?.linear_conversation)
    ? conversation.linear_conversation
    : [];

  for (const value of linear) {
    if (typeof value === 'string') {
      push(value, linearMessages);
    } else if (value && typeof value === 'object') {
      push(value.id || value.message_id || value.node_id, linearMessages);
    }
  }
  if (linearMessages.length) {
    return { orderedBy: 'linear_conversation', messages: linearMessages };
  }

  const chainIds = [];
  let current = conversation?.current_node;
  while (current && typeof current === 'string' && mapping[current] && !chainIds.includes(current)) {
    chainIds.push(current);
    current = mapping[current]?.parent || null;
  }

  const chainMessages = [];
  chainIds.reverse().forEach((nodeId) => push(nodeId, chainMessages));
  if (chainMessages.length) {
    return { orderedBy: 'current_node_parent_chain', messages: chainMessages };
  }

  const sortedMessages = Object.entries(mapping)
    .map(([nodeId, node]) => {
      const message = node?.message;
      if (!isVisibleMessage(message)) return null;
      return {
        id: message.id,
        node_id: nodeId,
        role: message.author.role,
        create_time: message.create_time ?? null,
        update_time: message.update_time ?? null,
        text: messageText(message),
      };
    })
    .filter(Boolean)
    .sort((left, right) => (left.create_time ?? 0) - (right.create_time ?? 0));

  return { orderedBy: 'create_time_fallback', messages: sortedMessages };
}

// Nhận Share công khai; đọc HTTPS với header tối đa 64 KiB, thân tối đa 12 MiB.
// Redirect vẫn phải là Share hợp lệ; deadline chung chặn treo/nhỏ giọt dữ liệu.
// Trả HTML đầy đủ cho parser; lỗi mạng/trang thiếu dữ liệu không thành bài chưa đạt.
async function fetchDirectHtml(shareUrl, deadline, redirects = 0, attempt = 1) {
  validateShareUrl(shareUrl);
  if (redirects > 4 || Date.now() >= deadline) throw new Error('SHARE_READ_LIMIT');
  return new Promise((resolve, reject) => {
    const provider=beginSpeakingProviderRequest('share_direct',{attempt,reason:redirects?'redirect':attempt>1?'retry':'initial'});
    const request = https.get(shareUrl, {
      maxHeaderSize: 64 * 1024,
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'vi-VN,vi;q=0.9,en;q=0.8',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36',
      },
    }, response => {
      provider.headers(response.statusCode);
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        try {
          const next = new URL(response.headers.location, shareUrl).toString();
          validateShareUrl(next);
          resolve(fetchDirectHtml(next, deadline, redirects + 1, attempt));
        } catch (error) { reject(error); }
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`ChatGPT trả HTTP ${response.statusCode}.`));
        return;
      }
      const decoder = { gzip: createGunzip, br: createBrotliDecompress, deflate: createInflate }[response.headers['content-encoding']];
      const body = decoder ? response.pipe(decoder()) : response;
      let length = 0;
      const chunks = [];
      response.on('error', reject);
      body.on('error', reject);
      body.on('data', chunk => {
        length += chunk.length;
        if (length > MAX_HTML_BYTES) {
          const error = new Error('SHARE_HTML_TOO_LARGE');
          body.destroy(error); request.destroy(error); reject(error);
        } else chunks.push(chunk);
      });
      body.on('end', () => {
        const html = Buffer.concat(chunks).toString('utf8');
        if (!/^\s*<!doctype html/i.test(html)) reject(new Error('ChatGPT không trả HTML hợp lệ.'));
        else resolve(html);
      });
    });
    request.on('error', error=>{provider.failed(error);reject(error);});
  });
}

function shareReadError(code,message,details={},cause){
  const error=new Error(message,{cause});error.code=code;error.stage='read_share';error.details=details;return error;
}
async function fetchViaN8n(shareUrl,deadline) {
  const endpoint = process.env.CODEX_CHATGPT_SHARE_ENDPOINT || DEFAULT_ENDPOINT;
  let lastError;
  for(let attempt=0;attempt<2;attempt++){
    const remaining=deadline-Date.now();
    if(remaining<=0)throw shareReadError('SHARE_FALLBACK_TIMEOUT','Đường đọc dự phòng đã hết thời gian.',{},lastError);
    try{
      const response=await speakingProviderCall('share_gateway',fetch,{attempt:attempt+1,reason:attempt?'retry':'initial'})(endpoint,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({result:shareUrl}),signal:AbortSignal.timeout(Math.min(20_000,remaining))});
      if(!response.ok){
        let body;try{body=await response.json();}catch{}
        const code=response.status>=500?'SHARE_FALLBACK_UNAVAILABLE':`SHARE_FALLBACK_HTTP_${response.status}`;
        const error=shareReadError(code,`Gateway đọc Share gặp lỗi (${response.status}).`,
          {httpStatus:response.status,gatewayCode:body?.error?.code||null,operationId:body?.error?.operation_id||null,attempt:attempt+1});
        error.permanent=response.status<500&&![408,409,429].includes(response.status);throw error;
      }
      let body;try{body=await response.json();}catch(cause){throw shareReadError('SHARE_FALLBACK_JSON_INVALID','Đường đọc dự phòng trả dữ liệu chưa hợp lệ.',{},cause);}
      try{return pickHtml(body);}catch(cause){throw shareReadError('SHARE_FALLBACK_HTML_INVALID','Đường đọc dự phòng chưa trả HTML ChatGPT hợp lệ.',{},cause);}
    }catch(error){
      lastError=error.code?.startsWith('SHARE_')?error:shareReadError(
        ['TimeoutError','AbortError'].includes(error.name)?'SHARE_FALLBACK_TIMEOUT':'SHARE_FALLBACK_NETWORK',
        'Chưa kết nối được đường đọc Share dự phòng.',{},error);
      if(error.permanent||attempt===1||Date.now()+250>=deadline)throw lastError;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
  }
  throw lastError;
}

const octaneUserFrameFields = new Set([
  'id', 'role', 'text', 'isStreaming', 'attachments', 'fileAttachments', 'authenticatedImagePreviews',
  'attribution', 'isInitialScrollTarget', 'hideIntervention', 'iconSprite', 'desktopActions',
  'copyLabel', 'selectTextLabel', 'temporaryChat', 'attachedImagesLabel', 'feedbackReadOnly',
]);

function isEmptyOctaneUserRow(row) {
  const { frame, source } = row;
  return frame.role === 'user' && frame.isStreaming === false
    && Object.keys(row).every(key => ['key', 'origin', 'frame', 'source'].includes(key))
    && Object.keys(frame).every(key => octaneUserFrameFields.has(key))
    && Array.isArray(frame.attachments) && frame.attachments.length === 0
    && Array.isArray(frame.fileAttachments) && frame.fileAttachments.length === 0
    && (frame.authenticatedImagePreviews === false || frame.authenticatedImagePreviews === undefined)
    && (source == null || (!Array.isArray(source) && typeof source === 'object' && Object.keys(source).length === 0));
}

function octaneReadError(code, source, rowNumber, role, attachmentKind) {
  const details = { source, rowNumber, role, attachmentKind };
  console.warn(JSON.stringify({ event: 'speaking_share_octane_row_rejected', code, ...details }));
  return Object.assign(new Error(code), { code, stage: 'read_share', details });
}

function parseConversationHtml(html, source, splitImages, allowFileHandoff) {
  // Share hiện có cả React Router stream và Octane transcript JSON.
  // Chỉ lấy text/markdown gốc theo thứ tự rows; không lấy HTML đã render hay mẫu UI.
  const octane = html.match(/<script\b[^>]*\bid=["']octane-conversation-transcript["'][^>]*>([\s\S]*?)<\/script>/i);
  if (octane) {
    const transcript = JSON.parse(octane[1]);
    if (!Array.isArray(transcript.rows)) throw new Error('OCTANE_TRANSCRIPT_INVALID');
    const messages = [];
    const segments=[];
    let imageBreak=false;
    let openingFile=false;
    const seenIds = new Set();
    for (const [index, row] of transcript.rows.entries()) {
      const rowNumber = index + 1;
      const role = row?.frame?.role;
      if (!['user', 'assistant'].includes(role)) continue;
      // DIL cung cấp bản văn bản đầy đủ riêng; không thực thi code hay lấy constants/UI.
      const text = role === 'user' ? row.frame.text
        : row.source?.markdown?.trim() ? row.source.markdown : row.source?.dil?.fallbackMarkdown;
      const id = row.frame.id || row.source?.messageId;
      if (messages.length === 0 && role === 'user' && typeof id === 'string' && id
        && typeof text === 'string' && !text.trim()
        && Array.isArray(row.frame.fileAttachments)
        && row.frame.fileAttachments.some(attachment => attachment?.kind === 'file')) {
        // A share hides the contents of an uploaded handoff. Never infer or
        // grade that text. Defer only the first file of a subsequent share.
        if (!allowFileHandoff || index !== 0 || !id.trim() || row.frame.isStreaming !== false
          || row.frame.fileAttachments.length !== 1 || row.frame.attachments?.length
          || row.frame.audio || row.source?.audio) {
          throw shareReadError(SHARE_OPENING_ATTACHMENT, 'OCTANE_MESSAGE_INVALID');
        }
        seenIds.add(id);
        openingFile=true;
        continue;
      }
      // A completed empty assistant frame is not feedback. Never discard DIL,
      // references, attachments, partial streams or a duplicate id.
      if(role==='assistant' && typeof id==='string' && id.trim() && !seenIds.has(id)
        && row.frame.isStreaming===false && row.source?.status==='complete'
        && row.source.markdown==='' && row.source.dil===null
        && Array.isArray(row.source.references) && !row.source.references.length
        && !row.frame.attachments?.length && !row.frame.fileAttachments?.length
        && !row.frame.audio && !row.source.audio){
        seenIds.add(id);
        console.info(JSON.stringify({event:'speaking_share_empty_assistant',source,rowNumber}));
        continue;
      }
      if (typeof id !== 'string' || !id.trim() || typeof text !== 'string') {
        throw octaneReadError('OCTANE_MESSAGE_INVALID', source, rowNumber, role);
      }
      if (seenIds.has(id)) throw octaneReadError('OCTANE_TRANSCRIPT_INVALID', source, rowNumber, role);
      seenIds.add(id);
      if (!text.trim()) {
        if (isEmptyOctaneUserRow(row)) continue;
        const files = Array.isArray(row.frame.fileAttachments) ? row.frame.fileAttachments : [];
        const attachmentKind = files.some(file => file?.kind === 'image') ? 'image'
          : files.some(file => file?.kind === 'file') ? 'file' : 'unknown';
        if(splitImages && role==='user' && row.frame.isStreaming===false && files.length
          && files.every(f=>f?.kind==='image') && !row.frame.audio){
          if(messages.length)segments.push({source,messages:messages.splice(0)});
          imageBreak=true;
          continue;
        }
        throw octaneReadError(SHARE_NON_TEXT_TURN, source, rowNumber, role, attachmentKind);
      }
      messages.push({ id, node_id: row.key || id, role, create_time: null, update_time: null, text });
    }
    if (openingFile && (imageBreak || messages[0]?.role !== 'assistant')) {
      throw shareReadError(SHARE_CONTINUATION_INVALID, 'SHARE_CONTINUATION_INVALID');
    }
    if(imageBreak){
      if(messages.length)segments.push({source,messages});
      console.info(JSON.stringify({event:'speaking_share_image_boundary',source,segments:segments.length}));
      return {source,segments};
    }
    if (!messages.length) throw new Error('OCTANE_TRANSCRIPT_INVALID');
    return { source, conversationTitle: html.match(/<title>([^<]*)<\/title>/i)?.[1] || '',
      create_time: null, update_time: null, current_node: messages.at(-1).node_id,
      ordered_by: 'octane_transcript_rows', ...(openingFile && {openingFile}), messages_count: messages.length, messages };
  }
  const rawStrings = extractEnqueueArgs(html);
  if (!rawStrings.length) throw new Error('Trang share không chứa streamController.enqueue(...).');

  const decodedStrings = rawStrings.map((value) => JSON.parse(`"${value}"`));
  const payloadText = pickMainPayload(decodedStrings);
  if (!payloadText) throw new Error('Không tìm thấy payload hội thoại trong trang share.');

  const payload = JSON.parse(payloadText);
  const conversationIndex = findConversationIndex(payload);
  if (conversationIndex === -1) throw new Error('Không tìm thấy conversation object.');

  const conversation = decodeDevalue(payload, conversationIndex);
  const ordered = buildOrderedMessages(conversation);
  if (!ordered.messages.length) throw new Error('Trang Share chưa chứa lời thoại.');
  return {
    source,
    conversationTitle: conversation?.title ?? '',
    create_time: conversation?.create_time ?? null,
    update_time: conversation?.update_time ?? null,
    current_node: conversation?.current_node ?? null,
    ordered_by: ordered.orderedBy,
    messages_count: ordered.messages.length,
    messages: ordered.messages,
  };
}

// Dữ liệu vào: URL ChatGPT Share công khai đã được API chuẩn hóa.
// Việc chính: đọc hội thoại trực tiếp; nếu trang Share tạm lỗi thì thử webhook đọc hiện hành.
// Kết quả: các lượt user/assistant theo đúng thứ tự; lỗi được ném cho hàng việc thử lại.
export async function readSpeakingShare(shareUrl, n8nOnly = false, splitImages = false) {
  const parsed=await readShareParts(shareUrl,n8nOnly,splitImages);
  if(parsed.messages?.length && (parsed.messages[0].text.includes(transferMarker)||hasPreface(parsed.messages)))
    throw shareReadError('SHARE_CONTINUATION_INVALID','SHARE_CONTINUATION_INVALID');
  return parsed;
}
async function readShareParts(shareUrl,n8nOnly,splitImages,allowFileHandoff=false) {
  const urls=String(shareUrl).trim().split(/\s+/);
  if(urls.length>1){
    if(urls.length>3||new Set(urls).size!==urls.length||
       urls.some(url=>!/^https:\/\/chatgpt\.com\/share\/[0-9a-z-]{16,120}$/.test(url)))
      throw shareReadError('SHARE_CONTINUATION_INVALID','SHARE_CONTINUATION_INVALID');
    return joinSpeakingShares(await Promise.all(urls.map((url,i)=>readShareParts(url,n8nOnly,true,i>0))));
  }
  validateShareUrl(shareUrl);
  // Đọc tối đa 70 giây; cùng AI chuẩn/sửa và hoàn tất vẫn dưới lease bốn phút.
  const readDeadline=Date.now()+70_000;
  if (!n8nOnly) {
    let directError, missing=0;
    let openingAttachment = false;
    const deadline = Math.min(readDeadline,Date.now() + 25_000);
    for (let attempt = 0; attempt < 2 && Date.now() < deadline; attempt++) {
      try {
        const html = await fetchDirectHtml(shareUrl, Math.min(deadline, Date.now() + 12_500),0,attempt+1);
        return parseConversationHtml(html, 'direct',splitImages,allowFileHandoff);
      } catch (error) {
        // The source supplied a non-text turn, so another download cannot validate it as text.
        if (error.code === SHARE_NON_TEXT_TURN) throw error;
        directError = error;
        if(error.message==='ChatGPT trả HTTP 404.')missing++;
        if (error.code === SHARE_OPENING_ATTACHMENT) openingAttachment = true;
      }
    }
    try {
      const html = await fetchViaN8n(shareUrl,readDeadline);
      return parseConversationHtml(html, 'n8n_fallback',splitImages,allowFileHandoff);
    } catch (n8nError) {
      if (n8nError.code === SHARE_NON_TEXT_TURN) throw n8nError;
      if(missing===2 && !openingAttachment && n8nError.code!==SHARE_OPENING_ATTACHMENT)
        throw shareReadError('SHARE_UNAVAILABLE','ChatGPT trả HTTP 404.',{directStatus:404},n8nError);
      const code = openingAttachment ? SHARE_OPENING_ATTACHMENT : n8nError.code || 'SHARE_READ_UNAVAILABLE';
      throw shareReadError(code,
        `Đọc trực tiếp lỗi: ${directError?.message || 'SHARE_READ_LIMIT'} n8n fallback lỗi: ${n8nError.message}`,
        {directCode:directError?.code||null,fallback:n8nError.details||{}},n8nError);
    }
  }

  const html = await fetchViaN8n(shareUrl,readDeadline);
  return parseConversationHtml(html, 'n8n_only',false,allowFileHandoff);
}

// Never flatten a share with an image-only turn. One independently verified
// segment supplies every position, the fingerprint and the accepted snapshot.
export async function checkSpeakingSegments(conversation, evaluate, passed, actionable=()=>false){
  if(!conversation.segments)return evaluate(conversation);
  const start=Date.now();
  let failure, partial;
  for(const [index,segment] of conversation.segments.entries()){
    if(!segment.messages.some(m=>m.role==='assistant')||!segment.messages.some(m=>m.role==='user'))continue;
    if(Date.now()-start>60000)throw new Error('SHARE_SEGMENT_TIMEOUT');
    try{
      const result=await evaluate(segment);
      if(passed(result)){
        console.info(JSON.stringify({event:'speaking_share_segment_verified',segment:index+1}));
        return {...result,verifiedSegment:index+1};
      }
      if(!partial && actionable(result))partial={...result,partialSegment:index+1};
      if(result.kind==='error')failure=new Error(result.errorCode||'SHARE_SEGMENT_CHECK_FAILED');
    }catch(error){failure=error;}
  }
  if(!failure && partial)return partial;
  throw failure||shareReadError(SHARE_NON_TEXT_TURN,'SHARE_NON_TEXT_TURN');
}

// Only complete, role-preserving shares can extend a chain. The first message
// on the next link carries context and is never an answer.
function normalizedWords(text) {
  return text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
}
// A generic repeated instruction alone cannot identify a handoff. Require a
// shared name in both learners' turns and both tutor prompts outside the tail.
function namesIn(text) {
  const names = text.normalize('NFC').match(/(?<!\p{L})\p{Lu}\p{Ll}{2,} \p{Lu}\p{Ll}{2,}(?!\p{L})/gu) || [];
  return new Set(names);
}
function fileMismatch() {
  throw shareReadError(SHARE_OPENING_ATTACHMENT, 'FILE_HANDOFF_UNVERIFIED');
}
function verifyFileHandoff(previous, rows) {
  const prior = previous.at(-1);
  const [echo, answer, feedback] = rows;
  if (prior?.role !== 'assistant' || echo?.role !== 'assistant'
    || answer?.role !== 'user' || feedback?.role !== 'assistant') fileMismatch();
  const question = tutorReply(prior.text);
  const tail = normalizedWords(question).slice(-24);
  const prompt = tutorReply(echo.text);
  if (tail.length !== 24 || new Set(tail).size < 7
    || !(' '+normalizedWords(prompt).join(' ')+' ').includes(' '+tail.join(' ')+' ')) fileMismatch();
  const candidates = namesIn(answer.text);
  const oldPrompt = namesIn(question);
  const newPrompt = namesIn(prompt);
  const lastAnswer = previous.at(-2);
  const known = namesIn(lastAnswer?.role === 'user' ? lastAnswer.text : '');
  if (![...candidates].some(name => known.has(name) && oldPrompt.has(name) && newPrompt.has(name)
    && !(' '+tail.join(' ')+' ').includes(' '+name.toLowerCase()+' '))) fileMismatch();
}
export function joinSpeakingShares(parts) {
  const invalid=()=>{throw shareReadError('SHARE_CONTINUATION_INVALID','SHARE_CONTINUATION_INVALID');};
  if(parts.length<2 || parts.length>3) invalid();
  if(parts.some(p=>p.segments)){
    if (parts.some(p=>p.openingFile)) invalid();
    // No joining across an image, even when the image is at the edge.
    return {segments:parts.flatMap(p=>p.segments||[p]),source:'separate_shares'};
  }
  const messages=[],continuation=[];
  if(/context window full|continue here with more context/iu.test(parts[0]?.messages?.[0]?.text||'')) invalid();
  for(const [index,part] of parts.entries()){
    let rows=part.messages;
    if(!rows?.length || rows.some(m=>!['user','assistant'].includes(m.role)||!m.text?.trim())) invalid();
    const fingerprint=conversationSnapshot(part).fingerprint;
    const key=componentKey(rows);
    if(continuation.some(p=>p.componentKey===key))invalid();
    if (part.openingFile) {
      verifyFileHandoff(messages, rows);
    } else if(hasPreface(rows)){
      if(!index)invalid();
      rows=rows.slice(2);
    }
    let start=0;
    if(index){
      const prior=messages.at(-1);
      if (!part.openingFile) {
        if(prior?.role!=='assistant'||rows[0].role!=='user'||rows[1]?.role!=='assistant')invalid();
        const anchor=normalizedWords(tutorReply(prior.text)).slice(-24);
        const context=' '+normalizedWords(rows[0].text).join(' ')+' ';
        if(anchor.length<10||new Set(anchor).size<7||!context.includes(' '+anchor.join(' ')+' '))invalid();
      }
      const end=Number(prior.create_time),begin=Number(rows[0].create_time);
      if(end>0&&begin>0&&begin<end)invalid();
      start=1;
      const offset=part.openingFile ? 1 : 2;
      const answers=rows.slice(offset).filter((m,i)=>m.role==='user'&&rows[i+offset+1]?.role==='assistant');
      if(!answers.length)invalid();
      // A reply consisting only of the newly generated example is not a new attempt.
      const example=' '+normalizedWords(rows[offset-1].text).join(' ')+' ';
      const first=normalizedWords(answers[0].text.replace(/^(?:sửa lại|viết lại)\s*:\s*/iu,''));
      if(first.length>=8){
        const words=new Set(example.trim().split(' '));
        if(example.includes(' '+first.join(' ')+' ')||
          (first.length>=20 && first.filter(word=>words.has(word)).length/first.length>=0.95)) invalid();
      }
    }
    const begin=messages.length+1;
    for(const message of rows.slice(start))messages.push(message);
    continuation.push({fingerprint,componentKey:key,begin,end:messages.length,...(part.openingFile && {openingFile:true})});
  }
  assertSpeakingConversationLength(messages);
  console.info(JSON.stringify({event:'speaking_continuation_verified',links:parts.length,turns:messages.length}));
  return {messages,continuation,source:'linked_shares',messages_count:messages.length};
}
