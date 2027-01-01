/**
 * Kelivo native memory tools for the WebUI chat proxy.
 *
 * Tool names, JSON schemas, tool descriptions and result payloads mirror the
 * open-source app (lib/core/services/memory/memory_tools.dart). The point is
 * that a transcript from the APP and from the WebUI means the same thing to a
 * model: memory_read / memory_search_profile / memory_update / memory_edit /
 * memory_delete / update_user_profile / chat_search, plus the legacy
 * create_memory / edit_memory / delete_memory set.
 */
import crypto from 'node:crypto';

export const MEMORY_READ_TOOL_NAME = 'memory_read';
export const MEMORY_SEARCH_PROFILE_TOOL_NAME = 'memory_search_profile';
export const MEMORY_UPDATE_TOOL_NAME = 'memory_update';
export const MEMORY_EDIT_TOOL_NAME = 'memory_edit';
export const MEMORY_DELETE_TOOL_NAME = 'memory_delete';
export const UPDATE_USER_PROFILE_TOOL_NAME = 'update_user_profile';
export const CHAT_SEARCH_TOOL_NAME = 'chat_search';

export const LEGACY_CREATE_MEMORY_TOOL_NAME = 'create_memory';
export const LEGACY_EDIT_MEMORY_TOOL_NAME = 'edit_memory';
export const LEGACY_DELETE_MEMORY_TOOL_NAME = 'delete_memory';

export const MEMORY_TYPES = ['identity', 'workflow', 'voice', 'instruction'];
export const MEMORY_WRITE_SCOPES = [
  'alwaysGlobal',
  'alwaysAssistant',
  'perConversation',
  'toolDefaultGlobal',
  'toolDefaultAssistant',
];

const V2_MEMORY_TOOL_NAMES = new Set([
  MEMORY_READ_TOOL_NAME,
  MEMORY_SEARCH_PROFILE_TOOL_NAME,
  MEMORY_UPDATE_TOOL_NAME,
  MEMORY_EDIT_TOOL_NAME,
  MEMORY_DELETE_TOOL_NAME,
  UPDATE_USER_PROFILE_TOOL_NAME,
  CHAT_SEARCH_TOOL_NAME,
]);
const LEGACY_MEMORY_TOOL_NAMES = new Set([
  LEGACY_CREATE_MEMORY_TOOL_NAME,
  LEGACY_EDIT_MEMORY_TOOL_NAME,
  LEGACY_DELETE_MEMORY_TOOL_NAME,
]);
const ALL_MEMORY_TOOL_NAMES = new Set([...V2_MEMORY_TOOL_NAMES, ...LEGACY_MEMORY_TOOL_NAMES]);

// The native app does not add a separate tool block: the rules below are
// injected into the system prompt by the client (see public/memory-prompts.js).
export const MEMORY_SYSTEM_PROMPT = '';

export function isMemoryToolName(name) {
  return ALL_MEMORY_TOOL_NAMES.has(String(name || ''));
}

export function isMemoryToolPlan(plan) {
  return !!(plan && plan.memory);
}

export function normalizeMemoryWriteScope(value) {
  return MEMORY_WRITE_SCOPES.includes(value) ? value : 'alwaysGlobal';
}

export function isLegacyMemoryToolName(name) {
  return LEGACY_MEMORY_TOOL_NAMES.has(String(name || ''));
}

// ---------------------------------------------------------------------------
// Definitions (mirrored verbatim from memory_tools.dart)
// ---------------------------------------------------------------------------

function memoryReadDef(zh) {
  return {
    type: 'function',
    function: {
      name: MEMORY_READ_TOOL_NAME,
      description: zh
        ? '读取用户的长期记忆。type 可选：identity（姓名、身边的人、职业等身份信息）、workflow（做事方式、工具偏好、调试习惯）、voice（行文风格、句式节奏、用词习惯）、instruction（用户对你的明确要求）。不传 type 则返回全部类型。使用 limit 和 offset 分页；结果中 total 为筛选后的总条数，has_more 为 true 时，保持筛选条件不变，将 next_offset 作为下次调用的 offset 继续读取，最后一页 next_offset 为 null。对话中已经提供了记忆摘要，只有在摘要标了 mode="summary" 被截断、或需要拿到条目 id 时才需要调用。'
        : 'Read the user\'s long-term memory. Optional type: identity (name, people around them, occupation, etc.), workflow (ways of working, tool preferences, debugging habits), voice (writing style, rhythm, word choice), instruction (explicit requests to you). Omit type to return all types. Paginate with limit and offset. The result total counts all entries matching the filters. When has_more is true, keep the same filters and pass next_offset as offset to read the next page; next_offset is null on the last page. A memory summary is already in the conversation; call this only when a block is marked mode="summary" (truncated) or you need entry ids.',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: MEMORY_TYPES,
            description: zh
              ? '只返回该类型的记忆。省略则返回全部类型。'
              : 'Return only memories of this type. Omit to return all types.',
          },
          include_archived: {
            type: 'boolean',
            description: zh
              ? '是否包含已归档的记忆。默认 false。'
              : 'Whether to include archived memories. Default false.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: zh
              ? '每页最多返回多少条，默认 50，最大 100。'
              : 'Maximum entries per page. Default 50, maximum 100.',
          },
          offset: {
            type: 'integer',
            minimum: 0,
            description: zh
              ? '跳过筛选结果的条数，默认 0。从上一页的 next_offset 继续读取。'
              : 'Number of matching entries to skip. Default 0. Use next_offset from the previous page to continue.',
          },
        },
        required: [],
      },
    },
  };
}

function memoryUpdateDef(zh, writeScope) {
  const properties = {
    type: {
      type: 'string',
      enum: MEMORY_TYPES,
      description: zh
        ? 'identity 身份信息；workflow 做事方式与工具偏好；voice 表达风格；instruction 用户对你的明确要求。'
        : 'identity: identity facts; workflow: ways of working and tool preferences; voice: expression style; instruction: explicit requests to you.',
    },
    content: {
      type: 'string',
      description: zh
        ? '一条完整、自包含的第三人称陈述句，例如「用户偏好直接、可落地的中文说明」。不要使用「这个」「刚才」等指回本次对话的词。'
        : 'One complete, self-contained third-person statement, e.g. "The user prefers direct, actionable explanations in Chinese." Avoid deictic words that refer back to this conversation.',
    },
  };
  if (writeScope === 'toolDefaultGlobal' || writeScope === 'toolDefaultAssistant') {
    properties.scope = {
      type: 'string',
      enum: ['global', 'assistant'],
      description: zh
        ? 'global 对所有助手可见；assistant 只对当前助手可见。省略时按用户设置的默认值。'
        : 'global is visible to all assistants; assistant is visible only to the current assistant. When omitted, uses the user\'s configured default.',
    };
  }
  return {
    type: 'function',
    function: {
      name: MEMORY_UPDATE_TOOL_NAME,
      description: zh
        ? '写入一条用户长期记忆。系统会自动与已有记忆去重合并，不需要先读取再全文替换。只写下次新开对话时仍然成立的稳定信息；本次对话内的临时上下文不要写。'
        : 'Write one long-term user memory. The system deduplicates and merges with existing memories automatically; you do not need to read then replace. Only write stable facts that will still hold in a future conversation; do not write ephemeral context from this chat.',
      parameters: {
        type: 'object',
        properties,
        required: ['type', 'content'],
      },
    },
  };
}

