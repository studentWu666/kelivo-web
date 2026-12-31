/**
 * Runtime-agnostic long-term memory tools for the chat proxy.
 *
 * The browser still injects a bounded set of memories into the system prompt.
 * These tools let the model search beyond that snapshot and explicitly update
 * the same memoryEntries collection. Storage is supplied by the local server
 * or the cloud adapter, so this module works in Node, Workers and EdgeOne.
 */
import crypto from 'node:crypto';

export const MEMORY_RECALL_TOOL_NAME = 'memory_recall';
export const MEMORY_UPDATE_TOOL_NAME = 'memory_update';
export const MEMORY_TYPES = ['identity', 'workflow', 'voice', 'instruction'];
export const MEMORY_MAX_CONTENT = 4000;
export const MEMORY_MAX_ENTRIES = 5000;

export const MEMORY_SYSTEM_PROMPT = `
<memory_tools>
You have access to the user's long-term memory tools:
- memory_recall: search active memories available to this assistant when the injected memory snapshot is insufficient.
- memory_update: add, update or delete a durable memory after the tool succeeds.
Use memory_recall before assuming something is not remembered. The injected memory may be truncated.
Use memory_update sparingly. Save only stable facts, preferences, workflows, or instructions the user explicitly asked you to remember. Never store secrets, credentials, transient task details, or verbatim conversations. Default new memories to the current assistant scope; use global scope only when the user clearly asks all assistants to remember.
Before updating or deleting, recall the relevant entry and use its exact id. Deleting requires a clear user request. After a successful write, briefly confirm what changed; after a failed write, say it was not saved.
</memory_tools>`.trim();

const RECALL_DESCRIPTION = `Search the user's active long-term memories available to this assistant.
Use this when you need a detail that is missing from the injected memory snapshot, when the user refers to something remembered earlier, or before creating/updating a memory to avoid duplicates.
Only global memories and memories belonging to the current assistant are visible. Returns entries with id, type, scope, content and updatedAt.`;

const UPDATE_DESCRIPTION = `Create, update or delete a durable long-term memory.
Use only for stable user facts, preferences, workflows or instructions that should survive future conversations. Never store secrets, credentials, temporary requests or chat transcripts. Recall first and reuse the exact entry id when updating existing information.
Actions:
- add: content is required; scope defaults to assistant. Use global only when the user explicitly wants every assistant to remember.
- update: entry_id and content are required; type may also be changed. Scope cannot be moved.
- delete: entry_id is required; only when the user clearly asks to forget/delete the memory.
The tool returns ok:false on validation, scope or persistence errors. Do not claim a change was saved unless ok:true.`;

const stringSchema = (description, maxLength) => ({ type: 'string', description, ...(maxLength ? { maxLength } : {}) });

export function memoryRecallDefinition() {
  return {
    type: 'function',
    function: {
      name: MEMORY_RECALL_TOOL_NAME,
      description: RECALL_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          query: stringSchema('Keywords or a phrase to search for. Omit to list the most recently updated memories.', 500),
          types: { type: 'array', items: { type: 'string', enum: MEMORY_TYPES }, description: 'Optional memory type filter.' },
          limit: { type: 'integer', minimum: 1, maximum: 20, default: 8, description: 'Maximum number of entries to return.' },
        },
      },
    },
  };
}

export function memoryUpdateDefinition() {
  return {
    type: 'function',
    function: {
      name: MEMORY_UPDATE_TOOL_NAME,
      description: UPDATE_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'delete'], description: 'Operation to perform.' },
          entry_id: stringSchema('Exact memory id returned by memory_recall; required for update/delete.', 100),
          content: stringSchema('Durable memory text; required for add/update.', MEMORY_MAX_CONTENT),
          type: { type: 'string', enum: MEMORY_TYPES, description: 'Memory category; defaults to identity for new entries.' },
          scope: { type: 'string', enum: ['assistant', 'global'], description: 'Scope for add only; defaults to assistant.' },
        },
        required: ['action'],
      },
    },
  };
}

