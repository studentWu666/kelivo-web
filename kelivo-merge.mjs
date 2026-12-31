/**
 * Kelivo backup merge exporter.
 *
 * When the WebUI imported an original Kelivo ZIP backup, that ZIP is kept as
 * data/kelivo-source.zip. Exporting a backup then uses the original database,
 * settings.json and every attachment / extension payload as the base and only
 * applies what the WebUI actually changed (providers, assistants, memories,
 * profile fields, conversations & messages). Everything the WebUI does not
 * understand (attachments, message parts like tool calls/images, prompts,
 * skills, MCP servers, world books, ...) is carried over byte-for-byte so the
 * exported archive is accepted by the official Kelivo client and keeps its
 * original size.
 *
 * Without a stored source ZIP the caller falls back to the legacy projector.
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

// Computed at runtime so bundlers (EdgeOne / Wrangler) do not try to resolve node:sqlite.
const SQLITE_MODULE = ['node', 'sqlite'].join(':');

export const KELIVO_SOURCE_NAME = 'kelivo-source.zip';

const PROFILE_KEY_RE = /^(preferred_name|gender|pronouns|preferred_language|timezone|occupation|location|custom\.[A-Za-z0-9_\-]{1,32})$/;
const MEMORY_PROMPT_KEYS = [
  ['legacyRules', 'memory_legacy_prompt'],
  ['rules', 'memory_rules_prompt'],
  ['gate', 'memory_gate_prompt'],
  ['extract', 'memory_extract_prompt'],
  ['smartAdd', 'memory_smart_add_prompt'],
  ['smartAddBatch', 'memory_smart_add_batch_prompt'],
  ['profileDistill', 'memory_profile_distill_prompt'],
  ['migrate', 'memory_migrate_prompt'],
];

// ---------------------------------------------------------------------------
// Source ZIP storage
// ---------------------------------------------------------------------------

export async function saveKelivoSource(dataDir, buf) {
  await fsp.mkdir(dataDir, { recursive: true });
  const target = path.join(dataDir, KELIVO_SOURCE_NAME);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, buf);
  await fsp.rename(tmp, target).catch(async () => {
    await fsp.writeFile(target, buf);
    await fsp.unlink(tmp).catch(() => {});
  });
}

export async function clearKelivoSource(dataDir) {
  await fsp.unlink(path.join(dataDir, KELIVO_SOURCE_NAME)).catch(() => {});
}

// ---------------------------------------------------------------------------
// ZIP helpers (self-contained, same format as server.mjs makeZip)
// ---------------------------------------------------------------------------

export function readZipEntries(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP 文件损坏：找不到中央目录');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  const locator = eocd - 20;
  if (locator >= 0 && buf.readUInt32LE(locator) === 0x07064b50) {
    const z64Off = Number(buf.readBigUInt64LE(locator + 8));
    if (z64Off >= 0 && z64Off + 56 <= buf.length && buf.readUInt32LE(z64Off) === 0x06064b50) {
      count = Number(buf.readBigUInt64LE(z64Off + 32));
      cdOffset = Number(buf.readBigUInt64LE(z64Off + 48));
    }
  }
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    const nameBuf = buf.subarray(p + 46, p + 46 + nameLen);
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff) {
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      while (e + 4 <= extraEnd) {
        const hid = buf.readUInt16LE(e);
        const hsz = buf.readUInt16LE(e + 2);
        if (hid === 0x0001) {
          let q = e + 4;
          const qEnd = e + 4 + hsz;
          if (uncompSize === 0xffffffff && q + 8 <= qEnd) { uncompSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (compSize === 0xffffffff && q + 8 <= qEnd) { compSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff && q + 8 <= qEnd) { localOffset = Number(buf.readBigUInt64LE(q)); q += 8; }
          break;
        }
        e += 4 + hsz;
      }
    }
    const name = nameBuf.toString(flags & 0x800 ? 'utf8' : 'latin1');
    entries.push({ name, method, compSize, uncompSize, localOffset, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!entries.length) throw new Error('ZIP 中央目录为空');
  return entries;
}

export function extractZipEntry(buf, entry) {
  const lo = entry.localOffset;
  if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error(`ZIP 条目损坏：${entry.name}`);
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return zlib.inflateRawSync(data);
  throw new Error(`不支持的 ZIP 压缩方式 ${entry.method}（${entry.name}）`);
}

function makeZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const crc = zlib.crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    local.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, eocd]);
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function randomHex(len = 8) {
  const alphabet = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[crypto.randomInt(0, 16)];
  return out;
}

function kelivoUsToMs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n / 1000) : 0;
}

function msToKelivoUs(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : Date.now() * 1000;
}

function asBool(v) {
  return v === true;
}

function normNumberOrNull(v) {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeSpace(s) {
  return String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase();
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const keys = Object.keys(v).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
}

function isDefaultTitle(t) {
  const s = String(t || '').trim();
  return !s || s === '新对话' || s === '新话题' || s === 'New chat';
}

// ---------------------------------------------------------------------------
// Entity projections
// ---------------------------------------------------------------------------

function providerTypeFromPayload(p) {
  const pt = String((p && p.providerType) || '').toLowerCase();
  if (pt.includes('claude') || pt.includes('anthropic')) return 'anthropic';
  if (pt.includes('gemini') || pt.includes('vertex') || pt.includes('google')) return 'gemini';
  return 'openai';
}

function providerTypeForPayload(type) {
  return type === 'anthropic' ? 'claude' : type === 'gemini' ? 'google' : 'openai';
}

function normProviderFromStore(p) {
  const models = [...new Set((Array.isArray(p.models) ? p.models : []).map((x) => String(x).trim()).filter(Boolean))].sort();
  return stableStringify({
    id: String(p.id || ''),
    name: String(p.name || p.id || ''),
    type: String(p.type || 'openai'),
    baseUrl: String(p.baseUrl || '').trim(),
    apiKey: String(p.apiKey || ''),
    models,
  });
}

function normProviderFromPayload(p, key) {
  const modelsRaw = [];
  if (Array.isArray(p.models)) modelsRaw.push(...p.models);
  if (p.modelOverrides && typeof p.modelOverrides === 'object') modelsRaw.push(...Object.keys(p.modelOverrides));
  const models = [...new Set(modelsRaw.map((x) => String(x).trim()).filter(Boolean))].sort();
  return stableStringify({
    id: String(p.id || key || ''),
    name: String(p.name || key || ''),
    type: providerTypeFromPayload(p),
    baseUrl: String(p.baseUrl || '').trim(),
    apiKey: String(p.apiKey || ''),
    models,
  });
}

function isProviderOrderOnlyPayload(p) {
  return !!p && p.enabled === '__kelivo_provider_order_only__';
}

function buildProviderPayload(storeProvider, key, existing) {
  const base = existing && typeof existing === 'object' ? { ...existing } : {
    id: key,
    enabled: true,
    name: String(storeProvider.name || key),
    apiKey: '',
    baseUrl: '',
    autoVersionDisabled: false,
    providerType: 'openai',
    chatPath: '/chat/completions',
    useResponseApi: false,
    promptCacheKeyEnabled: false,
    vertexAI: null,
    location: null,
    projectId: null,
    serviceAccountJson: null,
    models: [],
    disabledModels: [],
    modelOverrides: {},
    customHeaders: [],
    customBody: [],
    proxyEnabled: false,
    proxyType: null,
    proxyHost: '',
    proxyPort: '8080',
    proxyUsername: '',
    proxyPassword: '',
    avatarType: null,
    avatarValue: null,
    avatarMonochrome: false,
    multiKeyEnabled: false,
    apiKeys: [],
    keyManagement: {
      strategy: 'roundRobin',
      maxFailuresBeforeDisable: 3,
      failureRecoveryTimeMinutes: 5,
      enableAutoRecovery: true,
      roundRobinIndex: null,
    },
    aihubmixAppCodeEnabled: false,
    balanceEnabled: false,
    balanceApiPath: null,
    balanceResultPath: null,
    balanceMethod: 'GET',
    balanceHeaders: [],
    balanceBody: '',
    claudePromptCachingEnabled: false,
    claudePromptCachingTtl: '5m',
  };
  base.id = key;
  base.name = String(storeProvider.name || key);
  base.apiKey = String(storeProvider.apiKey || '');
  base.baseUrl = String(storeProvider.baseUrl || '').trim();
  base.providerType = providerTypeForPayload(String(storeProvider.type || 'openai'));
  if (base.providerType === 'openai') {
    if (typeof base.chatPath !== 'string' || !base.chatPath) base.chatPath = '/chat/completions';
  } else if (base.chatPath == null || base.chatPath === '/chat/completions') {
    base.chatPath = null;
  }
  base.models = [...new Set((Array.isArray(storeProvider.models) ? storeProvider.models : []).map((x) => String(x).trim()).filter(Boolean))];
  base.enabled = true;
  return base;
}

function headersTextFromRows(rows) {
  if (!Array.isArray(rows)) return '';
  return rows
    .map((x) => {
      if (!x || typeof x !== 'object') return '';
      const name = String(x.name != null ? x.name : x.key != null ? x.key : '').trim();
      const value = String(x.value != null ? x.value : '');
      return name ? `${name}: ${value}` : '';
    })
    .filter(Boolean)
    .join('\n');
}

function headerLinesToRows(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    const name = (idx >= 0 ? line.slice(0, idx) : line).trim();
    const value = idx >= 0 ? line.slice(idx + 1).trim() : '';
    if (!name || /[\r\n]/.test(name)) continue;
    out.push({ name, value });
  }
  return out;
}

function bodyTextFromRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const obj = {};
  for (const x of rows) {
    if (!x || typeof x !== 'object') continue;
    const key = String(x.key != null ? x.key : x.name != null ? x.name : '').trim();
    if (!key) continue;
    obj[key] = String(x.value != null ? x.value : '');
  }
  return Object.keys(obj).length ? JSON.stringify(obj) : '';
}

function bodyTextToRows(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  return Object.entries(obj).map(([key, value]) => ({
    key,
    value: value != null && typeof value === 'object' ? JSON.stringify(value) : String(value == null ? '' : value),
  }));
}

function assistantNormFromStore(a, ctx) {
  const ctxProvider = (() => {
    const p = a.providerId ? String(a.providerId) : null;
    // The import drops providers that are not part of the imported provider
    // list; do not report that as a user edit.
    if (p && !ctx.providerIds.has(p)) return null;
    return p;
  })();
  const temp = a.temperatureEnabled ? normNumberOrNull(a.temperature) : null;
  const topP = a.topPEnabled ? normNumberOrNull(a.topP) : null;
  const maxTokens = a.maxTokensEnabled && normNumberOrNull(a.maxTokens) > 0 ? Math.round(Number(a.maxTokens)) : null;
  const ctxCountRaw = normNumberOrNull(a.contextCount);
  const ctxCount = ctxCountRaw != null && ctxCountRaw >= 1 ? Math.min(4096, Math.round(ctxCountRaw)) : 64;
  return stableStringify({
    name: String(a.name || ''),
    systemPrompt: String(a.systemPrompt || ''),
    chatModelProvider: ctxProvider,
    chatModelId: a.model ? String(a.model) : null,
    temperature: temp,
    topP,
    contextMessageSize: ctxCount,
    limitContextMessages: a.contextCountEnabled === true,
    maxTokens,
    streamOutput: a.streaming !== false,
    useAssistantAvatar: a.useAvatar === true,
    useAssistantName: a.useName === true,
    allowConversationSystemPrompt: a.independentPrompt === true,
    allowConversationPromptInjection: a.independentInstruction === true,
    messageTemplate: String(a.chatTemplate || '{{ message }}') || '{{ message }}',
    enableMemory: a.memoryEnabled === true,
    useUserProfile: a.useUserProfile !== false,
    memoryWriteScope: ['alwaysGlobal', 'alwaysAssistant', 'perConversation', 'toolDefaultGlobal', 'toolDefaultAssistant'].includes(a.memoryWriteScope) ? a.memoryWriteScope : 'alwaysGlobal',
    allowPastConversationRecall: a.memoryRecall === true,
    appendCurrentTimeToUserMessage: a.promptAddTime === true,
    useIso8601TimeFormat: a.promptIsoTime === true,
    timeTool: !!(a.tools && a.tools.time),
    presetMessages: Array.isArray(a.presets) ? a.presets : [],
    regexRules: Array.isArray(a.regexRules) ? a.regexRules : [],
    customHeaders: String(a.customHeaders || ''),
    customBody: String(a.customBody || ''),
  });
}

function assistantNormFromPayload(p, ctx) {
  const payloadProvider = (() => {
    const pp = p.chatModelProvider ? String(p.chatModelProvider) : null;
    // Same tolerance as above: a provider that is not configured in Kelivo
    // would have been imported with providerId ''.
    if (pp && !ctx.providerIds.has(pp)) return null;
    return pp;
  })();
  const temp = p.temperature != null && Number.isFinite(Number(p.temperature)) ? Number(p.temperature) : null;
  const topP = p.topP != null && Number.isFinite(Number(p.topP)) ? Number(p.topP) : null;
  const maxTokens = p.maxTokens != null && Number.isFinite(Number(p.maxTokens)) && Number(p.maxTokens) > 0 ? Math.round(Number(p.maxTokens)) : null;
  const ctxRaw = Number(p.contextMessageSize);
  const ctxCount = Number.isFinite(ctxRaw) && ctxRaw >= 1 ? Math.min(4096, Math.round(ctxRaw)) : 64;
  return stableStringify({
    name: String(p.name || ''),
    systemPrompt: String(p.systemPrompt || ''),
    chatModelProvider: payloadProvider,
    chatModelId: p.chatModelId ? String(p.chatModelId) : null,
    temperature: temp,
    topP,
    contextMessageSize: ctxCount,
    limitContextMessages: p.limitContextMessages === true,
    maxTokens,
    streamOutput: p.streamOutput !== false,
    useAssistantAvatar: p.useAssistantAvatar === true,
    useAssistantName: p.useAssistantName === true,
    allowConversationSystemPrompt: p.allowConversationSystemPrompt === true,
    allowConversationPromptInjection: p.allowConversationPromptInjection === true,
    messageTemplate: String(p.messageTemplate || '{{ message }}') || '{{ message }}',
    enableMemory: p.enableMemory === true,
    useUserProfile: p.useUserProfile !== false,
    memoryWriteScope: ['alwaysGlobal', 'alwaysAssistant', 'perConversation', 'toolDefaultGlobal', 'toolDefaultAssistant'].includes(p.memoryWriteScope) ? p.memoryWriteScope : 'alwaysGlobal',
    allowPastConversationRecall: p.allowPastConversationRecall === true,
    appendCurrentTimeToUserMessage: p.appendCurrentTimeToUserMessage === true,
    useIso8601TimeFormat: p.useIso8601TimeFormat === true,
    timeTool: Array.isArray(p.localToolIds) && p.localToolIds.includes('get_time_info'),
    presetMessages: Array.isArray(p.presetMessages) ? p.presetMessages : [],
    regexRules: Array.isArray(p.regexRules) ? p.regexRules : [],
    customHeaders: headersTextFromRows(p.customHeaders),
    customBody: bodyTextFromRows(p.customBody),
  });
}

function buildAssistantPayload(a, existing) {
  const base = existing && typeof existing === 'object' ? { ...existing } : {
    id: String(a.id),
    name: String(a.name || '新助手'),
    avatar: null,
    useAssistantAvatar: false,
    useAssistantName: false,
    chatModelProvider: null,
    chatModelId: null,
    temperature: null,
    topP: null,
    contextMessageSize: 64,
    limitContextMessages: false,
    streamOutput: true,
    reasoning: null,
    maxTokens: null,
    systemPrompt: '',
    allowConversationSystemPrompt: false,
    allowConversationPromptInjection: false,
    messageTemplate: '{{ message }}',
    searchEnabled: false,
    mcpServerIds: [],
    allowConversationMcp: false,
    delegationEnabled: false,
    generalSubagentEnabled: true,
    delegateAssistantIds: [],
    availableAsSubagent: false,
    subagentDescription: '',
    localToolIds: [],
    imageToolDefaults: {},
    defaultWorkspaceId: null,
    defaultWorkspaceSetup: 'suggest',
    skillIds: null,
    healthDataTypeIds: [],
    background: null,
    useGradientBackground: false,
    gradientBackgroundAnimated: true,
    gradientBackgroundPhase: 7,
    gradientBackgroundOffsetX: 0,
    gradientBackgroundOffsetY: 0,
    customHeaders: [],
    customBody: [],
    enableMemory: false,
    useUserProfile: true,
    memoryFullInjectionTypes: [],
    autoOrganizeMemory: false,
    memoryOrganizeEveryNTurns: 1,
    memorySmartAddMode: 'batched',
    memoryWriteScope: 'alwaysGlobal',
    allowPastConversationRecall: false,
    generateConversationSummary: false,
    recentChatsSummaryMessageCount: 5,
    appendCurrentTimeToUserMessage: false,
    useIso8601TimeFormat: false,
    presetMessages: [],
    regexRules: [],
  };
  const temp = a.temperatureEnabled ? normNumberOrNull(a.temperature) : null;
  const topP = a.topPEnabled ? normNumberOrNull(a.topP) : null;
  const maxTokens = a.maxTokensEnabled && normNumberOrNull(a.maxTokens) > 0 ? Math.round(Number(a.maxTokens)) : null;
  const ctxRaw = normNumberOrNull(a.contextCount);
  const ctxCount = ctxRaw != null && ctxRaw >= 1 ? Math.min(4096, Math.round(ctxRaw)) : 64;
  base.id = String(a.id);
  base.name = String(a.name || '新助手');
  base.systemPrompt = String(a.systemPrompt || '');
  base.chatModelProvider = a.providerId ? String(a.providerId) : null;
  base.chatModelId = a.model ? String(a.model) : null;
  base.temperature = temp;
  base.topP = topP;
  base.contextMessageSize = ctxCount;
  base.limitContextMessages = a.contextCountEnabled === true;
  base.maxTokens = maxTokens;
  base.streamOutput = a.streaming !== false;
  base.useAssistantAvatar = a.useAvatar === true;
  base.useAssistantName = a.useName === true;
  base.allowConversationSystemPrompt = a.independentPrompt === true;
  base.allowConversationPromptInjection = a.independentInstruction === true;
  base.messageTemplate = String(a.chatTemplate || '{{ message }}') || '{{ message }}';
  base.enableMemory = a.memoryEnabled === true;
  base.useUserProfile = a.useUserProfile !== false;
  base.memoryWriteScope = ['alwaysGlobal', 'alwaysAssistant', 'perConversation', 'toolDefaultGlobal', 'toolDefaultAssistant'].includes(a.memoryWriteScope) ? a.memoryWriteScope : 'alwaysGlobal';
  base.allowPastConversationRecall = a.memoryRecall === true;
  base.appendCurrentTimeToUserMessage = a.promptAddTime === true;
  base.useIso8601TimeFormat = a.promptIsoTime === true;
  base.presetMessages = Array.isArray(a.presets) ? a.presets.map((x) => (x && typeof x === 'object' ? { ...x } : x)).filter((x) => x && typeof x === 'object') : [];
  base.regexRules = Array.isArray(a.regexRules) ? a.regexRules.map((x) => (x && typeof x === 'object' ? { ...x } : x)).filter((x) => x && typeof x === 'object') : [];
  base.customHeaders = headerLinesToRows(a.customHeaders);
  base.customBody = bodyTextToRows(a.customBody);
  const tools = new Set(Array.isArray(base.localToolIds) ? base.localToolIds.map(String) : []);
  if (a.tools && a.tools.time) tools.add('get_time_info');
  else tools.delete('get_time_info');
  base.localToolIds = [...tools];
  return base;
}

function memoryFromRow(row, payload) {
  const scope = row.scope === 'assistant' ? 'assistant' : 'global';
  const type = ['identity', 'workflow', 'voice', 'instruction'].includes(row.type) ? row.type : 'identity';
  const status = row.status === 'archived' ? 'archived' : 'active';
  const source = ['manual', 'tool', 'extracted', 'distilled'].includes(payload.source) ? payload.source : 'manual';
  const createdAt = kelivoUsToMs(row.entry_created_at || payload.createdAt);
  const updatedAt = Math.max(createdAt, kelivoUsToMs(row.entry_updated_at || payload.updatedAt || row.updated_at));
  return {
    id: String(row.id || payload.id || ''),
    scope,
    assistantId: scope === 'assistant' ? String(row.assistant_id || payload.assistantId || '') : '',
    ...(scope === 'assistant' && payload.conversationId ? { conversationId: String(payload.conversationId) } : {}),
    type,
    status,
    content: String(row.content != null ? row.content : payload.content || ''),
    source,
    relatedIds: Array.isArray(payload.relatedIds) ? payload.relatedIds.map(String) : [],
    migrationIds: Array.isArray(payload.migrationIds) ? payload.migrationIds.map(String) : [],
    createdAt,
    updatedAt,
  };
}

function normMemory(m) {
  return stableStringify({
    id: String(m.id || ''),
    scope: m.scope === 'assistant' ? 'assistant' : 'global',
    assistantId: m.scope === 'assistant' ? String(m.assistantId || '') : '',
    conversationId: m.scope === 'assistant' ? String(m.conversationId || '') : '',
    type: ['identity', 'workflow', 'voice', 'instruction'].includes(m.type) ? m.type : 'identity',
    status: m.status === 'archived' ? 'archived' : 'active',
    content: String(m.content || '').trim(),
    source: ['manual', 'tool', 'extracted', 'distilled'].includes(m.source) ? m.source : 'manual',
    relatedIds: Array.isArray(m.relatedIds) ? m.relatedIds.map(String) : [],
    migrationIds: Array.isArray(m.migrationIds) ? m.migrationIds.map(String) : [],
  });
}

function buildMemoryPayload(m, existing) {
  const scope = m.scope === 'assistant' && String(m.assistantId || '').trim() ? 'assistant' : 'global';
  const aid = scope === 'assistant' ? String(m.assistantId || '').trim() : null;
  const type = ['identity', 'workflow', 'voice', 'instruction'].includes(m.type) ? m.type : 'identity';
  const status = m.status === 'archived' ? 'archived' : 'active';
  const source = ['manual', 'tool', 'extracted', 'distilled'].includes(m.source) ? m.source : 'manual';
  const createdAt = msToKelivoUs(m.createdAt);
  const updatedAt = Math.max(createdAt, msToKelivoUs(m.updatedAt));
  const out = existing && typeof existing === 'object' ? { ...existing } : {};
  out.id = String(m.id);
  out.scope = scope;
  out.assistantId = aid;
  if (scope === 'assistant' && m.conversationId) out.conversationId = String(m.conversationId);
  else delete out.conversationId;
  out.type = type;
  out.status = status;
  out.content = String(m.content || '');
  out.source = source;
  out.relatedIds = Array.isArray(m.relatedIds) ? m.relatedIds.map(String) : [];
  out.createdAt = createdAt;
  out.updatedAt = updatedAt;
  if (Array.isArray(m.migrationIds) && m.migrationIds.length) out.migrationIds = m.migrationIds.map(String);
  else delete out.migrationIds;
  return out;
}

function profileFromRow(row, payload) {
  const key = String(row.id || payload.id || '').trim();
  return {
    id: key,
    value: String(payload.value != null ? payload.value : ''),
    source: ['manual', 'tool', 'extracted', 'distilled'].includes(payload.source) ? payload.source : 'manual',
    updatedAt: kelivoUsToMs(payload.updatedAt || row.updated_at),
  };
}

function normProfile(f) {
  return stableStringify({
    id: String(f.id || ''),
    value: String(f.value == null ? '' : f.value),
    source: ['manual', 'tool', 'extracted', 'distilled'].includes(f.source) ? f.source : 'manual',
  });
}

// ---------------------------------------------------------------------------
// Temp dir cleanup helper
// ---------------------------------------------------------------------------

async function rmQuiet(p) {
  await fsp.unlink(p).catch(() => {});
  await fsp.unlink(`${p}-wal`).catch(() => {});
  await fsp.unlink(`${p}-shm`).catch(() => {});
  await fsp.unlink(`${p}-journal`).catch(() => {});
}

// placeholder: merge implementation is appended below
export async function buildMergedKelivoBackupZip(store, dataDir) {
  let sourceBuf;
  try {
    sourceBuf = await fsp.readFile(path.join(dataDir, KELIVO_SOURCE_NAME));
  } catch {
    return null;
  }
  try {
    return await mergeFromSource(sourceBuf, store, dataDir);
  } catch (err) {
    console.warn('[kelivo-merge] 合并导出失败，回退到投影导出：', (err && err.message) || err);
    return null;
  }
}

const IMAGE_ID_RE = /^img_[a-f0-9]{8,32}\.(png|jpg|webp|gif)$/;
const IMAGE_EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

function imageMimeFromId(id) {
  const m = /\.([a-z0-9]+)$/i.exec(String(id || ''));
  return m ? IMAGE_EXT_MIME[m[1].toLowerCase()] || '' : '';
}

function makeUploadEntryName(imageId) {
  return `upload/kw-${imageId}`;
}

const ENTITY_LIST_KEYS = [
  'assistants_v1', 'provider_groups_v1', 'mcp_servers_v1', 'world_books_v1',
  'assistant_memories_v1', 'quick_phrases_v1', 'search_services_v1', 'tts_services_v1',
  'instruction_injections_v1', 'assistant_tags_v1', 'memory_entries_v1',
  'workspaces_v1', 'skills_v1', 'user_profile_fields_v1',
];
const MEMORY_ENTITY_IDS = new Set(['assistants_v1', 'memory_entries_v1', 'user_profile_fields_v1']);

function stableGeneratedId(sourceKey, index, payload) {
  const digest = crypto
    .createHash('sha256')
    .update(Buffer.from(`${sourceKey}\u0000${index}\u0000${JSON.stringify(payload)}`, 'utf8'))
    .digest('hex');
  return `generated_${digest.slice(0, 32)}`;
}

function buildEntityRowIdsFromSettings(settings, base) {
  const out = {};
  for (const key of ENTITY_LIST_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(settings, key)) continue;
    let list = null;
    const raw = settings[key];
    if (typeof raw === 'string') {
      try {
        const d = JSON.parse(raw);
        if (Array.isArray(d)) list = d;
      } catch { list = null; }
    } else if (Array.isArray(raw)) {
      list = raw;
    }
    if (!list) continue;
    const baseIds = base && Array.isArray(base[key]) ? base[key] : [];
    const ids = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i] && typeof list[i] === 'object' ? list[i] : {};
      const rawId = item.id != null ? String(item.id).trim() : '';
      ids.push(rawId || String(baseIds[i] || '').trim() || stableGeneratedId(key, i, item));
    }
    // The router rejects duplicate row ids; keep only the first occurrence.
    const seen = new Set();
    out[key] = ids.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
  }
  return out;
}

function projectDbMessageParts(parts) {
  const textParts = [];
  const reasonParts = [];
  const extraParts = [];
  let hasImage = false;
  for (const pt of parts) {
    const kind = String(pt.kind || '');
    const payload = pt.payload == null ? '' : String(pt.payload);
    if (kind === 'text') {
      if (payload) textParts.push(payload);
    } else if (kind === 'reasoning') {
      if (payload) reasonParts.push(payload);
    } else if (kind === 'image') {
      hasImage = true;
      extraParts.push('![图片]');
    } else if (kind === 'file') {
      let n = '';
      try { n = JSON.parse(payload).name || ''; } catch { /* ignore */ }
      extraParts.push(n ? `[附件：${n}]` : '[附件]');
    } else if (kind === 'tool_call') {
      if (!textParts.length) {
        let n = '';
        try { n = JSON.parse(payload).name || ''; } catch { /* ignore */ }
        if (n) extraParts.push(`[工具调用：${n}]`);
      }
    }
  }
  const content = textParts.join('');
  const reasoning = reasonParts.join('\n').trim();
  return {
    // Text-only projection: WebUI messages with hydrated images keep content
    // without the legacy `![图片]` placeholder, so compare against this.
    textContent: content,
    content: !content.trim() && extraParts.length ? extraParts.join('\n') : content,
    reasoning,
    hasImage,
  };
}