function memorySearchProfileDef(zh) {
  return {
    type: 'function',
    function: {
      name: MEMORY_SEARCH_PROFILE_TOOL_NAME,
      description: zh
        ? '搜索用户的长期记忆。当对话中提供的记忆摘要不够详细、被截断（标了 mode="summary"），或需要查找某个特定信息时使用。按关键词匹配，多个关键词之间是「且」关系。'
        : 'Search the user\'s long-term memory. Use when the in-conversation memory summary is incomplete, truncated (mode="summary"), or you need a specific fact. Keyword match; multiple keywords are ANDed.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: zh
              ? '关键词，多个用空格分隔。中文可以直接写连续短语。'
              : 'Keywords separated by spaces. Continuous Chinese phrases can be used as-is.',
          },
          type: {
            type: 'string',
            enum: MEMORY_TYPES,
            description: zh
              ? '只在该类型内搜索。省略则搜索全部类型。'
              : 'Search only within this type. Omit to search all types.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: zh ? '最多返回多少条，默认 10。' : 'Maximum number of entries to return. Default 10.',
          },
        },
        required: ['query'],
      },
    },
  };
}

function memoryEditDef(zh) {
  return {
    type: 'function',
    function: {
      name: MEMORY_EDIT_TOOL_NAME,
      description: zh
        ? '修改一条已有记忆的内容。需要先用 memory_read 或 memory_search_profile 拿到条目 id（形如 mem_xxxxxxxx）。只在记忆内容确实过时或有错时使用；补充新信息请用 memory_update。'
        : 'Edit the content of an existing memory. First obtain the entry id (e.g. mem_xxxxxxxx) via memory_read or memory_search_profile. Use only when content is outdated or wrong; for new information use memory_update.',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: zh ? '条目 id，形如 mem_a1b2c3d4。' : 'Entry id, e.g. mem_a1b2c3d4.',
          },
          content: {
            type: 'string',
            description: zh
              ? '修改后的完整内容，会整体替换原内容。'
              : 'The full replacement content.',
          },
        },
        required: ['id', 'content'],
      },
    },
  };
}

function memoryDeleteDef(zh) {
  return {
    type: 'function',
    function: {
      name: MEMORY_DELETE_TOOL_NAME,
      description: zh
        ? '归档一条记忆（软删除）。归档后不再出现在记忆摘要和搜索结果里，用户仍可以在设置中看到并恢复。需要先用 memory_read 或 memory_search_profile 拿到条目 id。只在用户明确表示某条记忆不再成立时使用。'
        : 'Archive a memory (soft delete). Archived entries disappear from the memory summary and search results, but the user can still see and restore them in settings. First obtain the entry id via memory_read or memory_search_profile. Use only when the user clearly says a memory no longer holds.',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: zh ? '条目 id，形如 mem_a1b2c3d4。' : 'Entry id, e.g. mem_a1b2c3d4.',
          },
        },
        required: ['id'],
      },
    },
  };
}

function updateUserProfileDef(zh) {
  return {
    type: 'function',
    function: {
      name: UPDATE_USER_PROFILE_TOOL_NAME,
      description: zh
        ? '更新用户画像字段。这些是最稳定的身份信息。不确定的时候不要写。'
        : 'Update user profile fields. These are the most stable identity facts. Do not write when uncertain.',
      parameters: {
        type: 'object',
        properties: {
          fields: {
            type: 'array',
            description: zh ? '要更新的字段列表。' : 'List of fields to update.',
            items: {
              type: 'object',
              properties: {
                key: {
                  type: 'string',
                  description: zh
                    ? '可用字段：preferred_name（用户希望你怎么称呼他）、gender、pronouns、preferred_language、timezone、occupation、location。其他稳定字段用 custom.<名称>，名称只能是字母、数字、下划线或连字符。'
                    : 'Allowed keys: preferred_name (how the user wants to be addressed), gender, pronouns, preferred_language, timezone, occupation, location. Other stable fields use custom.<name> where name is letters, digits, underscore, or hyphen only.',
                },
                value: {
                  type: 'string',
                  description: zh
                    ? '字段取值。传空字符串表示清除该字段。'
                    : 'Field value. An empty string clears the field.',
                },
              },
              required: ['key', 'value'],
            },
          },
        },
        required: ['fields'],
      },
    },
  };
}

function chatSearchDef(zh) {
  return {
    type: 'function',
    function: {
      name: CHAT_SEARCH_TOOL_NAME,
      description: zh
        ? '在历史对话中按关键词搜索消息内容（仅当前助手的会话，以及没有归属助手的旧会话）。需要回忆之前聊过什么，或者用户提到「上次」「之前说的」「我们讨论过」时，优先使用这个工具。默认不搜索当前对话，因为当前对话的内容已经在上下文里。'
        : 'Search message content in this assistant\'s past conversations (and unowned older chats) by keywords. Prefer this when recalling prior discussion, or when the user mentions "last time", "earlier", or "we discussed". By default the current conversation is excluded because it is already in context.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: zh
              ? '关键词，多个用空格分隔。'
              : 'Keywords separated by spaces.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: zh ? '最多返回多少条，默认 10。' : 'Maximum number of results. Default 10.',
          },
          conversation_id: {
            type: 'string',
            description: zh
              ? '只在指定会话内搜索。省略则搜索除当前会话外、当前助手可见的会话。'
              : 'Search only within this conversation. Omit to search this assistant\'s visible conversations except the current one.',
          },
        },
        required: ['query'],
      },
    },
  };
}