export function memorySystemPrompt() {
  return MEMORY_SYSTEM_PROMPT;
}

export function isMemoryToolPlan(plan) {
  return !!(plan && plan.memory);
}

export function isMemoryToolName(name) {
  return name === MEMORY_RECALL_TOOL_NAME || name === MEMORY_UPDATE_TOOL_NAME;
}

function accessibleEntries(entries, assistantId) {
  return (Array.isArray(entries) ? entries : []).filter((m) => {
    if (!m || m.status !== 'active') return false;
    return m.scope === 'global' || (m.scope === 'assistant' && String(m.assistantId || '') === String(assistantId || ''));
  });
}

function publicEntry(m) {
  return {
    id: String(m.id || ''),
    type: String(m.type || 'identity'),
    scope: String(m.scope || 'global'),
    content: String(m.content || ''),
    updatedAt: Number(m.updatedAt) || 0,
  };
}

function searchScore(entry, query) {
  const content = String(entry.content || '').toLowerCase();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return 0;
  if (content.includes(q)) return 1000 + Math.min(200, q.length);
  const terms = q.split(/[\s,，。；;、/|]+/).filter((t) => t.length >= 2);
  let score = 0;
  for (const term of terms) if (content.includes(term)) score += 100 + Math.min(30, term.length);
  return score;
}

function failure(error, summary = error) {
  return { ok: false, error, summary, content: JSON.stringify({ ok: false, error }) };
}