async function mergeFromSource(sourceBuf, store, dataDir) {
  let DatabaseSync;
  ({ DatabaseSync } = await import(SQLITE_MODULE));

  const zipEntries = readZipEntries(sourceBuf);
  const entryMap = new Map();
  let otherEntries = [];
  for (const e of zipEntries) {
    if (e.name.endsWith('/')) continue;
    entryMap.set(e.name, e);
    if (e.name !== 'settings.json' && e.name !== 'manifest.json' && e.name !== 'database/kelivo.db') {
      otherEntries.push(e);
    }
  }
  if (!entryMap.has('settings.json') || !entryMap.has('database/kelivo.db')) return null;

  let sourceSettings;
  try {
    sourceSettings = JSON.parse(extractZipEntry(sourceBuf, entryMap.get('settings.json')).toString('utf8'));
  } catch {
    return null;
  }
  if (!sourceSettings || typeof sourceSettings !== 'object' || Array.isArray(sourceSettings)) return null;

  let sourceManifest = null;
  if (entryMap.has('manifest.json')) {
    try {
      const m = JSON.parse(extractZipEntry(sourceBuf, entryMap.get('manifest.json')).toString('utf8'));
      if (m && typeof m === 'object' && m.format === 'kelivo-backup') sourceManifest = m;
    } catch { /* ignore */ }
  }

  const dbBuf = extractZipEntry(sourceBuf, entryMap.get('database/kelivo.db'));
  const tmpDir = path.join(dataDir, '.export');
  await fsp.mkdir(tmpDir, { recursive: true });
  const dbFile = path.join(tmpDir, `kelivo-merge-${process.pid}-${Date.now()}.db`);
  await fsp.writeFile(dbFile, dbBuf);
  await rmQuiet(`${dbFile}-wal`);
  await rmQuiet(`${dbFile}-shm`);

  let db;
  try {
    db = new DatabaseSync(dbFile);
    const uv = db.prepare('PRAGMA user_version').get();
    if (!uv || Number(uv.user_version) !== 9) return null;
    const tableNames = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    for (const t of ['provider_rows', 'assistant_rows', 'conversation_rows', 'message_rows', 'message_part_rows', 'memory_entry_rows', 'user_profile_field_rows', 'preference_rows']) {
      if (!tableNames.has(t)) return null;
    }

    const nowMs = Date.now();
    const nowUs = nowMs * 1000;

    const providersIn = (Array.isArray(store.providers) ? store.providers : [])
      .filter((p) => p && typeof p === 'object' && String(p.id || '').trim());
    const assistantsIn = (Array.isArray(store.assistants) ? store.assistants : [])
      .filter((a) => a && typeof a === 'object' && String(a.id || '').trim());
    const conversationsIn = (Array.isArray(store.conversations) ? store.conversations : [])
      .filter((c) => c && typeof c === 'object' && String(c.id || '').trim());
    const memoriesIn = (Array.isArray(store.memoryEntries) ? store.memoryEntries : [])
      .filter((m) => m && typeof m === 'object' && String(m.content || '').trim());
    const profilesIn = (Array.isArray(store.profileFields) ? store.profileFields : [])
      .filter((f) => f && typeof f === 'object' && PROFILE_KEY_RE.test(String(f.id || '').trim()) && String(f.value || '').trim());

    const ctx = {
      providerIds: new Set(providersIn.map((p) => String(p.id).trim())),
    };

    // WebUI-sent images live in data/uploads/<id>; load the bytes once so new
    // messages can be exported as original Kelivo `image` parts (upload/ files
    // + asset_rows / message_asset_rows).
    const uploadDir = path.join(dataDir, 'uploads');
    const imageCache = new Map(); // imageId -> { bytes, mime }
    for (const conv of conversationsIn) {
      const msgs = Array.isArray(conv.messages) ? conv.messages : [];
      for (const m of msgs) {
        if (!m || typeof m !== 'object' || !Array.isArray(m.images)) continue;
        for (const img of m.images) {
          const id = img && typeof img === 'object' ? String(img.id || '') : '';
          if (!IMAGE_ID_RE.test(id) || imageCache.has(id)) continue;
          try {
            const bytes = await fsp.readFile(path.join(uploadDir, id));
            if (!bytes.length) continue;
            imageCache.set(id, {
              bytes,
              mime: /^image\/(png|jpeg|webp|gif)$/.test(String(img.mime || '')) ? String(img.mime) : imageMimeFromId(id),
            });
          } catch {
            /* image file missing: skip it */
          }
        }
      }
    }
    // New upload files to append to the exported archive (entry name -> bytes).
    const pendingUploads = new Map();
    const usedImageAssets = new Set();

    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('BEGIN IMMEDIATE;');

    // =======================================================================
    // Providers
    // =======================================================================
    const storeProviderById = new Map(providersIn.map((p) => [String(p.id).trim(), p]));
    const origProviderRows = db.prepare('SELECT provider_key, sort_order, payload, updated_at FROM provider_rows ORDER BY sort_order ASC, provider_key ASC').all();
    const finalProviders = []; // {key, payload, action, origUpdatedAt}
    const consumedStoreProviders = new Set();
    for (const row of origProviderRows) {
      const key = String(row.provider_key);
      let payload = null;
      try { payload = JSON.parse(row.payload); } catch { payload = null; }
      if (!payload || typeof payload !== 'object' || isProviderOrderOnlyPayload(payload)) {
        const sp = storeProviderById.get(key);
        if (sp && (String(sp.baseUrl || '').trim() || String(sp.apiKey || '') || (Array.isArray(sp.models) && sp.models.length))) {
          // The WebUI turned an order-only slot into a real provider.
          consumedStoreProviders.add(key);
          const newPayload = buildProviderPayload(sp, key, null);
          finalProviders.push({ key, payload: newPayload, action: 'patch', origUpdatedAt: row.updated_at });
        } else {
          if (sp) consumedStoreProviders.add(key);
          // Keep the order-only sentinel untouched.
          finalProviders.push({ key, payload: null, action: 'keep', origUpdatedAt: row.updated_at });
        }
        continue;
      }
      const sp = storeProviderById.get(key);
      if (!sp) continue; // provider removed in the WebUI
      consumedStoreProviders.add(key);
      if (normProviderFromStore(sp) === normProviderFromPayload(payload, key)) {
        finalProviders.push({ key, payload, action: 'keep', origUpdatedAt: row.updated_at });
      } else {
        finalProviders.push({ key, payload: buildProviderPayload(sp, key, payload), action: 'patch', origUpdatedAt: row.updated_at });
      }
    }
    for (const sp of providersIn) {
      const id = String(sp.id).trim();
      if (consumedStoreProviders.has(id)) continue;
      let key = id;
      let n = 1;
      while (finalProviders.some((f) => f.key === key)) key = `${id}_${++n}`;
      finalProviders.push({ key, payload: buildProviderPayload(sp, key, null), action: 'new', origUpdatedAt: nowUs });
    }
    const finalProviderKeys = new Set(finalProviders.filter((f) => f.payload).map((f) => f.key));
    const finalProviderOrder = finalProviders.map((f) => f.key);
    const finalProviderMap = {};
    for (const f of finalProviders) if (f.payload) finalProviderMap[f.key] = f.payload;

    db.prepare('DELETE FROM provider_rows').run();
    {
      const ins = db.prepare('INSERT INTO provider_rows (provider_key, sort_order, payload, updated_at) VALUES (?, ?, ?, ?)');
      finalProviders.forEach((f, i) => {
        if (f.payload) {
          ins.run(f.key, i, JSON.stringify(f.payload), f.action === 'keep' ? f.origUpdatedAt : nowUs);
        } else {
          // Order-only sentinel: restore original payload text.
          const orig = origProviderRows.find((r) => String(r.provider_key) === f.key);
          ins.run(f.key, i, orig ? String(orig.payload) : '{"enabled":"__kelivo_provider_order_only__"}', orig ? orig.updated_at : nowUs);
        }
      });
    }

    // =======================================================================
    // Assistants
    // =======================================================================
    const storeAssistantById = new Map(assistantsIn.map((a) => [String(a.id).trim(), a]));
    const origAssistantRows = db.prepare('SELECT id, sort_order, payload, updated_at FROM assistant_rows ORDER BY sort_order ASC, id ASC').all();
    const finalAssistants = []; // {id, payload, action, origUpdatedAt}
    const consumedStoreAssistants = new Set();
    const finalAssistantIdSet = new Set();
    for (const row of origAssistantRows) {
      const id = String(row.id);
      let payload = null;
      try { payload = JSON.parse(row.payload); } catch { payload = null; }
      if (!payload || typeof payload !== 'object') continue;
      const sa = storeAssistantById.get(id);
      if (!sa) continue; // assistant removed in the WebUI
      consumedStoreAssistants.add(id);
      finalAssistantIdSet.add(id);
      if (assistantNormFromStore(sa, ctx) === assistantNormFromPayload(payload, ctx)) {
        finalAssistants.push({ id, payload, action: 'keep', origUpdatedAt: row.updated_at });
      } else {
        const patched = buildAssistantPayload({ ...sa, id }, payload);
        if (!patched.chatModelProvider || !finalProviderKeys.has(patched.chatModelProvider)) {
          // keep provider/model references as they were if the provider is gone
          if (payload.chatModelProvider && !storeProviderById.has(String(payload.chatModelProvider))) {
            patched.chatModelProvider = payload.chatModelProvider;
            patched.chatModelId = payload.chatModelId;
          }
        }
        finalAssistants.push({ id, payload: patched, action: 'patch', origUpdatedAt: row.updated_at });
      }
    }
    for (const sa of assistantsIn) {
      const id = String(sa.id).trim();
      if (consumedStoreAssistants.has(id) || finalAssistantIdSet.has(id)) continue;
      finalAssistantIdSet.add(id);
      finalAssistants.push({ id, payload: buildAssistantPayload({ ...sa, id }, null), action: 'new', origUpdatedAt: nowUs });
    }
    const finalAssistantPayloads = finalAssistants.map((a) => a.payload);

    db.prepare('DELETE FROM assistant_rows').run();
    {
      const ins = db.prepare('INSERT INTO assistant_rows (id, sort_order, payload, updated_at) VALUES (?, ?, ?, ?)');
      finalAssistants.forEach((a, i) => ins.run(a.id, i, JSON.stringify(a.payload), a.action === 'keep' ? a.origUpdatedAt : nowUs));
    }

    // =======================================================================
    // Memory entries
    // =======================================================================
    const storeMemById = new Map(memoriesIn.map((m) => [String(m.id || '').trim(), m]));
    const origMemRows = db.prepare('SELECT * FROM memory_entry_rows ORDER BY sort_order ASC, id ASC').all();
    const finalMemories = []; // {row: existing|payload, action}
    const consumedMem = new Set();
    const usedMemIds = new Set();
    for (const row of origMemRows) {
      const id = String(row.id);
      let payload = {};
      try { payload = JSON.parse(row.payload || '{}') || {}; } catch { payload = {}; }
      const existing = memoryFromRow(row, payload);
      const sm = storeMemById.get(id);
      if (!sm) continue;
      consumedMem.add(id);
      usedMemIds.add(id);
      if (normMemory(existing) === normMemory(sm)) {
        finalMemories.push({ id, payload, action: 'keep', origUpdatedAt: row.updated_at, origRow: row });
      } else {
        const next = buildMemoryPayload({ ...sm, id }, payload);
        finalMemories.push({ id, payload: next, action: 'patch', origRow: row });
      }
    }
    for (const sm of memoriesIn) {
      const wantedId = String(sm.id || '').trim();
      if (wantedId && consumedMem.has(wantedId)) continue;
      let id = wantedId;
      if (!id || usedMemIds.has(id)) {
        do { id = `mem_${randomHex(8)}`; } while (usedMemIds.has(id));
      }
      usedMemIds.add(id);
      const next = buildMemoryPayload({ ...sm, id }, null);
      finalMemories.push({ id, payload: next, action: 'new' });
    }
    db.prepare('DELETE FROM memory_entry_rows').run();
    {
      const ins = db.prepare(
        'INSERT INTO memory_entry_rows (id, sort_order, scope, assistant_id, type, status, content, content_normalized, entry_created_at, entry_updated_at, payload, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      finalMemories.forEach((m, i) => {
        ins.run(
          m.id, i, m.payload.scope, m.payload.assistantId == null ? null : String(m.payload.assistantId),
          m.payload.type, m.payload.status, m.payload.content, normalizeSpace(m.payload.content),
          m.payload.createdAt, m.payload.updatedAt, JSON.stringify(m.payload),
          m.action === 'keep' ? m.origUpdatedAt : nowUs
        );
      });
    }
    const finalMemoryPayloads = finalMemories.map((m) => m.payload);

    // =======================================================================
    // User profile fields
    // =======================================================================
    const storeProfileById = new Map(profilesIn.map((f) => [String(f.id).trim(), f]));
    const origProfileRows = db.prepare('SELECT * FROM user_profile_field_rows ORDER BY sort_order ASC, id ASC').all();
    const finalProfiles = [];
    const consumedProfile = new Set();
    for (const row of origProfileRows) {
      const id = String(row.id);
      let payload = {};
      try { payload = JSON.parse(row.payload || '{}') || {}; } catch { payload = {}; }
      const existing = profileFromRow(row, payload);
      const sf = storeProfileById.get(id);
      if (!sf) continue;
      consumedProfile.add(id);
      if (normProfile(existing) === normProfile(sf)) {
        finalProfiles.push({ id, payload, action: 'keep', origUpdatedAt: row.updated_at });
      } else {
        const updatedAt = msToKelivoUs(sf.updatedAt || existing.updatedAt);
        const next = { ...payload, id, value: String(sf.value), source: ['manual', 'tool', 'extracted', 'distilled'].includes(sf.source) ? sf.source : 'manual', updatedAt };
        finalProfiles.push({ id, payload: next, action: 'patch' });
      }
    }
    for (const sf of profilesIn) {
      const id = String(sf.id).trim();
      if (consumedProfile.has(id)) continue;
      const next = {
        id,
        value: String(sf.value),
        source: ['manual', 'tool', 'extracted', 'distilled'].includes(sf.source) ? sf.source : 'manual',
        updatedAt: msToKelivoUs(sf.updatedAt || nowMs),
      };
      finalProfiles.push({ id, payload: next, action: 'new' });
    }
    db.prepare('DELETE FROM user_profile_field_rows').run();
    {
      const ins = db.prepare('INSERT INTO user_profile_field_rows (id, sort_order, payload, updated_at) VALUES (?, ?, ?, ?)');
      finalProfiles.forEach((f, i) => ins.run(f.id, i, JSON.stringify(f.payload), f.action === 'keep' ? f.origUpdatedAt : nowUs));
    }
    const finalProfilePayloads = finalProfiles.map((f) => f.payload);

    // =======================================================================
    // Conversations & messages
    // =======================================================================
    const selAllConvs = db.prepare('SELECT * FROM conversation_rows');
    const selMsgs = db.prepare('SELECT * FROM message_rows WHERE conversation_id = ? ORDER BY message_order ASC, id ASC');
    const selParts = db.prepare('SELECT kind, payload, ordinal, created_at, updated_at FROM message_part_rows WHERE revision_id = ? ORDER BY ordinal ASC');
    const delStmts = {
      genUi: db.prepare('DELETE FROM gen_ui_surface_state_rows WHERE revision_id = ?'),
      genRun: db.prepare('DELETE FROM generation_run_rows WHERE target_revision_id = ?'),
      genRunConv: db.prepare('DELETE FROM generation_run_rows WHERE conversation_id = ?'),
      genBatchConv: db.prepare('DELETE FROM generation_batch_rows WHERE conversation_id = ?'),
      artifacts: db.prepare('DELETE FROM provider_artifact_rows WHERE revision_id = ?'),
      prompts: db.prepare('DELETE FROM message_prompt_rows WHERE revision_id = ?'),
      assets: db.prepare('DELETE FROM message_asset_rows WHERE revision_id = ?'),
      dirty: db.prepare('DELETE FROM asset_reference_dirty_rows WHERE revision_id = ?'),
      parts: db.prepare('DELETE FROM message_part_rows WHERE revision_id = ?'),
      msg: db.prepare('DELETE FROM message_rows WHERE id = ?'),
      ctxState: db.prepare('DELETE FROM context_operation_state WHERE conversation_id = ?'),
      convMcp: db.prepare('DELETE FROM conversation_mcp_server_rows WHERE conversation_id = ?'),
      conv: db.prepare('DELETE FROM conversation_rows WHERE id = ?'),
    };
    function deleteMessageRow(id) {
      delStmts.genUi.run(id);
      delStmts.genRun.run(id);
      delStmts.artifacts.run(id);
      delStmts.prompts.run(id);
      delStmts.assets.run(id);
      delStmts.dirty.run(id);
      delStmts.parts.run(id);
      delStmts.msg.run(id);
    }
    function deleteConversationRow(id) {
      delStmts.genBatchConv.run(id);
      delStmts.genRunConv.run(id);
      delStmts.ctxState.run(id);
      delStmts.convMcp.run(id);
      for (const m of selMsgs.all(id)) deleteMessageRow(m.id);
      delStmts.conv.run(id);
    }

    const insConv = db.prepare(
      'INSERT INTO conversation_rows (id, title, created_at, updated_at, is_pinned, assistant_id, truncate_index, version_selections_json, summary, last_summarized_message_count, chat_suggestions_json, injected_memory_hash, last_memory_extracted_order, chat_model_provider, chat_model_id, extras_json) ' +
        "VALUES (?, ?, ?, ?, ?, ?, -1, '{}', NULL, 0, '[]', NULL, -1, ?, ?, '{}')"
    );
    const insMsg = db.prepare(
      'INSERT INTO message_rows (id, conversation_id, role, timestamp, model_id, provider_id, total_tokens, is_streaming, reasoning_start_at, reasoning_finished_at, translation, reasoning_segments_json, group_id, version, prompt_tokens, completion_tokens, cached_tokens, duration_ms, message_order, updated_at, sender_id, extras_json) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?, 0, ?, ?, NULL, NULL, ?, ?, NULL, '{}')"
    );
    const insPart = db.prepare(
      'INSERT INTO message_part_rows (conversation_id, revision_id, ordinal, kind, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const insAsset = db.prepare(
      'INSERT OR IGNORE INTO asset_rows (id, content_hash, path, byte_size, width, height, thumbnail_path, created_at, last_referenced_at, extras_json) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, \'{}\')'
    );
    const insMsgAsset = db.prepare(
      'INSERT OR IGNORE INTO message_asset_rows (conversation_id, revision_id, asset_id, kind) VALUES (?, ?, ?, ?)'
    );
    const updMsgMeta = db.prepare(
      'UPDATE message_rows SET timestamp = ?, model_id = ?, provider_id = ?, total_tokens = ?, reasoning_start_at = ?, reasoning_finished_at = ?, prompt_tokens = ?, completion_tokens = ?, updated_at = ? WHERE id = ?'
    );
    const updMsgOrder = db.prepare('UPDATE message_rows SET message_order = ? WHERE id = ?');
    const updConv = db.prepare(
      'UPDATE conversation_rows SET title = ?, updated_at = ?, is_pinned = ?, assistant_id = ?, chat_model_provider = ?, chat_model_id = ? WHERE id = ?'
    );

    const dbConvs = selAllConvs.all();
    const dbConvById = new Map(dbConvs.map((c) => [String(c.id), c]));
    const storeConvIds = new Set(conversationsIn.map((c) => String(c.id).trim()));

    const usedGroupIds = new Set(
      db.prepare('SELECT group_id FROM message_rows WHERE group_id IS NOT NULL').all().map((r) => String(r.group_id))
    );

    function usageTokens(m) {
      const usage = m.usage && typeof m.usage === 'object' ? m.usage : null;
      if (!usage) return null;
      const p = usage.prompt_tokens != null && Number.isFinite(Number(usage.prompt_tokens)) ? Math.max(0, Math.round(Number(usage.prompt_tokens))) : null;
      const c = usage.completion_tokens != null && Number.isFinite(Number(usage.completion_tokens)) ? Math.max(0, Math.round(Number(usage.completion_tokens))) : null;
      if (p == null && c == null) return null;
      return { p: p == null ? 0 : p, c: c == null ? 0 : c, pExplicit: p != null, cExplicit: c != null };
    }

    function usedTokensEqual(dbRow, tok) {
      const dp = dbRow.prompt_tokens == null ? 0 : Number(dbRow.prompt_tokens);
      const dc = dbRow.completion_tokens == null ? 0 : Number(dbRow.completion_tokens);
      return dp === tok.p && dc === tok.c;
    }

    // Registers the image bytes as a Kelivo upload entry + asset row and
    // returns the payload for its `image` message part.
    function registerImagePart(cid, mid, imageId, ts) {
      const info = imageCache.get(imageId);
      const bytes = info.bytes;
      const sha = sha256(bytes);
      const entryName = makeUploadEntryName(imageId);
      const uri = `kelivo-file:///upload/${entryName.slice('upload/'.length)}`;
      insAsset.run(`asset_${sha}`, sha, uri, bytes.length, ts, ts);
      insMsgAsset.run(cid, mid, `asset_${sha}`, 'image');
      usedImageAssets.add(sha);
      if (!entryMap.has(entryName) && !pendingUploads.has(entryName)) pendingUploads.set(entryName, bytes);
      return { kind: 'image', payload: JSON.stringify({ uri, mime: info.mime }) };
    }

    function buildNewMessageRow(cid, m, order) {
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      const content = String(m.content || '');
      const reasoning = String(m.reasoning || '');
      const createdMs = Number(m.createdAt);
      const ts = msToKelivoUs(Number.isFinite(createdMs) && createdMs > 0 ? createdMs : nowMs);
      const tok = usageTokens(m);
      const isAsst = role === 'assistant';
      const model = m.model ? String(m.model) : null;
      const provider = m.providerId ? String(m.providerId) : null;
      let rStart = null;
      let rEnd = null;
      const rSec = Number(m.reasoningSeconds);
      if (reasoning && Number.isFinite(rSec) && rSec > 0) {
        rEnd = ts;
        rStart = ts - Math.round(rSec * 1e6);
      }
      let groupId = null;
      if (isAsst) {
        do { groupId = `grp_${randomHex(12)}`; } while (usedGroupIds.has(groupId));
        usedGroupIds.add(groupId);
      }
      const imageIds = [];
      if (!isAsst && Array.isArray(m.images)) {
        for (const img of m.images) {
          const id = img && typeof img === 'object' ? String(img.id || '') : '';
          if (IMAGE_ID_RE.test(id) && imageCache.has(id) && !imageIds.includes(id)) imageIds.push(id);
        }
      }
      insMsg.run(
        String(m.id), cid, role, ts,
        isAsst ? model : model, provider,
        tok ? tok.p + tok.c : null,
        rStart, rEnd, groupId,
        tok ? tok.p : null, tok ? tok.c : null,
        order, ts
      );
      const parts = [];
      if (isAsst && reasoning) parts.push({ kind: 'reasoning', payload: reasoning });
      if (content) parts.push({ kind: 'text', payload: content });
      // Original Kelivo keeps user image parts after the text part.
      if (!isAsst && imageIds.length) {
        for (const id of imageIds) parts.push(registerImagePart(cid, String(m.id), id, ts));
      }
      // Unreadable / missing image bytes: keep a placeholder so the turn is not lost.
      if (!isAsst && !content && !imageIds.length && Array.isArray(m.images) && m.images.length) parts.push({ kind: 'text', payload: '[图片]' });
      if (isAsst) parts.push({ kind: 'assistant_round_end', payload: 'null' });
      parts.forEach((p, i) => insPart.run(cid, String(m.id), i, p.kind, p.payload, ts, ts));
    }

    function rewriteMessageParts(cid, mid, origParts, content, reasoning, nowU) {
      const out = [];
      let reasoningPlaced = false;
      let textPlaced = false;
      let endPart = null;
      for (const pt of origParts) {
        const kind = String(pt.kind || '');
        const created = Number(pt.created_at) || nowU;
        const updated = Math.max(created, nowU);
        if (kind === 'reasoning') {
          if (!reasoningPlaced) {
            reasoningPlaced = true;
            if (reasoning) out.push({ kind: 'reasoning', payload: reasoning, created, updated });
          }
          continue;
        }
        if (kind === 'text') {
          if (!textPlaced) {
            textPlaced = true;
            if (content) out.push({ kind: 'text', payload: content, created, updated });
          }
          continue;
        }
        if (kind === 'assistant_round_end') {
          endPart = { kind, payload: String(pt.payload == null ? 'null' : pt.payload), created, updated };
          continue;
        }
        out.push({ kind, payload: String(pt.payload == null ? '' : pt.payload), created, updated });
      }
      if (!reasoningPlaced && reasoning) out.unshift({ kind: 'reasoning', payload: reasoning, created: nowU, updated: nowU });
      if (!textPlaced && content) {
        if (endPart) out.push({ kind: 'text', payload: content, created: nowU, updated: nowU });
        else out.push({ kind: 'text', payload: content, created: nowU, updated: nowU });
      }
      if (endPart) out.push(endPart);
      if (!endPart && origParts.some((p) => String(p.kind) === 'assistant_round_end')) {
        out.push({ kind: 'assistant_round_end', payload: 'null', created: nowU, updated: nowU });
      }
      delStmts.parts.run(mid);
      out.forEach((p, i) => insPart.run(cid, mid, i, p.kind, p.payload, p.created || nowU, Math.max(p.created || nowU, p.updated || nowU)));
    }

    let changedConvCount = 0;
    let addedConvCount = 0;
    let removedConvCount = 0;
    let addedMsgCount = 0;
    let updatedMsgCount = 0;
    let removedMsgCount = 0;

    for (const conv of conversationsIn) {
      const cid = String(conv.id).trim();
      const dbConv = dbConvById.get(cid);
      const storeMsgsRaw = Array.isArray(conv.messages) ? conv.messages : [];
      const storeMsgs = [];
      const seenMsgIds = new Set();
      for (const m of storeMsgsRaw) {
        if (!m || typeof m !== 'object') continue;
        const role = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : '';
        if (!role) continue;
        let mid = String(m.id || '').trim();
        if (!mid || seenMsgIds.has(mid)) { mid = `m_${randomHex(8)}_${randomHex(6)}`; }
        seenMsgIds.add(mid);
        const content = String(m.content || '');
        const reasoning = String(m.reasoning || '');
        const hasImages = Array.isArray(m.images) && m.images.length > 0;
        if (!content && !reasoning && !hasImages) continue;
        storeMsgs.push({ ...m, id: mid, role, content, reasoning });
      }

      if (!dbConv) {
        // Brand new conversation created in the WebUI.
        const created = msToKelivoUs(conv.createdAt || conv.updatedAt || nowMs);
        const updated = Math.max(created, msToKelivoUs(conv.updatedAt || conv.createdAt || nowMs));
        insConv.run(
          cid, String(conv.title || '新对话').trim() || '新对话', created, updated,
          conv.pinned ? 1 : 0,
          conv.assistantId ? String(conv.assistantId) : null,
          conv.providerId ? String(conv.providerId) : null,
          conv.providerId && conv.model ? String(conv.model) : null
        );
        storeMsgs.forEach((m, i) => { buildNewMessageRow(cid, m, i); addedMsgCount++; });
        addedConvCount++;
        continue;
      }

      const dbMsgs = selMsgs.all(cid);
      const dbMsgById = new Map(dbMsgs.map((m) => [String(m.id), m]));
      const storeMsgIds = new Set();
      let convMsgsChanged = false;

      // Existing / edited / new messages
      for (const m of storeMsgs) {
        storeMsgIds.add(m.id);
        const dbm = dbMsgById.get(m.id);
        if (!dbm) {
          // Inserted later (ordering handled below with order = -1 placeholder)
          continue;
        }
        const parts = selParts.all(m.id);
        const proj = projectDbMessageParts(parts);
        const storeHasImages = !Array.isArray(m.images) ? false : m.images.length > 0;
        const expectedContent = storeHasImages ? proj.textContent : proj.content;
        const contentChanged = m.content !== expectedContent || m.reasoning !== proj.reasoning;
        const createdMs = Number(m.createdAt);
        const desiredTs = Number.isFinite(createdMs) && createdMs > 0 ? msToKelivoUs(createdMs) : Number(dbm.timestamp);
        const tsChanged = Number.isFinite(createdMs) && createdMs > 0 && Math.abs(kelivoUsToMs(dbm.timestamp) - createdMs) > 2;
        const desiredModel = m.model ? String(m.model) : null;
        const desiredProvider = m.providerId ? String(m.providerId) : null;
        const modelChanged = (dbm.model_id == null ? null : String(dbm.model_id)) !== desiredModel;
        const providerChanged = (dbm.provider_id == null ? null : String(dbm.provider_id)) !== desiredProvider;
        const tok = usageTokens(m);
        const tokChanged = tok ? !usedTokensEqual(dbm, tok) : false;

        let newRStart = dbm.reasoning_start_at == null ? null : Number(dbm.reasoning_start_at);
        let newREnd = dbm.reasoning_finished_at == null ? null : Number(dbm.reasoning_finished_at);
        let rChanged = false;
        const rSec = Number(m.reasoningSeconds);
        if (contentChanged) {
          if (m.reasoning && Number.isFinite(rSec) && rSec > 0) {
            newREnd = desiredTs;
            newRStart = desiredTs - Math.round(rSec * 1e6);
            rChanged = true;
          } else if (!m.reasoning && (newRStart != null || newREnd != null)) {
            newRStart = null;
            newREnd = null;
            rChanged = true;
          }
        } else if (m.reasoning && newRStart == null && newREnd == null && Number.isFinite(rSec) && rSec > 0) {
          newREnd = desiredTs;
          newRStart = desiredTs - Math.round(rSec * 1e6);
          rChanged = true;
        }

        const anyChange = contentChanged || tsChanged || modelChanged || providerChanged || tokChanged || rChanged;
        if (anyChange) {
          if (contentChanged) rewriteMessageParts(cid, m.id, parts, m.content, m.reasoning, nowUs);
          const newTotal = tok ? tok.p + tok.c : (dbm.total_tokens == null ? null : Number(dbm.total_tokens));
          updMsgMeta.run(
            tsChanged || contentChanged ? desiredTs : dbm.timestamp,
            desiredModel, desiredProvider, newTotal,
            newRStart, newREnd,
            tok ? tok.p : (dbm.prompt_tokens == null ? null : Number(dbm.prompt_tokens)),
            tok ? tok.c : (dbm.completion_tokens == null ? null : Number(dbm.completion_tokens)),
            nowUs, m.id
          );
          convMsgsChanged = true;
          updatedMsgCount++;
        }
      }

      // Messages removed in the WebUI (only when they would have been imported)
      const keptOrphans = [];
      let removedInConv = false;
      for (const dbm of dbMsgs) {
        const id = String(dbm.id);
        if (storeMsgIds.has(id)) continue;
        const proj = projectDbMessageParts(selParts.all(id));
        if (proj.content || proj.reasoning || proj.hasImage) {
          deleteMessageRow(id);
          convMsgsChanged = true;
          removedInConv = true;
          removedMsgCount++;
        } else {
          keptOrphans.push(dbm);
        }
      }

      // Build final ordering: store messages in store order, empty legacy
      // messages interleaved at their former position when possible.
      const entries = [];
      let oi = 0;
      const orphanList = keptOrphans.slice().sort((a, b) => Number(a.message_order) - Number(b.message_order) || String(a.id).localeCompare(String(b.id)));
      const dbMsgOrderById = new Map();
      for (const dbm of dbMsgs) dbMsgOrderById.set(String(dbm.id), Number(dbm.message_order));
      for (const m of storeMsgs) {
        const dbm = dbMsgById.get(m.id);
        const limit = dbm ? Number(dbm.message_order) : (entries.length ? Number(entries[entries.length - 1].orderKey) + 0.25 : -0.5);
        while (oi < orphanList.length && Number(orphanList[oi].message_order) < limit) {
          entries.push({ kind: 'orphan', dbm: orphanList[oi++], orderKey: Number(orphanList[oi - 1].message_order) });
        }
        const orderKey = dbm ? Number(dbm.message_order) : (entries.length ? Number(entries[entries.length - 1].orderKey) + 0.5 : -0.5);
        entries.push({ kind: dbm ? 'existing' : 'new', msg: m, dbm, orderKey });
      }
      while (oi < orphanList.length) {
        entries.push({ kind: 'orphan', dbm: orphanList[oi++], orderKey: Infinity });
      }

      const hasNewMsgs = entries.some((e) => e.kind === 'new');
      const lastExistingIdx = (() => {
        let idx = -1;
        entries.forEach((e, i) => { if (e.kind !== 'new') idx = i; });
        return idx;
      })();
      const newOnlyAtTail = hasNewMsgs && entries.every((e, i) => e.kind !== 'new' || i > lastExistingIdx);
      if (!hasNewMsgs && !removedInConv) {
        // Nothing changed structurally: keep every original message_order
        // (including gaps left by messages deleted in the official client).
      } else if (newOnlyAtTail && !removedInConv) {
        let nextOrder = dbMsgs.reduce((mx, r) => Math.max(mx, Number(r.message_order)), -1) + 1;
        for (const e of entries) {
          if (e.kind === 'new') {
            buildNewMessageRow(cid, e.msg, nextOrder++);
            addedMsgCount++;
            convMsgsChanged = true;
          } else if (e.kind === 'existing') {
            // keep original order
          }
        }
        // Orphans appended at the tail keep their old (larger) positions only
        // if those are still unique; move them after the new tail otherwise.
        entries.forEach((e) => {
          if (e.kind !== 'orphan') return;
          if (Number(e.dbm.message_order) < nextOrder) {
            updMsgOrder.run(nextOrder++, e.dbm.id);
            convMsgsChanged = true;
          }
        });
      } else {
        // Renumber to avoid UNIQUE (conversation_id, message_order) collisions.
        db.prepare('UPDATE message_rows SET message_order = message_order + 1000000 WHERE conversation_id = ?').run(cid);
        entries.forEach((e, idx) => {
          if (e.kind === 'new') {
            buildNewMessageRow(cid, e.msg, idx);
            addedMsgCount++;
            convMsgsChanged = true;
          } else {
            updMsgOrder.run(idx, e.dbm.id);
            if (dbMsgOrderById.get(String(e.dbm.id)) !== idx) convMsgsChanged = true;
          }
        });
      }

      // Conversation columns
      const dbTitle = String(dbConv.title || '');
      const storeTitle = String(conv.title || '').trim();
      const newTitle = !isDefaultTitle(storeTitle) && storeTitle !== dbTitle ? storeTitle : dbTitle;
      const newPinned = conv.pinned ? 1 : 0;
      const newAid = conv.assistantId ? String(conv.assistantId) : null;
      const newPid = conv.providerId ? String(conv.providerId) : null;
      const newModel = newPid && conv.model ? String(conv.model) : null;
      const convFieldsChanged =
        newTitle !== dbTitle ||
        newPinned !== Number(dbConv.is_pinned || 0) ||
        (dbConv.assistant_id == null ? null : String(dbConv.assistant_id)) !== newAid ||
        (dbConv.chat_model_provider == null ? null : String(dbConv.chat_model_provider)) !== newPid ||
        (dbConv.chat_model_id == null ? null : String(dbConv.chat_model_id)) !== newModel;
      const storeUpdatedUs = msToKelivoUs(conv.updatedAt || conv.createdAt || nowMs);
      let newUpdated = Number(dbConv.updated_at) || 0;
      if (convFieldsChanged || convMsgsChanged) {
        newUpdated = Math.max(newUpdated, storeUpdatedUs);
        if (newUpdated === Number(dbConv.updated_at)) newUpdated = Math.max(newUpdated, nowUs);
      } else if (storeUpdatedUs > newUpdated + 1500000) {
        newUpdated = storeUpdatedUs;
      }
      const timeChanged = newUpdated !== Number(dbConv.updated_at);
      if (convFieldsChanged || timeChanged) {
        updConv.run(newTitle, newUpdated, newPinned, newAid, newPid, newModel, cid);
        changedConvCount++;
      }
    }

    // Conversations deleted in the WebUI
    for (const dbConv of dbConvs) {
      const id = String(dbConv.id);
      if (storeConvIds.has(id)) continue;
      deleteConversationRow(id);
      removedConvCount++;
    }

    // =======================================================================
    // Settings & preferences
    // =======================================================================
    const desiredPrefs = {};
    const srcHas = (k) => Object.prototype.hasOwnProperty.call(sourceSettings, k);
    const activeAsst = store.settings && store.settings.activeAssistantId ? String(store.settings.activeAssistantId) : '';
    desiredPrefs.current_assistant_id_v1 = activeAsst && finalAssistantIdSet.has(activeAsst) ? activeAsst : null;
    const mem = store.settings && store.settings.memory && typeof store.settings.memory === 'object' ? store.settings.memory : {};
    const memPid = mem.modelProviderId && finalProviderKeys.has(String(mem.modelProviderId)) ? String(mem.modelProviderId) : '';
    const memModel = memPid && mem.model ? String(mem.model) : '';
    desiredPrefs.memory_model_v1 = memPid && memModel ? `${memPid}::${memModel}` : null;
    desiredPrefs.memory_model_thinking_enabled_v1 = mem.thinkingEnabled === true;
    // WebUI-only memory preferences are only written back when the source
    // Keilvo installation already knows those keys.
    if (srcHas('memory_legacy_mode_v1')) desiredPrefs.memory_legacy_mode_v1 = mem.legacyMode === true;
    if (srcHas('memory_prompt_lang_v1')) desiredPrefs.memory_prompt_lang_v1 = ['auto', 'zh', 'en'].includes(mem.promptLang) ? mem.promptLang : 'auto';
    if (srcHas('memory_injection_max_items_v1')) {
      const n = Number(mem.injectMaxItems);
      desiredPrefs.memory_injection_max_items_v1 = Number.isFinite(n) ? Math.min(100, Math.max(1, Math.round(n))) : 10;
    }
    if (srcHas('memory_trace_enabled_v1')) desiredPrefs.memory_trace_enabled_v1 = mem.traceEnabled !== false;
    if (mem.prompts && typeof mem.prompts === 'object') {
      const lang = mem.promptLang === 'en' ? 'en' : 'zh';
      for (const [key, base] of MEMORY_PROMPT_KEYS) {
        const prefKey = `${base}_${lang}_v1`;
        if (!srcHas(prefKey)) continue;
        const text = typeof mem.prompts[key] === 'string' ? mem.prompts[key].trim() : '';
        if (text) desiredPrefs[prefKey] = text;
      }
    }

    const setPref = db.prepare('INSERT OR REPLACE INTO preference_rows (key, value, updated_at) VALUES (?, ?, ?)');
    const delPref = db.prepare('DELETE FROM preference_rows WHERE key = ?');
    for (const [k, v] of Object.entries(desiredPrefs)) {
      if (v === null || v === undefined) {
        delPref.run(k);
        delete sourceSettings[k];
      } else {
        setPref.run(k, JSON.stringify(v), nowUs);
        sourceSettings[k] = v;
      }
    }
    // Keep DB preference_rows aligned with settings.json for every key that
    // exists in settings.json (the official restore reads settings first).
    {
      const dbPrefKeys = new Set(db.prepare('SELECT key FROM preference_rows').all().map((r) => String(r.key)));
      for (const [k, v] of Object.entries(sourceSettings)) {
        if (!dbPrefKeys.has(k)) continue;
        try {
          setPref.run(k, JSON.stringify(v), nowUs);
        } catch { /* ignore */ }
      }
    }

    sourceSettings.assistants_v1 = JSON.stringify(finalAssistantPayloads);
    sourceSettings.provider_configs_v1 = JSON.stringify(finalProviderMap);
    sourceSettings.providers_order_v1 = finalProviderOrder;
    sourceSettings.memory_entries_v1 = JSON.stringify(finalMemoryPayloads);
    sourceSettings.user_profile_fields_v1 = JSON.stringify(finalProfilePayloads);

    db.exec('COMMIT;');
    const integrity = db.prepare('PRAGMA integrity_check').get();
    if (!integrity || integrity.integrity_check !== 'ok') throw new Error('合并数据库完整性校验失败');
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Error(`合并数据库外键校验失败：${JSON.stringify(fk[0])}`);
    const convCount = db.prepare('SELECT COUNT(*) AS c FROM conversation_rows').get().c;
    const msgCount = db.prepare('SELECT COUNT(*) AS c FROM message_rows').get().c;
    db.close();
    db = null;

    // =======================================================================
    // Package
    // =======================================================================
    const newDbBuf = await fsp.readFile(dbFile);
    const settingsBuf = Buffer.from(JSON.stringify(sourceSettings), 'utf8');

    const includeFiles = otherEntries.length > 0 || pendingUploads.size > 0 || (sourceManifest && sourceManifest.includeFiles === true);
    const srcScope = sourceManifest && sourceManifest.scope && typeof sourceManifest.scope === 'object'
      ? { ...sourceManifest.scope }
      : {
        chats: true, files: includeFiles, creations: includeFiles, assistants: true, providers: true,
        mcp: true, environmentVariables: true, skills: true, worldBooks: true, memories: true,
        quickPhrases: true, instructions: true, workspaces: true, searchServices: true,
        speechServices: true, settings: true,
      };
    srcScope.chats = true;
    srcScope.files = includeFiles;
    srcScope.assistants = true;
    srcScope.providers = true;
    srcScope.memories = true;
    srcScope.settings = true;
    srcScope.environmentVariables = srcScope.environmentVariables !== false;
    srcScope.mcp = srcScope.mcp !== false;
    srcScope.worldBooks = srcScope.worldBooks !== false;
    srcScope.quickPhrases = srcScope.quickPhrases !== false;
    srcScope.instructions = srcScope.instructions !== false;
    srcScope.searchServices = srcScope.searchServices !== false;
    srcScope.speechServices = srcScope.speechServices !== false;
    if (!('creations' in srcScope)) srcScope.creations = includeFiles;

    const outEntries = [
      { name: 'settings.json', data: settingsBuf },
      { name: 'database/kelivo.db', data: newDbBuf },
    ];
    const manifestEntries = {
      'settings.json': { bytes: settingsBuf.length, sha256: sha256(settingsBuf) },
      'database/kelivo.db': { bytes: newDbBuf.length, sha256: sha256(newDbBuf) },
    };
    for (const e of otherEntries) {
      const data = extractZipEntry(sourceBuf, e);
      outEntries.push({ name: e.name, data });
      manifestEntries[e.name] = { bytes: data.length, sha256: sha256(data) };
    }
    for (const [name, data] of pendingUploads) {
      outEntries.push({ name, data });
      manifestEntries[name] = { bytes: data.length, sha256: sha256(data) };
    }

    const businessEntityRowIds = buildEntityRowIdsFromSettings(
      sourceSettings,
      sourceManifest && sourceManifest.businessEntityRowIds && typeof sourceManifest.businessEntityRowIds === 'object'
        ? sourceManifest.businessEntityRowIds
        : {}
    );
    // Managed entity lists are always derived from the merged payloads above.
    businessEntityRowIds.assistants_v1 = finalAssistantPayloads.map((a) => String(a.id));
    businessEntityRowIds.memory_entries_v1 = finalMemoryPayloads.map((m) => String(m.id));
    businessEntityRowIds.user_profile_fields_v1 = finalProfilePayloads.map((f) => String(f.id));

    const manifest = {
      format: 'kelivo-backup',
      formatVersion: 3,
      minimumReadableFormatVersion: 3,
      payloadKind: 'sqlite',
      createdAtUtc: new Date().toISOString(),
      appVersion: String((sourceManifest && sourceManifest.appVersion) || '1.3.11+2096'),
      includeChats: true,
      includeFiles,
      secretsIncluded: true,
      businessEntityRowIds,
      scope: srcScope,
      database: {
        entry: 'database/kelivo.db',
        schemaVersion: 9,
        minimumReadableSchemaVersion: 2,
        conversationCount: Number(convCount) || 0,
        messageCount: Number(msgCount) || 0,
      },
      entries: manifestEntries,
    };
    const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
    outEntries.push({ name: 'manifest.json', data: manifestBuf });

    const zip = makeZip(outEntries);
    const stampDate = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${stampDate.getFullYear()}-${p2(stampDate.getMonth() + 1)}-${p2(stampDate.getDate())}T${p2(stampDate.getHours())}-${p2(stampDate.getMinutes())}-${p2(stampDate.getSeconds())}.${String(stampDate.getMilliseconds()).padStart(3, '0')}000`;
    return {
      zip,
      filename: `kelivo_backup_${stamp}.zip`,
      stats: {
        conversations: Number(convCount) || 0,
        messages: Number(msgCount) || 0,
        images: usedImageAssets.size,
        providers: finalProviders.filter((f) => f.payload).length,
        assistants: finalAssistantPayloads.length,
        memories: finalMemoryPayloads.length,
        profileFields: finalProfilePayloads.length,
        merged: true,
        changed: {
          conversationsAdded: addedConvCount,
          conversationsChanged: changedConvCount,
          conversationsRemoved: removedConvCount,
          messagesAdded: addedMsgCount,
          messagesChanged: updatedMsgCount,
          messagesRemoved: removedMsgCount,
        },
      },
    };
  } finally {
    try { if (db) db.close(); } catch { /* ignore */ }
    await rmQuiet(dbFile);
  }
}