function legacyDefs(zh) {
  return [
    {
      type: 'function',
      function: {
        name: LEGACY_CREATE_MEMORY_TOOL_NAME,
        description: zh ? '新增一条记忆记录。' : 'Create a memory record.',
        parameters: {
          type: 'object',
          properties: {
            content: { type: 'string', description: zh ? '记忆记录的内容。' : 'The content of the memory record.' },
          },
          required: ['content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: LEGACY_EDIT_MEMORY_TOOL_NAME,
        description: zh ? '更新一条已有的记忆记录。' : 'Update an existing memory record.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: zh ? '记忆记录的 id。' : 'The id of the memory record.' },
            content: { type: 'string', description: zh ? '记忆记录的内容。' : 'The content of the memory record.' },
          },
          required: ['id', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: LEGACY_DELETE_MEMORY_TOOL_NAME,
        description: zh ? '删除一条记忆记录。' : 'Delete a memory record.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'integer', description: zh ? '记忆记录的 id。' : 'The id of the memory record.' },
          },
          required: ['id'],
        },
      },
    },
  ];
}

/** Tool definitions for the current plan, in OpenAI function-tool shape. */
export function memoryToolDefinitions(plan) {
  const cfg = plan && typeof plan === 'object' ? plan : {};
  const zh = cfg.promptLang !== 'en';
  const out = [];
  if (cfg.enabled) {
    if (cfg.legacyMode) {
      out.push(...legacyDefs(zh));
    } else {
      out.push(memoryReadDef(zh), memorySearchProfileDef(zh));
      if (cfg.allowMemoryWrites !== false) {
        out.push(
          memoryUpdateDef(zh, normalizeMemoryWriteScope(cfg.writeScope)),
          memoryEditDef(zh),
          memoryDeleteDef(zh),
          updateUserProfileDef(zh)
        );
      }
    }
  }
  if (!cfg.legacyMode && cfg.allowPastConversationRecall) out.push(chatSearchDef(zh));
  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CJK_STOPWORDS = new Set(['用户', '的', '了', '是', '在', '和', '与', '会', '要', '对', '这', '那', '他', '她', '它']);
const EN_STOPWORDS = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'with', 'user', 'users', 'prefer', 'prefers']);
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

function fmtDate(ts) {
  const d = new Date(Number(ts) || 0);
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeContent(content) {
  return String(content || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Tokenizer matching memory_tokenizer.dart. */
export function tokenizeForMemory(text) {
  const lower = String(text || '').toLowerCase();
  const tokens = new Set();
  let i = 0;
  while (i < lower.length && tokens.size < 8) {
    if (CJK_CHAR.test(lower[i])) {
      const start = i;
      while (i < lower.length && CJK_CHAR.test(lower[i])) i++;
      const run = lower.slice(start, i);
      if (run.length >= 2) {
        for (let j = 0; j < run.length - 1 && tokens.size < 8; j++) {
          const gram = run.slice(j, j + 2);
          if ([...CJK_STOPWORDS].some((w) => gram.includes(w))) continue;
          tokens.add(gram);
        }
      }
    } else {
      const start = i;
      while (i < lower.length && !CJK_CHAR.test(lower[i])) i++;
      const run = lower.slice(start, i);
      for (const m of run.matchAll(/[a-z0-9]{2,}/g)) {
        if (tokens.size >= 8) break;
        const word = m[0];
        if (EN_STOPWORDS.has(word)) continue;
        tokens.add(word);
      }
    }
  }
  return [...tokens];
}

function asBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return null;
}

function asInt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) return parseInt(value, 10);
  return null;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function isVisible(entry, assistantId) {
  if (!entry) return false;
  if (entry.scope === 'global') return true;
  return entry.scope === 'assistant' && String(entry.assistantId || '') === String(assistantId || '');
}

function entrySummary(entry, includeStatus) {
  const out = {
    id: String(entry.id || ''),
    type: MEMORY_TYPES.includes(entry.type) ? entry.type : 'identity',
    scope: entry.scope === 'assistant' ? 'assistant' : 'global',
  };
  if (includeStatus) out.status = entry.status === 'archived' ? 'archived' : 'active';
  out.content = String(entry.content || '');
  out.updatedAt = fmtDate(entry.updatedAt);
  return out;
}

function toolErrorObject(tool, error, message, instruction) {
  const obj = { type: 'tool_error', error, message, tool };
  if (instruction != null) obj.instruction = instruction;
  return obj;
}

function toolError(name, error, message, instruction) {
  const obj = toolErrorObject(name || '', error, message, instruction);
  return { ok: false, error: message, summary: message, content: JSON.stringify(obj) };
}

function jsonResult(obj, extra) {
  return {
    ok: true,
    content: JSON.stringify(obj),
    summary: extra && extra.summary ? extra.summary : '',
    ...extra,
  };
}

function newMemoryId(taken) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = `mem_${crypto.randomBytes(4).toString('hex')}`;
    if (!taken.has(id)) return id;
  }
  return `mem_${crypto.randomBytes(6).toString('hex')}`;
}

function ensureStore(store) {
  if (!Array.isArray(store.memoryEntries)) store.memoryEntries = [];
  if (!Array.isArray(store.profileFields)) store.profileFields = [];
  if (!Array.isArray(store.assistants)) store.assistants = [];
  if (!Array.isArray(store.conversations)) store.conversations = [];
}

function visibleMemories(store, assistantId, opts = {}) {
  const { type, includeArchived = false } = opts;
  const list = store.memoryEntries.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    if (!includeArchived && e.status !== 'active') return false;
    if (includeArchived && e.status !== 'archived' && e.status !== 'active') return false;
    if (type && e.type !== type) return false;
    return isVisible(e, assistantId);
  });
  list.sort((a, b) => {
    const ra = a.scope === 'global' ? 0 : 1;
    const rb = b.scope === 'global' ? 0 : 1;
    if (ra !== rb) return ra - rb;
    const ca = Number(a.createdAt) || 0;
    const cb = Number(b.createdAt) || 0;
    if (ca !== cb) return ca - cb;
    return String(a.id).localeCompare(String(b.id));
  });
  return list;
}

function stripReverseRelatedIds(entries, targetId) {
  let changed = false;
  for (const e of entries) {
    if (!e || !Array.isArray(e.relatedIds)) continue;
    if (!e.relatedIds.includes(targetId)) continue;
    e.relatedIds = e.relatedIds.filter((id) => id !== targetId);
    changed = true;
  }
  return changed;
}

function linkBidirectional(entries, a, b) {
  if (!a || !b || a === b) return;
  const ea = entries.find((e) => e && String(e.id) === String(a));
  const eb = entries.find((e) => e && String(e.id) === String(b));
  if (!ea || !eb) return;
  if (!Array.isArray(ea.relatedIds)) ea.relatedIds = [];
  if (!Array.isArray(eb.relatedIds)) eb.relatedIds = [];
  if (!ea.relatedIds.includes(b)) ea.relatedIds.push(b);
  if (!eb.relatedIds.includes(a)) eb.relatedIds.push(a);
}