/** Pure memory operation used by tests and by both storage adapters. */
export function executeMemoryTool(entries, name, rawArgs, context = {}) {
  const assistantId = String(context.assistantId || '');
  if (!assistantId) return failure('当前对话没有关联助手，无法使用记忆工具。');
  let args = rawArgs;
  if (typeof args === 'string') {
    try { args = JSON.parse(args || '{}'); } catch { return failure('记忆工具参数不是有效 JSON。'); }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return failure('记忆工具参数必须是对象。');
  const all = Array.isArray(entries) ? entries : [];
  const accessible = accessibleEntries(all, assistantId);

  if (name === MEMORY_RECALL_TOOL_NAME) {
    const query = String(args.query || '').trim();
    const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 8)));
    const types = Array.isArray(args.types) ? args.types.filter((t) => MEMORY_TYPES.includes(t)) : [];
    let found = accessible.filter((m) => !types.length || types.includes(m.type));
    if (query) found = found.map((m) => ({ m, score: searchScore(m, query) })).filter((x) => x.score > 0).map((x) => x.m);
    found.sort((a, b) => {
      if (query) {
        const diff = searchScore(b, query) - searchScore(a, query);
        if (diff) return diff;
      }
      return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0) || String(a.id).localeCompare(String(b.id));
    });
    const items = found.slice(0, limit).map(publicEntry);
    const result = { ok: true, query, total: found.length, items };
    return {
      ok: true,
      summary: query ? `找到 ${found.length} 条相关记忆` : `返回 ${items.length} 条最近记忆`,
      itemCount: items.length,
      items,
      content: JSON.stringify(result),
    };
  }

  if (name !== MEMORY_UPDATE_TOOL_NAME) return failure(`未知记忆工具：${name}`);
  const action = String(args.action || '').trim();
  if (!['add', 'update', 'delete'].includes(action)) return failure('action 必须是 add、update 或 delete。');
  const entryId = String(args.entry_id || '').trim();

  if (action === 'add') {
    const content = String(args.content == null ? '' : args.content).trim();
    if (!content) return failure('新增记忆时 content 不能为空。');
    if (content.length > MEMORY_MAX_CONTENT) return failure(`记忆内容不能超过 ${MEMORY_MAX_CONTENT} 个字符。`);
    if (all.length >= MEMORY_MAX_ENTRIES) return failure(`记忆数量已达上限（${MEMORY_MAX_ENTRIES} 条）。`);
    const normalized = content.replace(/\s+/g, ' ').toLowerCase();
    const duplicate = accessible.find((m) => String(m.content || '').trim().replace(/\s+/g, ' ').toLowerCase() === normalized);
    if (duplicate) {
      const result = { ok: true, changed: false, entry: publicEntry(duplicate) };
      return { ok: true, changed: false, entry: duplicate, summary: '记忆已存在，未重复添加', content: JSON.stringify(result) };
    }
    const scope = args.scope === 'global' ? 'global' : 'assistant';
    const now = Date.now();
    const entry = {
      id: `mem_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      scope,
      assistantId: scope === 'assistant' ? assistantId : '',
      type: MEMORY_TYPES.includes(args.type) ? args.type : 'identity',
      status: 'active',
      content,
      source: 'tool',
      relatedIds: [],
      createdAt: now,
      updatedAt: now,
    };
    const result = { ok: true, changed: true, action, entry: publicEntry(entry) };
    return {
      ok: true, changed: true, action, entry, summary: `已新增${scope === 'global' ? '全局' : '助手'}记忆`,
      content: JSON.stringify(result),
    };
  }

  if (!entryId) return failure(`${action === 'update' ? '更新' : '删除'}记忆时 entry_id 不能为空。`);
  const index = all.findIndex((m) => m && String(m.id) === entryId && accessible.some((a) => a === m));
  if (index < 0) return failure('找不到该记忆，或它不属于当前助手可访问的范围。');

  if (action === 'delete') {
    const deleted = all[index];
    const result = { ok: true, changed: true, action, deletedId: entryId };
    return {
      ok: true, changed: true, action, deletedId: entryId, summary: '已删除记忆',
      content: JSON.stringify(result),
    };
  }

  const content = String(args.content == null ? '' : args.content).trim();
  if (!content) return failure('更新记忆时 content 不能为空。');
  if (content.length > MEMORY_MAX_CONTENT) return failure(`记忆内容不能超过 ${MEMORY_MAX_CONTENT} 个字符。`);
  const duplicate = accessible.find((m) => String(m.id) !== entryId && String(m.content || '').trim().replace(/\s+/g, ' ').toLowerCase() === content.replace(/\s+/g, ' ').toLowerCase());
  if (duplicate) return failure(`内容与现有记忆 ${duplicate.id} 重复，请更新那条记忆或删除重复项。`);
  const entry = { ...all[index], content, type: MEMORY_TYPES.includes(args.type) ? args.type : all[index].type, updatedAt: Date.now() };
  const result = { ok: true, changed: true, action, entry: publicEntry(entry) };
  return {
    ok: true, changed: true, action, entry, summary: '已更新记忆',
    content: JSON.stringify(result),
  };
}

/**
 * Bind memory tools to storage. Mutations are serialized per chat and always
 * reload the latest store, preventing two tool calls from overwriting changes.
 */
export function createMemoryPlan(payload, storage) {
  const cfg = payload && payload.memoryTools;
  if (!cfg || cfg.enabled !== true) return null;
  const assistantId = String(cfg.assistantId || '');
  if (!assistantId || !storage || typeof storage.load !== 'function' || typeof storage.mutate !== 'function') return null;
  let queue = Promise.resolve();
  const plan = {
    assistantId,
    via: 'local',
    label: '长期记忆',
    run(name, args) {
      const next = queue.then(async () => {
        try {
          const current = await storage.load();
          const result = executeMemoryTool(current && current.memoryEntries, name, args, { assistantId });
          if (result.ok && result.changed) {
            let entries = Array.isArray(current && current.memoryEntries) ? current.memoryEntries.slice() : [];
            if (result.action === 'delete') entries = entries.filter((m) => String(m && m.id) !== result.deletedId);
            else if (result.entry) {
              const idx = entries.findIndex((m) => String(m && m.id) === String(result.entry.id));
              if (idx >= 0) entries[idx] = result.entry;
              else entries.push(result.entry);
            }
            await storage.mutate(entries);
          }
          return result;
        } catch (err) {
          return failure(`记忆保存失败：${String((err && err.message) || err)}`);
        }
      });
      queue = next.catch(() => {});
      return next;
    },
  };
  return plan;
}