function archiveEntry(store, id) {
  const entry = store.memoryEntries.find((e) => e && String(e.id) === String(id));
  if (!entry) return null;
  if (entry.status !== 'archived') {
    entry.status = 'archived';
    entry.updatedAt = Date.now();
  }
  stripReverseRelatedIds(store.memoryEntries, String(id));
  return entry;
}

// ---------------------------------------------------------------------------
// Smart Add (per-item)
// ---------------------------------------------------------------------------

const SMART_ADD_ZH = `你是记忆去重判断器。判断新信息与已有记忆的关系。

## 新信息
类型：{{type}}
内容：{{newInfo}}

## 相似的已有记忆（最多 5 条）
{{entriesText}}

判断：
- NEW：已有记忆中没有相关的，应新增
- MERGE：应合并到某条已有记忆，输出合并后的完整内容
- CONFLICT：与某条已有记忆矛盾（用户改变了偏好），归档旧的、写入新的
- SKIP：已有记忆中已包含此信息，无需操作

同时判断：上面列出的已有记忆中，哪些与新信息语义相关（即使不重复也不矛盾）？

只输出 JSON，不要解释：
{ "action": "NEW" | "MERGE" | "CONFLICT" | "SKIP", "targetId": "...", "mergedContent": "...", "relatedIds": ["mem_xxxxxxxx"] }`;

const SMART_ADD_EN = `You are a memory deduplication judge. Decide how the new information relates to existing memory.

## New information
Type: {{type}}
Content: {{newInfo}}

## Similar existing memories (up to 5)
{{entriesText}}

Decide:
- NEW: nothing related exists; create a new entry
- MERGE: merge into an existing entry; output the full merged content
- CONFLICT: contradicts an existing entry (the user changed a preference); archive the old one and write the new one
- SKIP: existing memory already contains this information; do nothing

Also decide: which of the listed existing memories are semantically related to the new information (even if not duplicate and not conflicting)?

Output JSON only, no explanation:
{ "action": "NEW" | "MERGE" | "CONFLICT" | "SKIP", "targetId": "...", "mergedContent": "...", "relatedIds": ["mem_xxxxxxxx"] }`;

function extractJson(text) {
  let s = String(text || '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) s = fence[1].trim();
  const startObj = s.indexOf('{');
  const startArr = s.indexOf('[');
  let start = -1;
  if (startObj < 0 && startArr < 0) return null;
  if (startObj < 0) start = startArr;
  else if (startArr < 0) start = startObj;
  else start = Math.min(startObj, startArr);
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

function parseSmartAdd(text) {
  const decoded = extractJson(text);
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
  const action = String(decoded.action || '').trim().toUpperCase();
  if (!['NEW', 'MERGE', 'CONFLICT', 'SKIP'].includes(action)) return null;
  const relatedIds = Array.isArray(decoded.relatedIds)
    ? decoded.relatedIds.map((x) => (x == null ? '' : String(x))).filter(Boolean)
    : [];
  const rawTarget = decoded.targetId == null ? null : String(decoded.targetId);
  const targetId = !rawTarget || rawTarget === 'null' ? null : rawTarget;
  const mergedContent = decoded.mergedContent == null ? null : String(decoded.mergedContent);
  return { action, targetId, mergedContent, relatedIds };
}

function candidatesFor(store, assistantId, type, content) {
  const tokens = tokenizeForMemory(content);
  const all = visibleMemories(store, assistantId, { type });
  let base = [];
  if (tokens.length) {
    const scored = [];
    for (const e of all) {
      const hay = String(e.content || '').toLowerCase();
      let hits = 0;
      for (const t of tokens) if (hay.includes(t)) hits += 1;
      if (hits >= 1) scored.push({ e, hits });
    }
    scored.sort((a, b) => {
      if (b.hits !== a.hits) return b.hits - a.hits;
      const ua = Number(a.e.updatedAt) || 0;
      const ub = Number(b.e.updatedAt) || 0;
      if (ub !== ua) return ub - ua;
      return String(a.e.id).localeCompare(String(b.e.id));
    });
    base = scored.slice(0, 5).map((x) => x.e);
  }
  if (base.length >= 5) return base;
  const recent = all.slice().sort((a, b) => {
    const ua = Number(a.updatedAt) || 0;
    const ub = Number(b.updatedAt) || 0;
    if (ub !== ua) return ub - ua;
    return String(a.id).localeCompare(String(b.id));
  });
  const seen = new Set(base.map((e) => String(e.id)));
  for (const e of recent) {
    if (base.length >= 5) break;
    if (seen.has(String(e.id))) continue;
    base.push(e);
    seen.add(String(e.id));
  }
  return base;
}

function normalizeDecision(decision, candidateIds, mergeableIds) {
  let action = decision.action;
  let targetId = decision.targetId;
  let merged = decision.mergedContent;
  const relatedIds = decision.relatedIds.filter((id) => candidateIds.has(id));
  if (action === 'MERGE' || action === 'CONFLICT') {
    if (!targetId || !mergeableIds.has(targetId)) {
      action = 'NEW';
      targetId = null;
      merged = null;
    }
  }
  if (action === 'MERGE' && !String(merged || '').trim()) {
    return { action: 'SKIP', targetId: null, mergedContent: null, relatedIds, degraded: true };
  }
  return { action, targetId, mergedContent: merged, relatedIds, degraded: !!decision.degraded };
}

function applyDecision(store, item, decision, candidates, mergeableIds, assistantId) {
  const candidateIds = new Set(candidates.map((e) => String(e.id)));
  const normalized = normalizeDecision(decision, candidateIds, mergeableIds);
  const now = Date.now();
  if (normalized.action === 'SKIP') {
    const out = { action: 'SKIP' };
    if (normalized.degraded) out.reason = 'duplicate';
    if (normalized.targetId) out.id = normalized.targetId;
    return { result: out, changed: false };
  }
  if (normalized.action === 'NEW') {
    const taken = new Set(store.memoryEntries.map((e) => String(e && e.id)));
    const id = newMemoryId(taken);
    const entry = {
      id,
      scope: item.scope,
      assistantId: item.scope === 'assistant' ? assistantId : '',
      ...(item.conversationId ? { conversationId: item.conversationId } : {}),
      type: item.type,
      status: 'active',
      content: item.content,
      source: 'tool',
      relatedIds: [],
      createdAt: now,
      updatedAt: now,
    };
    store.memoryEntries.push(entry);
    for (const rid of normalized.relatedIds) linkBidirectional(store.memoryEntries, id, rid);
    return {
      result: { action: 'NEW', id, content: entry.content },
      changed: true,
      entry,
    };
  }
  if (normalized.action === 'MERGE') {
    const target = store.memoryEntries.find((e) => e && String(e.id) === normalized.targetId);
    if (!target) return { result: { action: 'SKIP', reason: 'duplicate' }, changed: false };
    target.content = String(normalized.mergedContent).trim();
    target.updatedAt = now;
    return {
      result: { action: 'MERGE', id: target.id, content: target.content },
      changed: true,
      entry: target,
    };
  }
  // CONFLICT: archive the old entry, create the new one, link both ways.
  const oldId = normalized.targetId;
  const oldEntry = store.memoryEntries.find((e) => e && String(e.id) === oldId);
  if (!oldEntry) return { result: { action: 'SKIP', reason: 'duplicate' }, changed: false };
  const archived = archiveEntry(store, oldId);
  const taken = new Set(store.memoryEntries.map((e) => String(e && e.id)));
  const id = newMemoryId(taken);
  const entry = {
    id,
    scope: item.scope,
    assistantId: item.scope === 'assistant' ? assistantId : '',
    ...(item.conversationId ? { conversationId: item.conversationId } : {}),
    type: item.type,
    status: 'active',
    content: item.content,
    source: 'tool',
    relatedIds: [],
    createdAt: now,
    updatedAt: now,
  };
  store.memoryEntries.push(entry);
  linkBidirectional(store.memoryEntries, id, oldId);
  for (const rid of normalized.relatedIds) {
    if (rid === oldId) continue;
    linkBidirectional(store.memoryEntries, id, rid);
  }
  return {
    result: { action: 'CONFLICT', id, content: entry.content, archivedId: oldId },
    changed: true,
    entry,
    archivedEntry: archived,
    archivedId: oldId,
  };
}

function resolveWriteScope(policy, scopeArg) {
  switch (normalizeMemoryWriteScope(policy)) {
    case 'alwaysGlobal':
      return 'global';
    case 'alwaysAssistant':
      return 'assistant';
    case 'perConversation':
      return 'assistant';
    case 'toolDefaultGlobal':
      return scopeArg === 'assistant' ? 'assistant' : 'global';
    case 'toolDefaultAssistant':
      return scopeArg === 'global' ? 'global' : 'assistant';
    default:
      return 'global';
  }
}

async function handleMemoryUpdate(store, args, cfg, assistantId) {
  const type = args.type == null ? null : String(args.type);
  if (!MEMORY_TYPES.includes(type)) {
    return toolError(
      MEMORY_UPDATE_TOOL_NAME,
      'invalid_memory_type',
      'type is required and must be one of: identity, workflow, voice, instruction.'
    );
  }
  const content = String(args.content == null ? '' : args.content);
  if (!content.trim()) {
    return toolError(MEMORY_UPDATE_TOOL_NAME, 'invalid_memory_content', 'Memory content must not be empty.');
  }
  const scope = resolveWriteScope(cfg.writeScope, args.scope == null ? null : String(args.scope));
  const entryScope = scope === 'assistant' ? 'assistant' : 'global';
  const writeAssistantId = entryScope === 'assistant' ? assistantId : '';
  const conversationId =
    normalizeMemoryWriteScope(cfg.writeScope) === 'perConversation' && cfg.conversationId
      ? String(cfg.conversationId)
      : null;

  const normalized = normalizeContent(content);
  const exact = store.memoryEntries.find(
    (e) =>
      e &&
      e.status === 'active' &&
      e.type === type &&
      isVisible(e, assistantId) &&
      normalizeContent(e.content) === normalized
  );
  if (exact) {
    const result = { action: 'SKIP', reason: 'duplicate', id: exact.id };
    return jsonResult(result, { summary: '记忆已存在（SKIP）', action: 'SKIP', changed: false });
  }

  const candidates = candidatesFor(store, assistantId, type, content);
  const candidateIds = new Set(candidates.map((e) => String(e.id)));
  const mergeableIds = new Set(
    candidates
      .filter((e) => (e.scope === 'global' ? 'global' : 'assistant') === entryScope && (entryScope === 'global' || String(e.assistantId || '') === assistantId))
      .map((e) => String(e.id))
  );

  let decision;
  const llm = cfg.llmCall;
  if (typeof llm !== 'function') {
    decision = { action: 'NEW', targetId: null, mergedContent: null, relatedIds: [], degraded: true };
  } else {
    const template = cfg.smartAddPrompt || (cfg.promptLang === 'en' ? SMART_ADD_EN : SMART_ADD_ZH);
    const entriesText = candidates.map((e) => `${e.id} ${e.content}`).join('\n').trimEnd();
    const prompt = template
      .replaceAll('{{type}}', type)
      .replaceAll('{{newInfo}}', content)
      .replaceAll('{{entriesText}}', entriesText);
    try {
      const raw = await llm(prompt);
      decision = parseSmartAdd(raw) || { action: 'NEW', targetId: null, mergedContent: null, relatedIds: [], degraded: true };
    } catch {
      decision = { action: 'NEW', targetId: null, mergedContent: null, relatedIds: [], degraded: true };
    }
  }

  const item = {
    type,
    content,
    scope: entryScope,
    assistantId: writeAssistantId,
    conversationId,
  };
  const applied = applyDecision(store, item, decision, candidates, mergeableIds, assistantId);
  const action = applied.result.action;
  const summaries = { NEW: '已新增记忆', MERGE: '已合并记忆', CONFLICT: '已替换冲突记忆', SKIP: '未写入（SKIP）' };
  return jsonResult(applied.result, {
    summary: summaries[action] || action,
    action,
    changed: !!applied.changed,
    entry: applied.entry || null,
    archivedEntry: applied.archivedEntry || null,
    archivedId: applied.result.archivedId || '',
  });
}

/** Generic non-streaming text call used only by Smart Add. */
export async function callMemoryModel(modelCfg, prompt, signal) {
  const cfg = modelCfg || {};
  const provider = cfg.provider || {};
  const type = String(provider.type || 'openai').toLowerCase();
  const model = String(cfg.model || '');
  if (!model) throw new Error('未配置记忆模型');
  const base = String(provider.baseUrl || '').trim().replace(/\/+$/, '');
  const bareOrigin = (() => {
    try {
      const u = new URL(base);
      return !u.pathname || u.pathname === '/';
    } catch {
      return false;
    }
  })();
  const timeout = AbortSignal.timeout(60000);
  const sig = signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout;

  if (type === 'anthropic') {
    let url = base || 'https://api.anthropic.com/v1';
    if (bareOrigin || /^https?:\/\/(api\.)?anthropic\.com$/i.test(url)) url += '/v1';
    const resp = await fetch(`${url}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': provider.apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: 'user', content: prompt }] }),
      signal: sig,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`Memory model HTTP ${resp.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    return (j.content || [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text || '')
      .join('');
  }

  if (type === 'gemini') {
    let root = base || 'https://generativelanguage.googleapis.com/v1beta';
    if (bareOrigin) root += '/v1beta';
    const key = encodeURIComponent(provider.apiKey || '');
    const resp = await fetch(`${root}/models/${encodeURIComponent(model)}:generateContent?key=${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
      signal: sig,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`Memory model HTTP ${resp.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    return parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  }

  let url = base || 'https://api.openai.com/v1';
  if (!/\/chat\/completions$/.test(url)) {
    if (bareOrigin || !base) url += '/v1';
    url = `${url}/chat/completions`;
  }
  const headers = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false }),
    signal: sig,
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Memory model HTTP ${resp.status}: ${text.slice(0, 200)}`);
  const j = JSON.parse(text);
  return String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
}

// ---------------------------------------------------------------------------
// Other memory tools
// ---------------------------------------------------------------------------

function handleMemoryRead(store, args, assistantId) {
  let type = null;
  if (args.type != null) {
    type = String(args.type);
    if (!MEMORY_TYPES.includes(type)) {
      return toolError(MEMORY_READ_TOOL_NAME, 'invalid_memory_type', 'type must be one of: identity, workflow, voice, instruction.');
    }
  }
  const includeArchived = asBool(args.include_archived) || false;
  const limit = clamp(asInt(args.limit) == null ? 50 : asInt(args.limit), 1, 100);
  const offsetRaw = args.offset == null ? 0 : args.offset;
  const offset = typeof offsetRaw === 'number' && Number.isInteger(offsetRaw) ? offsetRaw : asInt(offsetRaw);
  if (offset == null || offset < 0) {
    return toolError(MEMORY_READ_TOOL_NAME, 'invalid_memory_offset', 'offset must be a non-negative integer.');
  }
  const all = visibleMemories(store, assistantId, { type, includeArchived });
  const start = clamp(offset, 0, all.length);
  const end = start + clamp(limit, 0, all.length - start);
  const returned = all.slice(start, end);
  const hasMore = end < all.length;
  const payload = {
    total: all.length,
    returned: returned.length,
    offset,
    limit,
    has_more: hasMore,
    next_offset: hasMore ? end : null,
    entries: returned.map((e) => entrySummary(e, true)),
  };
  return jsonResult(payload, { summary: `${all.length} 条记忆`, itemCount: returned.length, action: 'READ' });
}

function handleMemorySearchProfile(store, args, assistantId) {
  const query = String(args.query == null ? '' : args.query);
  if (!query.trim()) return toolError(MEMORY_SEARCH_PROFILE_TOOL_NAME, 'invalid_query', 'query must not be empty.');
  let type = null;
  if (args.type != null) {
    type = String(args.type);
    if (!MEMORY_TYPES.includes(type)) {
      return toolError(MEMORY_SEARCH_PROFILE_TOOL_NAME, 'invalid_memory_type', 'type must be one of: identity, workflow, voice, instruction.');
    }
  }
  const limit = clamp(asInt(args.limit) == null ? 10 : asInt(args.limit), 1, 20);
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    return jsonResult({ query, matched: [], related: [] }, { summary: '0 条匹配', itemCount: 0, action: 'SEARCH' });
  }
  const matched = visibleMemories(store, assistantId, { type })
    .filter((e) => {
      const hay = String(e.content || '').toLowerCase();
      return tokens.every((t) => hay.includes(t));
    })
    .sort((a, b) => {
      const ua = Number(a.updatedAt) || 0;
      const ub = Number(b.updatedAt) || 0;
      if (ub !== ua) return ub - ua;
      return String(a.id).localeCompare(String(b.id));
    })
    .slice(0, limit);

  const matchedIds = new Set(matched.map((e) => String(e.id)));
  const viaByRelated = new Map();
  for (const m of matched) {
    for (const rid of Array.isArray(m.relatedIds) ? m.relatedIds : []) {
      if (matchedIds.has(String(rid))) continue;
      if (!viaByRelated.has(String(rid))) viaByRelated.set(String(rid), String(m.id));
    }
  }
  const related = store.memoryEntries
    .map((e) => ({ e, viaId: viaByRelated.get(String(e && e.id)) }))
    .filter(({ e, viaId }) => e && viaId && e.status === 'active' && isVisible(e, assistantId) && !matchedIds.has(String(e.id)))
    .map(({ e, viaId }) => ({ e, viaId }))
    .sort((a, b) => {
      const ua = Number(a.e.updatedAt) || 0;
      const ub = Number(b.e.updatedAt) || 0;
      if (ub !== ua) return ub - ua;
      return String(a.e.id).localeCompare(String(b.e.id));
    })
    .slice(0, 10)
    .map(({ e, viaId }) => ({
      id: String(e.id),
      viaId,
      type: MEMORY_TYPES.includes(e.type) ? e.type : 'identity',
      content: String(e.content || ''),
      updatedAt: fmtDate(e.updatedAt),
    }));

  const payload = {
    query,
    matched: matched.map((e) => entrySummary(e, false)),
    related,
  };
  return jsonResult(payload, { summary: `${matched.length} 条匹配`, itemCount: matched.length, action: 'SEARCH' });
}

function handleMemoryEdit(store, args, assistantId) {
  const id = String(args.id == null ? '' : args.id).trim();
  const content = String(args.content == null ? '' : args.content);
  if (!id) return toolError(MEMORY_EDIT_TOOL_NAME, 'invalid_memory_id', 'id is required (e.g. mem_a1b2c3d4).');
  if (!content.trim()) return toolError(MEMORY_EDIT_TOOL_NAME, 'invalid_memory_content', 'Memory content must not be empty.');
  const entry = store.memoryEntries.find((e) => e && String(e.id) === id);
  if (!entry || entry.status !== 'active' || !isVisible(entry, assistantId)) {
    return toolError(
      MEMORY_EDIT_TOOL_NAME,
      'memory_not_found',
      `No active visible memory was found for id ${id}.`,
      'Use memory_read or memory_search_profile to obtain a valid id, or call memory_update to write a new entry instead of editing a missing one.'
    );
  }
  entry.content = content;
  entry.updatedAt = Date.now();
  return jsonResult(
    { action: 'EDIT', id: entry.id, content: entry.content },
    { summary: '已修改记忆', action: 'EDIT', changed: true, entry }
  );
}

function handleMemoryDelete(store, args, assistantId) {
  const id = String(args.id == null ? '' : args.id).trim();
  if (!id) return toolError(MEMORY_DELETE_TOOL_NAME, 'invalid_memory_id', 'id is required (e.g. mem_a1b2c3d4).');
  const entry = store.memoryEntries.find((e) => e && String(e.id) === id);
  if (!entry || !isVisible(entry, assistantId)) {
    return toolError(
      MEMORY_DELETE_TOOL_NAME,
      'memory_not_found',
      `No visible memory was found for id ${id}.`,
      'Use memory_read or memory_search_profile to obtain a valid id, or skip archiving a missing memory.'
    );
  }
  const archived = archiveEntry(store, id);
  return jsonResult(
    { action: 'ARCHIVE', id },
    { summary: '已归档记忆', action: 'ARCHIVE', changed: true, entry: archived, archivedEntry: archived, archivedId: id }
  );
}

const PROFILE_KEY_RE = /^(preferred_name|gender|pronouns|preferred_language|timezone|occupation|location|custom\.[A-Za-z0-9_\-]{1,32})$/;

function handleUpdateProfile(store, args) {
  const rawFields = args.fields;
  if (!Array.isArray(rawFields)) {
    return toolError(UPDATE_USER_PROFILE_TOOL_NAME, 'invalid_profile_fields', 'fields must be an array of {key, value} objects.');
  }
  const updated = [];
  const cleared = [];
  const rejected = [];
  const profileUpdated = [];
  const profileCleared = [];
  const now = Date.now();
  for (const item of rawFields) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejected.push({ key: '', reason: 'invalid_item' });
      continue;
    }
    const key = String(item.key == null ? '' : item.key);
    const value = String(item.value == null ? '' : item.value);
    if (!PROFILE_KEY_RE.test(key)) {
      rejected.push({ key, reason: 'unknown_key' });
      continue;
    }
    if (!value.trim()) {
      const before = store.profileFields.length;
      store.profileFields = store.profileFields.filter((f) => !f || f.id !== key);
      if (store.profileFields.length !== before) profileCleared.push(key);
      cleared.push(key);
    } else {
      const next = { id: key, value: value.trim(), source: 'tool', updatedAt: now };
      const idx = store.profileFields.findIndex((f) => f && f.id === key);
      if (idx >= 0) store.profileFields[idx] = next;
      else store.profileFields.push(next);
      updated.push(key);
      profileUpdated.push(next);
    }
  }
  const payload = { action: 'PROFILE_UPDATE', updated, cleared, rejected };
  return jsonResult(payload, {
    summary: `更新 ${updated.length} 项，清除 ${cleared.length} 项`,
    action: 'PROFILE_UPDATE',
    changed: updated.length > 0 || cleared.length > 0,
    profileUpdated,
    profileCleared,
  });
}

function snippet(content, tokens) {
  const s = String(content || '');
  const lower = s.toLowerCase();
  let idx = -1;
  let hitLen = 0;
  for (const t of tokens) {
    const i = lower.indexOf(t);
    if (i >= 0) {
      idx = i;
      hitLen = t.length;
      break;
    }
  }
  const radius = 40;
  if (idx < 0) {
    const cut = s.length <= 80 ? s : s.slice(0, 80);
    return `……${cut}……`;
  }
  const start = clamp(idx - radius, 0, s.length);
  const end = clamp(idx + hitLen + radius, 0, s.length);
  let snip = s.slice(start, end);
  if (start > 0) snip = `……${snip}`;
  if (end < s.length) snip = `${snip}……`;
  return snip;
}

function handleChatSearch(store, args, assistantId, conversationId) {
  const query = String(args.query == null ? '' : args.query);
  if (!query.trim()) return toolError(CHAT_SEARCH_TOOL_NAME, 'invalid_query', 'query must not be empty.');
  const limit = clamp(asInt(args.limit) == null ? 10 : asInt(args.limit), 1, 20);
  const filterConversationId = args.conversation_id == null ? '' : String(args.conversation_id).trim();
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return jsonResult({ query, results: [] }, { summary: '0 条结果', itemCount: 0, action: 'CHAT_SEARCH' });

  const scoped = filterConversationId.length > 0;
  const convs = store.conversations
    .filter((c) => c && typeof c === 'object')
    .filter((c) => {
      const cid = String(c.id || '');
      if (scoped) return cid === filterConversationId;
      return cid !== String(conversationId || '');
    })
    .filter((c) => {
      const owner = String(c.assistantId || '');
      return owner === String(assistantId || '') || owner === '';
    })
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

  // Native search uses FTS (AND for Latin tokens) but falls back to substring
  // OR matching whenever a CJK token is present.
  const useSubstringFallback = tokens.some((t) => /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(t));
  const results = [];
  for (const c of convs) {
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    for (const m of msgs) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      const content = String(m.content || '').trim();
      if (!content) continue;
      const lower = content.toLowerCase();
      const hit = useSubstringFallback ? tokens.some((t) => lower.includes(t)) : tokens.every((t) => lower.includes(t));
      if (!hit) continue;
      const out = {
        conversationId: String(c.id || ''),
        title: String(c.title || ''),
      };
      if (c.summary != null && String(c.summary).trim()) out.summary = String(c.summary).trim();
      out.role = m.role;
      out.date = fmtDate(c.updatedAt);
      out.snippet = snippet(content, tokens);
      results.push(out);
      if (results.length >= limit) break;
    }
    if (results.length >= limit) break;
  }
  return jsonResult({ query, results }, { summary: `${results.length} 条结果`, itemCount: results.length, action: 'CHAT_SEARCH' });
}

function handleLegacy(store, name, args, assistantId) {
  const assistant = store.assistants.find((a) => a && String(a.id) === String(assistantId));
  if (!assistant) return toolError(name, 'assistant_not_found', 'The current assistant was not found.');
  if (!Array.isArray(assistant.memories)) assistant.memories = [];
  const list = assistant.memories;
  const legacyEvent = () => ({ assistantId: String(assistantId), legacyMemories: list.map((m) => ({ ...m })) });
  if (name === LEGACY_CREATE_MEMORY_TOOL_NAME) {
    const content = String(args.content == null ? '' : args.content);
    if (!content) return toolError(name, 'invalid_memory_content', 'Memory content must not be empty.');
    const maxId = list.reduce((max, m) => {
      const n = Number(m && m.id);
      return Number.isFinite(n) && n > max ? n : max;
    }, 0);
    list.push({ id: maxId + 1, content, createdAt: Date.now() });
    return {
      ok: true,
      content,
      summary: '已新增记忆',
      action: 'CREATE',
      changed: true,
      legacy: legacyEvent(),
    };
  }
  if (name === LEGACY_EDIT_MEMORY_TOOL_NAME) {
    const id = args.id == null ? -1 : asInt(args.id) == null ? -1 : asInt(args.id);
    const content = String(args.content == null ? '' : args.content);
    if (id <= 0) return toolError(name, 'invalid_memory_id', 'Memory id must be a positive integer.');
    if (!content) return toolError(name, 'invalid_memory_content', 'Memory content must not be empty.');
    const m = list.find((x) => x && (Number(x.id) === id || String(x.id) === String(id)));
    if (!m) {
      return toolError(
        name,
        'memory_not_found',
        `No memory record was found for id ${id}.`,
        'Use the available memory records shown in context, or create a new memory instead of editing a missing one.'
      );
    }
    m.content = content;
    return {
      ok: true,
      content: m.content,
      summary: '已修改记忆',
      action: 'EDIT',
      changed: true,
      legacy: legacyEvent(),
    };
  }
  if (name === LEGACY_DELETE_MEMORY_TOOL_NAME) {
    const id = args.id == null ? -1 : asInt(args.id) == null ? -1 : asInt(args.id);
    if (id <= 0) return toolError(name, 'invalid_memory_id', 'Memory id must be a positive integer.');
    const idx = list.findIndex((x) => x && (Number(x.id) === id || String(x.id) === String(id)));
    if (idx < 0) {
      return toolError(
        name,
        'memory_not_found',
        `No memory record was found for id ${id}.`,
        'Use the available memory records shown in context, or skip deleting a missing memory.'
      );
    }
    list.splice(idx, 1);
    return {
      ok: true,
      content: 'deleted',
      summary: '已删除记忆',
      action: 'DELETE',
      changed: true,
      legacy: legacyEvent(),
    };
  }
  return toolError(name, 'unsupported_tool', `Unsupported memory tool: ${name}`);
}

/**
 * Execute one memory tool against the mutable store in place. Async because
 * memory_update may call the configured memory model for Smart Add.
 */
export async function executeMemoryToolInStore(store, name, rawArgs, cfg, assistantId) {
  ensureStore(store);
  let args = rawArgs;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args || '{}');
    } catch {
      return toolError(name, 'invalid_arguments', 'Tool arguments are not valid JSON.');
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};

  const v2Enabled = cfg.enabled === true && !cfg.legacyMode;
  if (cfg.legacyMode && isLegacyMemoryToolName(name)) {
    if (!cfg.enabled) return toolError(name, 'tool_disabled', 'Memory is disabled for this conversation.');
    return handleLegacy(store, name, args, assistantId);
  }
  if (name === CHAT_SEARCH_TOOL_NAME) {
    if (cfg.legacyMode || !cfg.allowPastConversationRecall) {
      return toolError(name, 'tool_disabled', 'chat_search is disabled for this conversation.');
    }
    return handleChatSearch(store, args, assistantId, cfg.conversationId);
  }
  if (!v2Enabled) return toolError(name, 'tool_disabled', 'Memory is disabled for this conversation.');

  if (name === MEMORY_READ_TOOL_NAME) return handleMemoryRead(store, args, assistantId);
  if (name === MEMORY_SEARCH_PROFILE_TOOL_NAME) return handleMemorySearchProfile(store, args, assistantId);
  if (name === MEMORY_EDIT_TOOL_NAME) return handleMemoryEdit(store, args, assistantId);
  if (name === MEMORY_DELETE_TOOL_NAME) return handleMemoryDelete(store, args, assistantId);
  if (name === UPDATE_USER_PROFILE_TOOL_NAME) {
    if (cfg.allowMemoryWrites === false) return toolError(name, 'tool_disabled', 'Memory writes are disabled for this conversation.');
    return handleUpdateProfile(store, args);
  }
  if (name === MEMORY_UPDATE_TOOL_NAME) {
    if (cfg.allowMemoryWrites === false) return toolError(name, 'tool_disabled', 'Memory writes are disabled for this conversation.');
    return handleMemoryUpdate(store, args, cfg, assistantId);
  }
  return toolError(name, 'unsupported_tool', `Unsupported memory tool: ${name}`);
}

/**
 * Bind native memory tools to storage. The storage adapter supplies
 * `mutate(fn)` where fn(store) may mutate the freshly loaded store in place
 * and return `{ save: true }` on successful changes.
 */
export function createMemoryPlan(payload, storage) {
  const raw = payload && payload.memoryTools;
  if (!raw || typeof raw !== 'object') return null;
  const enabled = raw.enabled === true;
  const allowPastConversationRecall = raw.allowPastConversationRecall === true;
  if (!enabled && !allowPastConversationRecall) return null;
  const assistantId = String(raw.assistantId || '');
  if (!assistantId || !storage || typeof storage.mutate !== 'function') return null;

  const cfg = {
    enabled,
    assistantId,
    legacyMode: raw.legacyMode === true,
    writeScope: normalizeMemoryWriteScope(raw.writeScope),
    allowPastConversationRecall,
    allowMemoryWrites: raw.allowMemoryWrites !== false,
    conversationId: String(raw.conversationId || ''),
    promptLang: raw.promptLang === 'en' ? 'en' : 'zh',
    smartAddPrompt: String(raw.smartAddPrompt || ''),
    llmCall:
      typeof raw.llmCall === 'function'
        ? raw.llmCall
        : raw.memoryModel
          ? (prompt) => callMemoryModel(raw.memoryModel, prompt, raw.signal)
          : null,
  };

  let queue = Promise.resolve();
  const plan = {
    ...cfg,
    assistantId,
    via: 'local',
    label: '长期记忆',
    run(name, args, signal) {
      const next = queue.then(async () => {
        const callCfg = signal ? { ...cfg, llmCall: cfg.llmCall ? (p) => cfg.llmCall(p, signal) : null } : cfg;
        try {
          const result = await storage.mutate(async (store) => {
            const out = await executeMemoryToolInStore(store, name, args, callCfg, assistantId);
            return { ...out, save: !!(out.ok && out.changed) };
          });
          return result;
        } catch (err) {
          return toolError(
            name,
            'memory_execution_error',
            String((err && err.message) || err),
            'The memory tool failed. Retry only after correcting the parameters, or inform the user about the issue.'
          );
        }
      });
      queue = next.catch(() => {});
      return next;
    },
  };
  return plan;
}
