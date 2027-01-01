/* Kelivo WebUI — application logic (vanilla JS, no build step). */
(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // DOM handles & tiny helpers
  // -------------------------------------------------------------------------

  const elRail = document.getElementById('rail');
  const elSidebar = document.getElementById('sidebar');
  const elTopbar = document.getElementById('topbar');
  const elChatScroll = document.getElementById('chatScroll');
  const elChatInner = document.getElementById('chatInner');
  const elComposerInput = document.getElementById('composerInput');
  const elComposer = document.getElementById('composer');
  const elComposerAttachments = document.getElementById('composerAttachments');
  const elAttachBtn = document.getElementById('attachBtn');
  const elImageInput = document.getElementById('imageInput');
  const elModelBtn = document.getElementById('modelBtn');
  const elCtxBtn = document.getElementById('ctxBtn');
  const elSendBtn = document.getElementById('sendBtn');
  const elModalRoot = document.getElementById('modalRoot');
  const elAssistantRoot = document.getElementById('assistantRoot');
  const elMemoryRoot = document.getElementById('memoryRoot');
  const elToastRoot = document.getElementById('toastRoot');
  const elApp = document.getElementById('app');

  const esc = (s) => escapeHtml(s);
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function toast(message) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    elToastRoot.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }
  function fmtClock(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function fmtShortTime(ts) {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function dayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }
  function fmtConvTime(ts) {
    const now = Date.now();
    const d = new Date(ts || now);
    if (dayKey(ts) === dayKey(now)) return fmtShortTime(ts);
    if (dayKey(ts) === dayKey(now - 86400000)) return '昨天';
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  // -------------------------------------------------------------------------
  // Static data
  // -------------------------------------------------------------------------

  const DEFAULT_MEMORY_SETTINGS = () => ({
    legacyMode: false,
    modelProviderId: '',
    model: '',
    thinkingEnabled: false,
    promptLang: 'auto',
    injectMaxItems: 10,
    traceEnabled: true,
    prompts: {},
  });

  const DEFAULT_WEB_SEARCH_SETTINGS = () => ({
    search: { enabled: false, mode: 'local' },
    fetch: { enabled: false, mode: 'local' },
    provider: 'brave',
    brave: { apiKey: '' },
    deepseek: { apiKey: '' },
    resultSize: 10,
  });

  const DEFAULT_SETTINGS = {
    theme: 'system',
    systemPrompt: '',
    temperature: 1,
    defaultProviderId: '',
    defaultModel: '',
    nickname: '',
    activeAssistantId: '',
    showTokenStats: true,
    showConversationTokens: true,
    webdav: { url: '', username: '', password: '' },
    memory: DEFAULT_MEMORY_SETTINGS(),
    webSearch: DEFAULT_WEB_SEARCH_SETTINGS(),
  };

  function webSearchCfg() {
    const d = DEFAULT_WEB_SEARCH_SETTINGS();
    const raw = state.settings && state.settings.webSearch && typeof state.settings.webSearch === 'object' ? state.settings.webSearch : {};
    const pickMode = (v) => (v === 'cloud' ? 'cloud' : 'local');
    const out = {
      search: { enabled: !!(raw.search && raw.search.enabled), mode: pickMode(raw.search && raw.search.mode) },
      fetch: { enabled: !!(raw.fetch && raw.fetch.enabled), mode: pickMode(raw.fetch && raw.fetch.mode) },
      provider: raw.provider === 'deepseek' ? 'deepseek' : 'brave',
      brave: { apiKey: String((raw.brave && raw.brave.apiKey) || '') },
      deepseek: { apiKey: String((raw.deepseek && raw.deepseek.apiKey) || '') },
      resultSize: (() => {
        const n = Number(raw.resultSize);
        return Number.isFinite(n) && n >= 1 ? Math.min(20, Math.round(n)) : d.resultSize;
      })(),
    };
    state.settings.webSearch = out;
    return out;
  }

  function effectiveDeepseekSearchKey(cfg) {
    const own = String((cfg.deepseek && cfg.deepseek.apiKey) || '').trim();
    if (own) return own;
    const p = (state.providers || []).find(
      (x) => x && x.apiKey && /deepseek/i.test(`${x.baseUrl || ''} ${x.id || ''} ${x.name || ''}`)
    );
    return p ? String(p.apiKey || '') : '';
  }

  function buildWebToolsPayload(cfg) {
    const w = cfg || webSearchCfg();
    return {
      search: { enabled: !!w.search.enabled, mode: w.search.mode },
      fetch: { enabled: !!w.fetch.enabled, mode: w.fetch.mode },
      local: {
        provider: w.provider,
        braveApiKey: String((w.brave && w.brave.apiKey) || ''),
        deepseekApiKey: effectiveDeepseekSearchKey(w),
        resultSize: w.resultSize,
      },
    };
  }

  // Mirrors server-side web-tools.mjs for the context panel and request build.
  const WEB_SEARCH_TOOL_DESC =
    'Search the web for current information, news, and real-time data. Response format: items[] (index, id, title, url, text); answer optional. Cite supporting results with [cite:id] using the exact id from the tool result.';
  const WEB_FETCH_TOOL_DESC =
    'Fetch the public contents of a web page. Only fetch a URL that already appears in the conversation; HTML is simplified to compact Markdown with bounded output by default. Continue truncated content with start_index; use raw=true only when exact source is required.';
  const WEB_SEARCH_CITATIONS_PROMPT =
    '<citations>\nWhen a statement in your answer is based on a search_web result, append a citation marker immediately after that statement: [cite:id], where id is the exact `id` field of the supporting result item.\n- Example: "The event took place yesterday afternoon. [cite:a1b2c3]"\n- Chain markers when several results support one statement: [cite:a1b2c3][cite:d4e5f6]\n- Copy ids exactly as returned by the tool. Never invent, renumber, or reuse ids from other results.\n- Place markers inline right after the supported statement (after its punctuation). Do not collect them at the end of the response, and do not add a "References" or "Sources" section — the app renders citations from the inline markers.\n- Statements from your own knowledge take no marker.\n</citations>';

  const MEMORY_WRITE_SCOPES = ['alwaysGlobal', 'alwaysAssistant', 'perConversation', 'toolDefaultGlobal', 'toolDefaultAssistant'];
  const MEMORY_SCOPE_LABELS = {
    alwaysGlobal: ['一律全局', '新记忆对所有助手可见'],
    alwaysAssistant: ['一律本助手', '新记忆只对本助手可见'],
    perConversation: ['会话内', '新记忆只保留在学到它的那个会话里'],
    toolDefaultGlobal: ['模型自选（默认全局）', '模型可选择全局或本助手，缺省写入全局'],
    toolDefaultAssistant: ['模型自选（默认本助手）', '模型可选择全局或本助手，缺省写入本助手'],
  };
  const MEMORY_RULES_EN = `## Long-term memory

The conversation may contain memory information provided by the system. It is not what the user said in the current turn:

- <user_profile> holds stable facts about the user, such as how they want to be addressed, language preference and timezone.
- <user_memory type="..."> holds long-term memory in four categories. Each line looks like \`- [2026-08-07] content\`, where the bracket is the date this entry was last updated. Entries prefixed with \`(assistant) \` belong only to the current assistant; the rest are visible to all assistants.
- A block marked mode="summary" means the category has the number of entries given by the total attribute, and only the most recent ones indicated by the shown attribute are listed. Use memory_search_profile when you need more.
- An empty tag such as <user_memory type="voice"/> means the category currently has no entries.
- A <user_memory_update> appearing mid-conversation is the latest complete snapshot. Replace the memory you saw earlier with it.

When addressing the user, use preferred_name from <user_profile> if present. Otherwise do not guess, and never use the name of another person that appears in memory.

When the user reveals something that will still be true in a different conversation, write one entry with memory_update. The test is: if you started a fresh conversation, would not knowing this make your answer worse?

Do not write: temporary context from this conversation, conclusions you inferred but the user did not confirm, topics the user merely mentioned in passing, or facts that can be looked up directly in the chat history.

Write complete third-person statements about the user. Do not use words like "this" or "just now" that point back to the current conversation. The system deduplicates and merges automatically, so you do not need to read first and rewrite the whole entry.

When the user says an entry is wrong, use memory_edit to fix it or memory_delete to archive it.`;
  const CHAT_SEARCH_RULE_ZH = '需要回忆之前聊过的内容时，用 chat_search 按关键词搜索历史对话，不要凭印象作答。';
  const CHAT_SEARCH_RULE_EN = 'When you need to recall something discussed before, use chat_search to search past conversations by keyword. Do not answer from impression.';

  // -------------------------------------------------------------------------
  // Context compression & image context (native Kelivo APP parity)
  // -------------------------------------------------------------------------

  const COMPRESSION_SCOPE_LABELS = {
    keepRecent: '保留最近原文',
    unlimited: '全部历史',
    earlier: '较早历史',
    recent: '较近历史',
  };
  const COMPRESSION_METHOD_LABELS = {
    text: '文本摘要',
    native: 'OpenAI 原生压缩',
  };
  const SUMMARY_LANG_LABELS = {
    conversation: '跟随对话',
    zh: '简体中文',
    en: 'English',
  };

  const SUMMARY_TEMPLATE_BUILTINS = [
    {
      id: 'general',
      name: '通用',
      description: '保留当前话题、决定与未解决问题。',
      scene: 'general',
      ic: 'message-circle',
      outputLanguage: 'conversation',
      builtin: true,
      prompt: `将对话整理成下一次回复能够直接使用的摘要。不要强行把闲聊改写成项目管理清单。

重点保留：
1. 用户当前正在讨论什么、希望得到什么。若目标已改变，以最新明确目标为准。
2. 已确认且继续对话需要的事实、人物和对象指代、时间关系。
3. 用户明确提出且仍有效的要求、偏好和禁止事项。不要由一次表现推导永久的人格或长期偏好。
4. 已采纳的决定及关键理由；必要时记录已否决方案，避免再次提出相同建议。
5. 已完成的事情、尚未回答的问题、需要用户补充的信息。
6. 后续交流需要保持的语气或关系背景，仅记录原文支持的内容。
7. 影响理解的重要修订、歧义和不确定性。

可使用“当前话题”“必要背景”“有效要求与决定”“未解决事项”这些标题。
只保留有内容的部分，不添加空栏目，不制造任务和待办。
对已结束的话题只留下仍会影响现在的必要信息；不要让旧目标继续支配当前对话。`,
    },
    {
      id: 'code',
      name: '代码',
      description: '区分代码改动、实际验证与下一步工作。',
      scene: 'code',
      ic: 'folder-code',
      outputLanguage: 'conversation',
      builtin: true,
      prompt: `将对话整理成下一次编码或调试可以直接使用的摘要。

重点保留：
1. 用户的项目背景、技术栈、运行与测试命令，以及明确约束。
2. 已完成的代码改动：涉及的文件、函数、行为变化与关键实现细节。
3. 实际执行过的验证（命令、输出、失败的测试）；未验证的内容不要写成已验证。
4. 已发现但尚未修复的问题、报错原文与复现步骤。
5. 已确定的技术决策与理由；已否决的方案避免再次提出。
6. 下一步工作与需要用户确认的事项。

可使用“当前任务”“代码现状”“验证结果”“未解决问题”“下一步”这些标题。
只保留有内容的部分，不添加空栏目，不编造未执行的验证。`,
    },
    {
      id: 'writing',
      name: '写作',
      description: '保存已采纳文本、结构、文风与编辑要求。',
      scene: 'writing',
      ic: 'square-pen',
      outputLanguage: 'conversation',
      builtin: true,
      prompt: `将对话整理成继续写作可以直接使用的摘要。

重点保留：
1. 写作目标、读者、发布场景与篇幅或格式要求。
2. 已采纳的文本：保留用户明确认可的原句或段落，以及它们在文中的位置。
3. 文章结构：已确定的标题、章节顺序与各部分要点。
4. 文风与语气要求、禁用词句与格式规范。
5. 用户提出的修改意见与已完成的修改。
6. 尚未解决的写作问题与下一步计划。

可使用“写作任务”“已采纳内容”“结构安排”“文风要求”“待办”这些标题。
只保留有内容的部分，不添加空栏目。`,
    },
    {
      id: 'research',
      name: '研究',
      description: '保留证据、来源、数值与不确定性。',
      scene: 'research',
      ic: 'search',
      outputLanguage: 'conversation',
      builtin: true,
      prompt: `将对话整理成继续研究可以直接使用的摘要。

重点保留：
1. 研究问题、范围与时间限制。
2. 已确认的事实与结论，以及各自的证据来源（链接、文献或数据出处）。
3. 关键数值、单位、时间与统计口径；区分原始数据与推算。
4. 存在争议或不确定性的事项，以及不同来源之间的差异。
5. 已查过的方向与没有结果的方向，避免重复检索。
6. 下一步需要验证的问题或资料。

可使用“研究问题”“已确认事实”“证据与来源”“数值与口径”“不确定性”“下一步”这些标题。
只保留有内容的部分，不添加空栏目，不把推测写成事实。`,
    },
    {
      id: 'roleplay',
      name: '角色扮演',
      description: '保持场景、人物状态与各角色的知识边界。',
      scene: 'roleplay',
      ic: 'user',
      outputLanguage: 'conversation',
      builtin: true,
      prompt: `将对话整理成继续角色扮演可以直接使用的摘要。

重点保留：
1. 当前场景：地点、时间、氛围与正在发生的事件。
2. 各角色的当前状态：位置、情绪、伤势、持有物与正在做的事。
3. 角色之间的关系、称呼与态度变化。
4. 各角色知道的信息与不知道的信息（知识边界），避免角色说出不该知道的内容。
5. 已发生的关键剧情、承诺、伏笔与未解决的冲突。
6. 用户的扮演偏好、禁区与风格要求。

可使用“当前场景”“角色状态”“关系与称呼”“信息边界”“剧情进展”“扮演约定”这些标题。
只保留有内容的部分，不添加空栏目，不替角色做未发生的事。`,
    },
  ];

  const DEFAULT_COMPRESSION_DEFAULTS = {
    mode: 'off',
    nativeEnabled: false,
    templateId: 'general',
    keepRecentUserTurns: 3,
    triggerInputRatio: 0.8,
    targetInputRatio: 0.6,
    summaryTokens: 4096,
    includeReference: true,
    includeAttachmentsAndTools: true,
    keepUserWords: false,
    includeInstructionInjection: false,
    replaceConsumedTools: false,
    summaryInWorldBookScan: true,
    providerId: '',
    modelId: '',
  };

  const IMAGE_CONTEXT_MAX_IMAGES = 6;
  const IMAGE_CONTEXT_MAX_BYTES = 8 * 1024 * 1024;

  function clampNumber(v, fallback, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function compressionDefaults() {
    if (!state.settings.compressionDefaults || typeof state.settings.compressionDefaults !== 'object') {
      state.settings.compressionDefaults = Object.assign({}, DEFAULT_COMPRESSION_DEFAULTS);
    }
    const d = state.settings.compressionDefaults;
    d.mode = d.mode === 'auto' ? 'auto' : 'off';
    d.nativeEnabled = d.nativeEnabled === true;
    if (!d.templateId) d.templateId = 'general';
    d.keepRecentUserTurns = Math.round(clampNumber(d.keepRecentUserTurns, 3, 1, 20));
    d.triggerInputRatio = clampNumber(d.triggerInputRatio, 0.8, 0.3, 0.99);
    d.targetInputRatio = clampNumber(d.targetInputRatio, 0.6, 0.1, 0.95);
    d.summaryTokens = Math.round(clampNumber(d.summaryTokens, 4096, 256, 32768));
    d.includeReference = d.includeReference !== false;
    d.includeAttachmentsAndTools = d.includeAttachmentsAndTools !== false;
    d.keepUserWords = d.keepUserWords === true;
    d.includeInstructionInjection = d.includeInstructionInjection === true;
    d.replaceConsumedTools = d.replaceConsumedTools === true;
    d.summaryInWorldBookScan = d.summaryInWorldBookScan !== false;
    d.providerId = String(d.providerId || '');
    d.modelId = String(d.modelId || '');
    return d;
  }

  function normalizeCustomTemplates() {
    const raw = Array.isArray(state.settings.summaryTemplates) ? state.settings.summaryTemplates : [];
    const out = [];
    const seen = new Set();
    for (const t of raw) {
      if (!t || typeof t !== 'object') continue;
      const id = String(t.id || '').trim();
      const prompt = String(t.prompt || '');
      if (!id || !prompt.trim() || seen.has(id)) continue;
      if (SUMMARY_TEMPLATE_BUILTINS.some((b) => b.id === id)) continue;
      seen.add(id);
      out.push({
        id,
        name: String(t.name || '未命名模板').trim().slice(0, 60) || '未命名模板',
        description: String(t.description || '').trim().slice(0, 160),
        scene: String(t.scene || 'custom'),
        ic: String(t.ic || 'square-pen'),
        prompt,
        outputLanguage: ['conversation', 'zh', 'en'].includes(t.outputLanguage) ? t.outputLanguage : 'conversation',
        builtin: false,
        createdAt: Number(t.createdAt) || Date.now(),
        updatedAt: Number(t.updatedAt) || Number(t.createdAt) || Date.now(),
      });
    }
    state.settings.summaryTemplates = out;
    return out;
  }

  function allSummaryTemplates() {
    return SUMMARY_TEMPLATE_BUILTINS.concat(normalizeCustomTemplates());
  }

  function templateById(id) {
    const list = allSummaryTemplates();
    return list.find((t) => t.id === id) || list.find((t) => t.id === 'general') || list[0];
  }

  function convCompression(conv) {
    if (!conv) return { mode: 'off', nativeEnabled: false, keepRecentUserTurns: 3, triggerInputRatio: 0.8, targetInputRatio: 0.6, summaryTokens: 4096 };
    if (!conv.compression || typeof conv.compression !== 'object') conv.compression = {};
    const c = conv.compression;
    const d = compressionDefaults();
    c.mode = c.mode === 'auto' ? 'auto' : 'off';
    c.nativeEnabled = c.nativeEnabled === true;
    c.keepRecentUserTurns = Math.round(clampNumber(c.keepRecentUserTurns, d.keepRecentUserTurns || 3, 1, 20));
    c.triggerInputRatio = clampNumber(c.triggerInputRatio, d.triggerInputRatio || 0.8, 0.3, 0.99);
    c.targetInputRatio = clampNumber(c.targetInputRatio, d.targetInputRatio || 0.6, 0.1, 0.95);
    c.summaryTokens = Math.round(clampNumber(c.summaryTokens, d.summaryTokens || 4096, 256, 32768));
    return c;
  }

  function convImageContext(conv) {
    if (!conv) return { automatic: true, allowRecall: false, pinned: [], excluded: [] };
    if (!conv.imageContext || typeof conv.imageContext !== 'object') conv.imageContext = {};
    const ic = conv.imageContext;
    if (ic.automatic === undefined) ic.automatic = true;
    ic.automatic = !!ic.automatic;
    ic.allowRecall = !!ic.allowRecall;
    if (!Array.isArray(ic.pinned)) ic.pinned = [];
    if (!Array.isArray(ic.excluded)) ic.excluded = [];
    ic.pinned = ic.pinned.map(String).filter(Boolean);
    ic.excluded = ic.excluded.map(String).filter(Boolean);
    return ic;
  }

  function activeContextState(conv) {
    const ops = conv && Array.isArray(conv.contextOps) ? conv.contextOps.filter((o) => o && typeof o === 'object') : [];
    const excluded = new Set();
    for (const op of ops) {
      if (Array.isArray(op.excludedIds)) {
        for (const id of op.excludedIds) if (id) excluded.add(String(id));
      }
    }
    const last = ops.length ? ops[ops.length - 1] : null;
    const summaryOp = last && last.kind === 'compress' ? last : null;
    return {
      ops,
      last,
      excludedIds: excluded,
      summary: summaryOp ? String(summaryOp.summary || '') : '',
      summaryOp,
      compressedCount: excluded.size,
    };
  }

  // Roll context compression / clear state back when messages are removed.
  // cutIndex: suffix [cutIndex, end) was removed (regenerate / edit), pass
  // Infinity for a single-message delete (no suffix rewind). editedIds are
  // messages whose content changed, so summaries covering them are stale.
  function rollbackContextOps(conv, cutIndex, editedIds) {
    if (!conv || !Array.isArray(conv.contextOps) || !conv.contextOps.length) return 0;
    const msgs = Array.isArray(conv.messages) ? conv.messages : [];
    const pos = new Map();
    msgs.forEach((m, i) => { if (m && m.id) pos.set(String(m.id), i); });
    const edited = new Set((editedIds || []).map(String).filter(Boolean));
    const isNumber = typeof cutIndex === 'number' && Number.isFinite(cutIndex);
    const limit = isNumber ? cutIndex : Infinity;
    let removed = 0;
    const next = [];
    for (const op of conv.contextOps) {
      if (!op || typeof op !== 'object') continue;
      // Inherited top notice describes the parent conversation, not messages
      // of this one, so rewinding inside this topic leaves it valid.
      if (op.inheritedFrom) { next.push(op); continue; }
      const anchor = op.throughMessageId ? String(op.throughMessageId) : '';
      const ids = Array.isArray(op.excludedIds) ? op.excludedIds.map(String).filter(Boolean) : [];
      if (isNumber) {
        if (anchor) {
          const p = pos.has(anchor) ? pos.get(anchor) : -1;
          if (p < 0 || p >= limit) { removed++; continue; }
        }
        if (edited.size && ((anchor && edited.has(anchor)) || ids.some((id) => edited.has(id)))) {
          removed++;
          continue;
        }
        const alive = ids.filter((id) => pos.has(id));
        if (anchor && !alive.length && (op.kind === 'compress' || op.kind === 'clear')) { removed++; continue; }
        if (alive.length !== ids.length) {
          op.excludedIds = alive;
          op.coveredCount = alive.length;
        }
        next.push(op);
        continue;
      }
      // Single-message delete: keep the op as long as some covered messages
      // survive; re-anchor to the last surviving covered message if needed.
      const alive = ids.filter((id) => pos.has(id));
      if (ids.length && !alive.length) { removed++; continue; }
      if (alive.length !== ids.length) {
        op.excludedIds = alive;
        op.coveredCount = alive.length;
      }
      if (anchor && !pos.has(anchor)) {
        let best = '';
        let bestPos = -1;
        for (const id of alive) {
          const p = pos.get(id);
          if (typeof p === 'number' && p > bestPos) { bestPos = p; best = id; }
        }
        if (op.kind === 'clear' && !best) { removed++; continue; }
        op.throughMessageId = best;
      }
      next.push(op);
    }
    conv.contextOps = next;
    return removed;
  }

  function contextMessages(conv) {
    const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
    const st = activeContextState(conv);
    if (!st.excludedIds.size) return msgs.slice();
    return msgs.filter((m) => !m || !st.excludedIds.has(String(m.id)));
  }

  function computeImageSendPlan(conv, msgs) {
    const ic = convImageContext(conv);
    const excluded = new Set(ic.excluded.map(String));
    const pinned = new Set(ic.pinned.map(String));
    const entries = [];
    for (const m of msgs || []) {
      if (!m || m.role !== 'user' || !Array.isArray(m.images)) continue;
      for (const im of m.images) {
        if (!im || !im.id) continue;
        entries.push({ msgId: String(m.id), id: String(im.id), size: Number(im.size) || 0, meta: im });
      }
    }
    const kept = new Set();
    const keepList = [];
    const sizeOf = (e) => (e.size > 0 ? e.size : 300 * 1024);
    const tryKeep = (e) => {
      if (!e || kept.has(e.id) || excluded.has(e.id)) return false;
      if (ic.automatic) {
        if (keepList.length >= IMAGE_CONTEXT_MAX_IMAGES) return false;
        const used = keepList.reduce((a, x) => a + sizeOf(x), 0);
        if (used + sizeOf(e) > IMAGE_CONTEXT_MAX_BYTES) return false;
      }
      kept.add(e.id);
      keepList.push(e);
      return true;
    };
    for (const e of entries) if (pinned.has(e.id)) tryKeep(e);
    for (let i = entries.length - 1; i >= 0; i--) tryKeep(entries[i]);
    const byMsg = new Map();
    for (const e of entries) {
      let info = byMsg.get(e.msgId);
      if (!info) {
        info = { kept: [], dropped: [] };
        byMsg.set(e.msgId, info);
      }
      if (kept.has(e.id)) info.kept.push(e.meta);
      else info.dropped.push(e.meta);
    }
    return { byMsg, kept, excluded, pinned, automatic: ic.automatic, allowRecall: ic.allowRecall, entries };
  }

  const DEFAULT_TITLE = '新话题';
  // Treat both the current and the legacy default title as "untitled".
  function isDefaultTitle(t) {
    return !t || t === '新话题' || t === '新对话' || t === 'New chat';
  }

  const PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', type: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: 'deepseek-chat\ndeepseek-reasoner' },
    { id: 'openai', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', models: '' },
    { id: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', models: 'claude-sonnet-4-5\nclaude-opus-4-1' },
    { id: 'gemini', name: 'Google Gemini', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: 'gemini-2.5-pro\ngemini-2.5-flash' },
    { id: 'openrouter', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: '' },
    { id: 'siliconflow', name: 'SiliconFlow', type: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', models: '' },
    { id: 'moonshot', name: 'Moonshot', type: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: 'kimi-k2-turbo-preview' },
    { id: 'zhipu', name: 'Zhipu GLM', type: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: 'glm-4.6' },
    { id: 'qwen', name: 'Alibaba Qwen', type: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: 'qwen-max\nqwen-plus' },
    { id: 'ollama', name: 'Ollama (local)', type: 'openai', baseUrl: 'http://localhost:11434/v1', models: '' },
    { id: 'xai', name: 'xAI Grok', type: 'openai', baseUrl: 'https://api.x.ai/v1', models: 'grok-4' },
    { id: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', models: '' },
  ];

  const SUGGESTIONS = [
    { title: '解释一个概念', sub: '用通俗的话讲清楚 Transformer 是怎么工作的', prompt: '用通俗的话讲清楚 Transformer 是怎么工作的。' },
    { title: '写一段代码', sub: '一个把文件夹内文件批量重命名的 Python 脚本', prompt: '写一个 Python 脚本，把文件夹里的所有文件名改成小写，并支持试运行（dry-run）。' },
    { title: '分析数据', sub: '把 CSV 变成带洞察的汇总表格', prompt: '我有一份包含 date、product、revenue 三列的 CSV 文件，帮我设计一张按月汇总收入的表格，并说明该重点关注哪些洞察。' },
    { title: '规划行程', sub: '一份轻松的京都三日游行程', prompt: '帮我规划一份轻松的京都三日游行程，包含美食和咖啡店推荐。' },
  ];

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  // One id per browser tab / device, used to arbitrate the shared-store
  // generation lock across devices (tab A, tablet, another browser...).
  const deviceId = (() => {
    try {
      let id = sessionStorage.getItem('kelivo.deviceId');
      if (!id) {
        id = 'd-' + Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36);
        sessionStorage.setItem('kelivo.deviceId', id);
      }
      return id;
    } catch {
      return 'd-' + Math.random().toString(36).slice(2, 10);
    }
  })();

  const state = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    providers: [],
    conversations: [],
    assistants: [],
    memoryEntries: [],
    profileFields: [],
    deviceId,
    remoteLock: null, // active generation lock held by another device
    pendingImages: [], // composer attachments: { key, name, status, previewUrl, id, mime, width, height, size }
    cloud: false, // true when served from a cloud adapter (Workers / EdgeOne): data lives in remote storage
    storeRev: 0, // last server revision we synced with
    syncedStore: null, // plain snapshot of the last server state (base for 3-way merges)
    storeDirty: false, // local changes not yet acknowledged by the server
    localChangeSeq: 0,
    activeId: null,
    sendingConvId: null,
    activeAssistantId: null,
    abort: null,
    thinkOpen: new Set(), // message ids whose reasoning card is currently expanded
    thinkUserClosed: new Set(), // user manually collapsed: don't auto-expand while streaming
    thinkUserOpened: new Set(), // user manually expanded: don't auto-collapse when thinking ends
    ui: {
      sidebarOpen: false,
      sidebarCollapsed: false,
      search: '',
      settings: null, // { open, section, editing, search }
      assistantDetail: null, // { id, tab, expanded }
      memoryUi: null, // overlay state for memory pages
      stickBottom: true,
    },
  };

  const mqDark = window.matchMedia('(prefers-color-scheme: dark)');

  function isNarrow() {
    return window.innerWidth <= 1080;
  }

  // Each assistant owns an isolated space of conversations ("topics"):
  // a conversation belongs to exactly one assistant ('' = the default assistant).
  function assistantScope() {
    const id = state.settings.activeAssistantId || '';
    return id && findAssistant(id) ? id : '';
  }

  function convInScope(c, scope) {
    const sid = scope === undefined ? assistantScope() : scope || '';
    return (c.assistantId || '') === sid;
  }

  function scopedConversations(scope) {
    const sid = scope === undefined ? assistantScope() : scope || '';
    return state.conversations.filter((c) => (c.assistantId || '') === sid);
  }

  function activeConv() {
    const sid = assistantScope();
    return state.conversations.find((c) => c.id === state.activeId && (c.assistantId || '') === sid) || null;
  }

  function sortedConversations(scope) {
    return scopedConversations(scope).sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
    });
  }

  function activeMap() {
    try {
      const m = JSON.parse(localStorage.getItem('kelivo.activeByAssistant') || '{}');
      return m && typeof m === 'object' ? m : {};
    } catch (err) {
      return {};
    }
  }

  function rememberActiveFor(scope, convId) {
    const sid = scope === undefined ? assistantScope() : scope || '';
    const m = activeMap();
    if (convId) m[sid] = convId;
    else delete m[sid];
    try {
      localStorage.setItem('kelivo.activeByAssistant', JSON.stringify(m));
    } catch (err) {
      /* ignore */
    }
  }

  function forgetActiveFor(scope) {
    const sid = scope === undefined ? assistantScope() : scope || '';
    const m = activeMap();
    delete m[sid];
    try {
      localStorage.setItem('kelivo.activeByAssistant', JSON.stringify(m));
    } catch (err) {
      /* ignore */
    }
  }

  function defaultModelInfo() {
    const s = state.settings;
    if (s.defaultProviderId && s.defaultModel) {
      const p = state.providers.find((x) => x.id === s.defaultProviderId);
      if (p) return { provider: p, model: s.defaultModel };
    }
    for (const p of state.providers) {
      if (p.models && p.models.length) return { provider: p, model: p.models[0] };
    }
    return null;
  }

  function resolveModel(conv) {
    if (conv && conv.providerId && conv.model) {
      const p = state.providers.find((x) => x.id === conv.providerId);
      if (p) return { provider: p, model: conv.model };
    }
    const asst = assistantOfConv(conv);
    if (asst && asst.providerId && asst.model) {
      const p = state.providers.find((x) => x.id === asst.providerId);
      if (p) return { provider: p, model: asst.model };
    }
    return defaultModelInfo();
  }

  // Model info for the current scope: an active conversation wins, otherwise
  // the scoped assistant's own model, then the global default.
  function scopeModelInfo(conv) {
    if (conv) return resolveModel(conv);
    const a = assistantScope() ? findAssistant(assistantScope()) : null;
    if (a) {
      const r = resolveAssistantModel(a);
      if (r.provider && r.model) return { provider: r.provider, model: r.model };
    }
    return defaultModelInfo();
  }

  // -------------------------------------------------------------------------
  // Assistants — data model & helpers
  // -------------------------------------------------------------------------

  const SETTINGS_NAV = [
    { id: 'prefs', label: '偏好设置', ic: 'settings' },
    { id: 'providers', label: '供应商', ic: 'layers' },
    { id: 'assistants', label: '助手', ic: 'bot' },
    { id: 'defaults', label: '默认模型', ic: 'cpu' },
    { id: 'search', label: '网页搜索', ic: 'search' },
    { id: 'mcp', label: 'MCP', ic: 'plug' },
    { id: 'workspace', label: '工作区', ic: 'folder' },
    { id: 'skills', label: '技能', ic: 'puzzle' },
    { id: 'phrases', label: '快捷短语', ic: 'zap' },
    { id: 'instructions', label: '指令注入', ic: 'file-text' },
    { id: 'worldbooks', label: '世界书', ic: 'book-open' },
    { id: 'memory', label: '记忆', ic: 'brain' },
    { id: 'voice', label: '语音服务', ic: 'volume-2' },
    { id: 'proxy', label: '网络代理', ic: 'globe' },
    { id: 'auth', label: '访问密码', ic: 'lock' },
    { id: 'backup', label: '数据备份', ic: 'database' },
    { id: 'about', label: '关于', ic: 'info' },
  ];

  const STUB_TEXT = {
    mcp: { title: 'MCP', desc: 'MCP 服务器（Streamable HTTP、SSE、STDIO）在 WebUI 版本中暂未接入。' },
    workspace: { title: '工作区', desc: '工作区（文件读写、终端命令）属于桌面端能力，WebUI 暂未接入。' },
    skills: { title: '技能', desc: '技能（SKILL.md）导入与启用系统在 WebUI 版本中暂未接入。' },
    phrases: { title: '快捷短语', desc: '全局快捷短语暂未接入。你可以在每个助手的「快捷短语」分页里单独配置。' },
    instructions: { title: '指令注入', desc: '指令注入在 WebUI 版本中暂未接入。' },
    worldbooks: { title: '世界书', desc: '世界书（关键词触发注入）在 WebUI 版本中暂未接入。' },
    memory: { title: '记忆', desc: '长期记忆在各助手的「记忆」分页中按助手分别管理。' },
    voice: { title: '语音服务', desc: '语音服务配置暂未接入。消息朗读使用浏览器自带的语音合成。' },
    proxy: { title: '网络代理', desc: 'WebUI 的模型请求统一由本地服务端发出，暂不支持按提供商配置代理。' },
    tasks: { title: '定时任务', desc: '定时任务属于原版 Kelivo 客户端的后台能力，WebUI 暂未接入。' },
    archive: { title: '聊天归档', desc: '聊天归档属于原版 Kelivo 客户端能力，WebUI 暂未接入。' },
    storage: { title: '聊天存储', desc: '聊天存储管理属于原版 Kelivo 客户端能力，WebUI 的数据保存在本机 data/store.json。' },
  };

  // Mobile settings mirror the Flutter app's full-screen list: grouped cards with
  // icon + label + optional value + chevron, each row opening a sub-page.
  const SETTINGS_MOBILE_GROUPS = [
    {
      title: '通用设置',
      items: [
        { id: 'colormode', label: '颜色模式', ic: 'sun-moon', action: 'color-mode', value: () => themeLabelCN(state.settings.theme) },
        { id: 'prefs', label: '偏好设置', ic: 'monitor' },
        { id: 'assistants', label: '助手', ic: 'bot' },
      ],
    },
    {
      title: '模型与服务',
      items: [
        { id: 'defaults', label: '默认模型', ic: 'heart' },
        { id: 'providers', label: '供应商', ic: 'boxes' },
        { id: 'search', label: '网页搜索', ic: 'earth' },
        { id: 'voice', label: '语音服务', ic: 'volume-2' },
        { id: 'mcp', label: 'MCP', ic: 'terminal' },
        { id: 'workspace', label: '工作区与环境', ic: 'folder-code' },
        { id: 'tasks', label: '定时任务', ic: 'clock' },
        { id: 'skills', label: '技能', ic: 'wand-sparkles' },
        { id: 'worldbooks', label: '世界书', ic: 'book-open' },
        { id: 'memory', label: '记忆', ic: 'brain' },
        { id: 'phrases', label: '快捷短语', ic: 'zap' },
        { id: 'instructions', label: '指令注入', ic: 'layers' },
        { id: 'proxy', label: '网络代理', ic: 'ethernet' },
      ],
    },
    {
      title: '数据设置',
      items: [
        { id: 'auth', label: '访问密码', ic: 'lock' },
        { id: 'backup', label: '数据备份', ic: 'database' },
        { id: 'archive', label: '聊天归档', ic: 'archive' },
        { id: 'storage', label: '聊天存储', ic: 'hard-drive' },
      ],
    },
    {
      title: '关于',
      items: [
        { id: 'about', label: '关于', ic: 'badge-info' },
      ],
    },
  ];

  function themeLabelCN(v) {
    return v === 'light' ? '浅色' : v === 'dark' ? '深色' : '跟随系统';
  }

  function mobileSectionLabel(id) {
    for (const g of SETTINGS_MOBILE_GROUPS) {
      for (const it of g.items) if (it.id === id) return it.label;
    }
    const d = SETTINGS_NAV.find((n) => n.id === id);
    return d ? d.label : '设置';
  }

  function isMobileSettings() {
    return window.innerWidth <= 720;
  }

  const ASST_TABS = [
    { id: 'basic', label: '基础设置' },
    { id: 'prompt', label: '提示词' },
    { id: 'memory', label: '记忆' },
    { id: 'tools', label: '本地工具' },
    { id: 'skills', label: '技能' },
    { id: 'mcp', label: 'MCP' },
    { id: 'subagent', label: '委派' },
    { id: 'phrases', label: '快捷短语' },
    { id: 'custom', label: '自定义请求' },
    { id: 'regex', label: '正则替换' },
  ];

  const PROMPT_VARS = [
    { label: '日期', code: '{date}', ok: true },
    { label: '时间', code: '{time}', ok: true },
    { label: '日期和时间', code: '{cur_datetime}', ok: true },
    { label: '模型ID', code: '{model_id}', ok: true },
    { label: '模型名称', code: '{model_name}', ok: true },
    { label: '语言环境', code: '{locale}', ok: true },
    { label: '时区', code: '{timezone}', ok: true },
    { label: '系统版本', code: '{system_version}', ok: false },
    { label: '设备信息', code: '{device_info}', ok: false },
    { label: '电池电量', code: '{battery_level}', ok: false },
    { label: '用户昵称', code: '{nickname}', ok: true },
    { label: '助手名称', code: '{assistant_name}', ok: true },
  ];

  const TPL_VARS = [
    { label: '助手', code: '{{role}}' },
    { label: '内容', code: '{{message}}' },
    { label: '时间', code: '{{time}}' },
    { label: '日期', code: '{{date}}' },
  ];

  const LOCAL_TOOLS = [
    { key: 'imageGen', title: '图像生成', desc: '让助手在对话里画图或改图，使用「默认模型」里的生图模型。', ic: 'image', notice: '先在「默认模型 - 生图模型」里选一个模型。', gear: true },
    { key: 'browser', title: '浏览器控制', desc: '浏览并操作浏览器中已登录的网页。请先在浏览器设置中开启 Agent 控制。', ic: 'globe' },
    { key: 'time', title: '时间信息', desc: '读取设备日期、星期、时间、时区、UTC 偏移和时间戳。', ic: 'clock' },
    { key: 'clipboard', title: '剪切板', desc: '在明确需要时读取或写入设备剪切板中的纯文本。', ic: 'clipboard' },
    { key: 'tts', title: '文字转语音', desc: '允许助手使用已配置的语音播放朗读文本。', ic: 'volume-2' },
    { key: 'askUser', title: '询问用户', desc: '允许助手提出简短问题，并在你回答后继续生成。', ic: 'circle-help' },
    { key: 'calculator', title: '计算器', desc: '计算数学表达式，支持加减乘除幂运算 sqrt sin cos 等。', ic: 'calculator' },
    { key: 'appControl', title: '应用控制', desc: '允许助手查看和修改 Kelivo 设置、查阅应用用法。', ic: 'app-window' },
  ];

  const WALLPAPERS = [
    { label: '无', css: '' },
    { label: '晨雾', css: 'linear-gradient(180deg, color-mix(in srgb, #5b6fb5 9%, var(--surface)) 0%, var(--surface) 62%)' },
    { label: '晨曦', css: 'linear-gradient(180deg, color-mix(in srgb, #d98d4f 10%, var(--surface)) 0%, var(--surface) 62%)' },
    { label: '青苔', css: 'linear-gradient(180deg, color-mix(in srgb, #4f9d6c 10%, var(--surface)) 0%, var(--surface) 62%)' },
    { label: '暮色', css: 'linear-gradient(180deg, color-mix(in srgb, #8a7bd8 11%, var(--surface)) 0%, var(--surface) 62%)' },
  ];

  function defaultAssistant(name) {
    return {
      id: uid('a'),
      name: name || '新助手',
      systemPrompt: '',
      temperature: 1,
      temperatureEnabled: false,
      topP: 1,
      topPEnabled: false,
      contextCount: 64,
      contextCountEnabled: false,
      maxTokens: 0,
      maxTokensEnabled: false,
      providerId: '',
      model: '',
      streaming: true,
      useAvatar: false,
      useName: false,
      independentPrompt: false,
      independentInstruction: false,
      promptAddTime: false,
      promptIsoTime: false,
      chatTemplate: '{{ message }}',
      presets: [],
      memories: [],
      memoryEnabled: false,
      memoryRecall: false,
      memoryWriteScope: 'alwaysGlobal',
      tools: { imageGen: false, browser: false, time: true, clipboard: false, tts: false, askUser: true, calculator: false, appControl: false },
      quickPhrases: [],
      customHeaders: '',
      customBody: '',
      regexRules: [],
      wallpaper: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  function normalizeAssistant(raw) {
    const d = defaultAssistant(raw && raw.name);
    const out = Object.assign(d, raw || {});
    out.tools = Object.assign({}, d.tools, (raw && raw.tools) || {});
    if (!Array.isArray(out.presets)) out.presets = [];
    if (!Array.isArray(out.memories)) out.memories = [];
    if (!Array.isArray(out.quickPhrases)) out.quickPhrases = [];
    if (!Array.isArray(out.regexRules)) out.regexRules = [];
    out.memoryWriteScope = MEMORY_WRITE_SCOPES.includes(out.memoryWriteScope) ? out.memoryWriteScope : 'alwaysGlobal';
    out.memoryRecall = !!out.memoryRecall;
    return out;
  }

  function findAssistant(id) {
    return state.assistants.find((a) => a.id === id) || null;
  }

  function assistantOfConv(conv) {
    return conv && conv.assistantId ? findAssistant(conv.assistantId) : null;
  }

  // -------------------------------------------------------------------------
  // Memory — data helpers (global / per-assistant entries + user profile)
  // -------------------------------------------------------------------------

  const MEMORY_TYPES = [
    { id: 'identity', label: '身份' },
    { id: 'workflow', label: '工作流' },
    { id: 'voice', label: '语气' },
    { id: 'instruction', label: '指令' },
  ];
  const MEMORY_SOURCES = { manual: '手动', tool: '工具', extracted: '提取', distilled: '提炼' };
  const MEMORY_PROMPT_META = [
    { key: 'rules', title: '记忆规则', desc: '注入到主对话的系统提示中' },
    { key: 'gate', title: 'Gatekeeper', desc: '判断这一轮是否值得记忆' },
    { key: 'extract', title: 'Extract', desc: '从对话中提取候选记忆条目' },
    { key: 'smartAdd', title: 'Smart Add', desc: 'NEW / MERGE / CONFLICT / SKIP 去重判定' },
    { key: 'profileDistill', title: 'Profile Distiller', desc: '从身份类记忆提炼画像字段' },
    { key: 'migrate', title: '旧版记忆迁移', desc: '选择「模型整理」时用于改写记忆原文' },
  ];
  const PROFILE_FIELDS = [
    { id: 'preferred_name', label: '希望怎么称呼我' },
    { id: 'gender', label: '性别' },
    { id: 'pronouns', label: '代词' },
    { id: 'preferred_language', label: '偏好语言' },
    { id: 'timezone', label: '时区' },
    { id: 'occupation', label: '职业' },
    { id: 'location', label: '所在地' },
  ];
  const PROFILE_CUSTOM_KEY_RE = /^custom\.[A-Za-z0-9_\-]{1,32}$/;

  function memTypeLabel(t) {
    const hit = MEMORY_TYPES.find((x) => x.id === t);
    return hit ? hit.label : '身份';
  }

  function memSourceLabel(s) {
    return MEMORY_SOURCES[s] || '手动';
  }

  function memCfg() {
    if (!state.settings.memory || typeof state.settings.memory !== 'object') {
      state.settings.memory = DEFAULT_MEMORY_SETTINGS();
    }
    const m = state.settings.memory;
    const d = DEFAULT_MEMORY_SETTINGS();
    for (const k of Object.keys(d)) {
      if (m[k] === undefined || m[k] === null) m[k] = d[k];
    }
    if (!m.prompts || typeof m.prompts !== 'object') m.prompts = {};
    const n = Number(m.injectMaxItems);
    m.injectMaxItems = Number.isFinite(n) ? Math.min(100, Math.max(1, Math.round(n))) : 10;
    if (!['auto', 'zh', 'en'].includes(m.promptLang)) m.promptLang = 'auto';
    return m;
  }

  function newMemoryId() {
    const abc = '0123456789abcdef';
    let s = 'mem_';
    for (let i = 0; i < 8; i++) s += abc[Math.floor(Math.random() * 16)];
    return s;
  }

  function normalizeMemoryEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const content = String(raw.content == null ? '' : raw.content);
    const scope = raw.scope === 'assistant' ? 'assistant' : 'global';
    let id = String(raw.id || '').trim();
    if (!id) id = newMemoryId();
    const type = MEMORY_TYPES.some((t) => t.id === raw.type) ? raw.type : 'identity';
    const status = raw.status === 'archived' ? 'archived' : 'active';
    const source = ['manual', 'tool', 'extracted', 'distilled'].includes(raw.source) ? raw.source : 'manual';
    const createdAt = Number(raw.createdAt) || Date.now();
    const updatedAt = Math.max(createdAt, Number(raw.updatedAt) || createdAt);
    const out = {
      id,
      scope,
      assistantId: scope === 'assistant' ? String(raw.assistantId || '') : '',
      type,
      status,
      content,
      source,
      relatedIds: Array.isArray(raw.relatedIds) ? raw.relatedIds.map(String) : [],
      createdAt,
      updatedAt,
    };
    if (raw.conversationId) out.conversationId = String(raw.conversationId);
    if (Array.isArray(raw.migrationIds) && raw.migrationIds.length) out.migrationIds = raw.migrationIds.map(String);
    return out;
  }

  function normalizeProfileField(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || raw.key || '').trim();
    if (!id) return null;
    const value = String(raw.value == null ? '' : raw.value);
    const source = ['manual', 'tool', 'extracted', 'distilled'].includes(raw.source) ? raw.source : 'manual';
    return { id, value, source, updatedAt: Number(raw.updatedAt) || Date.now() };
  }

  function normalizeMemoryStore() {
    state.memoryEntries = (Array.isArray(state.memoryEntries) ? state.memoryEntries : [])
      .map(normalizeMemoryEntry)
      .filter(Boolean);
    state.profileFields = (Array.isArray(state.profileFields) ? state.profileFields : [])
      .map(normalizeProfileField)
      .filter(Boolean);
  }

  function profileLabel(key) {
    const known = PROFILE_FIELDS.find((f) => f.id === key);
    if (known) return known.label;
    if (String(key).startsWith('custom.')) return String(key).slice(7);
    return key;
  }

  function memoryAssistantName(id) {
    const a = findAssistant(id);
    return a ? (a.name || '新助手').trim() || '新助手' : '未知助手';
  }

  function memoryDefaultPrompt(key) {
    const map = window.KELIVO_MEMORY_PROMPTS || {};
    return typeof map[key] === 'string' ? map[key] : '';
  }

  function memoryPromptValue(key) {
    const m = memCfg();
    const cur = m.prompts && typeof m.prompts[key] === 'string' ? m.prompts[key] : '';
    return cur || memoryDefaultPrompt(key);
  }

  function resolvedMemoryPromptLang() {
    const p = memCfg().promptLang;
    if (p === 'en') return 'en';
    if (p === 'zh') return 'zh';
    return String(navigator.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  // Mirrors MemoryPrompts.rules / rulesPastConversationRecall injection.
  function memoryRulesText(asst) {
    if (!asst) return '';
    const legacy = !!memCfg().legacyMode;
    const lang = resolvedMemoryPromptLang();
    const parts = [];
    if (asst.memoryEnabled) {
      if (legacy) {
        const p = nowParts();
        const raw = memoryPromptValue('legacyRules') || '';
        parts.push(raw.replace(/\{\{currentTime\}\}/g, p.datetime));
      } else {
        parts.push(lang === 'en' ? MEMORY_RULES_EN : memoryPromptValue('rules'));
      }
    }
    if (!legacy && asst.memoryRecall) parts.push(lang === 'en' ? CHAT_SEARCH_RULE_EN : CHAT_SEARCH_RULE_ZH);
    return parts.filter(Boolean).join('\n\n');
  }

  function buildMemoryModelPayload() {
    const m = memCfg();
    if (!m.model || !m.modelProviderId) return null;
    const p = state.providers.find((x) => x.id === m.modelProviderId);
    if (!p) return null;
    return {
      provider: {
        type: p.type || 'openai',
        baseUrl: p.baseUrl || '',
        apiKey: p.apiKey || '',
        id: p.id || '',
        name: p.name || '',
      },
      model: m.model,
      thinkingEnabled: !!m.thinkingEnabled,
    };
  }

  function resolveAssistantModel(a) {
    if (a && a.providerId && a.model) {
      const p = state.providers.find((x) => x.id === a.providerId);
      if (p) return { provider: p, model: a.model, isDefault: false };
    }
    const d = defaultModelInfo();
    return d ? { provider: d.provider, model: d.model, isDefault: true } : { provider: null, model: '', isDefault: true };
  }

  function getByPath(obj, path) {
    const parts = String(path).split('.');
    let cur = obj;
    for (const p of parts) {
      if (cur == null) return undefined;
      cur = cur[p];
    }
    return cur;
  }

  function setByPath(obj, path, value) {
    const parts = String(path).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (cur[parts[i]] == null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  function isTruthyField(v) {
    return v === true || v === 1 || v === '1';
  }

  function weekdayCN(d) {
    return '星期' + '日一二三四五六'[d.getDay()];
  }

  function nowParts() {
    const d = new Date();
    const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    const offsetMin = -d.getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMin);
    const offset = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
    let tz = '';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (err) {
      /* ignore */
    }
    return {
      date,
      time,
      datetime: `${date} ${time}`,
      weekday: weekdayCN(d),
      iso: `${date}T${time}${offset}`,
      offset,
      tz,
      timestamp: Math.floor(d.getTime() / 1000),
    };
  }

  function applyPromptVars(text, asst, modelInfo) {
    let out = String(text == null ? '' : text);
    const p = nowParts();
    const map = {
      '{date}': p.date,
      '{time}': p.time,
      '{cur_datetime}': p.datetime,
      '{model_id}': (modelInfo && modelInfo.model) || '',
      '{model_name}': (modelInfo && modelInfo.model) || '',
      '{locale}': navigator.language || 'zh-CN',
      '{timezone}': p.tz,
      '{nickname}': state.settings.nickname || '用户',
      '{assistant_name}': (asst && asst.name) || '助手',
    };
    for (const [k, v] of Object.entries(map)) {
      out = out.split(k).join(v);
    }
    return out;
  }

  function applyChatTemplate(tpl, message, role) {
    const t = String(tpl == null ? '' : tpl);
    const use = t.trim() ? t : '{{ message }}';
    const p = nowParts();
    const label = role === 'assistant' ? '助手' : '用户';
    return use
      .replace(/\{\{\s*message\s*\}\}/g, () => message)
      .replace(/\{\{\s*role\s*\}\}/g, () => label)
      .replace(/\{\{\s*time\s*\}\}/g, () => p.time.slice(0, 5))
      .replace(/\{\{\s*date\s*\}\}/g, () => p.date);
  }

  function applyRegexRules(text, rules) {
    let out = String(text == null ? '' : text);
    if (!Array.isArray(rules)) return out;
    for (const r of rules) {
      if (!r || r.enabled === false || !r.pattern) continue;
      try {
        out = out.replace(new RegExp(r.pattern, 'g'), r.replacement || '');
      } catch (err) {
        /* invalid pattern — skip */
      }
    }
    return out;
  }

  function parseCustomHeaders(text) {
    const out = {};
    for (const line of String(text || '').split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
    return out;
  }

  function parseCustomBody(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    try {
      const j = JSON.parse(t);
      if (j && typeof j === 'object' && !Array.isArray(j)) return j;
    } catch (err) {
      /* ignore */
    }
    return null;
  }

  function xmlEscape(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildMemoryInjectionParts(asst, conv) {
    if (!asst) return { profile: '', memories: '', text: '' };
    const cfg = memCfg();
    const parts = [];
    let profileBlock = '';
    const useProfile = asst.useUserProfile !== false;
    if (useProfile) {
      const fields = state.profileFields.filter((f) => String(f.value || '').trim());
      if (fields.length) {
        const byKey = new Map(fields.map((f) => [f.id, f.value.trim()]));
        const lines = [];
        for (const def of PROFILE_FIELDS) {
          if (byKey.has(def.id)) lines.push(`<${def.id}>${xmlEscape(byKey.get(def.id))}</${def.id}>`);
        }
        for (const key of Array.from(byKey.keys()).filter((k) => k.startsWith('custom.')).sort()) {
          const name = key.slice(7);
          lines.push(`<custom name="${xmlEscape(name)}">${xmlEscape(byKey.get(key))}</custom>`);
        }
        if (lines.length) {
          profileBlock = `<user_profile>\n${lines.join('\n')}\n</user_profile>`;
          parts.push(profileBlock);
        }
      }
    }
    let memoryBlock = '';
    const convId = conv && conv.id ? String(conv.id) : '';
    const active = state.memoryEntries.filter(
      (m) => m.status === 'active' && String(m.content || '').trim() &&
        (m.scope === 'global' || (m.scope === 'assistant' && m.assistantId === asst.id)) &&
        (!m.conversationId || (convId && String(m.conversationId) === convId))
    );
    if (active.length) {
      const maxItems = Math.max(1, Math.min(100, Number(cfg.injectMaxItems) || 10));
      const blockLines = [];
      for (const t of MEMORY_TYPES) {
        const all = active.filter((m) => m.type === t.id);
        if (!all.length) {
          blockLines.push(`<user_memory type="${t.id}"/>`);
          continue;
        }
        const sorted = all.slice().sort((a, b) => {
          if ((a.scope === 'assistant' ? 1 : 0) !== (b.scope === 'assistant' ? 1 : 0)) return a.scope === 'assistant' ? 1 : -1;
          return (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id));
        });
        const summary = all.length > maxItems;
        let picked = sorted;
        if (summary) {
          picked = all
            .slice()
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || String(a.id).localeCompare(String(b.id)))
            .slice(0, maxItems)
            .sort((a, b) => {
              if ((a.scope === 'assistant' ? 1 : 0) !== (b.scope === 'assistant' ? 1 : 0)) return a.scope === 'assistant' ? 1 : -1;
              return (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id));
            });
        }
        blockLines.push(
          summary ? `<user_memory type="${t.id}" mode="summary" total="${all.length}" shown="${picked.length}">` : `<user_memory type="${t.id}">`
        );
        for (const m of picked) {
          const marker = m.scope === 'assistant' ? '(assistant) ' : '';
          const flat = String(m.content || '').replace(/\s+/g, ' ').trim();
          blockLines.push(`- [${memDate(m.updatedAt)}] ${marker}${flat}`);
        }
        blockLines.push('</user_memory>');
      }
      memoryBlock = blockLines.join('\n');
      parts.push(memoryBlock);
    }
    return { profile: profileBlock, memories: memoryBlock, text: parts.join('\n') };
  }

  function buildMemoryInjectionBlocks(asst, conv) {
    return buildMemoryInjectionParts(asst, conv).text;
  }

  // Web Search / Web Fetch tool definitions + citation prompt that are actually
  // sent with the next request (local function-calling mode).
  function webToolsPromptParts() {
    const w = webSearchCfg();
    // Native app only injects the citation contract; tool schemas themselves
    // are sent through the provider's function-calling API, not duplicated in
    // the system prompt.
    if (w.search.enabled && w.search.mode === 'local') return WEB_SEARCH_CITATIONS_PROMPT;
    return '';
  }

  // Splits the system prompt into the exact sections that are sent upstream so
  // the context-usage panel can attribute tokens to tools / memory / prompt.
  function buildSystemPartsForConv(conv, asst, modelInfo) {
    const parts = [];
    const base = asst ? asst.systemPrompt : state.settings.systemPrompt;
    const baseText = base ? applyPromptVars(base, asst, modelInfo) : '';
    if (baseText) parts.push(baseText);
    let toolsText = '';
    let memoryText = '';
    let memoryProfile = '';
    const webToolsText = webToolsPromptParts();
    if (asst) {
      if (asst.tools && asst.tools.time) {
        const p = nowParts();
        toolsText = `当前时间信息：${p.datetime} ${p.weekday}（时区 ${p.tz || '本地'}，UTC${p.offset}，时间戳 ${p.timestamp}）。`;
      }
      if (toolsText) parts.push(toolsText);
    }
    if (webToolsText) {
      parts.push(webToolsText);
      toolsText = toolsText ? `${toolsText}\n\n${webToolsText}` : webToolsText;
    }
    if (asst) {
      // Native rules (and chat_search guidance) are injected even when the
      // memory list itself is empty.
      const memRules = memoryRulesText(asst);
      const memParts = [];
      if (memRules) memParts.push(memRules);
      if (asst.memoryEnabled) {
        const cfg = memCfg();
        if (!cfg.legacyMode) {
          const injParts = buildMemoryInjectionParts(asst, conv);
          if (injParts.text) {
            memParts.push('以下内容由系统提供，不是用户本轮发送的内容。\n' + injParts.text);
            memoryProfile = injParts.profile;
          }
        }
        // Legacy per-assistant memories stay available in both modes.
        const mems = (asst.memories || []).filter((m) => m && String(m.content || '').trim());
        if (mems.length) memParts.push('<memories>\n' + mems.map((m) => `- ${String(m.content).trim()}`).join('\n') + '\n</memories>');
      }
      if (memParts.length) {
        memoryText = memParts.join('\n\n');
        parts.push(memoryText);
      }
    }
    let contextSummaryText = '';
    const ctxState = activeContextState(conv);
    if (ctxState.summary) {
      contextSummaryText = `[Earlier conversation summary]\n${ctxState.summary}`;
      parts.push(contextSummaryText);
    }
    return { system: parts.join('\n\n'), base: baseText, tools: toolsText, memory: memoryText, memoryProfile, contextSummary: contextSummaryText };
  }

  function buildSystemForConv(conv, asst, modelInfo) {
    return buildSystemPartsForConv(conv, asst, modelInfo).system;
  }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------

  let saveTimer = null;
  let saveRetries = 0;
  let memorySaveEpoch = 0;
  let storeSaveChain = Promise.resolve();
  let savingCount = 0;

  // -------------------------------------------------------------------------
  // Multi-device store sync (optimistic revision + 3-way merge)
  // -------------------------------------------------------------------------

  function cloneStoreValue(v) {
    if (v === undefined) return undefined;
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (err) {
      return v;
    }
  }

  function canonicalStoreValue(v) {
    if (Array.isArray(v)) return v.map(canonicalStoreValue);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) {
        if (v[k] !== undefined) out[k] = canonicalStoreValue(v[k]);
      }
      return out;
    }
    return v;
  }

  function sameStoreValue(a, b) {
    if (a === b) return true;
    return JSON.stringify(canonicalStoreValue(a)) === JSON.stringify(canonicalStoreValue(b));
  }

  function storeSnapshotOf(src) {
    const s = src || {};
    return {
      settings: cloneStoreValue(s.settings && typeof s.settings === 'object' ? s.settings : {}),
      providers: cloneStoreValue(Array.isArray(s.providers) ? s.providers : []),
      conversations: cloneStoreValue(Array.isArray(s.conversations) ? s.conversations : []),
      assistants: cloneStoreValue(Array.isArray(s.assistants) ? s.assistants : []),
      memoryEntries: cloneStoreValue(Array.isArray(s.memoryEntries) ? s.memoryEntries : []),
      profileFields: cloneStoreValue(Array.isArray(s.profileFields) ? s.profileFields : []),
    };
  }

  // Recursive 3-way merge: local-only changes win over remote, remote-only
  // changes are adopted, equal changes stay stable. Conflicts prefer local.
  function mergeStoreValue3(base, local, remote) {
    if (sameStoreValue(local, base)) return cloneStoreValue(remote);
    if (sameStoreValue(remote, base)) return cloneStoreValue(local);
    const localObj = local && typeof local === 'object' && !Array.isArray(local);
    const remoteObj = remote && typeof remote === 'object' && !Array.isArray(remote);
    const baseObj = !base || (typeof base === 'object' && !Array.isArray(base));
    if (localObj && remoteObj && baseObj) {
      return mergeStoreObject3(base && typeof base === 'object' ? base : {}, local, remote);
    }
    return cloneStoreValue(local);
  }

  function mergeStoreObject3(base, local, remote) {
    const out = {};
    const b = base || {};
    const l = local || {};
    const r = remote || {};
    const keys = new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]);
    for (const k of keys) {
      const bv = b[k];
      const lv = l[k];
      const rv = r[k];
      if (lv === undefined && rv === undefined) continue;
      if (lv === undefined) {
        // Local deleted the key: keep it deleted unless remote modified it.
        if (rv === undefined || sameStoreValue(rv, bv)) continue;
        out[k] = cloneStoreValue(rv);
        continue;
      }
      if (rv === undefined) {
        // Remote deleted the key: respect deletion unless local modified it.
        if (sameStoreValue(lv, bv)) continue;
        out[k] = cloneStoreValue(lv);
        continue;
      }
      out[k] = mergeStoreValue3(bv, lv, rv);
    }
    return out;
  }

  function entityKeyOf(item) {
    if (!item || typeof item !== 'object') return '';
    if (item.id !== undefined && item.id !== null) return String(item.id);
    return '';
  }

  // 3-way merge for id-keyed lists (conversations, messages, memory entries...).
  function mergeIdList3(baseArr, localArr, remoteArr, mergeItem) {
    const base = Array.isArray(baseArr) ? baseArr : [];
    const local = Array.isArray(localArr) ? localArr : [];
    const remote = Array.isArray(remoteArr) ? remoteArr : [];
    const toMap = (arr) => {
      const m = new Map();
      for (const it of arr) {
        const k = entityKeyOf(it);
        if (k) m.set(k, it);
      }
      return m;
    };
    const bm = toMap(base);
    const lm = toMap(local);
    const rm = toMap(remote);
    const out = [];
    const seen = new Set();
    const push = (item) => {
      if (!item) return;
      const k = entityKeyOf(item);
      if (k) {
        if (seen.has(k)) return;
        seen.add(k);
      }
      out.push(item);
    };
    for (const b of base) {
      const k = entityKeyOf(b);
      if (!k) continue;
      const l = lm.get(k);
      const r = rm.get(k);
      if (l && r) {
        if (sameStoreValue(l, b)) push(cloneStoreValue(r));
        else if (sameStoreValue(r, b)) push(cloneStoreValue(l));
        else push(mergeItem(b, l, r));
      } else if (l && !r) {
        if (!sameStoreValue(l, b)) push(cloneStoreValue(l)); // local edit beats remote delete
      } else if (!l && r) {
        if (!sameStoreValue(r, b)) push(cloneStoreValue(r)); // remote edit beats local delete
      }
    }
    const addedIds = [];
    const seenAdd = new Set();
    for (const r of remote) {
      const k = entityKeyOf(r);
      if (k && !bm.has(k) && !seenAdd.has(k)) { seenAdd.add(k); addedIds.push(k); }
    }
    for (const l of local) {
      const k = entityKeyOf(l);
      if (k && !bm.has(k) && !seenAdd.has(k)) { seenAdd.add(k); addedIds.push(k); }
    }
    const added = [];
    for (const k of addedIds) {
      const l = lm.get(k);
      const r = rm.get(k);
      if (l && r) added.push(sameStoreValue(l, r) ? cloneStoreValue(l) : mergeItem(null, l, r));
      else added.push(cloneStoreValue(l || r));
    }
    added.sort((a, b) => (Number(a && (a.createdAt || a.updatedAt)) || 0) - (Number(b && (b.createdAt || b.updatedAt)) || 0));
    for (const item of added) push(item);
    return out;
  }

  function mergeConversation3(base, local, remote) {
    const b = base || {};
    const l = local || {};
    const r = remote || {};
    const bNo = Object.assign({}, b);
    const lNo = Object.assign({}, l);
    const rNo = Object.assign({}, r);
    delete bNo.messages;
    delete lNo.messages;
    delete rNo.messages;
    const out = mergeStoreObject3(bNo, lNo, rNo);
    out.id = l.id || r.id || b.id;
    out.messages = mergeIdList3(b.messages, l.messages, r.messages, (mb, ml, mr) => mergeStoreObject3(mb || {}, ml || {}, mr || {}));
    if (Array.isArray(b.contextOps) || Array.isArray(l.contextOps) || Array.isArray(r.contextOps)) {
      out.contextOps = mergeIdList3(b.contextOps, l.contextOps, r.contextOps, (ob, ol, or) => mergeStoreObject3(ob || {}, ol || {}, or || {}));
    }
    out.updatedAt = Math.max(Number(l.updatedAt) || 0, Number(r.updatedAt) || 0, Number(b.updatedAt) || 0);
    return out;
  }

  function mergeStores3(base, local, remote) {
    const b = base || {};
    return {
      settings: mergeStoreValue3(b.settings || {}, local.settings || {}, remote.settings || {}),
      providers: mergeIdList3(b.providers, local.providers, remote.providers, (x, y, z) => mergeStoreObject3(x || {}, y || {}, z || {})),
      conversations: mergeIdList3(b.conversations, local.conversations, remote.conversations, mergeConversation3),
      assistants: mergeIdList3(b.assistants, local.assistants, remote.assistants, (x, y, z) => mergeStoreObject3(x || {}, y || {}, z || {})),
      memoryEntries: mergeIdList3(b.memoryEntries, local.memoryEntries, remote.memoryEntries, (x, y, z) => mergeStoreObject3(x || {}, y || {}, z || {})),
      profileFields: mergeIdList3(b.profileFields, local.profileFields, remote.profileFields, (x, y, z) => mergeStoreObject3(x || {}, y || {}, z || {})),
    };
  }

  // Apply a merged snapshot to live state. During streaming we keep the active
  // conversation and in-flight assistant message object identities intact so the
  // SSE loop keeps writing into the same objects the UI renders.
  function applyMergedStore(merged) {
    const streamingId = state.sendingConvId ? String(state.sendingConvId) : '';
    const activeMsgId = state.activeAssistantId ? String(state.activeAssistantId) : '';
    const prevById = new Map((state.conversations || []).map((c) => [String(c && c.id), c]));
    const nextConvs = [];
    for (const mc of merged.conversations || []) {
      const prev = prevById.get(String(mc && mc.id));
      const keepIdentity = prev && streamingId && String(prev.id) === streamingId;
      if (!prev || !keepIdentity) {
        nextConvs.push(mc);
        continue;
      }
      const prevMsgs = new Map((Array.isArray(prev.messages) ? prev.messages : []).map((m) => [String(m && m.id), m]));
      const nextMsgs = [];
      for (const mm of mc.messages || []) {
        const id = mm && mm.id != null ? String(mm.id) : '';
        const existing = id ? prevMsgs.get(id) : null;
        if (existing) {
          if (id === activeMsgId) {
            nextMsgs.push(existing);
          } else {
            for (const k of Object.keys(existing)) if (!(k in mm)) delete existing[k];
            Object.assign(existing, cloneStoreValue(mm));
            nextMsgs.push(existing);
          }
        } else {
          nextMsgs.push(mm);
        }
      }
      if (activeMsgId && !nextMsgs.some((m) => String(m && m.id) === activeMsgId)) {
        const live = prevMsgs.get(activeMsgId);
        if (live) nextMsgs.push(live);
      }
      for (const k of Object.keys(mc)) {
        if (k === 'messages') continue;
        prev[k] = cloneStoreValue(mc[k]);
      }
      prev.messages = nextMsgs;
      nextConvs.push(prev);
    }
    if (streamingId) {
      const prev = prevById.get(streamingId);
      if (prev && !nextConvs.some((c) => String(c && c.id) === streamingId)) nextConvs.push(prev);
    }

    state.settings = Object.assign({}, DEFAULT_SETTINGS, merged.settings || {});
    state.providers = Array.isArray(merged.providers) ? merged.providers : [];
    state.conversations = nextConvs;
    state.assistants = (Array.isArray(merged.assistants) ? merged.assistants : []).map(normalizeAssistant);
    state.memoryEntries = Array.isArray(merged.memoryEntries) ? merged.memoryEntries : [];
    state.profileFields = Array.isArray(merged.profileFields) ? merged.profileFields : [];
    normalizeMemoryStore();
    memCfg();
    webSearchCfg();
    compressionDefaults();
    normalizeCustomTemplates();
    for (const c of state.conversations) {
      if (!Array.isArray(c.messages)) c.messages = [];
      if (isDefaultTitle(c.title)) c.title = DEFAULT_TITLE;
      if (c.assistantId && !findAssistant(c.assistantId)) c.assistantId = '';
      if (!Array.isArray(c.contextOps)) c.contextOps = [];
      convCompression(c);
      convImageContext(c);
    }
    if (state.settings.activeAssistantId && !findAssistant(state.settings.activeAssistantId)) {
      state.settings.activeAssistantId = '';
    }
    const scoped = sortedConversations();
    if (!state.activeId || !scoped.some((c) => c.id === state.activeId)) {
      const target = scoped[0] || null;
      state.activeId = target ? target.id : null;
      if (state.activeId) localStorage.setItem('kelivo.activeId', state.activeId);
    }
    applyTheme();
    renderAll();
    if (state.ui.memoryUi) refreshMemoryUi();
    if (state.ui.assistantDetail) renderAssistantDetail();
  }

  function saveSoon(delay) {
    clearTimeout(saveTimer);
    state.storeDirty = true;
    state.localChangeSeq += 1;
    const d = typeof delay === 'number' ? delay : 500;
    // Cloud KV stores rate-limit writes per key; coalesce saves a bit longer there.
    saveTimer = setTimeout(saveNow, state.cloud ? Math.max(d, 1000) : d);
  }

  function noteSaveFailure() {
    state.storeDirty = true;
    /* offline saves will be retried on the next change */
    if (state.cloud && saveRetries < 3) {
      saveRetries += 1;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, 2500 * saveRetries);
    }
  }

  async function doSaveNow() {
    let epoch = memorySaveEpoch;
    let attempts = 0;
    try {
      while (true) {
        attempts += 1;
        const seqAtSend = state.localChangeSeq;
        const payload = storeSnapshotOf(state);
        payload._rev = state.storeRev;
        if (!state.cloud) payload.deviceId = state.deviceId;
        let res;
        try {
          res = await fetch('/api/store', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        } catch (err) {
          noteSaveFailure();
          return;
        }
        if (res.status === 423) {
          // Another device owns the generation lock: adopt its lock + latest store.
          let j = null;
          try { j = await res.json(); } catch (err) { j = null; }
          if (j && j.lock) state.remoteLock = j.lock;
          if (j && j.store) {
            const remote = storeSnapshotOf(j.store);
            state.storeRev = Number(j._rev) || Number(j.store._rev) || state.storeRev;
            state.syncedStore = remote;
            applyMergedStore(remote);
          }
          state.storeDirty = false;
          toast('另一台设备正在生成中，请稍候再发送');
          return;
        }
        if (res.status === 409) {
          let j = null;
          try { j = await res.json(); } catch (err) { j = null; }
          if (!j || !j.store || attempts > 6) {
            noteSaveFailure();
            return;
          }
          const remote = storeSnapshotOf(j.store);
          const base = state.syncedStore || remote;
          const localNow = storeSnapshotOf(state);
          const merged = mergeStores3(base, localNow, remote);
          state.storeRev = Number(j._rev) || Number(j.store._rev) || state.storeRev;
          state.syncedStore = remote;
          applyMergedStore(merged);
          continue;
        }
        if (!res.ok) {
          noteSaveFailure();
          return;
        }
        let j = null;
        try { j = await res.json(); } catch (err) { j = null; }
        if (j && j._rev !== undefined && j._rev !== null) state.storeRev = Number(j._rev) || state.storeRev;
        state.syncedStore = storeSnapshotOf(payload);
        saveRetries = 0;
        // A model tool may have changed memory while this save was in flight.
        if (epoch !== memorySaveEpoch) {
          epoch = memorySaveEpoch;
          continue;
        }
        if (state.localChangeSeq === seqAtSend) state.storeDirty = false;
        else if (!saveTimer) saveSoon(0);
        return;
      }
    } catch (err) {
      noteSaveFailure();
    }
  }

  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    state.storeDirty = true;
    state.localChangeSeq += 1;
    savingCount += 1;
    const task = storeSaveChain.catch(() => {}).then(doSaveNow);
    storeSaveChain = task.catch(() => {});
    return task.finally(() => {
      savingCount = Math.max(0, savingCount - 1);
    });
  }

  let storePolling = false;
  async function pollStoreFromServer() {
    if (storePolling || state.storeDirty || saveTimer || savingCount > 0) return false;
    if (state.sendingConvId || state.compressingConvId || state.creatingContinuationId) return false;
    if (!state.syncedStore) return false;
    storePolling = true;
    try {
      const res = await fetch('/api/store', { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      const rev = Number(data._rev) || 0;
      if (!rev || rev === state.storeRev) return false;
      if (state.storeDirty || saveTimer || savingCount > 0 || state.sendingConvId) return false;
      const remote = storeSnapshotOf(data);
      const base = state.syncedStore || remote;
      const local = storeSnapshotOf(state);
      const merged = mergeStores3(base, local, remote);
      state.storeRev = rev;
      state.syncedStore = remote;
      applyMergedStore(merged);
      if (!sameStoreValue(merged, remote)) saveSoon(0);
      return true;
    } catch (err) {
      return false;
    } finally {
      storePolling = false;
    }
  }

  // Live push channel: the server broadcasts "lock" when a device starts/stops
  // generating and "store" on every write, so other devices update instantly
  // instead of waiting for the polling interval.
  function connectLiveEvents() {
    if (state.cloud || typeof EventSource === 'undefined') return;
    let es;
    try {
      es = new EventSource('/api/events?deviceId=' + encodeURIComponent(state.deviceId));
    } catch (err) {
      return;
    }
    es.addEventListener('lock', (ev) => {
      let data = null;
      try { data = JSON.parse(ev.data); } catch (err) { data = null; }
      const lock = data && data.lock ? data.lock : null;
      const ours = !lock || String(lock.deviceId) === String(state.deviceId);
      state.remoteLock = ours ? null : lock;
      updateComposer();
      if (state.activeId) renderChat();
      pollStoreFromServer();
    });
    es.addEventListener('store', () => {
      pollStoreFromServer();
    });
  }

  // -------------------------------------------------------------------------
  // Theme
  // -------------------------------------------------------------------------

  function isDarkActive() {
    const t = state.settings.theme || 'system';
    return t === 'dark' || (t === 'system' && mqDark.matches);
  }

  function applyTheme() {
    document.documentElement.dataset.theme = isDarkActive() ? 'dark' : 'light';
  }

  mqDark.addEventListener('change', () => {
    if ((state.settings.theme || 'system') === 'system') {
      applyTheme();
      renderRail();
      if (state.ui.settings && state.ui.settings.section === 'prefs') renderSettingsModal();
    }
  });

  // -------------------------------------------------------------------------
  // Sidebar layout classes
  // -------------------------------------------------------------------------

  function syncSidebarClasses() {
    const narrow = isNarrow();
    elApp.classList.toggle('sidebar-collapsed', !narrow && state.ui.sidebarCollapsed);
    elApp.classList.toggle('sidebar-open', narrow && state.ui.sidebarOpen);
  }

  function toggleSidebar() {
    if (isNarrow()) state.ui.sidebarOpen = !state.ui.sidebarOpen;
    else state.ui.sidebarCollapsed = !state.ui.sidebarCollapsed;
    syncSidebarClasses();
    if (isNarrow() && state.ui.sidebarOpen) {
      // refresh list when opening the drawer
      renderConvList();
    }
  }

  // -------------------------------------------------------------------------
  // Rendering — rail
  // -------------------------------------------------------------------------

  function renderRail() {
    const dark = document.documentElement.dataset.theme === 'dark';
    elRail.innerHTML =
      `<div class="rail-logo" title="Kelivo">${logoSvg(26)}</div>` +
      `<button class="rail-btn active" type="button" data-action="focus-chat" title="对话">${icon('message-circle', 21)}</button>` +
      `<button class="rail-btn" type="button" data-action="new-chat" title="新建话题">${icon('square-pen', 20)}</button>` +
      `<button class="rail-btn" type="button" data-action="focus-search" title="搜索话题">${icon('search', 20)}</button>` +
      `<div class="rail-spacer"></div>` +
      `<button class="rail-btn" type="button" data-action="toggle-theme" title="切换主题">${dark ? icon('sun', 20) : icon('moon', 20)}</button>` +
      `<button class="rail-btn" type="button" data-action="open-settings" title="设置">${icon('settings', 20)}</button>`;
  }

  // -------------------------------------------------------------------------
  // Rendering — sidebar
  // -------------------------------------------------------------------------

  function assistantBarHtml() {
    const asst = assistantScope() ? findAssistant(assistantScope()) : null;
    const nm = asst ? (asst.name || '新助手').trim() || '新助手' : '默认助手';
    const count = scopedConversations().length;
    const avatar = asst
      ? `<span class="sa-avatar">${esc((nm.slice(0, 1) || '助').toUpperCase())}</span>`
      : `<span class="sa-avatar plain">${icon('bot', 17)}</span>`;
    return (
      `<button class="sidebar-assistant" type="button" data-action="pick-assistant" title="切换助手（每个助手拥有独立的话题）" aria-label="当前助手：${esc(nm)}，${count} 个话题，点击切换">` +
      avatar +
      `<span class="sa-meta">` +
      `<span class="sa-label">当前助手 · ${count} 个话题</span>` +
      `<span class="sa-name">${esc(nm)}</span>` +
      `</span>` +
      `<span class="sa-chevron">${icon('chevron-down', 16)}</span>` +
      `</button>`
    );
  }

  function renderSidebar() {
    elSidebar.innerHTML =
      `<div class="sidebar-head">` +
      `<div class="sidebar-brand">${logoSvg(24)}<span>Kelivo</span></div>` +
      `<button class="icon-btn" type="button" data-action="toggle-sidebar" title="收起侧边栏" aria-label="收起侧边栏">${icon('panel-left', 19)}</button>` +
      `</div>` +
      assistantBarHtml() +
      `<div class="sidebar-search">${icon('search', 16)}` +
      `<input id="convSearch" type="text" placeholder="搜索话题" autocomplete="off" spellcheck="false" value="${esc(state.ui.search)}" />` +
      `</div>` +
      `<button class="new-chat" type="button" data-action="new-chat">${icon('plus', 18)}<span>新建话题</span></button>` +
      `<div class="conv-list" id="convList"></div>` +
      `<div class="sidebar-foot">` +
      `<div class="foot-avatar">${icon('user', 16)}</div>` +
      `<div class="foot-meta">` +
      `<div class="foot-name">本地工作区</div>` +
      `<div class="foot-sub">${state.providers.length} 个提供商 · 数据仅保存在本机</div>` +
      `</div>` +
      `<button class="icon-btn" type="button" data-action="open-settings" title="设置" aria-label="设置">${icon('settings', 18)}</button>` +
      `</div>`;
    renderConvList();
  }

  function renderConvList() {
    const list = document.getElementById('convList');
    if (!list) return;
    const q = state.ui.search.trim().toLowerCase();
    const all = sortedConversations();
    const convs = q
      ? all.filter(
          (c) =>
            (c.title || '').toLowerCase().includes(q) ||
            (c.messages || []).some((m) => (m.content || '').toLowerCase().includes(q))
        )
      : all;

    if (!convs.length) {
      const asst = assistantScope() ? findAssistant(assistantScope()) : null;
      const who = asst ? `「${asst.name || '新助手'}」` : '默认助手';
      list.innerHTML = `<div class="conv-empty">${q ? '未找到相关话题' : `${esc(who)}还没有话题`}</div>`;
      return;
    }

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86400000;
    const startOfWeek = startOfToday - 6 * 86400000;
    const stamp = (c) => c.updatedAt || c.createdAt || 0;

    const groups = [
      { label: '置顶', items: convs.filter((c) => c.pinned) },
      { label: '今天', items: convs.filter((c) => !c.pinned && stamp(c) >= startOfToday) },
      { label: '昨天', items: convs.filter((c) => !c.pinned && stamp(c) >= startOfYesterday && stamp(c) < startOfToday) },
      { label: '最近 7 天', items: convs.filter((c) => !c.pinned && stamp(c) >= startOfWeek && stamp(c) < startOfYesterday) },
      { label: '更早', items: convs.filter((c) => !c.pinned && stamp(c) < startOfWeek) },
    ].filter((g) => g.items.length);

    list.innerHTML = groups
      .map(
        (g) =>
          `<div class="conv-group-label">${g.label}</div>` +
          g.items
            .map(
              (c) =>
                `<div class="conv-item${c.id === state.activeId ? ' active' : ''}" data-action="select-conv" data-id="${c.id}" role="button" tabindex="0">` +
                `<span class="conv-title">${esc(c.title || DEFAULT_TITLE)}</span>` +
                (c.pinned ? `<span class="conv-pin">${icon('pin', 13)}</span>` : '') +
                `<span class="conv-time">${fmtConvTime(stamp(c))}</span>` +
                `<button class="conv-more" type="button" data-action="conv-menu" data-id="${c.id}" title="更多" aria-label="更多">${icon('more-horizontal', 16)}</button>` +
                `</div>`
            )
            .join('')
      )
      .join('');
  }

  // -------------------------------------------------------------------------
  // Rendering — topbar
  // -------------------------------------------------------------------------

  function renderTopbar() {
    const conv = activeConv();
    const info = scopeModelInfo(conv);
    const title = conv ? conv.title || DEFAULT_TITLE : DEFAULT_TITLE;
    const asst = conv ? assistantOfConv(conv) : assistantScope() ? findAssistant(assistantScope()) : null;
    const sub = info ? `${asst ? asst.name + ' · ' : ''}${info.model} (${info.provider.name})` : '未配置模型';
    elTopbar.innerHTML =
      `<button class="icon-btn topbar-menu" type="button" data-action="toggle-sidebar" title="显示对话列表" aria-label="显示对话列表">${icon('menu', 21)}</button>` +
      `<div class="topbar-title-wrap">` +
      `<div class="topbar-title">${esc(title)}</div>` +
      `<div class="topbar-sub">${esc(sub)}</div>` +
      `</div>` +
      `<button class="icon-btn" type="button" data-action="open-system-prompt" title="系统提示词" aria-label="系统提示词">${icon('book-open', 19)}</button>` +
      `<button class="icon-btn" type="button" data-action="open-chat-menu" title="对话菜单 · 压缩上下文与图片" aria-label="对话菜单">${icon('more-horizontal', 19)}</button>` +
      `<button class="icon-btn" type="button" data-action="new-chat" title="新建话题" aria-label="新建话题">${icon('circle-plus', 21)}</button>`;
  }

  // -------------------------------------------------------------------------
  // Rendering — chat
  // -------------------------------------------------------------------------

  function welcomeHtml() {
    const hasModel = state.providers.some((p) => p.models && p.models.length);
    const note = hasModel
      ? ''
      : `<div class="welcome-note">${icon('info', 17)}<div>还没有配置模型提供商——添加你自己的 API 密钥即可开始聊天。 <button type="button" data-action="open-settings">打开设置</button></div></div>`;
    const scopeAsst = assistantScope() ? findAssistant(assistantScope()) : null;
    const intro = scopeAsst
      ? `正在与「${esc((scopeAsst.name || '新助手').trim() || '新助手')}」对话——它的话题、提示词、模型和权限都是独立的。`
      : '一个客户端，接入所有模型。用你自己的 API 提供商聊天——对话数据只保存在本机。';
    return (
      `<div class="welcome">` +
      `<div class="welcome-logo">${logoSvg(46)}</div>` +
      `<h2>今天想让我帮你做点什么？</h2>` +
      `<p>${intro}</p>` +
      note +
      `<div class="suggestions">` +
      SUGGESTIONS.map(
        (s) =>
          `<button class="suggestion" type="button" data-action="suggestion" data-prompt="${esc(s.prompt)}">` +
          `<span class="s-title">${s.title}</span>` +
          `<span class="s-sub">${esc(s.sub)}</span>` +
          `</button>`
      ).join('') +
      `</div>` +
      `</div>`
    );
  }

  function userHtml(m) {
    const imgs = Array.isArray(m.images) ? m.images.filter((im) => im && im.id) : [];
    const gallery = imgs.length
      ? `<div class="msg-images${imgs.length === 1 ? ' single' : ''}">` +
        imgs
          .map((im) => {
            const src = `/api/uploads/${encodeURIComponent(im.id)}`;
            return (
              `<button class="msg-img-btn" type="button" data-action="view-image" data-src="${esc(src)}" data-name="${esc(im.name || '图片')}" title="${esc(im.name || '点击查看大图')}">` +
              `<img src="${esc(src)}" alt="${esc(im.name || '图片')}" loading="lazy" />` +
              `</button>`
            );
          })
          .join('') +
        `</div>`
      : '';
    const bubble = m.content ? `<div class="bubble-user">${esc(m.content)}</div>` : '';
    return (
      `<article class="msg msg-user" data-mid="${m.id}">` +
      `<div class="msg-head">` +
      `<div class="meta-text"><div class="meta-name">你</div><div class="meta-time">${fmtClock(m.createdAt)}</div></div>` +
      `<div class="avatar user">${icon('user', 15)}</div>` +
      `</div>` +
      `<div class="user-stack">${gallery}${bubble}</div>` +
      `<div class="msg-actions">` +
      (m.content
        ? `<button class="act-btn" type="button" data-action="copy-message" data-mid="${m.id}" title="复制">${icon('copy', 16)}</button>`
        : '') +
      `<button class="act-btn" type="button" data-action="edit-message" data-mid="${m.id}" title="编辑">${icon('pencil', 16)}</button>` +
      `<button class="act-btn" type="button" data-action="delete-message" data-mid="${m.id}" title="删除">${icon('trash', 16)}</button>` +
      `</div>` +
      `</article>`
    );
  }

  // -------------------------------------------------------------------------
  // Token & context usage statistics
  // -------------------------------------------------------------------------

  // Rough heuristic: ~4 chars per token for latin text, ~1.6 for CJK-ish content.
  function estimateTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    const cjk = (s.match(/[\u3000-\u9fff\uf900-\ufaff]/g) || []).length;
    const rest = s.length - cjk;
    return Math.max(1, Math.round(cjk / 1.6 + rest / 4));
  }

  // Rough per-image token estimate: area / 750 (Claude-style), clamped.
  function estimateImageTokens(images) {
    let sum = 0;
    for (const im of images || []) {
      const w = Number(im && im.width) || 0;
      const h = Number(im && im.height) || 0;
      sum += w > 0 && h > 0 ? Math.min(1600, Math.max(120, Math.round((w * h) / 750))) : 1000;
    }
    return sum;
  }

  function fmtTok(n) {
    n = Math.max(0, Math.round(Number(n) || 0));
    if (n >= 1000000) {
      const v = n / 1000000;
      return (v >= 100 ? v.toFixed(0) : v.toFixed(1)).replace(/\.0$/, '') + 'M';
    }
    if (n >= 1000) {
      const v = n / 1000;
      return (v >= 100 ? v.toFixed(0) : v.toFixed(1)).replace(/\.0$/, '') + 'k';
    }
    return String(n);
  }

  function fmtInt(n) {
    return Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');
  }

  function fmtPercent(part, total) {
    if (!total || total <= 0) return '0%';
    const p = (100 * part) / total;
    if (p > 0 && p < 0.05) return '<0.1%';
    return `${p.toFixed(1)}%`;
  }

  function fnv1a(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function ctxSignature(system, outgoing) {
    // Feed section by section to avoid building one giant intermediate string.
    let h = 2166136261 >>> 0;
    let len = 0;
    const feed = (s) => {
      len += s.length;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
    };
    feed(String(system || ''));
    feed('\u0000');
    for (const m of outgoing || []) {
      feed(m.role);
      feed('\u0001');
      feed(String(m.content || ''));
      feed('\u0000');
    }
    return `${len}:${(h >>> 0).toString(36)}`;
  }

  const CONTEXT_PALETTE = {
    user: '#3b82f6',
    assistant: '#6366f1',
    presets: '#0ea5e9',
    system: '#8e8e93',
    tools: '#f59e0b',
    memory: '#14b8a6',
    draft: '#a855f7',
  };

  // Mirrors the message list that runCompletion actually sends upstream.
  // `skipStreaming` drops the in-flight assistant placeholder, `excludeId`
  // drops one specific message (used to validate a reply's measured prompt).
  function buildOutgoingForConv(conv, asst, opts) {
    const options = opts || {};
    const msgs = contextMessages(conv);
    let raw = [];
    for (const m of msgs) {
      if (!m) continue;
      if (options.excludeId && m.id === options.excludeId) continue;
      if (options.skipStreaming && m.id === state.activeAssistantId) continue;
      if (m.error) continue;
      if ((m.role === 'user' || m.role === 'assistant') && (m.content || (m.role === 'user' && Array.isArray(m.images) && m.images.length))) raw.push(m);
    }
    const total = raw.length;
    let history = raw;
    const limit = asst && asst.contextCountEnabled ? Math.floor(Number(asst.contextCount) || 0) : 0;
    if (limit > 0 && history.length > limit) history = history.slice(-Math.max(1, limit));
    const dropped = total - history.length;
    const imgPlan = computeImageSendPlan(conv, history);

    let presetsTokens = 0;
    let userTokens = 0;
    let assistantTokens = 0;
    let userCount = 0;
    let assistantCount = 0;
    const outgoing = [];
    if (asst) {
      for (const p of asst.presets || []) {
        if (p && p.content) {
          const content = String(p.content);
          outgoing.push({ role: p.role === 'assistant' ? 'assistant' : 'user', content });
          presetsTokens += estimateTokens(content);
        }
      }
    }
    for (const m of history) {
      let content = m.content;
      if (asst) {
        content = applyChatTemplate(asst.chatTemplate, content, m.role);
        if (asst.promptAddTime && m.role === 'user') {
          const p = nowParts();
          content += `\n\n[当前时间：${asst.promptIsoTime ? p.iso : p.datetime}]`;
        }
      }
      const outMsg = { role: m.role, content };
      if (m.role === 'assistant' && Array.isArray(m.serverToolCalls) && m.serverToolCalls.length) {
        outMsg.server_tool_calls = m.serverToolCalls;
      }
      let keptImgs = [];
      if (m.role === 'user' && Array.isArray(m.images) && m.images.length) {
        const pol = imgPlan.byMsg.get(String(m.id));
        keptImgs = pol ? pol.kept : m.images.filter((im) => im && im.id);
        const droppedImgs = pol ? pol.dropped : [];
        const refs = keptImgs.filter((im) => im && im.id).map((im) => ({ id: im.id, mime: im.mime || '' }));
        if (refs.length) outMsg.images = refs;
        if (droppedImgs.length) {
          const notes = droppedImgs
            .map((im) =>
              imgPlan.allowRecall
                ? `[图片 ${im.id} 未随本轮发送，可用 view_image 回读]`
                : `[图片 ${im.id} 未随本轮发送]`
            )
            .join('\n');
          content = content ? `${content}\n\n${notes}` : notes;
          outMsg.content = content;
        }
      }
      outgoing.push(outMsg);
      const t = estimateTokens(content) + (keptImgs.length ? estimateImageTokens(keptImgs) : 0);
      if (m.role === 'user') {
        userTokens += t;
        userCount++;
      } else {
        assistantTokens += t;
        assistantCount++;
      }
    }
    return {
      outgoing,
      presetsTokens,
      userTokens,
      assistantTokens,
      userCount,
      assistantCount,
      dropped,
      total,
      limit,
      historyCount: history.length,
    };
  }

  // Stable fingerprint of everything that shapes the request *except* the
  // message list: prompts, memory injection, templates, model, tools. Volatile
  // pieces (current time) are represented by flags so calibration survives the
  // clock moving forward between requests.
  function contextFingerprint(conv, asst, info) {
    const base = asst ? asst.systemPrompt || '' : state.settings.systemPrompt || '';
    let memText = '';
    let legacyText = '';
    if (asst && (asst.memoryEnabled || asst.memoryRecall)) {
      const rulesText = memoryRulesText(asst);
      if (!memCfg().legacyMode) memText = [rulesText, buildMemoryInjectionParts(asst, conv).text].filter(Boolean).join('\n');
      legacyText = (asst.memories || [])
        .filter((m) => m && String(m.content || '').trim())
        .map((m) => String(m.content).trim())
        .join('\n');
    }
    return [
      base,
      state.settings.nickname || '',
      asst ? asst.id : '-',
      asst ? asst.name || '' : '',
      asst ? asst.chatTemplate || '' : '',
      asst && asst.promptAddTime ? (asst.promptIsoTime ? 't-iso' : 't-local') : '',
      asst && asst.contextCountEnabled ? String(Number(asst.contextCount) || 0) : '',
      asst && asst.tools && asst.tools.time ? 'time' : '',
      asst && asst.memoryEnabled ? 'mem' : '',
      asst && asst.memoryEnabled && asst.useUserProfile === false ? 'noprof' : '',
      memCfg().legacyMode ? 'legacy' : '',
      String(memCfg().injectMaxItems || 10),
      memText,
      legacyText,
      (() => {
        const w = webSearchCfg();
        return [w.search.enabled ? w.search.mode : '', w.fetch.enabled ? w.fetch.mode : '', w.search.enabled || w.fetch.enabled ? w.provider : '', w.search.enabled || w.fetch.enabled ? w.resultSize : ''].join('|');
      })(),
      activeContextState(conv).summary,
      JSON.stringify(convImageContext(conv)),
      info ? info.model || '' : '',
      info && info.provider ? info.provider.id || '' : '',
    ].join('\u0001');
  }

  // Raw (un-templated) outgoing list used only for signature comparison.
  function contextSigList(conv, asst, opts) {
    const options = opts || {};
    const msgs = contextMessages(conv);
    let raw = [];
    for (const m of msgs) {
      if (!m) continue;
      if (options.excludeId && m.id === options.excludeId) continue;
      if (options.skipStreaming && m.id === state.activeAssistantId) continue;
      if (m.error) continue;
      if ((m.role === 'user' || m.role === 'assistant') && (m.content || (m.role === 'user' && Array.isArray(m.images) && m.images.length))) raw.push(m);
    }
    const limit = asst && asst.contextCountEnabled ? Math.floor(Number(asst.contextCount) || 0) : 0;
    if (limit > 0 && raw.length > limit) raw = raw.slice(-Math.max(1, limit));
    const imgPlan = computeImageSendPlan(conv, raw);
    const list = [];
    if (asst) {
      for (const p of asst.presets || []) {
        if (p && p.content) list.push({ role: p.role === 'assistant' ? 'assistant' : 'user', content: String(p.content) });
      }
    }
    for (const m of raw) {
      let imgKey = '';
      if (m.role === 'user' && Array.isArray(m.images) && m.images.length) {
        const pol = imgPlan.byMsg.get(String(m.id));
        const keptIds = pol ? pol.kept.map((im) => im.id) : m.images.map((im) => (im && im.id) || '');
        const droppedIds = pol ? pol.dropped.map((im) => im.id) : [];
        imgKey = `\u0002img:${keptIds.join(',')}\u0002drop:${droppedIds.join(',')}`;
      }
      list.push({ role: m.role, content: String(m.content || '') + imgKey });
    }
    return list;
  }

  // Context-window lookup: explicit per-model override first, then a small
  // family guess so the panel is useful without configuring every model.
  function inferContextWindow(model) {
    const m = String(model || '').toLowerCase().trim();
    const rules = [
      [/gemini|gemma/, 1048576],
      [/claude/, 200000],
      [/kimi|moonshot/, 256000],
      [/grok/, 256000],
      [/deepseek/, 128000],
      [/qwen|qwq/, 131072],
      [/glm|chatglm/, 131072],
      [/gpt-4\.1/, 1047576],
      [/gpt-5/, 400000],
      [/gpt-4o|gpt-4-turbo|gpt-4/, 128000],
      [/gpt-3\.5/, 16385],
      [/(^|[^a-z])o[1-4]([^a-z0-9]|$)/, 200000],
      [/llama/, 131072],
      [/mistral|mixtral|devstral|magistral/, 32768],
    ];
    for (const [re, tokens] of rules) {
      if (re.test(m)) return { tokens, source: 'inferred' };
    }
    return { tokens: 128000, source: 'default' };
  }

  function resolveContextWindow(info) {
    if (!info || !info.provider) return null;
    const p = info.provider;
    const overrides = p.modelContextWindows && typeof p.modelContextWindows === 'object' ? p.modelContextWindows : null;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, info.model)) {
      const v = Number(overrides[info.model]);
      if (Number.isFinite(v) && v > 0) return { tokens: Math.round(v), source: 'custom' };
    }
    return inferContextWindow(info.model);
  }

  function contextWindowSourceLabel(source) {
    return source === 'custom' ? '自定义' : source === 'inferred' ? '按模型估算' : '默认值';
  }

  let ctxBaseCache = { key: '', snap: null };

  function contextCacheKey(conv) {
    const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
    const asst = conv ? assistantOfConv(conv) : assistantScope() ? findAssistant(assistantScope()) : null;
    const info = conv ? resolveModel(conv) : scopeModelInfo(null);
    const clockBucket = asst && asst.tools && asst.tools.time ? Math.floor(Date.now() / 60000) : 0;
    return [
      conv ? conv.id : '__new__',
      msgs.length,
      conv ? conv.updatedAt || 0 : 0,
      msgs.length ? msgs[msgs.length - 1].id : '',
      clockBucket,
      contextFingerprint(conv, asst, info),
    ].join('|');
  }

  function computeContextBase(conv) {
    const isNew = !conv;
    const effConv = conv || { id: '__new__', assistantId: assistantScope(), messages: [], providerId: '', model: '' };
    const asst = isNew ? (assistantScope() ? findAssistant(assistantScope()) : null) : assistantOfConv(conv);
    const info = isNew ? scopeModelInfo(null) : resolveModel(conv);
    const modelInfo = info ? { model: info.model, provider: info.provider } : { model: '', provider: null };
    const sys = buildSystemPartsForConv(effConv, asst, modelInfo);
    const full = buildOutgoingForConv(effConv, asst, { skipStreaming: true });

    const est = {
      system: estimateTokens(sys.base),
      tools: estimateTokens(sys.tools),
      memory: estimateTokens(sys.memory),
      memoryProfile: Math.min(estimateTokens(sys.memoryProfile), estimateTokens(sys.memory)),
      user: full.userTokens,
      assistant: full.assistantTokens,
      presets: full.presetsTokens,
      draft: 0,
    };
    const estimatedBase = est.system + est.tools + est.memory + est.user + est.assistant + est.presets;

    // Can the last reply calibrate the base context? Only when its stored
    // request signature matches the context that would be sent right before it.
    let measuredPrompt = null;
    let lastUsage = null;
    let lastAsst = null;
    const msgs = effConv.messages;
    if (msgs.length) {
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m && m.role === 'assistant' && m.usage && Number.isFinite(Number(m.usage.prompt_tokens)) && Number(m.usage.prompt_tokens) > 0) {
          lastUsage = m.usage;
          lastAsst = m;
          break;
        }
      }
      if (lastAsst && lastAsst.ctxSig) {
        const fp = contextFingerprint(effConv, asst, info);
        const preList = contextSigList(effConv, asst, { skipStreaming: true, excludeId: lastAsst.id });
        const preSig = ctxSignature(fp, preList);
        if (preSig === lastAsst.ctxSig) measuredPrompt = Math.round(Number(lastAsst.usage.prompt_tokens));
      }
    }

    let usedBase = estimatedBase;
    let stateName = 'estimated';
    let scale = 1;
    if (measuredPrompt != null) {
      // Context after the reply = measured prompt + this reply's content
      // (reasoning is not resent). Scale every bucket to that measured total.
      const replyTokens = estimateTokens(lastAsst.content || '');
      const measuredTotal = measuredPrompt + replyTokens;
      scale = estimatedBase > 0 ? measuredTotal / estimatedBase : 0;
      usedBase = measuredTotal;
      if (estimatedBase <= 0) {
        est.system = measuredTotal;
        scale = 1;
      }
      stateName = Math.abs(measuredTotal - estimatedBase) < 0.5 ? 'exact' : 'calibrated';
    }

    const scaled = { draft: 0 };
    if (stateName === 'estimated') {
      Object.assign(scaled, est);
    } else {
      const keys = ['system', 'tools', 'memory', 'user', 'assistant', 'presets'];
      let acc = 0;
      let largestKey = 'system';
      for (const k of keys) {
        scaled[k] = Math.round(est[k] * scale);
        if (est[k] > (est[largestKey] || 0)) largestKey = k;
        acc += scaled[k];
      }
      // Make the parts add up exactly to the measured total.
      scaled[largestKey] = Math.max(0, scaled[largestKey] + (usedBase - acc));
      scaled.memoryProfile = est.memory > 0 ? Math.min(scaled.memory, Math.round(est.memoryProfile * scale)) : 0;
    }

    const windowInfo = resolveContextWindow(info);
    return {
      buckets: scaled,
      estimated: est,
      estimatedBase,
      usedBase,
      stateName,
      measuredPrompt,
      lastUsage,
      window: windowInfo ? windowInfo.tokens : null,
      windowSource: windowInfo ? windowInfo.source : '',
      model: info ? info.model : '',
      providerId: info ? info.provider.id : '',
      providerName: info ? info.provider.name || '' : '',
      dropped: full.dropped,
      limit: full.limit,
      totalHistory: full.total,
      userCount: full.userCount,
      assistantCount: full.assistantCount,
      toolsEnabled: !!(asst && asst.tools && asst.tools.time),
      memoryEnabled: !!(asst && asst.memoryEnabled),
      hasModel: !!info,
    };
  }

  function getContextBase(conv) {
    const key = contextCacheKey(conv);
    if (ctxBaseCache.key === key && ctxBaseCache.snap) return ctxBaseCache.snap;
    const snap = computeContextBase(conv);
    ctxBaseCache = { key, snap };
    return snap;
  }

  function invalidateContextCache() {
    ctxBaseCache = { key: '', snap: null };
  }

  function contextSnapshot(conv) {
    const base = getContextBase(conv);
    const isActiveView = !conv || conv.id === state.activeId;
    const draftText = isActiveView ? elComposerInput.value || '' : '';
    const draftTokens = draftText.trim() ? estimateTokens(draftText) : 0;
    const buckets = Object.assign({}, base.buckets, { draft: draftTokens });
    const used = base.usedBase + draftTokens;
    let stateName = base.stateName;
    if (draftTokens > 0 && stateName === 'exact') stateName = 'calibrated';
    const window = base.window;
    return Object.assign({}, base, {
      buckets,
      used,
      draftTokens,
      draftText,
      stateName,
      ratio: window && window > 0 ? used / window : null,
      free: window && window > 0 ? Math.max(0, window - used) : 0,
    });
  }

  function contextStateLabel(snap) {
    if (!snap) return '暂无数据';
    if (snap.stateName === 'exact') return '精确（来自上次回复）';
    if (snap.stateName === 'calibrated') {
      return snap.draftTokens > 0 ? '已校准，含草稿估算' : '总量精确，分项按比例估算';
    }
    return snap.draftTokens > 0 ? '估算（含草稿）' : '估算（按字符数）';
  }

  function contextSummaryText(snap) {
    if (!snap) return '—';
    if (!snap.window) return `已用 ${fmtInt(snap.used)} tokens`;
    const raw = (snap.used / snap.window) * 100;
    const pct = snap.used > 0 && raw < 10 ? raw.toFixed(1) : String(Math.round(raw));
    return `已用 ${fmtInt(snap.used)} / ${fmtTok(snap.window)} (${pct}%)`;
  }

  function contextPillTone(ratio) {
    if (ratio == null) return 'idle';
    if (ratio >= 0.95) return 'danger';
    if (ratio >= 0.8) return 'warn';
    return 'ok';
  }

  function updateContextPill() {
    if (!elCtxBtn) return;
    const show = state.settings.showTokenStats !== false;
    const conv = activeConv();
    const info = conv ? resolveModel(conv) : scopeModelInfo(null);
    if (!show || !info) {
      elCtxBtn.hidden = true;
      const openPop = $('.ctx-popover');
      if (openPop && !show) openPop.remove();
      return;
    }
    elCtxBtn.hidden = false;
    const snap = contextSnapshot(conv);
    const r = snap.ratio == null ? 0 : Math.max(0, Math.min(1, snap.ratio));
    const C = 2 * Math.PI * 9;
    const tone = contextPillTone(snap.ratio);
    const pctNum = (snap.ratio || 0) * 100;
    const pctText = snap.window
      ? snap.used > 0 && pctNum < 1
        ? '<1%'
        : `${snap.used > 0 && pctNum < 10 ? pctNum.toFixed(1) : Math.round(pctNum)}%`
      : fmtTok(snap.used);
    elCtxBtn.className = `ctx-pill tone-${tone}`;
    elCtxBtn.innerHTML =
      `<svg class="ctx-ring" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">` +
      `<circle class="ctx-ring-track" cx="12" cy="12" r="9"></circle>` +
      `<circle class="ctx-ring-bar" cx="12" cy="12" r="9" stroke-dasharray="${(r * C).toFixed(2)} ${C.toFixed(2)}"></circle>` +
      `</svg>` +
      `<span class="ctx-pill-label">上下文</span>` +
      `<span class="ctx-pill-pct">${esc(pctText)}</span>`;
    elCtxBtn.title = snap.window
      ? `上下文用量：${contextSummaryText(snap)} · ${contextStateLabel(snap)}`
      : `上下文已用 ${fmtInt(snap.used)} tokens（${contextStateLabel(snap)}）`;
    elCtxBtn.setAttribute('aria-label', elCtxBtn.title);
    // Keep an open popover in sync while the draft or conversation changes.
    const pop = $('.ctx-popover');
    if (pop) renderContextPopover(pop, snap);
  }

  function contextRowsHtml(snap) {
    const b = snap.buckets;
    const window = snap.window;
    const rows = [];
    const add = (key, label, tokens, sub) => {
      const pct = window && window > 0 ? fmtPercent(tokens, window) : '';
      rows.push(
        `<div class="ctx-row${tokens === 0 ? ' is-zero' : ''}" data-bucket="${key}">` +
          `<div class="ctx-row-main"><span class="ctx-dot" style="background:${CONTEXT_PALETTE[key] || '#8e8e93'}"></span>` +
          `<span class="ctx-row-label">${esc(label)}${sub ? `<span class="ctx-row-sub">${esc(sub)}</span>` : ''}</span></div>` +
          `<div class="ctx-row-vals"><span class="ctx-row-count" title="${esc(fmtInt(tokens))} tokens">${fmtInt(tokens)}</span>` +
          `${pct ? `<span class="ctx-row-pct">${pct}</span>` : ''}</div>` +
        `</div>`
      );
    };
    add('system', '系统提示词', b.system || 0);
    {
      const w = webSearchCfg();
      const webBits = [];
      if (w.search.enabled && w.search.mode === 'local') webBits.push('search_web');
      if (w.fetch.enabled && w.fetch.mode === 'local') webBits.push('kelivo_fetch');
      const toolBits = [];
      if (snap.toolsEnabled || (b.tools || 0) > 0) toolBits.push('时间/内置');
      if (webBits.length) toolBits.push(`网页工具 ${webBits.join('、')}`);
      const sub = toolBits.length ? toolBits.join(' · ') : '未启用';
      add('tools', '工具', b.tools || 0, sub);
    }
    const memSub = b.memory > 0
      ? `用户画像 ${fmtInt(b.memoryProfile || 0)} · 长期记忆 ${fmtInt(Math.max(0, (b.memory || 0) - (b.memoryProfile || 0)))}`
      : snap.memoryEnabled
        ? '暂无记忆内容'
        : '未启用';
    add('memory', '记忆', b.memory || 0, memSub);
    add('user', '用户消息', b.user || 0, snap.userCount >= 0 ? `${snap.userCount} 条` : '');
    add('assistant', '助手回复', b.assistant || 0, `${snap.assistantCount} 条`);
    if ((b.presets || 0) > 0) add('presets', '预设消息', b.presets || 0);
    if ((b.draft || 0) > 0) add('draft', '草稿', b.draft || 0, '输入框中的文字');
    if (window && window > 0) {
      rows.push(
        `<div class="ctx-row ctx-row-free" data-bucket="freeSpace">` +
          `<div class="ctx-row-main"><span class="ctx-dot ctx-dot-free"></span><span class="ctx-row-label">剩余空间</span></div>` +
          `<div class="ctx-row-vals"><span class="ctx-row-count" title="${esc(fmtInt(snap.free))} tokens">${fmtInt(snap.free)}</span>` +
          `<span class="ctx-row-pct">${fmtPercent(snap.free, window)}</span></div>` +
        `</div>`
      );
    }
    return rows.join('');
  }

  function contextBarHtml(snap) {
    const b = snap.buckets;
    const order = ['user', 'assistant', 'presets', 'system', 'tools', 'memory', 'draft'];
    const seg = (k) => {
      const v = Math.max(0, Number(b[k] || 0));
      if (v <= 0) return '';
      return `<span class="ctx-seg" data-bucket="${k}" style="background:${CONTEXT_PALETTE[k]};flex:${v} 1 0" title="${esc(k)} ${fmtInt(v)}"></span>`;
    };
    const usedSum = order.reduce((acc, k) => acc + Math.max(0, Number(b[k] || 0)), 0);
    const window = snap.window && snap.window > 0 ? snap.window : 0;
    // The bar spans the full context window: the filled part is used tokens
    // (segments keep their token proportions) and the rest of the track is
    // free space, matching the "剩余空间" legend row. Without a window we fall
    // back to showing the used composition across the whole bar.
    const total = window > 0 ? Math.max(window, usedSum) : usedSum;
    if (total <= 0) {
      return `<div class="ctx-bar" role="img" aria-label="上下文分布：尚未使用"><div class="ctx-bar-fill" style="width:0%"></div></div>`;
    }
    const fillPct = Math.max(0, Math.min(100, (usedSum / total) * 100));
    const freePct = Math.max(0, total - usedSum);
    return (
      `<div class="ctx-bar" role="img" aria-label="上下文分布：已用 ${esc(fmtPercent(usedSum, total))}，剩余 ${esc(fmtPercent(freePct, total))}">` +
      `<div class="ctx-bar-fill" style="width:${fillPct.toFixed(2)}%">` +
      order.map(seg).join('') +
      `</div></div>`
    );
  }

  function renderContextPopover(el, providedSnap) {
    const conv = activeConv();
    const snap = providedSnap || contextSnapshot(conv);
    const last = snap.lastUsage;
    const ctxProvider = state.providers.find((x) => x.id === snap.providerId) || null;
    const ctxBrand = resolveBrand(snap.model, ctxProvider);
    let html =
      `<div class="ctx-head">` +
      `<div class="ctx-head-main">` +
      `<div class="ctx-title-row"><span class="ctx-title">上下文窗口</span><span class="ctx-summary">${esc(contextSummaryText(snap))}</span></div>` +
      `<div class="ctx-state-row"><span class="ctx-state">${esc(contextStateLabel(snap))}</span></div>` +
      `</div>` +
      `<button class="ctx-icon-btn" type="button" data-action="ctx-refresh" title="重新统计" aria-label="重新统计">${icon('rotate-cw', 15)}</button>` +
      `</div>` +
      `<div class="ctx-model-line">${brandIconHtml(ctxBrand, 13)}<span class="ctx-model-name">${esc(snap.model || '未选择模型')}</span>${snap.providerName ? `<span class="ctx-model-prov"> · ${esc(snap.providerName)}</span>` : ''}</div>` +
      contextBarHtml(snap) +
      `<div class="ctx-legend">${contextRowsHtml(snap)}</div>` +
      `<div class="ctx-divider"></div>` +
      `<div class="ctx-info">` +
      `<div class="ctx-info-row"><span>上下文窗口</span><span class="ctx-info-val">${snap.window ? `${fmtInt(snap.window)} tokens <span class="ctx-tag">${esc(contextWindowSourceLabel(snap.windowSource))}</span>` : '未设置'}</span></div>` +
      (snap.measuredPrompt != null
        ? `<div class="ctx-info-row"><span>上次实际输入</span><span class="ctx-info-val">${fmtInt(snap.measuredPrompt)} tokens${last && last.cached_tokens > 0 ? ` · 缓存命中 ${fmtPercent(last.cached_tokens, snap.measuredPrompt)}` : ''}</span></div>`
        : '') +
      (last && (last.prompt_tokens != null || last.completion_tokens != null)
        ? `<div class="ctx-info-row"><span>上次回复</span><span class="ctx-info-val">↑ ${fmtInt(last.prompt_tokens || 0)} · ↓ ${fmtInt(last.completion_tokens || 0)}${last.reasoning_tokens > 0 ? ` · 思考 ${fmtInt(last.reasoning_tokens)}` : ''}</span></div>`
        : '') +
      (snap.dropped > 0
        ? `<div class="ctx-info-row"><span>较早消息</span><span class="ctx-info-val">已忽略 ${snap.dropped} 条（上限 ${snap.limit} 条）</span></div>`
        : '') +
      (() => {
        const st = activeContextState(conv);
        if (!st.ops.length) return '';
        const bits = [];
        if (st.compressedCount) bits.push(`已折叠 ${st.compressedCount} 条消息`);
        if (st.summary) bits.push(`摘要约 ${fmtInt(estimateTokens(st.summary))} tokens`);
        return `<div class="ctx-info-row"><span>上下文压缩</span><span class="ctx-info-val">${esc(bits.join(' · ') || '已记录清空')}</span></div>`;
      })() +
      `</div>` +
      `<div class="ctx-actions">` +
      `<button class="ctx-action-row" type="button" data-action="ctx-set-window">${icon('sliders', 15)}<span>设置上下文窗口…</span>${icon('chevron-right', 15)}</button>` +
      `</div>`;
    el.innerHTML = html;
    // Re-position after content height changes.
    if (el.dataset.anchor) {
      const anchor = document.getElementById(el.dataset.anchor);
      if (anchor) positionPopover(el, anchor.getBoundingClientRect(), 'above-right');
    }
  }

  function openContextPopover(anchor) {
    if ($$('.ctx-popover').length) {
      closePopovers();
      return;
    }
    closePopovers();
    const conv = activeConv();
    const info = conv ? resolveModel(conv) : scopeModelInfo(null);
    if (!info) {
      toast('还没有可用模型，请先在设置中添加');
      return;
    }
    const el = document.createElement('div');
    el.className = 'popover ctx-popover';
    el.dataset.anchor = anchor.id || '';
    document.body.appendChild(el);
    renderContextPopover(el, contextSnapshot(conv));
    positionPopover(el, anchor.getBoundingClientRect(), 'above-right');
  }

  function openContextWindowDialog() {
    const conv = activeConv();
    const info = conv ? resolveModel(conv) : scopeModelInfo(null);
    if (!info) {
      toast('还没有可用模型');
      return;
    }
    const cur = resolveContextWindow(info);
    const presets = [32768, 65536, 128000, 200000, 262144, 1048576];
    const wrap = openDialog(
      `<h3>设置上下文窗口</h3>` +
        `<p>为模型 <b>${esc(info.model)}</b>（${esc(info.provider.name || info.provider.id)}）指定上下文上限。它只影响上下文统计和占用百分比，不会改变请求内容。</p>` +
        `<div class="ctx-win-input-row"><input class="dialog-input" id="ctxWindowInput" type="number" min="1024" step="1024" value="${cur ? cur.tokens : 128000}" />` +
        `<span class="ctx-win-unit">tokens</span></div>` +
        `<div class="ctx-win-presets">` +
        presets.map((v) => `<button class="ctx-win-chip" type="button" data-ctx-win="${v}">${fmtTok(v)}</button>`).join('') +
        `</div>` +
        `<div class="dialog-actions">` +
        `<button class="btn-ghost" type="button" data-dialog="cancel">取消</button>` +
        (cur && cur.source === 'custom' ? `<button class="btn-ghost" type="button" data-dialog="reset">恢复默认</button>` : '') +
        `<button class="btn-primary" type="button" data-dialog="ok">保存</button>` +
        `</div>`,
      () => {}
    );
    const input = wrap.querySelector('#ctxWindowInput');
    const close = () => wrap.remove();
    wrap.addEventListener('mousedown', (e) => {
      if (e.target === wrap) close();
    });
    wrap.querySelectorAll('[data-ctx-win]').forEach((btn) => {
      btn.addEventListener('click', () => {
        input.value = btn.dataset.ctxWin;
        input.focus();
      });
    });
    const save = (value) => {
      const p = state.providers.find((x) => x.id === info.provider.id);
      if (!p) return;
      if (value == null) {
        if (p.modelContextWindows) {
          delete p.modelContextWindows[info.model];
          if (!Object.keys(p.modelContextWindows).length) delete p.modelContextWindows;
        }
      } else {
        if (!p.modelContextWindows || typeof p.modelContextWindows !== 'object') p.modelContextWindows = {};
        p.modelContextWindows[info.model] = value;
      }
      invalidateContextCache();
      saveSoon(200);
      close();
      updateContextPill();
      const pop = $('.ctx-popover');
      if (pop) renderContextPopover(pop);
      toast(value == null ? '已恢复默认上下文窗口' : `上下文窗口已设为 ${fmtInt(value)} tokens`);
    };
    wrap.querySelector('[data-dialog="cancel"]').addEventListener('click', close);
    const reset = wrap.querySelector('[data-dialog="reset"]');
    if (reset) reset.addEventListener('click', () => save(null));
    wrap.querySelector('[data-dialog="ok"]').addEventListener('click', () => {
      const raw = Number(input.value);
      if (!Number.isFinite(raw) || raw < 1024) {
        toast('请输入不小于 1024 的整数');
        input.focus();
        return;
      }
      save(Math.round(raw));
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        wrap.querySelector('[data-dialog="ok"]').click();
      }
    });
    setTimeout(() => {
      input.focus();
      try {
        input.select();
      } catch (err) {
        /* ignore */
      }
    }, 30);
  }

  // ---- per-message token usage detail --------------------------------------

  function messageUsageOf(m) {
    const u = m && m.usage && typeof m.usage === 'object' ? m.usage : null;
    const hasPrompt = u && Number.isFinite(Number(u.prompt_tokens));
    const hasCompletion = u && Number.isFinite(Number(u.completion_tokens));
    const estimated = !hasPrompt && !hasCompletion;
    const prompt = hasPrompt ? Math.max(0, Math.round(Number(u.prompt_tokens))) : null;
    const completion = hasCompletion ? Math.max(0, Math.round(Number(u.completion_tokens))) : estimateTokens(m && m.content);
    const cached = u && Number.isFinite(Number(u.cached_tokens)) ? Math.max(0, Math.round(Number(u.cached_tokens))) : null;
    const cacheWrite = u && Number.isFinite(Number(u.cache_write_tokens)) ? Math.max(0, Math.round(Number(u.cache_write_tokens))) : 0;
    const reasoning = u && Number.isFinite(Number(u.reasoning_tokens)) ? Math.max(0, Math.round(Number(u.reasoning_tokens))) : 0;
    return { prompt, completion, cached, cacheWrite, reasoning, estimated, hasPrompt, hasCompletion };
  }

  function messageUsageInlineHtml(m) {
    const mu = messageUsageOf(m);
    if (mu.estimated) return `≈ ${fmtInt(mu.completion)} tokens · 估算`;
    const parts = [];
    if (mu.hasPrompt) parts.push(`↑ ${fmtTok(mu.prompt)}`);
    parts.push(`↓ ${fmtTok(mu.completion)}`);
    return parts.join(' ');
  }

  function conversationUsageTotals(conv) {
    const out = { prompt: 0, completion: 0, cached: 0, cacheWrite: 0, reasoning: 0, replies: 0, measured: 0, estimated: 0, hasPrompt: false };
    if (!conv) return out;
    for (const m of conv.messages || []) {
      if (!m || m.role !== 'assistant') continue;
      if (!m.content && !m.usage) continue;
      if (m.id === state.activeAssistantId) continue;
      out.replies++;
      const mu = messageUsageOf(m);
      if (mu.estimated) {
        out.estimated++;
        out.completion += mu.completion;
      } else {
        out.measured++;
        if (mu.hasPrompt) {
          out.prompt += mu.prompt;
          out.hasPrompt = true;
        }
        out.completion += mu.completion;
        out.cached += mu.cached || 0;
        out.cacheWrite += mu.cacheWrite || 0;
        out.reasoning += mu.reasoning || 0;
      }
    }
    return out;
  }

  function openMsgUsage(anchor, mid) {
    const conv = activeConv();
    const m = conv ? conv.messages.find((x) => x.id === mid) : null;
    if (!conv || !m) return;
    if (anchor && anchor.closest('.msg-usage-btn')) {
      const existing = $('.msg-usage-popover');
      if (existing && existing.dataset.mid === mid) {
        closePopovers();
        return;
      }
    }
    closePopovers();
    const mu = messageUsageOf(m);
    const info = { provider: state.providers.find((x) => x.id === m.providerId) || null, model: m.model || (resolveModel(conv) || {}).model || '' };
    let windowInfo = info.provider && m.model ? resolveContextWindow(info) : null;
    if (!windowInfo) windowInfo = resolveContextWindow(resolveModel(conv));
    const window = windowInfo ? windowInfo.tokens : null;
    const total = (mu.hasPrompt ? mu.prompt : 0) + mu.completion;
    const durationMs = Number(m.durationMs) > 0 ? Number(m.durationMs) : null;
    const firstOutputMs = Number(m.firstTokenMs) >= 0 && m.firstTokenMs != null ? Number(m.firstTokenMs) : null;
    const firstResponseMs = Number(m.firstResponseMs) >= 0 && m.firstResponseMs != null ? Number(m.firstResponseMs) : null;
    const speed = durationMs && durationMs > 0 && mu.completion > 0 ? (mu.completion * 1000) / durationMs : null;
    const tuBrand = resolveBrand(m.model || info.model, info.provider);

    let html =
      `<div class="tu-head">` +
      `<div class="tu-head-main"><div class="tu-title">Token 用量详情</div>` +
      `<div class="tu-sub" title="${esc(m.finishedAt || m.createdAt ? fmtClock(m.finishedAt || m.createdAt) : '')}">${brandIconHtml(tuBrand, 12)}<span class="tu-sub-txt">${esc(m.model || info.model || '助手')}${m.finishedAt || m.createdAt ? ` · ${esc(fmtShortTime(m.finishedAt || m.createdAt))}` : ''}</span></div></div>` +
      `<span class="tu-badge${mu.estimated ? ' est' : ''}">${mu.estimated ? '估算' : '来自模型返回'}</span>` +
      `</div>` +
      `<div class="tu-total">` +
      `<div class="tu-total-label">合计</div>` +
      `<div class="tu-total-num">${fmtInt(total)}<span>tokens</span></div>` +
      (mu.hasPrompt && window
        ? `<div class="tu-total-note">占上下文窗口 ${fmtPercent(mu.prompt, window)} · ${fmtTok(window)}</div>`
        : mu.estimated
          ? `<div class="tu-total-note">模型没有返回用量，输出按字符数估算</div>`
          : '') +
      `</div>`;

    if (mu.hasPrompt) {
      const cached = mu.cached || 0;
      const uncached = Math.max(0, mu.prompt - cached - mu.cacheWrite);
      html +=
        `<div class="tu-section">` +
        `<div class="tu-row tu-row-head"><span>输入</span><span>${fmtInt(mu.prompt)}</span></div>`;
      if (cached > 0 || mu.cacheWrite > 0) {
        const cwPct = fmtPercent(cached, mu.prompt);
        html +=
          `<div class="tu-bar"><span style="flex:${cached};background:var(--primary)"></span>` +
          `<span style="flex:${uncached};background:color-mix(in srgb, var(--text) 18%, transparent)"></span>` +
          `<span style="flex:${mu.cacheWrite};background:color-mix(in srgb, var(--primary) 42%, transparent)"></span></div>` +
          `<div class="tu-row tu-row-sub"><span><i class="tu-dot" style="background:var(--primary)"></i>缓存命中</span><span>${fmtInt(cached)}${cached > 0 ? ` · ${cwPct}` : ''}</span></div>`;
        if (mu.cacheWrite > 0) {
          html += `<div class="tu-row tu-row-sub"><span><i class="tu-dot" style="background:color-mix(in srgb, var(--primary) 42%, transparent)"></i>缓存写入</span><span>${fmtInt(mu.cacheWrite)}</span></div>`;
        }
        html += `<div class="tu-row tu-row-sub"><span><i class="tu-dot" style="background:color-mix(in srgb, var(--text) 18%, transparent)"></i>未缓存</span><span>${fmtInt(uncached)}</span></div>`;
      }
      html += `</div>`;
    }

    html +=
      `<div class="tu-section">` +
      `<div class="tu-row tu-row-head"><span>输出${mu.estimated ? '（估算）' : ''}</span><span>${fmtInt(mu.completion)}</span></div>`;
    if (mu.reasoning > 0 && mu.reasoning <= mu.completion) {
      const answer = mu.completion - mu.reasoning;
      html +=
        `<div class="tu-bar"><span style="flex:${mu.reasoning};background:var(--primary)"></span><span style="flex:${Math.max(answer, 0)};background:color-mix(in srgb, var(--text) 18%, transparent)"></span></div>` +
        `<div class="tu-row tu-row-sub"><span><i class="tu-dot" style="background:var(--primary)"></i>思考</span><span>${fmtInt(mu.reasoning)}</span></div>` +
        `<div class="tu-row tu-row-sub"><span><i class="tu-dot" style="background:color-mix(in srgb, var(--text) 18%, transparent)"></i>回答</span><span>${fmtInt(answer)}</span></div>`;
    }
    html += `</div>`;

    const timing = [];
    if (firstResponseMs != null) timing.push(['首响应', `${(firstResponseMs / 1000).toFixed(2)} s`]);
    if (firstOutputMs != null) timing.push(['首输出', `${(firstOutputMs / 1000).toFixed(2)} s`]);
    if (durationMs != null) timing.push(['总耗时', `${(durationMs / 1000).toFixed(1)} s`]);
    if (speed != null) timing.push(['速度', `${speed.toFixed(1)} tok/s`]);
    if (timing.length) {
      html += `<div class="tu-divider"></div>`;
      for (const [label, value] of timing) {
        html += `<div class="tu-row"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;
      }
    }

    if (state.settings.showConversationTokens !== false) {
      const tot = conversationUsageTotals(conv);
      if (tot.replies > 0) {
        const totalTokens = tot.prompt + tot.completion;
        const rate = tot.hasPrompt && tot.prompt > 0 ? fmtPercent(tot.cached, tot.prompt) : '—';
        html +=
          `<div class="tu-divider"></div>` +
          `<div class="tu-section-title">当前话题累计</div>` +
          `<div class="tu-row tu-row-head"><span>合计 tokens</span><span>${fmtInt(totalTokens)}${tot.estimated > 0 && tot.measured === 0 ? ' · 估算' : ''}</span></div>` +
          `<div class="tu-row tu-row-sub"><span>输入</span><span>${tot.hasPrompt ? fmtInt(tot.prompt) : '—'}</span></div>` +
          `<div class="tu-row tu-row-sub"><span>输出</span><span>${fmtInt(tot.completion)}${tot.estimated > 0 ? `（含 ${tot.estimated} 条估算）` : ''}</span></div>` +
          `<div class="tu-row tu-row-sub"><span>缓存命中率</span><span>${rate}</span></div>` +
          `<div class="tu-row tu-row-sub"><span>已统计回复</span><span>${fmtInt(tot.replies)} 条</span></div>`;
      }
    }

    const el = document.createElement('div');
    el.className = 'popover msg-usage-popover';
    el.dataset.mid = mid;
    el.innerHTML = html;
    document.body.appendChild(el);
    positionPopover(el, anchor.getBoundingClientRect(), 'above-right');
  }


  function urlHost(u) {
    try {
      return new URL(String(u || '')).hostname.replace(/^www\./i, '');
    } catch (err) {
      return '';
    }
  }

  function msgToolsHtml(m) {
    const list = Array.isArray(m.tools) ? m.tools : [];
    if (!list.length) return '';
    const metaInfo = (t) => {
      const name = String(t.name || '');
      const isDsSearch = name === 'deepseek_web_search';
      const isDsRead = name === 'deepseek_read_url';
      const isSearch = name === 'search_web' || isDsSearch;
      const isFetch = name === 'kelivo_fetch' || name === 'fetch_url' || isDsRead;
      const isLegacyFetch = name === 'fetch_url';
      const isViewImage = name === 'view_image';
      const isRead = name === 'memory_read';
      const isMemSearch = name === 'memory_search_profile';
      const isUpdate = name === 'memory_update';
      const isEdit = name === 'memory_edit';
      const isDelete = name === 'memory_delete';
      const isProfile = name === 'update_user_profile';
      const isChatSearch = name === 'chat_search';
      const isLegacyCreate = name === 'create_memory';
      const isLegacyEdit = name === 'edit_memory';
      const isLegacyDelete = name === 'delete_memory';
      let label = '网页搜索';
      let ic = 'search';
      let display = t.query || '';
      if (isDsSearch) {
        const act = String(t.action || 'search');
        if (act === 'open_page') {
          label = '打开网页';
          ic = 'globe';
          display = t.title || t.url || '';
        } else if (act === 'find_in_page') {
          label = '页内查找';
          ic = 'search';
          display = [t.pattern, t.url].filter(Boolean).join(' · ');
        } else if (act === 'image_search' || act === 'deep_image_search') {
          label = '图片搜索';
          ic = 'image';
          display = t.query || '';
        } else {
          label = '联网搜索';
          ic = 'search';
          display = t.query || '';
        }
      } else if (isDsRead) {
        label = '阅读链接';
        ic = 'file-text';
        display = t.title || t.url || '';
      } else if (isFetch) {
        label = '网页抓取';
        ic = 'file-text';
        display = t.title || t.url || '';
        if (t.method && t.method !== 'GET') display = `${t.method} ${display}`;
      } else if (isViewImage) {
        label = '回读历史图片';
        ic = 'image';
        display = t.image_id || '';
      } else if (isRead) {
        label = '记忆读取';
        ic = 'brain';
        display = t.type ? `类型 ${t.type}` : '全部记忆';
        if (t.include_archived) display += ' · 含归档';
      } else if (isMemSearch) {
        label = '记忆搜索';
        ic = 'brain';
        display = t.query || '';
      } else if (isUpdate) {
        label = '记忆更新';
        ic = 'brain';
        const actLabel = { NEW: '新增', MERGE: '合并', CONFLICT: '冲突替换', SKIP: '跳过', EDIT: '修改', ARCHIVE: '归档', 'PROFILE_UPDATE': '画像更新', CREATE: '新增', DELETE: '删除', READ: '读取', SEARCH: '搜索', CHAT_SEARCH: '历史搜索' }[t.action] || '';
        display = actLabel || (t.type ? `${t.type}${t.content ? '：' + String(t.content).slice(0, 32) : ''}` : '');
      } else if (isEdit) {
        label = '记忆修改';
        ic = 'brain';
        display = t.entry_id || t.id_arg || '';
      } else if (isDelete) {
        label = '记忆归档';
        ic = 'brain';
        display = t.entry_id || t.id_arg || '';
      } else if (isProfile) {
        label = '用户画像';
        ic = 'user';
        const keys = Array.isArray(t.fields) ? t.fields.map((f) => f.key).filter(Boolean) : [];
        display = keys.length ? keys.join('、') : '';
      } else if (isChatSearch) {
        label = '历史对话搜索';
        ic = 'search';
        display = t.query || '';
      } else if (isLegacyCreate) {
        label = '旧版记忆新增';
        ic = 'brain';
        display = String(t.content || '').slice(0, 40);
      } else if (isLegacyEdit) {
        label = '旧版记忆修改';
        ic = 'brain';
        display = t.entry_id || t.id_arg || '';
      } else if (isLegacyDelete) {
        label = '旧版记忆删除';
        ic = 'brain';
        display = t.entry_id || t.id_arg || '';
      } else if (isSearch) {
        display = t.query || '';
      } else {
        label = t.label || name || '工具';
      }
      let meta = '';
      if (t.status === 'running') meta = '进行中…';
      else if (t.status === 'error') meta = t.error || '失败';
      else if (isDsSearch) meta = t.itemCount != null ? `${t.itemCount} 条来源` : t.summary || '完成';
      else if (isDsRead) meta = t.status === 'done' ? '已读取' : t.summary || '完成';
      else if (isSearch) meta = t.itemCount != null ? `${t.itemCount} 条结果` : t.summary || '完成';
      else if (isFetch) meta = t.totalLength != null ? `${fmtInt(t.totalLength)} 字符` : t.summary || '完成';
      else if (isViewImage) meta = t.summary || (t.status === 'done' ? '已读取' : '完成');
      else if (isRead || isMemSearch || isChatSearch) meta = t.itemCount != null ? `${t.itemCount} 条` : t.summary || '完成';
      else meta = t.summary || '完成';
      const isMemory = isRead || isMemSearch || isUpdate || isEdit || isDelete || isProfile || isChatSearch || isLegacyCreate || isLegacyEdit || isLegacyDelete;
      return { label, ic, display, meta, isSearch, isFetch, isMemory, isLegacyFetch };
    };
    const rows = list.map((t) => {
      const info = metaInfo(t);
      const stateIcon =
        t.status === 'running'
          ? '<span class="mtool-spin"></span>'
          : t.status === 'error'
            ? icon('alert-circle', 14)
            : icon('check', 14);
      const chip =
        `<div class="mtool-head">` +
        `<span class="mtool-ic">${icon(info.ic, 14)}</span>` +
        `<span class="mtool-label">${esc(info.label)}</span>` +
        `<span class="mtool-title">${esc(info.display)}</span>` +
        `<span class="mtool-meta${t.status === 'error' ? ' err' : ''}">${esc(info.meta)}</span>` +
        `<span class="mtool-state">${stateIcon}</span>` +
        `</div>`;
      if (info.isFetch && t.status === 'done') {
        const href = t.url || '';
        const extra = href
          ? `<a class="mtool-src" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(urlHost(href) || href)}</a>`
          : '';
        return `<div class="mtool done">${chip}${extra}</div>`;
      }
      if (info.isSearch && t.status === 'done' && Array.isArray(t.items) && t.items.length) {
        const links = t.items
          .map(
            (it) =>
              `<a class="mtool-link" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer">` +
              `<span class="ml-idx">${esc(String(it.index != null ? it.index : ''))}</span>` +
              `<span class="ml-title">${esc(it.title || it.url || '')}</span>` +
              `<span class="ml-host">${esc(urlHost(it.url))}</span>` +
              `</a>`
          )
          .join('');
        return `<details class="mtool done"><summary>${chip}</summary><div class="mtool-list">${links}</div></details>`;
      }
      return `<div class="mtool${t.status === 'error' ? ' error' : t.status === 'running' ? ' running' : ' done'}">${chip}</div>`;
    });
    return `<div class="msg-tools">${rows.join('')}</div>`;
  }

  // Renders assistant markdown and turns [cite:id] markers into small numbered
  // links pointing at the matching search_web result (or DeepSeek server-tool
  // annotation, whose code-point ranges are converted to markers first).
  function renderMessageContent(content, m, asst) {
    let text = String(content == null ? '' : content);
    const map = new Map();
    const itemByUrl = new Map();
    for (const t of (m && m.tools) || []) {
      for (const it of (t && t.items) || []) {
        if (!it) continue;
        if (it.id) map.set(String(it.id), it);
        if (it.url && !itemByUrl.has(String(it.url))) itemByUrl.set(String(it.url), it);
      }
    }
    const annotations = Array.isArray(m && m.annotations) ? m.annotations : [];
    if (annotations.length && text) {
      const chars = Array.from(text);
      const inserts = new Map();
      const labels = new Map();
      let autoLabel = 1;
      let seq = 0;
      for (const raw of annotations) {
        const c = raw && (raw.url_citation || raw);
        if (!c || typeof c.url !== 'string' || !c.url) continue;
        const url = c.url;
        let label = labels.get(url);
        if (!label) {
          const hit = itemByUrl.get(url);
          label = hit && hit.index != null ? String(hit.index) : String(autoLabel++);
          labels.set(url, label);
        }
        const rawEnd = Number(c.end_index);
        const pos = Number.isFinite(rawEnd) ? Math.max(0, Math.min(chars.length, Math.floor(rawEnd))) : chars.length;
        const id = `an${seq++}`;
        map.set(id, { url, title: c.title || url, index: label });
        if (!inserts.has(pos)) inserts.set(pos, []);
        inserts.get(pos).push(id);
      }
      if (inserts.size) {
        let out = '';
        for (let i = 0; i <= chars.length; i++) {
          const ids = inserts.get(i);
          if (ids) out += ids.map((x) => `[cite:${x}]`).join('');
          if (i < chars.length) out += chars[i];
        }
        text = out;
      }
    }
    let html = renderMarkdown(applyRegexRules(text, asst && asst.regexRules));
    html = html.replace(/\[cite:([A-Za-z0-9_-]+)\]/g, (all, id) => {
      const it = map.get(id);
      if (!it) return '';
      const label = it.index != null ? String(it.index) : '↗';
      return `<a class="cite-ref" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer" title="${esc(it.title || it.url || '')}">${esc(label)}</a>`;
    });
    return html;
  }

  function assistantHtml(m) {
    // While another device holds the generation lock, its in-flight placeholder
    // message renders as "typing" on this device too, so the user immediately
    // sees that a reply is being generated (and cannot send their own).
    const remoteStreaming =
      !state.sendingConvId && !!state.remoteLock && !state.cloud &&
      String(state.remoteLock.convId) === String(state.activeId) &&
      !!m._startedAt && !m.finishedAt;
    const streaming = m.id === state.activeAssistantId || remoteStreaming;
    const open = state.thinkOpen.has(m.id);

    let think = '';
    if (m.reasoning) {
      const secs = m.reasoningSeconds ? ` (${Number(m.reasoningSeconds).toFixed(1)} 秒)` : '';
      think =
        `<div class="think${open ? ' open' : ''}">` +
        `<button class="think-head" type="button" data-action="toggle-think" data-mid="${m.id}" aria-expanded="${open ? 'true' : 'false'}">` +
        `<span class="bulb">${icon('lightbulb', 17)}</span>` +
        `<span class="think-title">深度思考${secs}</span>` +
        `<span class="think-chev">${icon('chevron-down', 18)}</span>` +
        `</button>` +
        `<div class="think-body"${open ? '' : ' hidden'}>${esc(m.reasoning)}</div>` +
        `</div>`;
    }

    const error = m.error
      ? `<div class="msg-error">${icon('alert-circle', 16)}<span>${esc(m.error)}</span></div>`
      : '';

    const asst = m.assistantId ? findAssistant(m.assistantId) : null;
    let body = '';
    if (m.content) body = renderMessageContent(m.content, m, asst);
    else if (streaming) body = `<div class="typing"><span></span><span></span><span></span></div>`;

    let stats = '';
    if (!streaming && m.content && state.settings.showTokenStats !== false) {
      stats =
        `<button class="msg-usage-btn" type="button" data-action="open-msg-usage" data-mid="${m.id}" title="查看 Token 用量详情" aria-label="查看 Token 用量详情">` +
        `<span>${esc(messageUsageInlineHtml(m))}</span>${icon('chevron-right', 12)}` +
        `</button>`;
    }

    const actions =
      `<div class="msg-actions">` +
      (m.content
        ? `<button class="act-btn" type="button" data-action="copy-message" data-mid="${m.id}" title="复制">${icon('copy', 16)}</button>` +
          `<button class="act-btn" type="button" data-action="speak-message" data-mid="${m.id}" title="朗读">${icon('volume-2', 16)}</button>`
        : '') +
      (!streaming && m.content
        ? `<button class="act-btn" type="button" data-action="regenerate" data-mid="${m.id}" title="重新生成">${icon('rotate-cw', 16)}</button>`
        : '') +
      (!streaming
        ? `<button class="act-btn" type="button" data-action="delete-message" data-mid="${m.id}" title="删除">${icon('trash', 16)}</button>`
        : '') +
      `${stats}` +
      `</div>`;

    const showModelName = !(asst && asst.useName) && !!m.model;
    const metaBrand = showModelName
      ? resolveBrand(m.model, state.providers.find((x) => x.id === m.providerId))
      : '';
    const metaLabel = esc(asst && asst.useName ? asst.name || '助手' : m.model || '助手');

    return (
      `<article class="msg msg-assistant" data-mid="${m.id}">` +
      `<div class="msg-head">` +
      `<div class="avatar bot${asst && asst.useAvatar ? ' asst-avatar-letter' : ''}">${asst && asst.useAvatar ? esc((asst.name || '助').trim().slice(0, 1).toLowerCase()) : logoSvg(20)}</div>` +
      `<div class="meta-text"><div class="meta-name">${brandIconHtml(metaBrand, 14, 'meta-brand')}<span class="meta-label">${metaLabel}</span></div><div class="meta-time">${fmtClock(m.createdAt)}</div></div>` +
      `</div>` +
      think +
      error +
      msgToolsHtml(m) +
      `<div class="md">${body}</div>` +
      actions +
      `</article>`
    );
  }

  function messageHtml(m) {
    return m.role === 'user' ? userHtml(m) : assistantHtml(m);
  }

  function scrollToBottom() {
    elChatScroll.scrollTop = elChatScroll.scrollHeight;
  }

  function applyChatBackgroundNow() {
    const conv = activeConv();
    const asst = assistantOfConv(conv);
    elChatScroll.style.backgroundImage = asst && asst.wallpaper ? asst.wallpaper : '';
  }

  function fmtOpTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function contextBoundaryHtml(op) {
    if (!op || typeof op !== 'object') return '';
    const isClear = op.kind === 'clear';
    const covered = Number(op.coveredCount) || (Array.isArray(op.excludedIds) ? op.excludedIds.length : 0);
    const label = isClear
      ? (covered ? `以上 ${covered} 条消息已移出上下文 · 以下继续正常发送` : '以上消息已移出上下文 · 以下继续正常发送')
      : (covered ? `以上 ${covered} 条消息已压缩 · 以下继续正常发送` : '以上历史已压缩 · 以下继续正常发送');
    return (
      `<div class="ctx-sep" role="separator" aria-label="${esc(label)}">` +
      `<span class="ctx-sep-line" aria-hidden="true"></span>` +
      `<span class="ctx-sep-label"><span class="ctx-sep-dot" aria-hidden="true"></span>${esc(label)}</span>` +
      `<span class="ctx-sep-line" aria-hidden="true"></span>` +
      `</div>`
    );
  }

  function contextOpMarkerHtml(op, opts) {
    if (!op || typeof op !== 'object') return '';
    const boundary = !!(opts && opts.boundary);
    if (op.kind === 'clear') {
      return (
        `<div class="ctx-op" data-op="${esc(op.id || '')}">` +
        (boundary ? contextBoundaryHtml(op) : '') +
        `<div class="ctx-op-card is-clear">` +
        `<span class="ctx-op-ic">${icon('archive', 15)}</span>` +
        `<span class="ctx-op-main"><span class="ctx-op-title">上下文已清空 · ${Number(op.coveredCount) || 0} 条消息</span>` +
        `<span class="ctx-op-sub">消息仍保留在聊天记录中，但不会再发送给模型</span></span>` +
        (op.id ? `<button class="ctx-op-btn" type="button" data-action="ctx-undo-op" data-id="${esc(op.id)}" title="撤销这次清空">撤销</button>` : '') +
        `</div></div>`
      );
    }
    const summary = String(op.summary || '');
    const covered = Number(op.coveredCount) || (Array.isArray(op.excludedIds) ? op.excludedIds.length : 0);
    const title = op.inheritedFrom ? '沿用之前对话的压缩摘要' : `已压缩 ${covered} 条消息`;
    const sub = [op.templateName || '', op.model || '', op.inheritedFrom ? '新对话继续' : fmtOpTime(op.createdAt)].filter(Boolean).join(' · ');
    return (
      `<div class="ctx-op" data-op="${esc(op.id || '')}">` +
      (boundary ? contextBoundaryHtml(op) : '') +
      `<details class="ctx-op-card">` +
      `<summary class="ctx-op-head">` +
      `<span class="ctx-op-ic">${icon('archive', 15)}</span>` +
      `<span class="ctx-op-main"><span class="ctx-op-title">${esc(title)}</span>${sub ? `<span class="ctx-op-sub">${esc(sub)}</span>` : ''}</span>` +
      `<span class="ctx-op-chev">${icon('chevron-down', 15)}</span>` +
      `</summary>` +
      `<div class="ctx-op-body">` +
      `<div class="ctx-op-note">${icon('info', 13)}<span>摘要会作为上下文发送给模型${op.automatic ? '（自动压缩）' : ''}</span></div>` +
      `<pre class="ctx-op-summary">${esc(summary)}</pre>` +
      (op.id && !op.inheritedFrom ? `<div class="ctx-op-actions"><button class="ctx-op-btn" type="button" data-action="ctx-undo-op" data-id="${esc(op.id)}">撤销这次压缩</button></div>` : '') +
      `</div></details></div>`
    );
  }

  function renderChat() {
    const conv = activeConv();
    applyChatBackgroundNow();
    const ops = conv && Array.isArray(conv.contextOps) ? conv.contextOps.filter((o) => o && typeof o === 'object') : [];
    if (!conv || (!conv.messages.length && !ops.length)) {
      elChatInner.innerHTML = welcomeHtml();
      return;
    }
    const byMsg = new Map();
    const top = [];
    const msgIds = new Set(conv.messages.map((m) => String(m.id)));
    for (const op of ops) {
      const anchor = op.throughMessageId ? String(op.throughMessageId) : '';
      if (anchor && msgIds.has(anchor)) {
        if (!byMsg.has(anchor)) byMsg.set(anchor, []);
        byMsg.get(anchor).push(op);
      } else {
        top.push(op);
      }
    }
    let html = top.map((op) => contextOpMarkerHtml(op)).join('');
    for (const m of conv.messages) {
      html += messageHtml(m);
      const list = byMsg.get(String(m.id));
      if (list) html += list.map((op) => contextOpMarkerHtml(op, { boundary: true })).join('');
    }
    elChatInner.innerHTML = html;
    if (state.ui.stickBottom) scrollToBottom();
  }

  // Expand the thinking card while reasoning streams in (unless the user
  // explicitly collapsed it), and fold it again once thinking finishes
  // (unless the user explicitly expanded it).
  function autoExpandThink(id) {
    if (state.thinkUserClosed.has(id)) return;
    state.thinkOpen.add(id);
  }

  function autoCollapseThink(id) {
    if (state.thinkUserOpened.has(id)) return;
    state.thinkOpen.delete(id);
  }

  function replaceMessageDom(conv, m) {
    if (state.activeId !== conv.id) return;
    const el = elChatInner.querySelector(`.msg[data-mid="${m.id}"]`);
    if (!el) {
      renderChat();
      return;
    }
    const prevThink = el.querySelector('.think-body');
    const prevThinkState = prevThink
      ? {
          top: prevThink.scrollTop,
          atBottom: prevThink.scrollHeight - prevThink.scrollTop - prevThink.clientHeight <= 4,
        }
      : null;
    const tmp = document.createElement('div');
    tmp.innerHTML = messageHtml(m).trim();
    const next = tmp.firstElementChild;
    if (!next) return;
    el.replaceWith(next);
    const thinkBody = next.querySelector('.think-body');
    if (thinkBody && !thinkBody.hidden) {
      if (m.id === state.activeAssistantId) {
        // While streaming, follow the newest reasoning unless the user
        // scrolled back up to read earlier lines.
        if (!prevThinkState || prevThinkState.atBottom) thinkBody.scrollTop = thinkBody.scrollHeight;
        else thinkBody.scrollTop = prevThinkState.top;
      } else if (prevThinkState) {
        thinkBody.scrollTop = prevThinkState.top;
      }
    }
    if (state.ui.stickBottom) scrollToBottom();
  }

  // -------------------------------------------------------------------------
  // Composer
  // -------------------------------------------------------------------------

  function autoGrow() {
    elComposerInput.style.height = 'auto';
    elComposerInput.style.height = Math.min(elComposerInput.scrollHeight, 200) + 'px';
  }

  function updateComposer() {
    const conv = activeConv();
    const info = scopeModelInfo(conv);
    const name = info ? info.model : '选择模型';
    const letter = info ? (info.provider.name || '?').trim().slice(0, 1).toUpperCase() : '?';
    const brand = info ? resolveBrand(info.model, info.provider) : '';
    const modelDot = brand
      ? `<span class="model-dot has-brand">${brandIconHtml(brand, 17)}</span>`
      : `<span class="model-dot">${esc(letter)}</span>`;
    elModelBtn.innerHTML =
      modelDot +
      `<span class="m-name">${esc(name)}</span>` +
      icon('chevron-down', 15);

    const hasText = elComposerInput.value.trim().length > 0;
    const pending = state.pendingImages || [];
    const readyImages = pending.filter((p) => p.status === 'ready' && !p.excluded);
    const uploadingImages = pending.some((p) => p.status === 'uploading');
    const hasContent = hasText || readyImages.length > 0;
    const sendingHere = !!conv && state.sendingConvId === conv.id;
    const remoteBusy = !state.sendingConvId && !!state.remoteLock && !state.cloud;
    const busyElsewhere = (!!state.sendingConvId && !sendingHere) || remoteBusy;

    if (sendingHere) {
      elSendBtn.innerHTML = icon('square', 16);
      elSendBtn.className = 'send-btn stop';
      elSendBtn.disabled = false;
      elSendBtn.title = '停止生成';
      elSendBtn.setAttribute('aria-label', '停止生成');
    } else if (busyElsewhere) {
      elSendBtn.innerHTML = icon('arrow-up', 19);
      elSendBtn.className = 'send-btn';
      elSendBtn.disabled = true;
      elSendBtn.title = remoteBusy ? '另一台设备正在生成中，请稍候' : '其他对话正在生成中，请稍候';
      elSendBtn.setAttribute('aria-label', '发送');
    } else {
      elSendBtn.innerHTML = icon('arrow-up', 19);
      elSendBtn.className = `send-btn${hasContent && !uploadingImages ? ' ready' : ''}`;
      elSendBtn.disabled = !hasContent || uploadingImages;
      elSendBtn.title = uploadingImages ? '图片处理中…' : '发送';
      elSendBtn.setAttribute('aria-label', '发送');
    }
    updateContextPill();
  }

  // -------------------------------------------------------------------------
  // Sidebar footer / full render
  // -------------------------------------------------------------------------

  function renderAll() {
    syncSidebarClasses();
    renderRail();
    renderSidebar();
    renderTopbar();
    renderChat();
    updateComposer();
  }

  // -------------------------------------------------------------------------
  // Conversations
  // -------------------------------------------------------------------------

  function deriveTitle(text) {
    let t = String(text || '').trim().split('\n')[0];
    t = t.replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ');
    if (t.length > 48) t = t.slice(0, 48).trim() + '…';
    return t || DEFAULT_TITLE;
  }

  function createConversation() {
    const conv = {
      id: uid('c'),
      title: DEFAULT_TITLE,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pinned: false,
      providerId: '',
      model: '',
      assistantId: assistantScope(),
      messages: [],
      compression: { mode: 'off', nativeEnabled: false, keepRecentUserTurns: 3, triggerInputRatio: 0.8, targetInputRatio: 0.6, summaryTokens: 4096 },
      imageContext: { automatic: true, allowRecall: false, pinned: [], excluded: [] },
      contextOps: [],
    };
    state.conversations.push(conv);
    return conv;
  }

  function selectConversation(id) {
    const conv = state.conversations.find((c) => c.id === id && convInScope(c));
    if (!conv) return;
    state.activeId = id;
    localStorage.setItem('kelivo.activeId', id);
    rememberActiveFor(assistantScope(), id);
    state.ui.stickBottom = true;
    if (isNarrow()) {
      state.ui.sidebarOpen = false;
      syncSidebarClasses();
    }
    closePopovers();
    if (state.ui.settings) closeSettings();
    renderSidebar();
    renderTopbar();
    renderChat();
    updateComposer();
  }

  function newChat() {
    closePopovers();
    if (state.ui.settings) closeSettings();
    const cur = activeConv();
    if (cur && !cur.messages.length) {
      if (isNarrow()) {
        state.ui.sidebarOpen = false;
        syncSidebarClasses();
      }
      elComposerInput.focus();
      return;
    }
    const conv = createConversation();
    state.activeId = conv.id;
    localStorage.setItem('kelivo.activeId', conv.id);
    rememberActiveFor(assistantScope(), conv.id);
    state.ui.stickBottom = true;
    if (isNarrow()) {
      state.ui.sidebarOpen = false;
      syncSidebarClasses();
    }
    renderSidebar();
    renderTopbar();
    renderChat();
    updateComposer();
    saveSoon(200);
    elComposerInput.focus();
  }

  function deleteConversation(id) {
    const idx = state.conversations.findIndex((c) => c.id === id);
    if (idx < 0) return;
    state.conversations.splice(idx, 1);
    if (state.activeId === id) {
      const sorted = sortedConversations();
      state.activeId = sorted.length ? sorted[0].id : null;
      if (state.activeId) localStorage.setItem('kelivo.activeId', state.activeId);
      else localStorage.removeItem('kelivo.activeId');
      rememberActiveFor(assistantScope(), state.activeId);
      state.ui.stickBottom = true;
      renderTopbar();
      renderChat();
      updateComposer();
    }
    renderSidebar();
    saveSoon(150);
  }

  // -------------------------------------------------------------------------
  // Streaming chat
  // -------------------------------------------------------------------------

  function extractError(raw, status) {
    try {
      const j = JSON.parse(raw);
      if (j && j.error) {
        return typeof j.error === 'string' ? j.error : j.error.message || JSON.stringify(j.error);
      }
    } catch (err) {
      /* not JSON */
    }
    const t = String(raw || '').trim();
    return t ? `Request failed (${status}): ${t.slice(0, 300)}` : `Request failed (${status})`;
  }

  function stopGenerating() {
    if (state.abort) {
      try {
        state.abort.abort();
      } catch (err) {
        /* ignore */
      }
    }
  }

  // -------------------------------------------------------------------------
  // Composer image attachments (vision input)
  // -------------------------------------------------------------------------

  const MAX_PENDING_IMAGES = 8;
  const IMAGE_MAX_DIM = 2048;
  const IMAGE_MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

  function imageReadDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('读取图片失败'));
      fr.readAsDataURL(file);
    });
  }

  function imageLoadElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('无法解码图片'));
      img.src = src;
    });
  }

  // Re-encodes large images as JPEG (max 2048px on the long side, ≤2.5 MB) so
  // uploads stay well under cloud functions' 6 MB request-body limit while
  // small images (and GIFs) are sent untouched.
  async function prepareImageFile(file) {
    if (!IMAGE_TYPES.includes(file.type)) throw new Error('仅支持 PNG / JPEG / WebP / GIF 图片');
    if (file.size > 25 * 1024 * 1024) throw new Error('图片过大（上限 25 MB）');
    const name = String(file.name || '图片').slice(0, 120);
    const rawUrl = await imageReadDataUrl(file);
    const img = await imageLoadElement(rawUrl);
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (!w || !h) throw new Error('无法读取图片尺寸');
    if (file.type === 'image/gif' && file.size <= IMAGE_MAX_UPLOAD_BYTES) {
      return { dataUrl: rawUrl, mime: 'image/gif', width: w, height: h, name };
    }
    if (Math.max(w, h) <= IMAGE_MAX_DIM && file.size <= IMAGE_MAX_UPLOAD_BYTES) {
      return { dataUrl: rawUrl, mime: file.type, width: w, height: h, name };
    }
    let scale = Math.min(1, IMAGE_MAX_DIM / Math.max(w, h));
    let quality = 0.88;
    let cw = w;
    let ch = h;
    let out = '';
    for (let attempt = 0; attempt < 7; attempt++) {
      cw = Math.max(1, Math.round(w * scale));
      ch = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);
      out = canvas.toDataURL('image/jpeg', quality);
      const b64len = out.length - out.indexOf(',') - 1;
      const bytes = Math.floor((b64len * 3) / 4);
      if (bytes <= IMAGE_MAX_UPLOAD_BYTES) {
        return { dataUrl: out, mime: 'image/jpeg', width: cw, height: ch, name };
      }
      if (quality > 0.62) quality = Math.max(0.6, quality - 0.1);
      else scale *= 0.72;
    }
    throw new Error('图片压缩后仍超过 2.5 MB，请换一张更小的图片');
  }

  function renderPendingImages() {
    const list = state.pendingImages || [];
    if (!list.length) {
      elComposerAttachments.hidden = true;
      elComposerAttachments.innerHTML = '';
      return;
    }
    elComposerAttachments.hidden = false;
    elComposerAttachments.innerHTML = list
      .map((it) => {
        const busy = it.status === 'uploading';
        const thumb = it.previewUrl ? `<img src="${esc(it.previewUrl)}" alt="${esc(it.name || '')}" />` : '';
        const dims = it.width && it.height ? `${it.width}×${it.height}` : '';
        const sub = busy ? '处理中…' : [dims, it.size ? fmtBytes(it.size) : ''].filter(Boolean).join(' · ');
        return (
          `<div class="pimg${busy ? ' busy' : ''}${it.excluded ? ' excluded' : ''}${it.pinned ? ' pinned' : ''}" data-key="${esc(it.key)}" title="${esc((it.name || '') + (it.excluded ? ' · 本轮已排除' : '') + (it.pinned ? ' · 已固定' : ''))}">` +
          `<div class="pimg-thumb">${thumb}${busy ? '<span class="pimg-spin"></span>' : ''}</div>` +
          (sub ? `<span class="pimg-sub">${esc(sub)}</span>` : '') +
          `<button class="pimg-x" type="button" data-action="remove-pending-image" data-key="${esc(it.key)}" aria-label="移除图片" title="移除">${icon('x', 13)}</button>` +
          `</div>`
        );
      })
      .join('');
  }

  function removePendingImage(key) {
    const i = (state.pendingImages || []).findIndex((p) => p.key === key);
    if (i >= 0) state.pendingImages.splice(i, 1);
    renderPendingImages();
    updateComposer();
  }

  async function uploadPendingImage(file, item) {
    try {
      const prep = await prepareImageFile(file);
      if (state.pendingImages.indexOf(item) < 0) return;
      item.previewUrl = prep.dataUrl;
      item.width = prep.width;
      item.height = prep.height;
      item.mime = prep.mime;
      item.name = prep.name || item.name;
      renderPendingImages();
      const res = await fetch('/api/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: prep.dataUrl, name: item.name, width: prep.width, height: prep.height }),
      });
      let j = null;
      try {
        j = await res.json();
      } catch (err) {
        j = null;
      }
      if (!res.ok || !j || !j.ok || !j.image) throw new Error((j && j.error) || `图片上传失败（${res.status}）`);
      const im = j.image;
      if (state.pendingImages.indexOf(item) < 0) return;
      Object.assign(item, {
        id: im.id,
        mime: im.mime || item.mime,
        width: im.width || item.width,
        height: im.height || item.height,
        size: im.size || 0,
        name: im.name || item.name,
        status: 'ready',
        previewUrl: `/api/uploads/${encodeURIComponent(im.id)}`,
      });
      renderPendingImages();
      updateComposer();
    } catch (err) {
      const idx = state.pendingImages.indexOf(item);
      if (idx >= 0) state.pendingImages.splice(idx, 1);
      renderPendingImages();
      updateComposer();
      toast(String((err && err.message) || err || '图片处理失败'));
    }
  }

  function addImageFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      if (!file || !IMAGE_TYPES.includes(file.type)) {
        toast(`不支持的图片格式：${(file && file.name) || '未知文件'}（支持 PNG / JPEG / WebP / GIF）`);
        continue;
      }
      if ((state.pendingImages || []).length >= MAX_PENDING_IMAGES) {
        toast(`一条消息最多发送 ${MAX_PENDING_IMAGES} 张图片`);
        break;
      }
      const item = { key: uid('pimg'), name: file.name || '图片', status: 'uploading', previewUrl: '' };
      state.pendingImages.push(item);
      renderPendingImages();
      updateComposer();
      uploadPendingImage(file, item);
    }
  }

  function closeImageViewer() {
    $$('.img-viewer').forEach((n) => n.remove());
  }

  function openImageViewer(src, name) {
    closeImageViewer();
    const d = document.createElement('div');
    d.className = 'img-viewer';
    d.innerHTML =
      `<div class="img-viewer-backdrop" data-action="close-image-viewer"></div>` +
      `<img src="${esc(src)}" alt="${esc(name || '图片')}" />` +
      `<button class="img-viewer-x" type="button" data-action="close-image-viewer" aria-label="关闭">${icon('x', 20)}</button>`;
    document.body.appendChild(d);
  }

  async function acquireGenerationLock(convId) {
    try {
      const res = await fetch('/api/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: state.deviceId, convId: convId || '' }),
      });
      if (res.status === 423) {
        let j = null;
        try { j = await res.json(); } catch (err) { j = null; }
        if (j && j.lock) state.remoteLock = j.lock;
        toast('另一台设备正在生成中，请稍候再发送');
        updateComposer();
        pollStoreFromServer();
        return false;
      }
      if (!res.ok) return true; // older server without lock support
      state.remoteLock = null;
      return true;
    } catch {
      return true; // offline / older server: fall back to revision merge
    }
  }

  async function releaseGenerationLock() {
    if (state.cloud) return;
    try {
      await fetch('/api/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: state.deviceId }),
      });
    } catch (err) {
      /* ignore */
    }
  }

  async function doSend() {
    if (state.sendingConvId) {
      const current = activeConv();
      if (current && state.sendingConvId === current.id) stopGenerating();
      return;
    }
    if (!state.cloud && state.remoteLock) {
      toast('另一台设备正在生成中，请稍候再发送');
      return;
    }
    const pending = state.pendingImages || [];
    if (pending.some((p) => p.status === 'uploading')) {
      toast('图片还在处理中，请稍候');
      return;
    }
    const readyAll = pending.filter((p) => p.status === 'ready' && p.id);
    const readyImages = readyAll.filter((p) => !p.excluded);
    const text = elComposerInput.value.trim();
    if (!text && !readyImages.length) {
      if (readyAll.length && !text) toast('本轮图片已全部排除，取消排除或输入文字后再发送');
      return;
    }

    let conv = activeConv();
    const info = scopeModelInfo(conv);
    if (!info) {
      toast('请先添加一个模型提供商');
      openSettings('providers');
      return;
    }

    if (!conv) {
      conv = createConversation();
      state.activeId = conv.id;
      localStorage.setItem('kelivo.activeId', conv.id);
      rememberActiveFor(assistantScope(), conv.id);
    }
    if ((!conv.model || !conv.providerId) && !assistantOfConv(conv)) {
      conv.model = info.model;
      conv.providerId = info.provider.id;
    }
    const icNow = convImageContext(conv);
    const pinnedNow = readyImages.filter((p) => p.pinned).map((p) => p.id);
    if (pinnedNow.length) icNow.pinned = Array.from(new Set([...icNow.pinned, ...pinnedNow]));
    if (convCompression(conv).mode === 'auto') await maybeAutoCompress(conv);

    // Claim the shared generation lock before writing anything. Other devices
    // immediately receive the lock over SSE and are locked out of sending.
    if (!state.cloud && !(await acquireGenerationLock(conv.id))) return;

    const now = Date.now();
    const userMsg = { id: uid('m'), role: 'user', content: text, createdAt: now };
    if (readyImages.length) {
      userMsg.images = readyImages.map((p) => ({
        id: p.id,
        mime: p.mime || '',
        name: p.name || '',
        width: p.width || 0,
        height: p.height || 0,
        size: p.size || 0,
      }));
    }
    conv.messages.push(userMsg);
    if (isDefaultTitle(conv.title)) conv.title = deriveTitle(text || `图片 · ${(readyImages[0] && readyImages[0].name) || '已发送'}`);
    conv.updatedAt = now;

    elComposerInput.value = '';
    state.pendingImages = [];
    renderPendingImages();
    autoGrow();
    updateComposer();
    state.ui.stickBottom = true;

    renderSidebar();
    renderTopbar();
    renderChat();
    scrollToBottom();
    saveSoon(300);

    await runCompletion(conv);
  }

  async function runCompletion(conv) {
    if (state.sendingConvId) return;
    const info = resolveModel(conv);
    if (!info) {
      await releaseGenerationLock();
      toast('尚未选择模型');
      return;
    }
    const provider = info.provider;
    const model = info.model;

    const am = {
      id: uid('m'),
      role: 'assistant',
      content: '',
      reasoning: '',
      createdAt: Date.now(),
      model,
      providerId: provider.id,
      assistantId: conv.assistantId || '',
      _startedAt: Date.now(),
    };
    conv.messages.push(am);
    conv.updatedAt = Date.now();

    state.sendingConvId = conv.id;
    state.activeAssistantId = am.id;
    state.abort = new AbortController();
    const signal = state.abort.signal;

    if (state.activeId === conv.id) renderChat();
    updateComposer();
    renderTopbar();
    scrollToBottom();

    // Push the user message + in-flight placeholder right away so other devices
    // see the message and "generating" state over SSE before the model streams.
    await saveNow();

    const asst = assistantOfConv(conv);
    const builtOutgoing = buildOutgoingForConv(conv, asst, { excludeId: am.id });
    const outgoing = builtOutgoing.outgoing;
    const systemText = buildSystemForConv(conv, asst, { model, provider });
    // Record what this request's context looked like (stable parts) so the
    // context panel can calibrate its estimate against the provider's usage.
    am.ctxSig = ctxSignature(contextFingerprint(conv, asst, { provider, model }), contextSigList(conv, asst, { excludeId: am.id }));
    am.requests = 1;

    let paintTimer = null;
    let lastPaint = 0;
    const schedulePaint = () => {
      if (paintTimer) return;
      const wait = Math.max(0, 70 - (performance.now() - lastPaint));
      paintTimer = setTimeout(() => {
        paintTimer = null;
        lastPaint = performance.now();
        replaceMessageDom(conv, am);
      }, wait);
    };
    let lastStreamSave = 0;

    const temperature = asst && asst.temperatureEnabled ? Number(asst.temperature) : Number(state.settings.temperature);
    const payload = {
      provider: {
        type: provider.type || 'openai',
        baseUrl: provider.baseUrl || '',
        apiKey: provider.apiKey || '',
        id: provider.id || '',
        name: provider.name || '',
      },
      model,
      messages: outgoing,
      system: systemText,
      temperature: Number.isFinite(temperature) ? temperature : 1,
    };
    const wcfg = webSearchCfg();
    if (wcfg.search.enabled || wcfg.fetch.enabled) payload.webTools = buildWebToolsPayload(wcfg);
    if (asst && (asst.memoryEnabled || asst.memoryRecall)) {
      const mcfg = memCfg();
      payload.memoryTools = {
        enabled: !!asst.memoryEnabled,
        assistantId: asst.id,
        legacyMode: !!mcfg.legacyMode,
        writeScope: MEMORY_WRITE_SCOPES.includes(asst.memoryWriteScope) ? asst.memoryWriteScope : 'alwaysGlobal',
        allowPastConversationRecall: !!asst.memoryRecall,
        conversationId: String(conv.id || ''),
        promptLang: resolvedMemoryPromptLang(),
        smartAddPrompt: (mcfg.prompts && typeof mcfg.prompts.smartAdd === 'string') ? mcfg.prompts.smartAdd : '',
        memoryModel: buildMemoryModelPayload(),
      };
    }
    {
      const ic = convImageContext(conv);
      if (ic.allowRecall) {
        const imgs = [];
        const seen = new Set();
        for (const m of conv.messages) {
          if (!m || !Array.isArray(m.images)) continue;
          for (const im of m.images) {
            if (!im || !im.id || seen.has(im.id)) continue;
            seen.add(im.id);
            imgs.push({ id: im.id, mime: im.mime || '', width: im.width || 0, height: im.height || 0 });
            if (imgs.length >= 200) break;
          }
          if (imgs.length >= 200) break;
        }
        if (imgs.length) payload.imageTools = { allowRecall: true, images: imgs };
      }
    }
    if (asst) {
      if (asst.topPEnabled) payload.topP = Math.min(1, Math.max(0, Number(asst.topP)));
      if (asst.maxTokensEnabled && Number(asst.maxTokens) > 0) payload.maxTokens = Math.floor(Number(asst.maxTokens));
      if (asst.streaming === false) payload.stream = false;
      const ch = parseCustomHeaders(asst.customHeaders);
      if (Object.keys(ch).length) payload.customHeaders = ch;
      const cb = parseCustomBody(asst.customBody);
      if (cb) payload.customBody = cb;
    }

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });

      if (!res.ok || !res.body) {
        const raw = await res.text().catch(() => '');
        throw new Error(extractError(raw, res.status));
      }
      if (am.firstResponseMs == null) am.firstResponseMs = Math.max(0, Date.now() - am._startedAt);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let sawDone = false;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          let ev;
          try {
            ev = JSON.parse(payload);
          } catch (err) {
            continue;
          }
          if (am.firstTokenMs == null && (ev.type === 'delta' || ev.type === 'reasoning') && ev.text) {
            am.firstTokenMs = Math.max(0, Date.now() - am._startedAt);
          }
          if (ev.type === 'delta') {
            if (ev.text) {
              am.content += ev.text;
              if (am.reasoning && !am.reasoningSeconds) {
                am.reasoningSeconds = Math.max(0.1, (Date.now() - am._startedAt) / 1000);
              }
              // Answer text started: the thinking stage is over, fold its card.
              if (am.reasoning) autoCollapseThink(am.id);
              schedulePaint();
              if (Date.now() - lastStreamSave > 3000) {
                lastStreamSave = Date.now();
                saveSoon(1500);
              }
            }
          } else if (ev.type === 'reasoning') {
            if (ev.text) {
              am.reasoning += ev.text;
              autoExpandThink(am.id);
              schedulePaint();
            }
          } else if (ev.type === 'tool_start') {
            if (am.reasoning) autoCollapseThink(am.id);
            const tools = am.tools || (am.tools = []);
            const inp = ev.input && typeof ev.input === 'object' ? ev.input : {};
            tools.push({
              id: ev.id || uid('t'),
              name: ev.name || 'search_web',
              via: ev.via || '',
              label: ev.label || '',
              query: inp.query ? String(inp.query) : '',
              url: inp.url ? String(inp.url) : '',
              action: inp.action ? String(inp.action) : '',
              pattern: inp.pattern ? String(inp.pattern) : '',
              entry_id: inp.entry_id || inp.id ? String(inp.entry_id || inp.id) : '',
              method: inp.method ? String(inp.method) : '',
              max_length: inp.max_length != null ? Number(inp.max_length) : null,
              start_index: inp.start_index != null ? Number(inp.start_index) : 0,
              raw: inp.raw === true,
              image_id: inp.image_id ? String(inp.image_id) : '',
              id_arg: inp.id ? String(inp.id) : '',
              type: inp.type ? String(inp.type) : '',
              content: inp.content ? String(inp.content) : '',
              scope: inp.scope ? String(inp.scope) : '',
              include_archived: inp.include_archived === true,
              limit: inp.limit != null ? Number(inp.limit) : null,
              offset: inp.offset != null ? Number(inp.offset) : null,
              conversation_id: inp.conversation_id ? String(inp.conversation_id) : '',
              fields: Array.isArray(inp.fields) ? inp.fields : [],
              status: 'running',
              startedAt: Date.now(),
            });
            schedulePaint();
          } else if (ev.type === 'tool_end') {
            const tools = am.tools || (am.tools = []);
            let item = tools.find((x) => x.id === ev.id);
            if (!item) {
              item = { id: ev.id || uid('t'), name: ev.name || 'search_web', query: '', url: '', status: 'running' };
              tools.push(item);
            }
            item.status = ev.ok ? 'done' : 'error';
            item.summary = ev.summary || '';
            item.error = ev.error || '';
            if (ev.action) item.action = String(ev.action);
            if (Array.isArray(ev.items)) item.items = ev.items;
            if (ev.itemCount != null) item.itemCount = ev.itemCount;
            if (ev.title) item.title = ev.title;
            if (ev.url) item.url = ev.url;
            if (ev.totalLength != null) item.totalLength = ev.totalLength;
            if (ev.imageId) item.image_id = String(ev.imageId);
            item.finishedAt = Date.now();
            schedulePaint();
            lastStreamSave = 0;
            saveSoon(1200);
          } else if (ev.type === 'annotations') {
            if (Array.isArray(ev.annotations) && ev.annotations.length) am.annotations = ev.annotations;
            schedulePaint();
          } else if (ev.type === 'server_tool_state') {
            if (Array.isArray(ev.server_tool_calls) && ev.server_tool_calls.length) am.serverToolCalls = ev.server_tool_calls;
          } else if (ev.type === 'memory_changed') {
            memorySaveEpoch += 1;
            const upsertMemory = (raw) => {
              const entry = normalizeMemoryEntry(raw);
              if (!entry) return;
              const idx = state.memoryEntries.findIndex((m) => String(m.id) === String(entry.id));
              if (idx >= 0) state.memoryEntries[idx] = entry;
              else state.memoryEntries.push(entry);
            };
            if (ev.entry && ev.entry.id) upsertMemory(ev.entry);
            if (ev.archivedEntry && ev.archivedEntry.id) upsertMemory(ev.archivedEntry);
            if (ev.archivedId) {
              const old = state.memoryEntries.find((m) => String(m.id) === String(ev.archivedId));
              if (old) {
                old.status = 'archived';
                if (Array.isArray(old.relatedIds)) old.relatedIds = old.relatedIds.filter((x) => String(x) !== String(ev.archivedId));
              }
              for (const m of state.memoryEntries) {
                if (Array.isArray(m.relatedIds)) m.relatedIds = m.relatedIds.filter((x) => String(x) !== String(ev.archivedId));
              }
            }
            if (ev.deletedId) state.memoryEntries = state.memoryEntries.filter((m) => String(m.id) !== String(ev.deletedId));
            for (const raw of Array.isArray(ev.profileUpdated) ? ev.profileUpdated : []) {
              const f = normalizeProfileField(raw);
              if (!f) continue;
              const idx = state.profileFields.findIndex((x) => String(x.id) === String(f.id));
              if (idx >= 0) state.profileFields[idx] = f;
              else state.profileFields.push(f);
            }
            for (const key of Array.isArray(ev.profileCleared) ? ev.profileCleared : []) {
              state.profileFields = state.profileFields.filter((f) => String(f.id) !== String(key));
            }
            if (ev.legacy && ev.legacy.assistantId) {
              const a = findAssistant(ev.legacy.assistantId);
              if (a && Array.isArray(ev.legacy.legacyMemories)) a.memories = ev.legacy.legacyMemories;
            }
            saveSoon(0);
            refreshMemoryUi();
            if (state.ui.assistantDetail) renderAssistantDetail();
            schedulePaint();
          } else if (ev.type === 'usage') {
            const u = am.usage && typeof am.usage === 'object' ? am.usage : {};
            for (const k of ['prompt_tokens', 'completion_tokens', 'cached_tokens', 'cache_write_tokens', 'reasoning_tokens', 'total_tokens']) {
              if (ev[k] != null && Number.isFinite(Number(ev[k]))) u[k] = Math.max(0, Math.round(Number(ev[k])));
            }
            am.usage = u;
          } else if (ev.type === 'error') {
            throw new Error(ev.message || 'Upstream error');
          } else if (ev.type === 'done') {
            sawDone = true;
          }
        }
      }
      if (!sawDone && !signal.aborted) {
        throw new Error(
          state.cloud
            ? '连接提前中断：回复可能不完整。云端部署平台可能达到了单次请求运行时长上限（EdgeOne Makers 默认 30 秒，本项目已在 edgeone.json 设为 120 秒上限）；超长回复请在本地运行或改用 Cloudflare 部署。'
            : '连接提前中断：回复可能不完整（服务端或反向代理在回复结束前关闭了连接）。'
        );
      }
    } catch (err) {
      if (!signal.aborted) {
        am.error = String((err && err.message) || err || 'Request failed');
      }
    } finally {
      if (paintTimer) {
        clearTimeout(paintTimer);
        paintTimer = null;
      }
      if (signal.aborted && !am.content && !am.reasoning) {
        const i = conv.messages.indexOf(am);
        if (i >= 0) conv.messages.splice(i, 1);
      } else {
        if (am.reasoning && !am.reasoningSeconds) {
          am.reasoningSeconds = Math.max(0.1, (Date.now() - am._startedAt) / 1000);
        }
        am.finishedAt = Date.now();
      }
      am.durationMs = Math.max(0, Date.now() - am._startedAt);
      delete am._startedAt;
      // Generation finished: fold the reasoning card unless the user pinned it open.
      autoCollapseThink(am.id);
      conv.updatedAt = Date.now();
      state.sendingConvId = null;
      state.activeAssistantId = null;
      state.abort = null;

      if (state.activeId === conv.id) {
        if (conv.messages.indexOf(am) >= 0) replaceMessageDom(conv, am);
        else renderChat();
      }
      updateComposer();
      renderTopbar();
      renderConvList();
      // Flush the final reply before releasing the lock so other devices fetch
      // the completed message the moment they become unlocked.
      await saveNow();
      await releaseGenerationLock();
    }
  }

  async function regenerateMessage(mid) {
    if (state.sendingConvId) return;
    const conv = activeConv();
    if (!conv) return;
    if (!state.cloud && !(await acquireGenerationLock(conv.id))) return;
    const idx = conv.messages.findIndex((m) => m.id === mid);
    if (idx < 0) return;
    const target = conv.messages[idx];
    let cutIndex;
    if (target.role === 'user') {
      cutIndex = idx + 1;
      conv.messages.splice(cutIndex);
    } else {
      cutIndex = idx;
      conv.messages.splice(idx);
    }
    const rolledBack = rollbackContextOps(conv, cutIndex);
    if (rolledBack > 0) toast('已回退到该消息，压缩状态已同步回退');
    if (!conv.messages.some((m) => m.role === 'user')) {
      await releaseGenerationLock();
      renderChat();
      return;
    }
    delete conv.messages[conv.messages.length - 1].error;
    conv.updatedAt = Date.now();
    state.ui.stickBottom = true;
    renderChat();
    saveSoon(300);
    await runCompletion(conv);
  }

  function editMessage(mid) {
    const conv = activeConv();
    if (!conv || state.sendingConvId) return;
    const m = conv.messages.find((x) => x.id === mid);
    if (!m || m.role !== 'user') return;
    promptDialog({
      title: '编辑消息',
      hint: '保存后会删除这条消息之后的回复，并重新生成回答。',
      value: m.content,
      confirmText: '保存并发送',
      onConfirm: async (v) => {
        const text = v.trim();
        const hasImages = Array.isArray(m.images) && m.images.length > 0;
        if (!text && !hasImages) return;
        if (!state.cloud && !(await acquireGenerationLock(conv.id))) return;
        const idx = conv.messages.indexOf(m);
        if (idx < 0) {
          await releaseGenerationLock();
          return;
        }
        m.content = text;
        m.createdAt = Date.now();
        const cutIndex = idx + 1;
        conv.messages.splice(cutIndex);
        const rolledBack = rollbackContextOps(conv, cutIndex, [m.id]);
        if (rolledBack > 0) toast('已回退到该消息，压缩状态已同步回退');
        conv.updatedAt = Date.now();
        if (isDefaultTitle(conv.title)) conv.title = deriveTitle(text || '图片');
        state.ui.stickBottom = true;
        renderChat();
        renderSidebar();
        renderTopbar();
        runCompletion(conv);
      },
    });
  }

  function deleteMessage(mid) {
    const conv = activeConv();
    if (!conv) return;
    if (state.activeAssistantId === mid) return;
    const idx = conv.messages.findIndex((x) => x.id === mid);
    if (idx < 0) return;
    confirmDialog({
      title: '删除这条消息？',
      message: '这条消息将从对话中移除。',
      confirmText: '删除',
      danger: true,
      onConfirm: () => {
        const i = conv.messages.findIndex((x) => x.id === mid);
        if (i < 0) return;
        conv.messages.splice(i, 1);
        rollbackContextOps(conv, Infinity);
        conv.updatedAt = Date.now();
        renderChat();
        renderConvList();
        saveSoon(150);
      },
    });
  }

  function speakMessage(mid) {
    const conv = activeConv();
    if (!conv) return;
    const m = conv.messages.find((x) => x.id === mid);
    if (!m || !m.content) return;
    if (!('speechSynthesis' in window)) {
      toast('当前浏览器不支持语音合成');
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(m.content);
    u.lang = /[\u4e00-\u9fff]/.test(m.content) ? 'zh-CN' : 'en-US';
    window.speechSynthesis.speak(u);
  }

  // -------------------------------------------------------------------------
  // Clipboard helpers
  // -------------------------------------------------------------------------

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) {
      /* fall through to legacy copy */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  function flashCheck(btn) {
    if (!btn) return;
    if (!btn._flashPrev) btn._flashPrev = btn.innerHTML;
    if (btn._flashTimer) clearTimeout(btn._flashTimer);
    btn.innerHTML = icon('check', 16);
    btn.classList.add('done');
    btn._flashTimer = setTimeout(() => {
      btn._flashTimer = null;
      const prev = btn._flashPrev || '';
      delete btn._flashPrev;
      if (!btn.isConnected) return;
      btn.innerHTML = prev;
      btn.classList.remove('done');
    }, 1400);
  }

  function copyMessage(btn) {
    const conv = activeConv();
    if (!conv) return;
    const m = conv.messages.find((x) => x.id === btn.dataset.mid);
    if (!m || !m.content) return;
    copyText(m.content).then((ok) => {
      if (ok) flashCheck(btn);
      else toast('复制失败');
    });
  }

  function copyCode(btn) {
    const block = btn.closest('.codeblock');
    const code = block ? block.querySelector('pre code') : null;
    if (!code) return;
    copyText(code.textContent || '').then((ok) => {
      if (ok) flashCheck(btn);
      else toast('复制失败');
    });
  }

  // -------------------------------------------------------------------------
  // Popovers
  // -------------------------------------------------------------------------

  function closePopovers() {
    $$('.popover').forEach((p) => p.remove());
  }

  function positionPopover(el, rect, placement) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left;
    let top;
    if (placement === 'above') {
      left = rect.left;
      top = rect.top - h - 8;
    } else if (placement === 'above-right') {
      left = rect.right - w;
      top = rect.top - h - 8;
    } else if (placement === 'below-left') {
      left = rect.left;
      top = rect.bottom + 8;
    } else {
      left = rect.right - w;
      top = rect.bottom + 8;
    }
    left = Math.max(8, Math.min(left, vw - w - 8));
    if (top < 8) top = rect.bottom + 8;
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function openModelMenu(anchor, opts) {
    const options = opts || {};
    closePopovers();
    if (!state.providers.length) {
      toast('还没有提供商，请先在设置中添加');
      openSettings('providers');
      return;
    }
    const conv = activeConv();
    const current = options.current || (conv ? resolveModel(conv) : defaultModelInfo());

    let html = '<div class="popover-label">选择模型</div>';
    let count = 0;
    for (const p of state.providers) {
      if (!p.models || !p.models.length) continue;
      const pBrand = resolveProviderBrand(p);
      html += `<div class="popover-group">${brandIconHtml(pBrand, 13)}${esc(p.name)}</div>`;
      for (const m of p.models) {
        const selected = !!(current && current.provider.id === p.id && current.model === m);
        const mBrand = resolveModelBrand(m) || pBrand;
        const lead = mBrand ? brandIconHtml(mBrand, 16) : icon('sparkles', 15);
        html +=
          `<button class="popover-item${selected ? ' selected' : ''}" type="button" data-pm="${esc(m)}" data-pid="${p.id}">` +
          `${lead}<span class="pi-label">${esc(m)}</span>${selected ? icon('check', 16) : ''}` +
          `</button>`;
        count++;
      }
    }
    if (!count) {
      html += `<button class="popover-item" type="button" data-open-providers>${icon('plus', 16)}<span class="pi-label">还没有可用模型——去添加一个</span></button>`;
    }

    const el = document.createElement('div');
    el.className = 'popover';
    el.innerHTML = html;
    document.body.appendChild(el);
    positionPopover(el, anchor.getBoundingClientRect(), 'above');

    el.querySelectorAll('[data-pm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closePopovers();
        if (options.onPick) options.onPick(btn.dataset.pid, btn.dataset.pm);
        else chooseModel(btn.dataset.pid, btn.dataset.pm);
      });
    });
    const addBtn = el.querySelector('[data-open-providers]');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        closePopovers();
        openSettings('providers');
      });
    }
  }

  function chooseModel(pid, model) {
    const conv = activeConv();
    if (conv) {
      conv.model = model;
      conv.providerId = pid;
      if (!conv.messages.length) {
        state.settings.defaultProviderId = pid;
        state.settings.defaultModel = model;
      }
    } else {
      state.settings.defaultProviderId = pid;
      state.settings.defaultModel = model;
    }
    saveSoon(200);
    renderTopbar();
    updateComposer();
    renderSidebar();
    toast(`已切换到 ${model}`);
  }

  function openAssistantMenu(anchor) {
    closePopovers();
    const currentId = assistantScope();
    const countFor = (id) => state.conversations.filter((c) => (c.assistantId || '') === id).length;
    let html =
      `<div class="popover-label">切换助手 · 每个助手拥有独立的话题、提示词与权限</div>`;
    html +=
      `<button class="popover-item${currentId === '' ? ' selected' : ''}" type="button" data-asst="">` +
      `<span class="popover-avatar plain">${icon('bot', 14)}</span>` +
      `<span class="pi-main"><span class="pi-title">默认助手</span><span class="pi-sub">${countFor('')} 个话题 · 使用默认模型与系统提示词</span></span>` +
      `${currentId === '' ? icon('check', 16) : ''}` +
      `</button>`;
    for (const a of state.assistants) {
      const nm = (a.name || '新助手').trim() || '新助手';
      const sel = currentId === a.id;
      const prompt = String(a.systemPrompt || '').replace(/\s+/g, ' ').trim();
      const sub = `${countFor(a.id)} 个话题 · ${prompt ? prompt.slice(0, 32) + (prompt.length > 32 ? '…' : '') : '暂无系统提示词'}`;
      html +=
        `<button class="popover-item${sel ? ' selected' : ''}" type="button" data-asst="${esc(a.id)}">` +
        `<span class="popover-avatar">${esc(nm.slice(0, 1))}</span>` +
        `<span class="pi-main"><span class="pi-title">${esc(nm)}</span><span class="pi-sub">${esc(sub)}</span></span>` +
        `${sel ? icon('check', 16) : ''}` +
        `</button>`;
    }
    if (!state.assistants.length) {
      html += `<div class="popover-empty">还没有自定义助手，点下面的「新建助手」创建一个。</div>`;
    }
    html += `<div class="popover-sep"></div>`;
    html += `<button class="popover-item" type="button" data-asst-manage>${icon('settings', 15)}<span class="pi-label">管理助手…</span></button>`;
    html += `<button class="popover-item" type="button" data-asst-add>${icon('plus', 15)}<span class="pi-label">新建助手</span></button>`;

    const el = document.createElement('div');
    el.className = 'popover asst-popover';
    el.innerHTML = html;
    document.body.appendChild(el);
    positionPopover(el, anchor.getBoundingClientRect(), 'below-left');

    el.querySelectorAll('[data-asst]').forEach((btn) => {
      btn.addEventListener('click', () => chooseAssistant(btn.dataset.asst || ''));
    });
    const manage = el.querySelector('[data-asst-manage]');
    if (manage) {
      manage.addEventListener('click', () => {
        closePopovers();
        openSettings('assistants');
      });
    }
    const add = el.querySelector('[data-asst-add]');
    if (add) {
      add.addEventListener('click', () => {
        closePopovers();
        openSettings('assistants');
        addAssistant();
      });
    }
  }

  function chooseAssistant(id) {
    const asst = id ? findAssistant(id) : null;
    if (id && !asst) return;
    const nextScope = asst ? asst.id : '';
    const prevScope = assistantScope();
    const curConv = activeConv();
    if (curConv) rememberActiveFor(prevScope, curConv.id);
    closePopovers();
    if (prevScope === nextScope) return;

    state.settings.activeAssistantId = nextScope;
    // Switching assistant switches the whole topic space: restore that
    // assistant's last opened topic, or fall back to its most recent one.
    const scoped = sortedConversations(nextScope);
    const savedId = activeMap()[nextScope];
    const target = scoped.find((c) => c.id === savedId) || scoped[0] || null;
    state.activeId = target ? target.id : null;
    if (state.activeId) localStorage.setItem('kelivo.activeId', state.activeId);
    else localStorage.removeItem('kelivo.activeId');
    state.ui.stickBottom = true;
    if (isNarrow()) {
      state.ui.sidebarOpen = false;
      syncSidebarClasses();
    }
    state.ui.search = '';
    saveSoon(200);
    renderAll();
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
    toast(asst ? `已切换到助手「${asst.name || '新助手'}」` : '已切换为默认助手');
    if (!(state.ui.settings && state.ui.settings.open)) elComposerInput.focus();
  }

  function openConvMenu(anchor, id) {
    closePopovers();
    const conv = state.conversations.find((c) => c.id === id);
    if (!conv) return;
    const el = document.createElement('div');
    el.className = 'popover';
    el.style.minWidth = '190px';
    const item = (label, ic, danger) =>
      `<button class="popover-item${danger ? ' danger' : ''}" type="button">${icon(ic, 16)}<span class="pi-label">${label}</span></button>`;
    el.innerHTML = item('重命名', 'pencil') + item(conv.pinned ? '取消置顶' : '置顶', 'pin') + item('删除', 'trash', true);
    document.body.appendChild(el);
    positionPopover(el, anchor.getBoundingClientRect(), 'below');
    const btns = el.querySelectorAll('button');

    btns[0].addEventListener('click', () => {
      closePopovers();
      promptDialog({
        title: '重命名话题',
        value: conv.title || '',
        confirmText: '重命名',
        onConfirm: (v) => {
          const t = v.trim();
          if (!t) return;
          conv.title = t;
          conv.updatedAt = Date.now();
          saveSoon(200);
          renderSidebar();
          renderTopbar();
        },
      });
    });
    btns[1].addEventListener('click', () => {
      closePopovers();
      conv.pinned = !conv.pinned;
      saveSoon(200);
      renderSidebar();
    });
    btns[2].addEventListener('click', () => {
      closePopovers();
      confirmDialog({
        title: '删除话题？',
        message: `“${conv.title || DEFAULT_TITLE}”将从本机永久移除。`,
        confirmText: '删除',
        danger: true,
        onConfirm: () => deleteConversation(id),
      });
    });
  }

  // -------------------------------------------------------------------------
  // Dialogs
  // -------------------------------------------------------------------------

  function openDialog(html, bind, cls) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.style.zIndex = '100';
    wrap.innerHTML = `<div class="dialog${cls ? ' ' + cls : ''}" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(wrap);
    wrap.addEventListener('mousedown', (e) => {
      if (e.target === wrap) wrap.remove();
    });
    if (bind) bind(wrap, () => wrap.remove());
    const focusEl = wrap.querySelector('textarea, input[type="text"], .btn-primary');
    if (focusEl) setTimeout(() => focusEl.focus(), 30);
    return wrap;
  }

  function confirmDialog(opts) {
    openDialog(
      `<h3>${esc(opts.title)}</h3><p>${esc(opts.message || '')}</p>` +
        `<div class="dialog-actions">` +
        `<button class="btn-ghost" type="button" data-dialog="cancel">取消</button>` +
        `<button class="btn-primary" type="button" data-dialog="ok"${opts.danger ? ' style="background:var(--danger);color:var(--surface)"' : ''}>${esc(opts.confirmText || '确定')}</button>` +
        `</div>`,
      (wrap, close) => {
        wrap.querySelector('[data-dialog="cancel"]').addEventListener('click', close);
        wrap.querySelector('[data-dialog="ok"]').addEventListener('click', () => {
          close();
          if (opts.onConfirm) opts.onConfirm();
        });
      }
    );
  }

  function promptDialog(opts) {
    openDialog(
      `<h3>${esc(opts.title)}</h3>${opts.hint ? `<p>${esc(opts.hint)}</p>` : ''}` +
        `<textarea data-dialog-input placeholder="${esc(opts.placeholder || '')}">${esc(opts.value || '')}</textarea>` +
        `<div class="dialog-actions">` +
        `<button class="btn-ghost" type="button" data-dialog="cancel">取消</button>` +
        `<button class="btn-primary" type="button" data-dialog="ok">${esc(opts.confirmText || '保存')}</button>` +
        `</div>`,
      (wrap, close) => {
        const input = wrap.querySelector('[data-dialog-input]');
        const ok = () => {
          const v = input.value;
          close();
          if (opts.onConfirm) opts.onConfirm(v);
        };
        wrap.querySelector('[data-dialog="cancel"]').addEventListener('click', close);
        wrap.querySelector('[data-dialog="ok"]').addEventListener('click', ok);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            ok();
          }
        });
      }
    );
  }

  // -------------------------------------------------------------------------
  // Context compression: planning, prompt building, model call & apply
  // -------------------------------------------------------------------------

  function compOptionsFromUi(ui) {
    return {
      scope: ui.scope,
      method: ui.method,
      templateId: ui.templateId,
      providerId: ui.providerId,
      modelId: ui.modelId,
      keepRecentUserTurns: ui.keepRecentUserTurns,
      newConversation: !!ui.newConversation,
      focus: ui.focus,
      summaryTokens: ui.summaryTokens,
      includeAttachmentsAndTools: !!ui.includeAttachmentsAndTools,
      keepUserWords: !!ui.keepUserWords,
      includeReference: !!ui.includeReference,
      includeInstructionInjection: !!ui.includeInstructionInjection,
      replaceConsumedTools: !!ui.replaceConsumedTools,
      summaryInWorldBookScan: !!ui.summaryInWorldBookScan,
    };
  }

  function compressionModelFor(conv, opts) {
    const o = opts || {};
    const d = compressionDefaults();
    const pid = String(o.providerId || d.providerId || '');
    let mid = String(o.modelId || d.modelId || '');
    let provider = pid ? state.providers.find((p) => p.id === pid) : null;
    let model = mid;
    if (!provider || !model) {
      const info = resolveModel(conv);
      if (info) {
        provider = info.provider;
        model = info.model;
      }
    }
    if (!provider || !model) {
      const fallback = defaultModelInfo();
      if (fallback) {
        provider = fallback.provider;
        model = fallback.model;
      }
    }
    if (!provider || !model) throw new Error('还没有可用的模型，请先添加模型提供商');
    return { provider, model };
  }

  function compressionPlanForConv(conv, opts) {
    const o = opts || {};
    const active = contextMessages(conv).filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        !m.error &&
        (String(m.content || '').trim() || (m.role === 'user' && Array.isArray(m.images) && m.images.length))
    );
    const msgs = active.filter((m) => m.id !== state.activeAssistantId);
    const n = msgs.length;
    const scope = ['keepRecent', 'unlimited', 'earlier', 'recent'].includes(o.scope) ? o.scope : 'keepRecent';
    let summarize = [];
    let kept = [];
    let keepTurns = 0;
    if (scope === 'unlimited') {
      summarize = msgs.slice();
      kept = [];
    } else if (scope === 'keepRecent') {
      keepTurns = Math.round(clampNumber(o.keepRecentUserTurns, 3, 1, 20));
      const userIdx = [];
      for (let i = 0; i < n; i++) if (msgs[i].role === 'user') userIdx.push(i);
      const cut = userIdx.length > keepTurns ? userIdx[userIdx.length - keepTurns] : 0;
      summarize = msgs.slice(0, cut);
      kept = msgs.slice(cut);
    } else if (scope === 'earlier' || scope === 'recent') {
      const half = Math.floor(n / 2);
      if (half < 1) {
        summarize = [];
        kept = msgs.slice();
      } else if (scope === 'earlier') {
        summarize = msgs.slice(0, half);
        kept = msgs.slice(half);
      } else {
        summarize = msgs.slice(n - half);
        kept = msgs.slice(0, n - half);
      }
    }
    const excludedIds = summarize.map((m) => String(m.id));
    const idSet = new Set(excludedIds);
    let throughMessageId = '';
    for (let i = (conv.messages || []).length - 1; i >= 0; i--) {
      const m = conv.messages[i];
      if (m && idSet.has(String(m.id))) {
        throughMessageId = String(m.id);
        break;
      }
    }
    const prevState = activeContextState(conv);
    return {
      msgs: summarize,
      kept,
      excludedIds,
      throughMessageId,
      previousSummary: prevState.summary || '',
      totalInContext: n,
      scope,
      keepTurns,
    };
  }

  function compressionMaterial(conv, plan, opts) {
    const o = opts || {};
    const includeAtt = o.includeAttachmentsAndTools !== false;
    const replaceTools = !!o.replaceConsumedTools;
    const lines = [];
    for (const m of plan.msgs || []) {
      let content = String(m.content || '').trim();
      const imgs = m.role === 'user' && Array.isArray(m.images) ? m.images.filter((im) => im && im.id) : [];
      if (imgs.length) {
        const tag = imgs.map((im) => `[图片 ${im.id}${im.width && im.height ? ` ${im.width}x${im.height}` : ''}]`).join(' ');
        content = content ? `${content}\n${tag}` : tag;
      }
      if (includeAtt && Array.isArray(m.tools) && m.tools.length) {
        const tl = m.tools.map((t) => {
          const name = (t && t.name) || 'tool';
          if (replaceTools) {
            const ref = (t && (t.title || t.query || t.url)) || '';
            return `[已读工具结果引用：${name}${ref ? ` · ${String(ref).slice(0, 120)}` : ''}]`;
          }
          const detail = [t && (t.query || t.url || t.title || ''), t && (t.summary || ''), t && (t.error || '')]
            .filter(Boolean)
            .join(' · ');
          return `[工具 ${name}${detail ? `：${String(detail).slice(0, 300)}` : ''}]`;
        });
        content = content ? `${content}\n${tl.join('\n')}` : tl.join('\n');
      }
      if (!content) continue;
      lines.push(`${m.role === 'assistant' ? 'Assistant' : 'User'}: ${content}`);
    }
    return lines.join('\n\n');
  }

  function compressionBackground(conv, opts) {
    const o = opts || {};
    if (o.includeReference === false) return '';
    const asst = assistantOfConv(conv);
    const base = asst ? asst.systemPrompt : state.settings.systemPrompt;
    const parts = [];
    if (String(base || '').trim()) parts.push(String(base).trim());
    if (asst) {
      if (!memCfg().legacyMode) {
        const inj = buildMemoryInjectionParts(asst, conv);
        if (inj.text) parts.push(inj.text);
      }
      const mems = (asst.memories || []).filter((m) => m && String(m.content || '').trim());
      if (mems.length) parts.push('<memories>\n' + mems.map((m) => `- ${String(m.content).trim()}`).join('\n') + '\n</memories>');
    }
    let text = parts.join('\n\n');
    if (text.length > 20000) text = text.slice(0, 20000) + '\n…（背景已截断）';
    return text;
  }

  function compressionPromptInputs(conv, opts) {
    const o = opts || {};
    const template = templateById(o.templateId);
    const background = compressionBackground(conv, o);
    const lang = resolvedMemoryPromptLang() === 'en' ? 'en-US' : 'zh-CN';
    const locale = template.outputLanguage === 'zh' ? 'zh-CN' : template.outputLanguage === 'en' ? 'en-US' : lang;
    const targetTokens = Math.round(clampNumber(o.summaryTokens, compressionDefaults().summaryTokens || 4096, 256, 32768));
    return {
      template,
      background,
      locale,
      targetTokens,
      focus: String(o.focus || '').trim(),
      keepUserWords: !!o.keepUserWords,
    };
  }

  function fillCompressionTemplate(template, vars) {
    const prompt = String((template && template.prompt) || '');
    const has = (k) => prompt.includes('{' + k + '}');
    const out = prompt.replace(/\{(content|previous_summary|background|focus|target_tokens|locale)\}/g, (_, k) =>
      vars[k] == null ? '' : String(vars[k])
    );
    const extra = [];
    if (!has('content')) extra.push('## 对话内容\n' + vars.content);
    if (vars.previous_summary && !has('previous_summary')) extra.push('## 更早内容的已有摘要\n' + vars.previous_summary);
    if (vars.background && !has('background')) extra.push('## 背景（系统提示词、记忆与用户画像）\n' + vars.background);
    if (vars.focus && !has('focus')) extra.push('## 压缩重点\n' + vars.focus);
    if (vars.keepUserWords) extra.push('## 额外要求\n尽量保留用户原话与关键措辞，必要时用引号直接引用。');
    if (!has('target_tokens')) extra.push(`## 长度要求\n摘要控制在约 ${vars.target_tokens} tokens 以内；只保留有内容的栏目。`);
    if (!has('locale')) {
      extra.push('## 输出语言\n' + (vars.locale === 'en-US' ? 'Write the summary in English.' : '请使用简体中文输出摘要。'));
    }
    return [out.trim(), ...extra].filter(Boolean).join('\n\n---\n\n');
  }

  function buildCompressionPreview(conv, opts) {
    const plan = compressionPlanForConv(conv, opts);
    const inputs = compressionPromptInputs(conv, opts);
    const material = compressionMaterial(conv, plan, opts);
    const prompt = fillCompressionTemplate(inputs.template, {
      content: material,
      previous_summary: plan.previousSummary || '',
      background: inputs.background,
      focus: inputs.focus,
      target_tokens: inputs.targetTokens,
      locale: inputs.locale,
      keepUserWords: inputs.keepUserWords,
    });
    return { plan, template: inputs.template, prompt, material };
  }

  function splitCompressionText(text, size) {
    const s = String(text || '');
    if (s.length <= size) return [s];
    const chunks = [];
    let rest = s;
    while (rest.length > size) {
      let cut = rest.lastIndexOf('\n', size);
      if (cut < Math.floor(size * 0.5)) cut = size;
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^\n+/, '');
    }
    if (rest) chunks.push(rest);
    return chunks;
  }

  async function callCompressionModel(modelInfo, prompt) {
    const { provider, model } = modelInfo;
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: {
          type: provider.type || 'openai',
          baseUrl: provider.baseUrl || '',
          apiKey: provider.apiKey || '',
          id: provider.id || '',
          name: provider.name || '',
        },
        model,
        system: '',
        messages: [{ role: 'user', content: prompt }],
        stream: false,
      }),
    });
    if (!res.ok || !res.body) {
      const raw = await res.text().catch(() => '');
      throw new Error(extractError(raw, res.status));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let text = '';
    let errMsg = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        let ev;
        try {
          ev = JSON.parse(data);
        } catch (err) {
          continue;
        }
        if (ev.type === 'delta' && ev.text) text += ev.text;
        else if (ev.type === 'error') errMsg = String(ev.message || '压缩模型返回错误');
      }
    }
    if (errMsg) throw new Error(errMsg);
    return text.trim();
  }

  async function runCompressionNow(conv, opts, onProgress) {
    const built = buildCompressionPreview(conv, opts);
    const plan = built.plan;
    if (!plan.excludedIds.length) throw new Error('没有符合条件的可压缩消息（当前压缩范围为空）');
    if (!built.material.trim()) throw new Error('选中的消息没有可压缩的文字内容');
    const modelInfo = compressionModelFor(conv, opts);
    const inputs = compressionPromptInputs(conv, opts);
    const chunks = splitCompressionText(built.material, 24000);
    let summary = plan.previousSummary || '';
    for (let i = 0; i < chunks.length; i++) {
      if (onProgress) onProgress(i + 1, chunks.length);
      const prompt = fillCompressionTemplate(inputs.template, {
        content: chunks[i],
        previous_summary: summary,
        background: inputs.background,
        focus: inputs.focus,
        target_tokens: inputs.targetTokens,
        locale: inputs.locale,
        keepUserWords: inputs.keepUserWords,
      });
      const out = await callCompressionModel(modelInfo, prompt);
      if (!out) throw new Error('压缩模型返回了空摘要');
      summary = out;
    }
    return { summary: String(summary || '').trim(), plan, template: inputs.template, modelInfo };
  }

  function rememberCompressionOptions(opts) {
    const d = compressionDefaults();
    d.templateId = opts.templateId || d.templateId;
    d.keepRecentUserTurns = Math.round(clampNumber(opts.keepRecentUserTurns, d.keepRecentUserTurns, 1, 20));
    d.includeReference = opts.includeReference !== false;
    d.includeAttachmentsAndTools = opts.includeAttachmentsAndTools !== false;
    d.keepUserWords = !!opts.keepUserWords;
    d.includeInstructionInjection = !!opts.includeInstructionInjection;
    d.replaceConsumedTools = !!opts.replaceConsumedTools;
    d.summaryInWorldBookScan = opts.summaryInWorldBookScan !== false;
    d.summaryTokens = Math.round(clampNumber(opts.summaryTokens, d.summaryTokens, 256, 32768));
    if (opts.providerId) d.providerId = String(opts.providerId);
    if (opts.modelId) d.modelId = String(opts.modelId);
    state.settings.compressionDefaults = d;
  }

  function applyCompressionOp(conv, plan, summary, opts, template, modelInfo, extra) {
    const now = Date.now();
    const op = {
      id: uid('cop'),
      kind: 'compress',
      createdAt: now,
      throughMessageId: plan.throughMessageId || '',
      excludedIds: plan.excludedIds.slice(),
      coveredCount: plan.excludedIds.length,
      summary: String(summary || ''),
      previousSummary: plan.previousSummary || '',
      templateId: template ? template.id : '',
      templateName: template ? template.name : '',
      model: modelInfo ? modelInfo.model : '',
      providerId: modelInfo && modelInfo.provider ? modelInfo.provider.id : '',
      method: 'text',
      focus: String(opts.focus || ''),
      keepTurnCount: plan.keepTurns || 0,
      automatic: !!(extra && extra.automatic),
    };
    conv.contextOps = Array.isArray(conv.contextOps) ? conv.contextOps : [];
    conv.contextOps.push(op);
    conv.updatedAt = now;
    return op;
  }

  function createContinuationConversation(conv, out, opts, plan) {
    const now = Date.now();
    const nc = {
      id: uid('c'),
      title: `${conv.title || DEFAULT_TITLE} · 继续`,
      createdAt: now,
      updatedAt: now,
      pinned: false,
      providerId: conv.providerId || '',
      model: conv.model || '',
      assistantId: conv.assistantId || '',
      messages: (plan.kept || []).map((m) => Object.assign({}, m)),
      compression: Object.assign({}, convCompression(conv), { mode: 'off' }),
      imageContext: { automatic: true, allowRecall: false, pinned: [], excluded: [] },
      contextOps: [
        {
          id: uid('cop'),
          kind: 'compress',
          createdAt: now,
          throughMessageId: '',
          excludedIds: [],
          coveredCount: plan.excludedIds.length,
          summary: out.summary,
          templateId: out.template.id,
          templateName: out.template.name,
          model: out.modelInfo.model,
          providerId: out.modelInfo.provider.id,
          method: 'text',
          focus: String(opts.focus || ''),
          inheritedFrom: conv.id,
          automatic: false,
        },
      ],
    };
    state.conversations.push(nc);
    return nc;
  }

  async function maybeAutoCompress(conv) {
    if (!conv || conv.id === state.creatingContinuationId) return;
    const cc = convCompression(conv);
    if (cc.mode !== 'auto') return;
    if (state.compressingConvId) return;
    const snap = contextSnapshot(conv);
    if (!snap.window || !snap.ratio || snap.ratio < cc.triggerInputRatio) return;
    const d = compressionDefaults();
    const opts = {
      scope: 'keepRecent',
      method: 'text',
      templateId: d.templateId || 'general',
      providerId: d.providerId || '',
      modelId: d.modelId || '',
      keepRecentUserTurns: cc.keepRecentUserTurns,
      newConversation: false,
      focus: '',
      summaryTokens: cc.summaryTokens || d.summaryTokens || 4096,
      includeAttachmentsAndTools: d.includeAttachmentsAndTools !== false,
      keepUserWords: !!d.keepUserWords,
      includeReference: d.includeReference !== false,
      includeInstructionInjection: !!d.includeInstructionInjection,
      replaceConsumedTools: !!d.replaceConsumedTools,
      summaryInWorldBookScan: d.summaryInWorldBookScan !== false,
    };
    let base;
    try {
      base = compressionPlanForConv(conv, opts);
    } catch (err) {
      return;
    }
    if (!base.excludedIds.length) return;
    state.compressingConvId = conv.id;
    toast('上下文接近上限，正在自动压缩历史…');
    try {
      const out = await runCompressionNow(conv, opts);
      applyCompressionOp(conv, out.plan, out.summary, opts, out.template, out.modelInfo, { automatic: true });
      await saveNow();
      if (state.activeId === conv.id) {
        renderChat();
        updateComposer();
      }
      toast(`已自动压缩 ${out.plan.excludedIds.length} 条消息`);
    } catch (err) {
      toast('自动压缩失败：' + String((err && err.message) || err));
    } finally {
      state.compressingConvId = null;
    }
  }

  // -------------------------------------------------------------------------
  // Context operations: undo, clear, records, chat menu
  // -------------------------------------------------------------------------

  function undoContextOp(opId) {
    const conv = activeConv();
    if (!conv || !Array.isArray(conv.contextOps) || !conv.contextOps.length) return;
    let idx = opId ? conv.contextOps.findIndex((o) => o && String(o.id) === String(opId)) : -1;
    if (idx < 0 && !opId) idx = conv.contextOps.length - 1;
    if (idx < 0) {
      toast('找不到这条上下文操作记录');
      return;
    }
    const op = conv.contextOps[idx];
    conv.contextOps.splice(idx, 1);
    conv.updatedAt = Date.now();
    saveSoon(0);
    renderChat();
    renderTopbar();
    updateComposer();
    toast(op && op.kind === 'clear' ? '已撤销清空上下文' : '已撤销压缩');
  }

  function confirmClearContext(conv) {
    if (!conv) return;
    const included = contextMessages(conv).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error);
    if (!included.length) {
      toast('当前上下文已经是空的');
      return;
    }
    confirmDialog({
      title: '清空上下文？',
      message: `将清空当前上下文中的 ${included.length} 条消息。聊天记录仍会保留，但模型之后的回复将不再读取这些内容。`,
      confirmText: '清空上下文',
      danger: true,
      onConfirm: () => {
        const ids = included.map((m) => String(m.id));
        conv.contextOps = Array.isArray(conv.contextOps) ? conv.contextOps : [];
        conv.contextOps.push({
          id: uid('cop'),
          kind: 'clear',
          createdAt: Date.now(),
          throughMessageId: ids[ids.length - 1] || '',
          excludedIds: ids,
          coveredCount: ids.length,
        });
        conv.updatedAt = Date.now();
        saveSoon(0);
        renderChat();
        renderTopbar();
        updateComposer();
        toast(`已清空上下文（${ids.length} 条消息）`);
      },
    });
  }

  function openChatMenu(anchor) {
    closePopovers();
    const conv = activeConv();
    if (!conv) {
      toast('请先打开一个话题');
      return;
    }
    const cc = convCompression(conv);
    const contextCount = contextMessages(conv).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error).length;
    const el = document.createElement('div');
    el.className = 'popover chat-menu-popover';
    el.style.minWidth = '238px';
    el.innerHTML =
      `<div class="popover-item chat-menu-toggle" role="button" tabindex="0" data-cm="auto">` +
      `${icon('sparkles', 16)}<span class="pi-label">本对话自动压缩</span>${sw(cc.mode === 'auto', '')}` +
      `</div>` +
      `<button class="popover-item" type="button" data-cm="compress">${icon('archive', 16)}<span class="pi-label">立即压缩</span><span class="pi-hint">${icon('chevron-right', 14)}</span></button>` +
      `<button class="popover-item" type="button" data-cm="records">${icon('clock', 16)}<span class="pi-label">压缩与清空记录</span><span class="pi-hint">${icon('chevron-right', 14)}</span></button>` +
      `<button class="popover-item" type="button" data-cm="images">${icon('image', 16)}<span class="pi-label">图片上下文</span><span class="pi-hint">${icon('chevron-right', 14)}</span></button>` +
      `<div class="popover-sep"></div>` +
      `<button class="popover-item danger" type="button" data-cm="clear">${icon('trash', 16)}<span class="pi-label">清空上下文</span><span class="pi-hint">${contextCount} 条消息</span></button>`;
    document.body.appendChild(el);
    positionPopover(el, anchor.getBoundingClientRect(), 'below');
    el.querySelectorAll('[data-cm]').forEach((node) => {
      node.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const act = node.dataset.cm;
        if (act === 'auto') {
          const cur = convCompression(conv);
          cur.mode = cur.mode === 'auto' ? 'off' : 'auto';
          saveSoon(200);
          const swEl = node.querySelector('.switch');
          if (swEl) swEl.classList.toggle('on', cur.mode === 'auto');
          toast(cur.mode === 'auto' ? '已开启本对话自动压缩' : '已关闭本对话自动压缩');
          return;
        }
        closePopovers();
        if (act === 'compress') openCompressionDialog(conv.id);
        else if (act === 'records') openContextRecordsDialog(conv.id);
        else if (act === 'images') openImageContextDialog(conv.id);
        else if (act === 'clear') confirmClearContext(conv);
      });
    });
  }

  function openContextRecordsDialog(convId) {
    const conv = state.conversations.find((c) => c.id === convId) || activeConv();
    if (!conv) return;
    const wrap = openDialog('', (wrap, close) => {
      const render = () => {
        const ops = (Array.isArray(conv.contextOps) ? conv.contextOps : []).slice().reverse();
        const rows = ops.length
          ? ops
              .map((op) => {
                const isClear = op.kind === 'clear';
                const title = isClear
                  ? `清空上下文 · ${Number(op.coveredCount) || 0} 条消息`
                  : `压缩 ${Number(op.coveredCount) || (Array.isArray(op.excludedIds) ? op.excludedIds.length : 0)} 条消息`;
                const meta = isClear
                  ? fmtOpTime(op.createdAt)
                  : [op.templateName || '', op.model || '', op.automatic ? '自动' : '', fmtOpTime(op.createdAt)].filter(Boolean).join(' · ');
                const body = isClear
                  ? '<div class="rec-note">这些消息仍保留在聊天中，但不会被发送给模型。</div>'
                  : `${op.focus ? `<div class="rec-note">压缩重点：${esc(op.focus)}</div>` : ''}<pre class="rec-summary">${esc(String(op.summary || ''))}</pre>`;
                return (
                  `<div class="rec-item${isClear ? ' is-clear' : ''}" data-op="${esc(op.id || '')}">` +
                  `<div class="rec-head"><span class="rec-ic">${icon('archive', 15)}</span><span class="rec-title">${esc(title)}</span><span class="rec-meta">${esc(meta)}</span></div>` +
                  body +
                  `<div class="rec-actions"><button class="text-btn" type="button" data-rec-undo="${esc(op.id || '')}">撤销这条记录</button></div>` +
                  `</div>`
                );
              })
              .join('')
          : `<div class="cmp-empty">${icon('clock', 22)}<span>暂无压缩或清空记录</span></div>`;
        wrap.querySelector('.dialog').innerHTML =
          `<div class="cmp-head"><div class="cmp-head-side"></div><h3>压缩与清空记录</h3><button class="icon-btn" type="button" data-rec="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
          `<div class="cmp-body"><p class="cmp-sub">当前对话的上下文操作记录（最新的在最上面）。撤销后对应消息会重新发送给模型。</p><div class="rec-list">${rows}</div></div>` +
          `<div class="cmp-foot"><button class="text-btn cmp-foot-side" type="button" data-rec="undo-last"${ops.length ? '' : ' disabled'}>撤销最近一次</button><button class="cmp-start danger" type="button" data-rec="clear-all"${ops.length ? '' : ' disabled'}>清空全部记录</button></div>`;
      };
      wrap.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-rec], [data-rec-undo]');
        if (!btn) return;
        if (btn.dataset.recUndo) {
          conv.contextOps = (conv.contextOps || []).filter((o) => String(o.id) !== String(btn.dataset.recUndo));
          conv.updatedAt = Date.now();
          saveSoon(0);
          renderChat();
          updateComposer();
          render();
          toast('已撤销该记录');
          return;
        }
        const act = btn.dataset.rec;
        if (act === 'close') {
          close();
        } else if (act === 'undo-last') {
          if (conv.contextOps && conv.contextOps.length) {
            conv.contextOps.pop();
            conv.updatedAt = Date.now();
            saveSoon(0);
            renderChat();
            updateComposer();
            render();
            toast('已撤销最近一次操作');
          }
        } else if (act === 'clear-all') {
          if (!conv.contextOps || !conv.contextOps.length) return;
          confirmDialog({
            title: '清空全部上下文记录？',
            message: '所有压缩与清空记录都会被移除，模型将重新看到完整的对话历史。',
            confirmText: '清空全部',
            danger: true,
            onConfirm: () => {
              conv.contextOps = [];
              conv.updatedAt = Date.now();
              saveSoon(0);
              renderChat();
              updateComposer();
              render();
              toast('已清空全部上下文记录');
            },
          });
        }
      });
      render();
    }, 'cmp-dialog rec-dialog');
  }

  // -------------------------------------------------------------------------
  // Image context manager
  // -------------------------------------------------------------------------

  function collectImageContextItems(conv) {
    const items = [];
    const seen = new Set();
    for (const it of state.pendingImages || []) {
      if (!it || it.status !== 'ready' || !it.id) continue;
      seen.add(String(it.id));
      items.push({
        id: String(it.id),
        name: it.name || it.id,
        mime: it.mime || '',
        width: it.width || 0,
        height: it.height || 0,
        size: it.size || 0,
        source: 'pending',
        key: it.key,
        excluded: !!it.excluded,
        pinned: !!it.pinned,
      });
    }
    const msgs = conv && Array.isArray(conv.messages) ? conv.messages : [];
    const ic = convImageContext(conv);
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m || m.role !== 'user' || !Array.isArray(m.images)) continue;
      for (const im of m.images) {
        if (!im || !im.id || seen.has(String(im.id))) continue;
        seen.add(String(im.id));
        items.push({
          id: String(im.id),
          name: im.name || im.id,
          mime: im.mime || '',
          width: im.width || 0,
          height: im.height || 0,
          size: im.size || 0,
          source: 'history',
          msgId: m.id,
          excluded: ic.excluded.includes(String(im.id)),
          pinned: ic.pinned.includes(String(im.id)),
        });
      }
    }
    return items;
  }

  function openImageContextDialog(convId) {
    const conv = state.conversations.find((c) => c.id === convId) || activeConv();
    if (!conv && !(state.pendingImages || []).length) {
      toast('请先打开一个话题');
      return;
    }
    const ic = conv ? convImageContext(conv) : { automatic: true, allowRecall: false, pinned: [], excluded: [] };
    const wrap = openDialog('', (wrap, close) => {
      const render = () => {
        const items = collectImageContextItems(conv);
        const histMsgs = conv ? contextMessages(conv) : [];
        const plan = conv ? computeImageSendPlan(conv, histMsgs) : null;
        const rows = items.map((it) => {
          const willSend = it.source === 'pending' ? !it.excluded : !!(plan && plan.kept.has(it.id));
          const badge = it.excluded
            ? '<span class="imgctx-badge is-off">已排除</span>'
            : willSend
              ? '<span class="imgctx-badge">本轮发送</span>'
              : '<span class="imgctx-badge is-muted">已收起</span>';
          const sub = [it.width && it.height ? `${it.width}×${it.height}` : '', it.size ? `编码后 ${fmtBytes(it.size)}` : '']
            .filter(Boolean)
            .join(' · ');
          const src = `/api/uploads/${encodeURIComponent(it.id)}`;
          return (
            `<div class="imgctx-item" data-img="${esc(it.id)}" data-src="${esc(it.source)}">` +
            `<div class="imgctx-thumb"><img src="${esc(src)}" alt="${esc(it.name)}" loading="lazy" /></div>` +
            `<div class="imgctx-main">` +
            `<div class="imgctx-name">${esc(it.name)}</div>` +
            `<div class="imgctx-sub">${esc(it.id)}</div>` +
            `<div class="imgctx-sub">${esc(sub || '图片')}</div>` +
            `<div class="imgctx-state${it.excluded ? ' is-off' : ''}">${badge}${it.pinned ? `<span class="imgctx-pin">${icon('pin', 11)} 已固定</span>` : ''}</div>` +
            `</div>` +
            `<div class="imgctx-actions">` +
            `<button class="ic-btn${it.excluded ? ' active' : ''}" type="button" data-img-act="exclude" data-id="${esc(it.id)}" data-source="${esc(it.source)}" title="${it.excluded ? '恢复本轮发送' : '排除本轮发送'}" aria-label="${it.excluded ? '恢复本轮发送' : '排除本轮发送'}">${icon('image', 17)}</button>` +
            `<button class="ic-btn${it.pinned ? ' active' : ''}" type="button" data-img-act="pin" data-id="${esc(it.id)}" data-source="${esc(it.source)}" title="${it.pinned ? '取消固定' : '固定（优先保留）'}" aria-label="${it.pinned ? '取消固定' : '固定'}">${icon('pin', 17)}</button>` +
            `<button class="ic-btn" type="button" data-img-act="add" data-id="${esc(it.id)}" title="再次添加到输入框" aria-label="再次添加到输入框">${icon('plus', 17)}</button>` +
            `</div>` +
            `</div>`
          );
        }).join('');
        const total = items.length;
        const sendCount = items.filter((it) => (it.source === 'pending' ? !it.excluded : !!(plan && plan.kept.has(it.id)))).length;
        wrap.querySelector('.dialog').innerHTML =
          `<div class="cmp-head"><div class="cmp-head-side"></div><h3>图片上下文</h3><button class="icon-btn" type="button" data-img-act="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
          `<div class="cmp-body">` +
          `<p class="cmp-sub">管理本轮使用的图片，原图仍保留在聊天中。</p>` +
          `<div class="cmp-card">` +
          `<div class="cmp-toggle-row"><div class="cmp-toggle-main"><div class="cmp-toggle-title">自动管理历史图片</div><div class="cmp-toggle-desc">超过保留张数或图片预算时收起旧图，优先保留你上传的图片。</div></div>${sw(ic.automatic, 'data-img-toggle="automatic"')}</div>` +
          `<div class="cmp-toggle-row"><div class="cmp-toggle-main"><div class="cmp-toggle-title">允许模型回读历史图片</div><div class="cmp-toggle-desc">允许模型通过 view_image 按需回读本对话的历史图片。关闭后不影响随消息直接发送的图片、历史图片自动管理及工作区文件访问。</div></div>${sw(ic.allowRecall, 'data-img-toggle="allowRecall"')}</div>` +
          `</div>` +
          `<div class="imgctx-count-head"><div class="imgctx-count-title">本轮发送 ${sendCount} / ${total} 张</div><div class="cmp-sub">可逐张排除、固定以优先保留，或再次添加到输入框。</div></div>` +
          `<div class="imgctx-group-label">你上传的图片 ${total}</div>` +
          (rows ? `<div class="imgctx-list">${rows}</div>` : `<div class="cmp-empty">${icon('image', 22)}<span>还没有图片。在输入框添加或粘贴图片后，可在这里管理。</span></div>`) +
          `</div>`;
      };
      wrap.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-img-toggle]');
        if (toggle) {
          const field = toggle.dataset.imgToggle;
          if (field === 'automatic' || field === 'allowRecall') {
            ic[field] = !ic[field];
            if (conv) conv.updatedAt = Date.now();
            saveSoon(150);
            render();
          }
          return;
        }
        const btn = e.target.closest('[data-img-act]');
        if (!btn) return;
        const act = btn.dataset.imgAct;
        if (act === 'close') {
          close();
          return;
        }
        if (act === 'exclude') {
          const id = btn.dataset.id || '';
          if (btn.dataset.source === 'pending') {
            const p = (state.pendingImages || []).find((x) => String(x.id) === id);
            if (p) p.excluded = !p.excluded;
            renderPendingImages();
            updateComposer();
          } else {
            const idx = ic.excluded.indexOf(id);
            if (idx >= 0) ic.excluded.splice(idx, 1);
            else ic.excluded.push(id);
            if (conv) conv.updatedAt = Date.now();
            saveSoon(150);
          }
          render();
          return;
        }
        if (act === 'pin') {
          const id = btn.dataset.id || '';
          if (btn.dataset.source === 'pending') {
            const p = (state.pendingImages || []).find((x) => String(x.id) === id);
            if (p) p.pinned = !p.pinned;
            renderPendingImages();
          } else {
            const idx = ic.pinned.indexOf(id);
            if (idx >= 0) ic.pinned.splice(idx, 1);
            else ic.pinned.push(id);
            if (conv) conv.updatedAt = Date.now();
            saveSoon(150);
          }
          render();
          return;
        }
        if (act === 'add') {
          const id = btn.dataset.id || '';
          const items = collectImageContextItems(conv);
          const it = items.find((x) => x.id === id);
          if (!it) return;
          if ((state.pendingImages || []).some((p) => p.id === id)) {
            toast('这张图片已经在输入框里了');
            return;
          }
          if ((state.pendingImages || []).length >= MAX_PENDING_IMAGES) {
            toast(`一条消息最多发送 ${MAX_PENDING_IMAGES} 张图片`);
            return;
          }
          state.pendingImages.push({
            key: uid('pimg'),
            id: it.id,
            mime: it.mime || '',
            name: it.name || it.id,
            width: it.width || 0,
            height: it.height || 0,
            size: it.size || 0,
            status: 'ready',
            previewUrl: `/api/uploads/${encodeURIComponent(it.id)}`,
            excluded: false,
            pinned: false,
          });
          renderPendingImages();
          updateComposer();
          render();
          toast('已添加到输入框');
        }
      });
      render();
    }, 'cmp-dialog imgctx-dialog');
  }

  // -------------------------------------------------------------------------
  // Small dialog helpers & template manager
  // -------------------------------------------------------------------------

  function openChoicesDialog(opts) {
    const options = Array.isArray(opts.options) ? opts.options : [];
    const value = opts.value;
    openDialog(
      `<div class="cmp-head"><div class="cmp-head-side"></div><h3>${esc(opts.title || '选择')}</h3><button class="icon-btn" type="button" data-choice="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
        `<div class="cmp-body"><div class="choice-list">` +
        options
          .map(
            (o) =>
              `<button class="choice-row${o.value === value ? ' selected' : ''}" type="button" data-choice-value="${esc(String(o.value))}">` +
              `<span class="choice-main"><span class="choice-label">${esc(o.label)}</span>${o.desc ? `<span class="choice-desc">${esc(o.desc)}</span>` : ''}</span>` +
              `${o.value === value ? icon('check', 18) : ''}` +
              `</button>`
          )
          .join('') +
        `</div></div>`,
      (wrap, close) => {
        wrap.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-choice-value], [data-choice]');
          if (!btn) return;
          if (btn.dataset.choice === 'close') {
            close();
            return;
          }
          const v = btn.dataset.choiceValue;
          const picked = options.find((o) => String(o.value) === String(v));
          close();
          if (picked && opts.onPick) opts.onPick(picked.value, picked);
        });
      },
      'cmp-dialog choice-dialog'
    );
  }

  function openTextPreviewDialog(title, text, note) {
    openDialog(
      `<div class="cmp-head"><div class="cmp-head-side"></div><h3>${esc(title || '本地预览')}</h3><button class="icon-btn" type="button" data-preview="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
        `<div class="cmp-body">` +
        (note ? `<p class="cmp-sub">${esc(note)}</p>` : '') +
        `<pre class="cmp-preview-text">${esc(text || '')}</pre>` +
        `</div>` +
        `<div class="cmp-foot"><button class="btn-ghost cmp-foot-side" type="button" data-preview="close">关闭</button><button class="btn-ghost" type="button" data-preview="copy">${icon('copy', 15)} 复制内容</button></div>`,
      (wrap, close) => {
        wrap.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-preview]');
          if (!btn) return;
          if (btn.dataset.preview === 'close') close();
          else if (btn.dataset.preview === 'copy') {
            copyText(text || '');
            toast('已复制发送内容');
          }
        });
      },
      'cmp-dialog preview-dialog'
    );
  }

  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text || '')).catch(() => {});
        return;
      }
    } catch (err) {
      /* fall through */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = String(text || '');
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch (err) {
      /* ignore */
    }
  }

  function downloadTextFile(fileName, text, mime) {
    try {
      const blob = new Blob([String(text || '')], { type: mime || 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) {
      toast('导出失败：' + String((err && err.message) || err));
    }
  }

  function templateJson(t) {
    return JSON.stringify(
      {
        formatVersion: 1,
        id: t.id,
        name: t.name,
        description: t.description || '',
        scene: t.scene || 'custom',
        outputLanguage: t.outputLanguage || 'conversation',
        prompt: t.prompt || '',
      },
      null,
      2
    );
  }

  function sampleTemplatePreviewText(tpl) {
    const conv = activeConv();
    const template = {
      id: tpl.id || 'preview',
      name: tpl.name || '预览模板',
      prompt: String(tpl.prompt || ''),
      outputLanguage: tpl.outputLanguage || 'conversation',
      builtin: false,
    };
    const lang = resolvedMemoryPromptLang() === 'en' ? 'en-US' : 'zh-CN';
    const locale = template.outputLanguage === 'zh' ? 'zh-CN' : template.outputLanguage === 'en' ? 'en-US' : lang;
    if (conv && conv.messages && conv.messages.length) {
      try {
        const opts = {
          scope: 'unlimited',
          summaryTokens: 4096,
          includeReference: true,
          includeAttachmentsAndTools: true,
          focus: '',
          keepUserWords: false,
        };
        const plan = compressionPlanForConv(conv, opts);
        const material = compressionMaterial(conv, plan, opts);
        const background = compressionBackground(conv, opts);
        return fillCompressionTemplate(template, {
          content: material,
          previous_summary: plan.previousSummary || '',
          background,
          focus: '',
          target_tokens: 4096,
          locale,
          keepUserWords: false,
        });
      } catch (err) {
        /* fall through to sample */
      }
    }
    return fillCompressionTemplate(template, {
      content: 'User: 你好\n\nAssistant: 你好！有什么可以帮你的？',
      previous_summary: '',
      background: '',
      focus: '',
      target_tokens: 4096,
      locale,
      keepUserWords: false,
    });
  }

  function openTemplateEditor(opts) {
    const o = opts || {};
    const base = o.template || null;
    const editing = {
      id: (base && !o.copy && !base.builtin) ? base.id : '',
      name: o.copy && base ? `${base.name} 副本` : base ? base.name : '',
      outputLanguage: base ? base.outputLanguage || 'conversation' : 'conversation',
      prompt: base ? base.prompt || '' : '',
      scene: base ? base.scene || 'custom' : 'custom',
    };
    const title = o.isNew || !base ? '新建模板' : '编辑模板';
    const wrap = openDialog(
      `<div class="cmp-head"><div class="cmp-head-side"></div><h3>${esc(title)}</h3><button class="icon-btn" type="button" data-tpl-ed="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
        `<div class="cmp-body tpl-ed-body">` +
        `<div class="tpl-ed-card">` +
        `<label class="tpl-ed-label" for="tplEdName">名称</label>` +
        `<input class="cmp-input" id="tplEdName" type="text" data-tpl-ed="name" placeholder="模板名称" value="${esc(editing.name)}" maxlength="60" />` +
        `<div class="tpl-ed-lang-row"><span class="tpl-ed-label">输出语言</span>` +
        `<select class="cmp-select" data-tpl-ed="lang">` +
        Object.entries(SUMMARY_LANG_LABELS)
          .map(([k, v]) => `<option value="${k}"${editing.outputLanguage === k ? ' selected' : ''}>${esc(v)}</option>`)
          .join('') +
        `</select></div>` +
        `</div>` +
        `<div class="tpl-ed-label tpl-ed-prompt-label">摘要提示词</div>` +
        `<textarea class="cmp-textarea" data-tpl-ed="prompt" placeholder="写下你希望模型如何整理摘要…">${esc(editing.prompt)}</textarea>` +
        `<div class="tpl-ed-hint">可以使用这些变量。如果提示词里没有加入历史内容，会自动附上：<br>` +
        `<code>{content}</code> · <code>{previous_summary}</code> · <code>{background}</code> · <code>{focus}</code> · <code>{target_tokens}</code> · <code>{locale}</code></div>` +
        `<button class="tpl-ed-preview-btn" type="button" data-tpl-ed="preview">${icon('file-text', 15)} 预览发送内容 · 不调用模型</button>` +
        `</div>` +
        `<div class="cmp-foot"><button class="btn-ghost cmp-foot-side" type="button" data-tpl-ed="close">取消</button><button class="cmp-start" type="button" data-tpl-ed="save">保存</button></div>`,
      (wrap, close) => {
        const dialog = wrap.querySelector('.dialog');
        const sync = () => {
          const nameEl = dialog.querySelector('[data-tpl-ed="name"]');
          const promptEl = dialog.querySelector('[data-tpl-ed="prompt"]');
          const langEl = dialog.querySelector('[data-tpl-ed="lang"]');
          editing.name = nameEl ? nameEl.value : editing.name;
          editing.prompt = promptEl ? promptEl.value : editing.prompt;
          editing.outputLanguage = langEl ? langEl.value : editing.outputLanguage;
        };
        dialog.addEventListener('input', sync);
        dialog.addEventListener('change', sync);
        wrap.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-tpl-ed]');
          if (!btn) return;
          const act = btn.dataset.tplEd;
          if (act === 'close') {
            close();
          } else if (act === 'preview') {
            sync();
            const tpl = {
              id: 'preview',
              name: editing.name || '未命名模板',
              prompt: editing.prompt || '',
              outputLanguage: editing.outputLanguage,
              scene: 'custom',
            };
            openTextPreviewDialog('预览发送内容', sampleTemplatePreviewText(tpl), '以下是将要发送给压缩模型的完整提示词（不会调用模型）。');
          } else if (act === 'save') {
            sync();
            const name = String(editing.name || '').trim();
            const prompt = String(editing.prompt || '').trim();
            if (!name) {
              toast('请填写模板名称');
              return;
            }
            if (!prompt) {
              toast('请填写摘要提示词');
              return;
            }
            const customs = normalizeCustomTemplates();
            const now = Date.now();
            let saved;
            const existingIdx = editing.id ? customs.findIndex((x) => x.id === editing.id) : -1;
            if (existingIdx >= 0) {
              saved = Object.assign({}, customs[existingIdx], {
                name,
                prompt,
                outputLanguage: editing.outputLanguage,
                updatedAt: now,
              });
              customs[existingIdx] = saved;
            } else {
              saved = {
                id: uid('tpl'),
                name,
                description: prompt.replace(/\s+/g, ' ').trim().slice(0, 80),
                scene: editing.scene || 'custom',
                ic: 'square-pen',
                prompt,
                outputLanguage: editing.outputLanguage,
                builtin: false,
                createdAt: now,
                updatedAt: now,
              };
              customs.push(saved);
            }
            state.settings.summaryTemplates = customs;
            saveSoon(100);
            close();
            if (o.onSave) o.onSave(saved);
            toast('模板已保存');
          }
        });
      },
      'cmp-dialog tpled-dialog'
    );
    return wrap;
  }

  function openTemplateManager(opts) {
    const o = opts || {};
    const wrap = openDialog('', (wrap, close) => {
      const tm = { query: '', selectedId: o.selectedId || compressionDefaults().templateId || 'general' };
      let fileInput = null;
      const render = () => {
        const def = compressionDefaults();
        const all = allSummaryTemplates();
        const q = tm.query.trim().toLowerCase();
        const list = q ? all.filter((t) => `${t.name} ${t.description || ''} ${t.prompt || ''}`.toLowerCase().includes(q)) : all;
        const builtins = list.filter((t) => t.builtin);
        const customs = list.filter((t) => !t.builtin);
        const row = (t) =>
          `<div class="tmpl-row${t.id === tm.selectedId ? ' selected' : ''}" data-tmpl-pick="${esc(t.id)}" role="button" tabindex="0">` +
          `<span class="tmpl-ic">${icon(t.ic || (t.builtin ? 'message-circle' : 'square-pen'), 20)}</span>` +
          `<span class="tmpl-main"><span class="tmpl-name-row"><span class="tmpl-name">${esc(t.name)}</span>` +
          (t.id === tm.selectedId ? `<span class="tmpl-check">${icon('check', 15)}</span>` : '') +
          (t.id === def.templateId ? `<span class="tmpl-badge">全局默认</span>` : '') +
          (!t.builtin ? `<span class="tmpl-badge is-custom">自定义</span>` : '') +
          `</span><span class="tmpl-desc">${esc(t.description || (t.prompt || '').replace(/\s+/g, ' ').slice(0, 60))}</span></span>` +
          `<button class="icon-btn tmpl-more" type="button" data-tmpl-more="${esc(t.id)}" aria-label="模板操作" title="模板操作">${icon('more-horizontal', 17)}</button>` +
          `</div>`;
        wrap.querySelector('.dialog').innerHTML =
          `<div class="cmp-head"><div class="cmp-head-side"></div><h3>模板</h3><button class="icon-btn" type="button" data-tmpl="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
          `<div class="cmp-body">` +
          `<div class="tmpl-toolbar"><div class="tmpl-search">${icon('search', 16)}<input type="text" data-tmpl="search" placeholder="搜索模板" value="${esc(tm.query)}" autocomplete="off" spellcheck="false" /></div>` +
          `<button class="icon-btn" type="button" data-tmpl="import" title="导入模板 JSON" aria-label="导入模板">${icon('upload', 18)}</button>` +
          `<button class="icon-btn" type="button" data-tmpl="new" title="新建模板" aria-label="新建模板">${icon('plus', 19)}</button></div>` +
          `<div class="tmpl-section-label">内置模板</div>` +
          `<div class="tmpl-list">${builtins.map(row).join('') || '<div class="cmp-empty">没有匹配的内置模板</div>'}</div>` +
          (customs.length || q ? `<div class="tmpl-section-label">自定义模板</div><div class="tmpl-list">${customs.map(row).join('') || '<div class="cmp-empty">没有匹配的自定义模板</div>'}</div>` : '') +
          `</div>`;
      };
      const closePop = () => closePopovers();
      const openMoreMenu = (anchor, t) => {
        closePopovers();
        const el = document.createElement('div');
        el.className = 'popover tmpl-more-popover';
        el.style.minWidth = '176px';
        const def = compressionDefaults();
        el.innerHTML =
          `<button class="popover-item" type="button" data-tmpl-act="edit">${icon('square-pen', 15)}<span class="pi-label">编辑模板</span></button>` +
          `<button class="popover-item" type="button" data-tmpl-act="copy">${icon('copy', 15)}<span class="pi-label">复制并修改</span></button>` +
          `<button class="popover-item" type="button" data-tmpl-act="default">${icon('pin', 15)}<span class="pi-label">设为全局默认</span>${t.id === def.templateId ? icon('check', 15) : ''}</button>` +
          `<button class="popover-item" type="button" data-tmpl-act="export">${icon('download', 15)}<span class="pi-label">导出 JSON</span></button>` +
          `<button class="popover-item" type="button" data-tmpl-act="copyjson">${icon('clipboard', 15)}<span class="pi-label">复制 JSON</span></button>`;
        document.body.appendChild(el);
        positionPopover(el, anchor.getBoundingClientRect(), 'below');
        el.querySelectorAll('[data-tmpl-act]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const act = btn.dataset.tmplAct;
            closePopovers();
            if (act === 'edit') {
              openTemplateEditor({
                template: t,
                copy: !!t.builtin ? false : false,
                onSave: (saved) => {
                  if (o.onPick) o.onPick(templateById(saved.id));
                  tm.selectedId = saved.id;
                  render();
                },
              });
              if (t.builtin) toast('内置模板不可直接修改，保存时会创建自定义副本');
            } else if (act === 'copy') {
              openTemplateEditor({
                template: t,
                copy: true,
                isNew: true,
                onSave: (saved) => {
                  tm.selectedId = saved.id;
                  render();
                },
              });
            } else if (act === 'default') {
              const d = compressionDefaults();
              d.templateId = t.id;
              state.settings.compressionDefaults = d;
              saveSoon(100);
              render();
              toast(`已将「${t.name}」设为全局默认模板`);
            } else if (act === 'export') {
              downloadTextFile(`${t.name}.json`, templateJson(t));
              toast('已导出模板 JSON');
            } else if (act === 'copyjson') {
              copyText(templateJson(t));
              toast('已复制模板 JSON');
            }
          });
        });
      };
      const importTemplates = async (file) => {
        try {
          const raw = await file.text();
          const parsed = JSON.parse(raw);
          const arr = Array.isArray(parsed) ? parsed : parsed && parsed.prompt ? [parsed] : parsed && Array.isArray(parsed.templates) ? parsed.templates : [];
          const customs = normalizeCustomTemplates();
          let added = 0;
          for (const it of arr) {
            if (!it || typeof it !== 'object') continue;
            const name = String(it.name || '').trim();
            const prompt = String(it.prompt || '').trim();
            if (!name || !prompt) continue;
            const now = Date.now();
            customs.push({
              id: uid('tpl'),
              name: name.slice(0, 60),
              description: String(it.description || prompt.replace(/\s+/g, ' ').slice(0, 80)).slice(0, 160),
              scene: String(it.scene || 'custom'),
              ic: String(it.ic || 'square-pen'),
              prompt,
              outputLanguage: ['conversation', 'zh', 'en'].includes(it.outputLanguage) ? it.outputLanguage : 'conversation',
              builtin: false,
              createdAt: now,
              updatedAt: now,
            });
            added++;
          }
          state.settings.summaryTemplates = customs;
          saveSoon(100);
          render();
          toast(added ? `已导入 ${added} 个模板` : '没有找到可导入的模板（需要包含 name 与 prompt）');
        } catch (err) {
          toast('导入失败：JSON 格式无效');
        }
      };
      wrap.addEventListener('click', (e) => {
        const moreBtn = e.target.closest('[data-tmpl-more]');
        if (moreBtn) {
          e.stopPropagation();
          const t = allSummaryTemplates().find((x) => x.id === moreBtn.dataset.tmplMore);
          if (t) openMoreMenu(moreBtn, t);
          return;
        }
        const pickRow = e.target.closest('[data-tmpl-pick]');
        if (pickRow) {
          const t = allSummaryTemplates().find((x) => x.id === pickRow.dataset.tmplPick);
          if (!t) return;
          tm.selectedId = t.id;
          if (o.onPick) {
            o.onPick(t);
            close();
          } else {
            const d = compressionDefaults();
            d.templateId = t.id;
            saveSoon(100);
            render();
          }
          return;
        }
        const btn = e.target.closest('[data-tmpl]');
        if (!btn) return;
        const act = btn.dataset.tmpl;
        if (act === 'close') close();
        else if (act === 'new') {
          openTemplateEditor({
            isNew: true,
            onSave: (saved) => {
              tm.selectedId = saved.id;
              render();
            },
          });
        } else if (act === 'import') {
          if (!fileInput) {
            fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = 'application/json,.json';
            fileInput.style.display = 'none';
            fileInput.addEventListener('change', () => {
              const f = fileInput.files && fileInput.files[0];
              if (f) importTemplates(f);
              fileInput.value = '';
            });
            wrap.appendChild(fileInput);
          }
          fileInput.click();
        }
      });
      wrap.addEventListener('input', (e) => {
        const inp = e.target.closest('[data-tmpl="search"]');
        if (!inp) return;
        const pos = inp.selectionStart;
        tm.query = inp.value;
        render();
        const next = wrap.querySelector('[data-tmpl="search"]');
        if (next) {
          next.focus();
          try {
            next.setSelectionRange(pos, pos);
          } catch (err) {
            /* ignore */
          }
        }
      });
      render();
      const origClose = close;
      wrap.addEventListener('mousedown', (e) => {
        if (e.target === wrap) closePopovers();
      });
      void origClose;
    }, 'cmp-dialog tmpl-dialog');
    return wrap;
  }

  // -------------------------------------------------------------------------
  // Custom compression dialog
  // -------------------------------------------------------------------------

  function openCompressionDialog(convId) {
    const conv = state.conversations.find((c) => c.id === convId) || activeConv();
    if (!conv) {
      toast('请先打开一个话题');
      return;
    }
    if (!Array.isArray(conv.messages) || !conv.messages.some((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.error)) {
      toast('当前话题还没有可压缩的消息');
      return;
    }
    const d = compressionDefaults();
    const cc = convCompression(conv);
    const ui = {
      scope: 'keepRecent',
      method: cc.nativeEnabled ? 'native' : 'text',
      templateId: d.templateId || 'general',
      providerId: d.providerId || '',
      modelId: d.modelId || '',
      keepRecentUserTurns: cc.keepRecentUserTurns || d.keepRecentUserTurns || 3,
      newConversation: false,
      focus: '',
      summaryTokens: cc.summaryTokens || d.summaryTokens || 4096,
      includeAttachmentsAndTools: d.includeAttachmentsAndTools !== false,
      keepUserWords: !!d.keepUserWords,
      includeReference: d.includeReference !== false,
      includeInstructionInjection: !!d.includeInstructionInjection,
      replaceConsumedTools: !!d.replaceConsumedTools,
      summaryInWorldBookScan: d.summaryInWorldBookScan !== false,
      originalsOpen: false,
      backgroundOpen: false,
      busy: false,
      progress: '',
    };
    const wrap = openDialog('', (wrap, close) => {
      const val = (s) => esc(String(s == null ? '' : s));
      const switchRow = (title, desc, on, key) =>
        `<div class="cmp-toggle-row"><div class="cmp-toggle-main"><div class="cmp-toggle-title">${esc(title)}</div>${desc ? `<div class="cmp-toggle-desc">${esc(desc)}</div>` : ''}</div>${sw(on, `data-cmp-toggle="${key}"`)}</div>`;
      const render = () => {
        let plan = null;
        try {
          plan = compressionPlanForConv(conv, compOptionsFromUi(ui));
        } catch (err) {
          plan = null;
        }
        const count = plan ? plan.excludedIds.length : 0;
        const template = templateById(ui.templateId);
        let modelLabel = '选择模型';
        let modelBrand = '';
        try {
          const mi = compressionModelFor(conv, ui);
          modelLabel = mi.model;
          modelBrand = resolveBrand(mi.model, mi.provider);
        } catch (err) {
          modelLabel = '未配置模型';
        }
        const scopeDesc =
          ui.scope === 'keepRecent'
            ? `保留最近 ${ui.keepRecentUserTurns} 轮用户消息，压缩更早的内容`
            : ui.scope === 'unlimited'
              ? '压缩当前上下文里的全部历史消息'
              : ui.scope === 'earlier'
                ? '压缩较早的一半，保留较近原文'
                : '压缩较近的一半，保留较早原文';
        const nativeNote = ui.method === 'native' ? '<div class="cmp-inline-note">当前版本使用 Chat Completions 接口，暂未接入 OpenAI Responses API 的加密压缩；请选择「文本摘要」。</div>' : '';
        wrap.querySelector('.dialog').innerHTML =
          `<div class="cmp-head"><div class="cmp-head-side"></div><h3>自定义压缩</h3><button class="icon-btn" type="button" data-cmp="close" aria-label="关闭">${icon('x', 18)}</button></div>` +
          `<div class="cmp-body">` +
          `<div class="cmp-list">` +
          `<button class="cmp-row" type="button" data-cmp="pick-scope"><span class="cmp-row-label">压缩范围</span><span class="cmp-row-val">${esc(COMPRESSION_SCOPE_LABELS[ui.scope] || '')} ${icon('chevron-right', 15)}</span></button>` +
          `<div class="cmp-row-sub">${esc(scopeDesc)}</div>` +
          (ui.scope === 'keepRecent'
            ? `<div class="cmp-row-sub cmp-row-keep">保留最近 <input class="cmp-num" type="number" min="1" max="20" step="1" data-cmp-num="keepRecentUserTurns" value="${ui.keepRecentUserTurns}" /> 轮用户消息（含其后的回复与连续消息）</div>`
            : '') +
          `<button class="cmp-row" type="button" data-cmp="pick-method"><span class="cmp-row-label">压缩方式</span><span class="cmp-row-val">${esc(COMPRESSION_METHOD_LABELS[ui.method] || '')} ${icon('chevron-right', 15)}</span></button>` +
          nativeNote +
          `<button class="cmp-row" type="button" data-cmp="pick-template"><span class="cmp-row-label">摘要模板</span><span class="cmp-row-val">${esc(template.name)} ${icon('chevron-right', 15)}</span></button>` +
          `<button class="cmp-row" type="button" data-cmp="pick-model"><span class="cmp-row-label">压缩模型</span><span class="cmp-row-val cmp-model-val">${brandIconHtml(modelBrand, 14)}${esc(modelLabel)} ${icon('chevron-right', 15)}</span></button>` +
          `<div class="cmp-row cmp-row-plain"><span class="cmp-row-label">在新对话中继续</span>${sw(!!ui.newConversation, 'data-cmp-toggle="newConversation"')}</div>` +
          `</div>` +
          `<div class="cmp-count">压缩 ${count} 条消息</div>` +
          `<input class="cmp-input cmp-focus" type="text" data-cmp-focus placeholder="压缩重点（可选）" value="${val(ui.focus)}" maxlength="400" />` +
          `<div class="cmp-section">` +
          `<button class="cmp-section-head" type="button" data-cmp="toggle-originals"><span>原文与附件</span>${icon('chevron-down', 16)}</button>` +
          (ui.originalsOpen
            ? `<div class="cmp-section-body">` +
              switchRow('附件文字与工具结果', '把消息中的图片说明、工具卡片摘要一并纳入压缩材料。', ui.includeAttachmentsAndTools, 'includeAttachmentsAndTools') +
              switchRow('保留我的原话', '要求摘要尽量保留用户的原话与关键措辞；不会跳过你的消息。', ui.keepUserWords, 'keepUserWords') +
              `</div>`
            : '') +
          `</div>` +
          `<div class="cmp-section">` +
          `<button class="cmp-section-head" type="button" data-cmp="toggle-background"><span>背景与工具</span>${icon('chevron-down', 16)}</button>` +
          (ui.backgroundOpen
            ? `<div class="cmp-section-body">` +
              switchRow('参考系统提示、世界书与记忆', '把系统提示词、长期记忆与用户画像作为背景一起提供给压缩模型。', ui.includeReference, 'includeReference') +
              switchRow('包含指令注入', 'WebUI 暂未提供指令注入内容；此开关会随设置保存。', ui.includeInstructionInjection, 'includeInstructionInjection') +
              switchRow('已读工具结果转为引用', '压缩材料中把已读工具结果写成简短引用，减少重复 token。', ui.replaceConsumedTools, 'replaceConsumedTools') +
              switchRow('用摘要匹配世界书关键词', 'WebUI 暂未接入世界书；此开关会随设置保存。', ui.summaryInWorldBookScan, 'summaryInWorldBookScan') +
              `</div>`
            : '') +
          `</div>` +
          (ui.busy ? `<div class="cmp-progress"><span class="mtool-spin"></span>${esc(ui.progress || '正在生成摘要…')}</div>` : '') +
          `</div>` +
          `<div class="cmp-foot">` +
          `<button class="cmp-foot-btn" type="button" data-cmp="preview"${ui.busy ? ' disabled' : ''}>${icon('file-text', 16)} 本地预览</button>` +
          `<button class="cmp-start" type="button" data-cmp="start"${ui.busy ? ' disabled' : ''}>${ui.busy ? '压缩中…' : '开始压缩'}</button>` +
          `</div>`;
      };
      const rerender = () => {
        if (!document.body.contains(wrap)) return;
        render();
      };
      wrap.addEventListener('change', (e) => {
        const num = e.target.closest('[data-cmp-num]');
        if (num) {
          ui.keepRecentUserTurns = Math.round(clampNumber(num.value, 3, 1, 20));
          rerender();
        }
      });
      wrap.addEventListener('input', (e) => {
        const focus = e.target.closest('[data-cmp-focus]');
        if (focus) ui.focus = focus.value;
        const num = e.target.closest('[data-cmp-num]');
        if (num) {
          ui.keepRecentUserTurns = Math.round(clampNumber(num.value, 3, 1, 20));
        }
      });
      wrap.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-cmp-toggle]');
        if (toggle) {
          const k = toggle.dataset.cmpToggle;
          if (k === 'newConversation') ui.newConversation = !ui.newConversation;
          else if (k === 'includeAttachmentsAndTools') ui.includeAttachmentsAndTools = !ui.includeAttachmentsAndTools;
          else if (k === 'keepUserWords') ui.keepUserWords = !ui.keepUserWords;
          else if (k === 'includeReference') ui.includeReference = !ui.includeReference;
          else if (k === 'includeInstructionInjection') ui.includeInstructionInjection = !ui.includeInstructionInjection;
          else if (k === 'replaceConsumedTools') ui.replaceConsumedTools = !ui.replaceConsumedTools;
          else if (k === 'summaryInWorldBookScan') ui.summaryInWorldBookScan = !ui.summaryInWorldBookScan;
          rerender();
          return;
        }
        const btn = e.target.closest('[data-cmp]');
        if (!btn) return;
        const act = btn.dataset.cmp;
        if (act === 'close') {
          close();
        } else if (act === 'toggle-originals') {
          ui.originalsOpen = !ui.originalsOpen;
          rerender();
        } else if (act === 'toggle-background') {
          ui.backgroundOpen = !ui.backgroundOpen;
          rerender();
        } else if (act === 'pick-scope') {
          const opts = [
            { value: 'keepRecent', label: '保留最近原文', desc: `保留最近 ${ui.keepRecentUserTurns} 轮用户消息，压缩更早内容` },
            { value: 'unlimited', label: '全部历史', desc: '压缩当前上下文里的全部历史消息' },
            { value: 'earlier', label: '较早历史', desc: '压缩较早的一半，保留较近原文' },
            { value: 'recent', label: '较近历史', desc: '压缩较近的一半，保留较早原文' },
          ];
          openChoicesDialog({
            title: '压缩范围',
            options: opts,
            value: ui.scope,
            onPick: (v) => {
              ui.scope = v;
              rerender();
            },
          });
        } else if (act === 'pick-method') {
          openChoicesDialog({
            title: '压缩方式',
            options: [
              { value: 'text', label: '文本摘要', desc: '调用压缩模型生成可读摘要（可用于任何供应商）' },
              { value: 'native', label: 'OpenAI 原生压缩', desc: '使用 /responses/compact 加密压缩（需 OpenAI Responses 接口）' },
            ],
            value: ui.method,
            onPick: (v) => {
              ui.method = v;
              rerender();
            },
          });
        } else if (act === 'pick-template') {
          openTemplateManager({
            selectedId: ui.templateId,
            onPick: (t) => {
              if (t) ui.templateId = t.id;
              rerender();
            },
          });
        } else if (act === 'pick-model') {
          let cur = null;
          try {
            cur = compressionModelFor(conv, ui);
          } catch (err) {
            cur = null;
          }
          openModelMenu(btn, {
            current: cur,
            onPick: (pid, model) => {
              ui.providerId = pid;
              ui.modelId = model;
              rerender();
            },
          });
        } else if (act === 'preview') {
          const opts = compOptionsFromUi(ui);
          let built;
          try {
            built = buildCompressionPreview(conv, opts);
          } catch (err) {
            toast('预览失败：' + String((err && err.message) || err));
            return;
          }
          const chunks = splitCompressionText(built.material, 24000).length;
          const note = built.plan.excludedIds.length
            ? `将压缩 ${built.plan.excludedIds.length} 条消息 · 模板「${built.template.name}」${chunks > 1 ? ` · 内容较长，开始压缩时会分 ${chunks} 次生成摘要` : ''}`
            : '当前压缩范围没有可压缩的消息';
          openTextPreviewDialog('本地预览', built.prompt, note);
        } else if (act === 'start') {
          if (ui.busy) return;
          if (ui.method === 'native') {
            toast('当前版本暂未接入 OpenAI 原生压缩（需 Responses API），请选择「文本摘要」');
            return;
          }
          const opts = compOptionsFromUi(ui);
          let built;
          try {
            built = buildCompressionPreview(conv, opts);
          } catch (err) {
            toast('压缩失败：' + String((err && err.message) || err));
            return;
          }
          if (!built.plan.excludedIds.length) {
            toast('没有符合条件的可压缩消息');
            return;
          }
          if (!built.material.trim()) {
            toast('选中的消息没有可压缩的文字内容');
            return;
          }
          ui.busy = true;
          ui.progress = '正在生成摘要…';
          rerender();
          (async () => {
            try {
              const out = await runCompressionNow(conv, opts, (i, n) => {
                if (n > 1) {
                  ui.progress = `正在压缩 ${i}/${n}…`;
                  rerender();
                }
              });
              rememberCompressionOptions(opts);
              if (ui.newConversation) {
                const nc = createContinuationConversation(conv, out, opts, out.plan);
                close();
                await saveNow();
                selectConversation(nc.id);
                renderSidebar();
                renderTopbar();
                renderChat();
                updateComposer();
                toast(`已压缩 ${out.plan.excludedIds.length} 条消息，并在新对话中继续`);
              } else {
                applyCompressionOp(conv, out.plan, out.summary, opts, out.template, out.modelInfo, { automatic: false });
                close();
                await saveNow();
                renderSidebar();
                renderTopbar();
                renderChat();
                updateComposer();
                toast(`已压缩 ${out.plan.excludedIds.length} 条消息`);
              }
            } catch (err) {
              ui.busy = false;
              ui.progress = '';
              rerender();
              toast('压缩失败：' + String((err && err.message) || err));
            }
          })();
        }
      });
      render();
    }, 'cmp-dialog compress-dialog');
    return wrap;
  }


  // -------------------------------------------------------------------------
  // Settings modal
  // -------------------------------------------------------------------------

  function openSettings(section) {
    const mob = isMobileSettings();
    state.ui.settings = {
      open: true,
      section: section === undefined ? (mob ? '' : 'prefs') : section,
      editing: null,
      search: '',
    };
    if (isNarrow()) {
      state.ui.sidebarOpen = false;
      syncSidebarClasses();
    }
    closePopovers();
    renderSettingsModal();
  }

  function closeSettings() {
    closeColorSheet();
    state.ui.settings = null;
    renderSettingsModal();
  }

  function renderSettingsModal() {
    const s = state.ui.settings;
    if (!s || !s.open) {
      elModalRoot.innerHTML = '';
      return;
    }
    const mob = isMobileSettings();
    if (!mob && !s.section) s.section = 'prefs'; // desktop always has a section selected
    const wantLayout = mob ? 'mobile' : 'desktop';
    // If the dialog is already on screen, patch it in place instead of
    // rebuilding the backdrop/dialog — re-creating those nodes restarts their
    // entrance animations (and steals focus / resets scroll), which shows up
    // as a flicker on every tab switch. Only a layout change (desktop ↔ mobile)
    // falls through to a full rebuild.
    const dialog = elModalRoot.querySelector('.settings-dialog');
    if (dialog && (dialog.dataset.layout || 'desktop') === wantLayout) {
      if (mob) updateMobileSettings(s);
      else updateDesktopSettings(s);
      return;
    }
    elModalRoot.innerHTML = '';
    if (mob) {
      elModalRoot.innerHTML = mobileSettingsHtml(s);
    } else {
      const q = (s.search || '').trim().toLowerCase();
      const visible = SETTINGS_NAV.filter((n) => !q || n.label.toLowerCase().includes(q));
      const tabsHtml = visible.length
        ? visible
            .map(
              (n) =>
                `<button class="settings-tab${s.section === n.id ? ' active' : ''}" type="button" data-action="settings-tab" data-sec="${n.id}">${icon(n.ic, 17)}<span>${n.label}</span></button>`
            )
            .join('')
        : `<div class="settings-noresult">没有匹配的设置项</div>`;
      const key = `${s.section}|${s.editing ? s.editing.id || 'new' : ''}`;
      elModalRoot.innerHTML =
        `<div class="modal-backdrop" data-action="close-settings-backdrop">` +
        `<div class="settings-dialog" data-layout="desktop" role="dialog" aria-modal="true" aria-label="设置">` +
        `<div class="settings-nav">` +
        `<div class="settings-title">设置</div>` +
        `<div class="settings-search">${icon('search', 15)}<input id="settingsSearch" type="text" placeholder="搜索设置" autocomplete="off" spellcheck="false" value="${esc(s.search || '')}" /></div>` +
        `<div class="settings-tabs" id="settingsTabs" data-q="${esc(q)}">${tabsHtml}</div>` +
        `<div class="settings-nav-spacer"></div>` +
        `<button class="icon-btn settings-close" type="button" data-action="close-settings" title="关闭" aria-label="关闭">${icon('x', 20)}</button>` +
        `</div>` +
        `<div class="settings-body"><div class="settings-content" id="settingsContent" data-key="${esc(key)}">${settingsContentHtml(s)}</div></div>` +
        `</div></div>`;
    }
    if (s.section === 'backup') davLoadList();
  }

  function updateDesktopSettings(s) {
    const search = document.getElementById('settingsSearch');
    if (search && document.activeElement !== search && search.value !== (s.search || '')) {
      search.value = s.search || '';
    }
    syncSettingsTabs();
    const content = document.getElementById('settingsContent');
    if (content) {
      const key = `${s.section}|${s.editing ? s.editing.id || 'new' : ''}`;
      const changed = content.dataset.key !== key;
      const top = content.scrollTop;
      content.innerHTML = settingsContentHtml(s);
      content.dataset.key = key;
      content.scrollTop = changed ? 0 : top;
      if (s.section === 'backup') davLoadList();
    }
  }

  function updateMobileSettings(s) {
    const dialog = elModalRoot.querySelector('.settings-dialog');
    if (!dialog) return;
    if (!s.section) {
      if (dialog.dataset.view !== 'root') {
        elModalRoot.innerHTML = mobileSettingsHtml(s);
        return;
      }
      const search = document.getElementById('msSearch');
      if (search && document.activeElement !== search && search.value !== (s.search || '')) {
        search.value = s.search || '';
      }
      const box = document.getElementById('msGroups');
      if (box) box.innerHTML = mobileGroupsHtml(s.search);
      return;
    }
    const viewKey = `${s.section}|${s.editing ? s.editing.id || 'new' : ''}`;
    if (dialog.dataset.view !== 'sub' || dialog.dataset.key !== viewKey) {
      elModalRoot.innerHTML = mobileSettingsHtml(s);
      if (s.section === 'backup') davLoadList();
      return;
    }
    const title = dialog.querySelector('.ms-title');
    const wantTitle = mobileSubTitle(s);
    if (title && title.textContent !== wantTitle) title.textContent = wantTitle;
    const content = document.getElementById('settingsContent');
    if (content) {
      const key = `${s.section}|${s.editing ? s.editing.id || 'new' : ''}`;
      const changed = content.dataset.key !== key;
      const top = content.scrollTop;
      content.innerHTML = settingsContentHtml(s);
      content.dataset.key = key;
      content.scrollTop = changed ? 0 : top;
      if (s.section === 'backup') davLoadList();
    }
  }

  function mobileSubTitle(s) {
    if (s.section === 'providers' && s.editing) return s.editing.id ? '编辑提供商' : '添加提供商';
    return mobileSectionLabel(s.section);
  }

  function mobileGroupsHtml(search) {
    const q = String(search || '').trim().toLowerCase();
    let html = '';
    for (const g of SETTINGS_MOBILE_GROUPS) {
      const items = g.items.filter((it) => !q || it.label.toLowerCase().includes(q));
      if (!items.length) continue;
      html += `<div class="ms-group"><div class="ms-group-title">${esc(g.title)}</div><div class="ms-card">`;
      for (const it of items) {
        const isAction = it.action === 'color-mode';
        const val = typeof it.value === 'function' ? it.value() : '';
        html +=
          `<button class="ms-row" type="button" data-action="${isAction ? 'color-mode' : 'ms-open'}"${isAction ? '' : ` data-sec="${it.id}"`}>` +
          `<span class="ms-row-ic">${icon(it.ic, 20)}</span>` +
          `<span class="ms-row-label">${esc(it.label)}</span>` +
          `${val ? `<span class="ms-row-value">${esc(val)}</span>` : ''}` +
          `<span class="ms-row-chev">${icon('chevron-right', 17)}</span>` +
          `</button>`;
      }
      html += `</div></div>`;
    }
    if (!html) html = `<div class="ms-empty">没有匹配的设置项</div>`;
    return html;
  }

  function mobileSettingsHtml(s) {
    if (!s.section) {
      return (
        `<div class="modal-backdrop msettings-backdrop" data-action="close-settings-backdrop">` +
        `<div class="settings-dialog msettings" data-layout="mobile" data-view="root" role="dialog" aria-modal="true" aria-label="设置">` +
        `<header class="ms-header">` +
        `<button class="icon-btn ms-back" type="button" data-action="close-settings" title="返回" aria-label="返回">${icon('arrow-left', 22)}</button>` +
        `<div class="ms-title">设置</div>` +
        `</header>` +
        `<div class="ms-body">` +
        `<div class="ms-search">${icon('search', 19)}<input id="msSearch" type="text" placeholder="搜索设置" autocomplete="off" spellcheck="false" value="${esc(s.search || '')}" /></div>` +
        `<div class="ms-groups" id="msGroups">${mobileGroupsHtml(s.search)}</div>` +
        `</div>` +
        `</div></div>`
      );
    }
    const title = mobileSubTitle(s);
    const key = `${s.section}|${s.editing ? s.editing.id || 'new' : ''}`;
    return (
      `<div class="modal-backdrop msettings-backdrop" data-action="close-settings-backdrop">` +
      `<div class="settings-dialog msettings msettings-sub" data-layout="mobile" data-view="sub" data-key="${esc(key)}" data-sec="${esc(s.section)}" role="dialog" aria-modal="true" aria-label="${esc(title)}">` +
      `<header class="ms-header">` +
      `<button class="icon-btn ms-back ms-back-sub" type="button" data-action="settings-back" title="返回" aria-label="返回">${icon('arrow-left', 22)}</button>` +
      `<div class="ms-title">${esc(title)}</div>` +
      `</header>` +
      `<div class="ms-subbody">` +
      `<div class="settings-content" id="settingsContent" data-key="${esc(key)}">${settingsContentHtml(s)}</div>` +
      `</div>` +
      `</div></div>`
    );
  }

  function openColorModeSheet() {
    closeColorSheet();
    const cur = state.settings.theme || 'system';
    const opts = [
      ['system', '跟随系统', 'monitor'],
      ['light', '浅色', 'sun'],
      ['dark', '深色', 'moon'],
    ];
    const wrap = document.createElement('div');
    wrap.className = 'ms-sheet-backdrop';
    wrap.innerHTML =
      `<div class="ms-sheet" role="dialog" aria-modal="true" aria-label="颜色模式">` +
      `<div class="ms-sheet-title">颜色模式</div>` +
      opts
        .map(
          ([v, label, ic]) =>
            `<button class="ms-sheet-item${cur === v ? ' selected' : ''}" type="button" data-action="set-color-mode" data-value="${v}">` +
            `<span class="ms-sheet-ic">${icon(ic, 19)}</span><span class="ms-sheet-label">${label}</span>` +
            `${cur === v ? icon('check', 18) : ''}</button>`
        )
        .join('') +
      `</div>`;
    document.body.appendChild(wrap);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) wrap.remove();
    });
    requestAnimationFrame(() => wrap.classList.add('show'));
  }

  function closeColorSheet() {
    const sheet = document.querySelector('.ms-sheet-backdrop');
    if (sheet) sheet.remove();
  }

  function syncSettingsTabs() {
    const s = state.ui.settings;
    if (!s) return;
    const box = document.getElementById('settingsTabs');
    if (!box) return;
    const q = (s.search || '').trim().toLowerCase();
    if (box.dataset.q === q) {
      // Search didn't change: just move the active pill without rebuilding nodes.
      box.querySelectorAll('.settings-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.sec === s.section);
      });
      return;
    }
    const top = box.scrollTop;
    const visible = SETTINGS_NAV.filter((n) => !q || n.label.toLowerCase().includes(q));
    box.innerHTML = visible.length
      ? visible
          .map(
            (n) =>
              `<button class="settings-tab${s.section === n.id ? ' active' : ''}" type="button" data-action="settings-tab" data-sec="${n.id}">${icon(n.ic, 17)}<span>${n.label}</span></button>`
          )
          .join('')
      : `<div class="settings-noresult">没有匹配的设置项</div>`;
    box.dataset.q = q;
    box.scrollTop = top;
  }

  function filterSettingsTabs() {
    const s = state.ui.settings;
    if (!s) return;
    const box = document.getElementById('settingsTabs');
    if (!box) return;
    box.dataset.q = '\u0000'; // force syncSettingsTabs to rebuild for the new query
    syncSettingsTabs();
  }

  function settingsContentHtml(s) {
    switch (s.section) {
      case 'prefs':
        return prefsHtml();
      case 'providers':
        return s.editing ? providerFormHtml(s.editing) : providersListHtml();
      case 'assistants':
        return assistantsListHtml();
      case 'defaults':
        return defaultsHtml();
      case 'search':
        return webSearchHtml();
      case 'memory':
        return memoryHtml();
      case 'auth':
        ensureAuthPanelLoaded();
        return authSettingsHtml();
      case 'backup':
        return backupHtml();
      case 'about':
        return aboutHtml();
      default:
        return stubHtml(s.section);
    }
  }

  function stubHtml(section) {
    const info = STUB_TEXT[section] || { title: '暂未支持', desc: '这个模块在 WebUI 版本中暂未接入。' };
    return (
      `<h3>${esc(info.title)}</h3>` +
      `<p class="sec-desc">${esc(info.desc)}</p>` +
      `<div class="empty-card"><strong>WebUI 版本暂未支持</strong>这个模块属于原版 Kelivo 的客户端能力，当前网页版还没有实现。</div>`
    );
  }

  function providersListHtml() {
    const cards = state.providers
      .map((p) => {
        const models = (p.models || []).slice(0, 5);
        const more = (p.models || []).length - models.length;
        const fallback =
          p.type === 'gemini' ? 'Google Gemini' : p.type === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容';
        const pBrand = resolveProviderBrand(p);
        const badge = pBrand
          ? `<div class="provider-badge has-brand">${brandIconHtml(pBrand, 22)}</div>`
          : `<div class="provider-badge">${esc((p.name || '?').trim().slice(0, 1).toUpperCase())}</div>`;
        return (
          `<div class="provider-card">` +
          badge +
          `<div class="provider-info">` +
          `<div class="provider-name">${esc(p.name)}</div>` +
          `<div class="provider-url">${esc(p.baseUrl || fallback)}</div>` +
          ((p.models || []).length
            ? `<div class="provider-models">${models.map((m) => `<span class="chip">${esc(m)}</span>`).join('')}${more > 0 ? `<span class="chip">+${more}</span>` : ''}</div>`
            : '') +
          `</div>` +
          `<div class="provider-actions">` +
          `<button class="icon-btn" type="button" data-action="provider-edit" data-id="${p.id}" title="编辑提供商">${icon('pencil', 17)}</button>` +
          `<button class="icon-btn" type="button" data-action="provider-delete" data-id="${p.id}" title="删除提供商">${icon('trash', 17)}</button>` +
          `</div>` +
          `</div>`
        );
      })
      .join('');

    return (
      `<div class="sec-head">` +
      `<div><h3>提供商</h3><p class="sec-desc">连接你在用的模型 API。密钥保存在本机的数据文件中。</p></div>` +
      `<button class="btn-primary" type="button" data-action="provider-add">${icon('plus', 17)} 添加提供商</button>` +
      `</div>` +
      (cards
        ? `<div class="provider-list">${cards}</div>`
        : `<div class="empty-card"><strong>还没有提供商</strong>添加一个 OpenAI 兼容端点、Anthropic 或 Gemini——也可以从下面的预设开始。` +
          `<div class="preset-row">${PRESETS.slice(0, 6)
            .map((p) => `<button class="preset-chip" type="button" data-action="provider-preset" data-preset="${p.id}">${esc(p.name)}</button>`)
            .join('')}</div></div>`)
    );
  }

  function providerFormHtml(d) {
    const isNew = !d.id;
    return (
      `<div class="sec-head">` +
      `<div><h3>${isNew ? '添加提供商' : '编辑提供商'}</h3><p class="sec-desc">填写 API 地址，并列出你想使用的模型。</p></div>` +
      `</div>` +
      `<div class="preset-row" style="justify-content:flex-start;margin:0 0 20px">` +
      PRESETS.map((p) => `<button class="preset-chip" type="button" data-action="provider-preset" data-preset="${p.id}">${esc(p.name)}</button>`).join('') +
      `</div>` +
      `<div class="form-row">` +
      `<div class="form-field"><label for="pfName">名称</label><input id="pfName" class="form-input" type="text" data-sf="name" value="${esc(d.name || '')}" placeholder="例如：DeepSeek" autocomplete="off" /></div>` +
      `<div class="form-field"><label for="pfType">API 类型</label><select id="pfType" class="form-select" data-sf="type">` +
      `<option value="openai"${d.type === 'openai' ? ' selected' : ''}>OpenAI 兼容</option>` +
      `<option value="anthropic"${d.type === 'anthropic' ? ' selected' : ''}>Anthropic</option>` +
      `<option value="gemini"${d.type === 'gemini' ? ' selected' : ''}>Google Gemini</option>` +
      `</select></div>` +
      `</div>` +
      `<div class="form-field"><label for="pfBase">API 地址（Base URL）</label>` +
      `<input id="pfBase" class="form-input" type="text" data-sf="baseUrl" value="${esc(d.baseUrl || '')}" placeholder="https://api.example.com/v1" spellcheck="false" autocomplete="off" />` +
      `<div class="hint">拼接在 <code>/chat/completions</code>（或 <code>/messages</code>、<code>/models</code>）之前的基础路径。</div></div>` +
      `<div class="form-field"><label for="pfKey">API 密钥</label>` +
      `<input id="pfKey" class="form-input" type="password" data-sf="apiKey" value="${esc(d.apiKey || '')}" placeholder="sk-…" spellcheck="false" autocomplete="off" />` +
      `<div class="hint">本地服务（如 Ollama）可留空。</div></div>` +
      `<div class="form-field"><label for="pfModels">模型</label>` +
      `<textarea id="pfModels" class="form-textarea" data-sf="modelsText" placeholder="每行一个模型 ID，也可以用逗号分隔">${esc(d.modelsText || '')}</textarea>` +
      `<div class="hint">提示：点击<b>获取模型</b>可直接从提供商拉取模型列表。</div></div>` +
      `<div class="form-actions">` +
      `<span class="form-status" id="pfStatus"></span>` +
      `<button class="btn-tonal btn-sm" type="button" data-action="fetch-models">${icon('download', 15)} 获取模型</button>` +
      `<button class="btn-ghost" type="button" data-action="provider-cancel">取消</button>` +
      `<button class="btn-primary" type="button" data-action="provider-save">保存提供商</button>` +
      `</div>`
    );
  }

  function defaultsHtml() {
    const s = state.settings;
    const options = [];
    for (const p of state.providers) {
      for (const m of p.models || []) options.push({ pid: p.id, model: m, label: `${m} — ${p.name}` });
    }
    const temp = Number.isFinite(Number(s.temperature)) ? Number(s.temperature) : 1;
    return (
      `<h3>默认模型</h3>` +
      `<p class="sec-desc">使用默认助手时，新建话题采用的默认设置。</p>` +
      `<div class="form-field"><label for="setSystem">默认系统提示词</label>` +
      `<textarea id="setSystem" class="form-textarea" style="font-family:var(--font);font-size:14px;min-height:110px" placeholder="你是一个乐于助人的助手。">${esc(s.systemPrompt || '')}</textarea>` +
      `<div class="hint">使用默认助手时作为 system 消息发送；使用自定义助手时以该助手的系统提示词为准。</div></div>` +
      `<div class="form-field"><label for="setModel">默认模型</label>` +
      `<select id="setModel" class="form-select">` +
      `<option value="">${options.length ? '选择一个模型…' : '暂无可用模型——请先添加提供商'}</option>` +
      options
        .map(
          (o) =>
            `<option value="${esc(o.pid)}::${esc(o.model)}"${o.pid === s.defaultProviderId && o.model === s.defaultModel ? ' selected' : ''}>${esc(o.label)}</option>`
        )
        .join('') +
      `</select></div>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">温度（Temperature）</div><div class="sr-desc">数值越高回复越有多样性。大多数模型保持 1.0 即可。</div></div>` +
      `<div class="range-row"><input id="setTemp" type="range" min="0" max="2" step="0.1" value="${temp}" /><span class="range-value" id="setTempVal">${temp.toFixed(1)}</span></div>` +
      `</div>`
    );
  }

  // -------------------------------------------------------------------------
  // Settings → 网页搜索 (Web Search / Web Fetch)
  // -------------------------------------------------------------------------

  let wsTestState = null; // { query, loading, ok, items, error }

  function wsTestResultHtml() {
    const st = wsTestState;
    if (!st) return '';
    if (st.loading) return `<div class="ws-test-wait">正在搜索「${esc(st.query)}」…</div>`;
    if (!st.ok) return `<div class="ws-test-err">${icon('alert-circle', 15)}<span>${esc(st.error || '测试失败')}</span></div>`;
    const items = Array.isArray(st.items) ? st.items : [];
    if (!items.length) return `<div class="ws-test-wait">搜索成功，但没有返回结果。</div>`;
    return (
      `<div class="ws-test-ok">${icon('check', 14)}<span>${esc(st.backend === 'deepseek' ? 'DeepSeek' : 'Brave')} 返回 ${items.length} 条结果</span></div>` +
      `<div class="ws-test-list">` +
      items
        .map(
          (it, i) =>
            `<a class="ws-test-item" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer">` +
            `<span class="ws-test-idx">${i + 1}</span>` +
            `<span class="ws-test-main"><span class="ws-test-title">${esc(it.title || it.url || '')}</span>` +
            `<span class="ws-test-url">${esc(it.url || '')}</span>` +
            (it.text ? `<span class="ws-test-text">${esc(String(it.text).slice(0, 160))}</span>` : '') +
            `</span></a>`
        )
        .join('') +
      `</div>`
    );
  }

  function webSearchHtml() {
    const cfg = webSearchCfg();
    const seg = (action, tool, cur, val, label) =>
      `<button type="button" class="${cur === val ? 'active' : ''}" data-action="${action}"${tool ? ` data-tool="${tool}"` : ''} data-value="${val}">${label}</button>`;

    const searchMode = cfg.search.mode;
    const fetchMode = cfg.fetch.mode;

    const searchCloud =
      `<div class="ws-cloud">` +
      `<div class="ws-cloud-tag">${icon('sparkles', 14)} 交给模型 / 供应商云端处理</div>` +
      `<ul class="ws-support">` +
      `<li><b>Gemini</b>：google_search 内置搜索，直接返回带引用的答案</li>` +
      `<li><b>Claude</b>（Anthropic 官方接口）：web_search 服务端工具</li>` +
      `<li><b>OpenRouter</b>：openrouter:web_search；<b>通义千问 DashScope</b>：enable_search；<b>智谱</b>、<b>Vercel</b>、<b>MiMo</b>：内置 web_search</li>` +
      `<li><b>DeepSeek</b>：声明官方服务端工具 <code>deepseek_web_search</code>，由 DeepSeek 服务端完成搜索并返回引用（官方 API 及上游为 DeepSeek 官方 API 的中转站均可用，WebUI 不实际发起搜索请求）</li>` +
      `</ul>` +
      `<div class="hint">其它普通 OpenAI 兼容中转或模型不支持云端搜索，会提示改用本地搜索。DeepSeek 服务端联网工具暂不能与记忆工具 / view_image 等函数工具同时启用。</div>` +
      `</div>`;

    const searchLocal =
      `<div class="ws-local">` +
      `<div class="ws-line">` +
      `<div class="ws-label">本地搜索服务</div>` +
      `<div class="segmented ws-seg">` +
      seg('ws-provider', '', cfg.provider, 'brave', 'Brave Search API') +
      seg('ws-provider', '', cfg.provider, 'deepseek', 'DeepSeek Search API') +
      `</div>` +
      `</div>` +
      (cfg.provider === 'brave'
        ? `<div class="form-field ws-field"><label for="wsBraveKey">Brave Search API Key</label>` +
          `<input id="wsBraveKey" class="form-input" type="password" data-ws-key="brave" value="${esc(cfg.brave.apiKey)}" placeholder="BSA…" autocomplete="off" spellcheck="false" />` +
          `<div class="hint">在 Brave Search API（api.search.brave.com）开通订阅后获取。请求由 WebUI 服务端发往 api.search.brave.com/res/v1/web/search。</div></div>`
        : `<div class="form-field ws-field"><label for="wsDeepseekKey">DeepSeek API Key</label>` +
          `<input id="wsDeepseekKey" class="form-input" type="password" data-ws-key="deepseek" value="${esc(cfg.deepseek.apiKey)}" placeholder="${esc(effectiveDeepseekSearchKey(cfg) ? '留空则使用供应商列表里的 DeepSeek 密钥' : 'sk-…')}" autocomplete="off" spellcheck="false" />` +
          `<div class="hint">DeepSeek 官方搜索接口为 api.deepseek.com/v1/tools/search。留空时会尝试使用供应商列表中的 DeepSeek API Key。</div></div>`) +
      `<div class="form-field ws-field"><label for="wsResultSize">每次返回的结果数量</label>` +
      `<input id="wsResultSize" class="form-input ws-num" type="number" min="1" max="20" step="1" data-ws-num="resultSize" value="${cfg.resultSize}" />` +
      `<div class="hint">search_web 每次交给模型的结果条数（1–20，默认 10）。</div></div>` +
      `<div class="ws-test-box">` +
      `<div class="ws-test-head">${icon('sparkles', 15)}<span>测试本地搜索</span></div>` +
      `<div class="ws-test-row">` +
      `<input id="wsTestQuery" class="form-input" type="text" placeholder="输入测试关键词，例如：今天的科技新闻" value="${esc(wsTestState ? wsTestState.query : '')}" autocomplete="off" spellcheck="false" />` +
      `<button class="btn-tonal btn-sm" type="button" data-action="ws-test">${wsTestState && wsTestState.loading ? '搜索中…' : '测试'}</button>` +
      `</div>` +
      `<div id="wsTestResult" class="ws-test-result">${wsTestResultHtml()}</div>` +
      `</div>` +
      `</div>`;

    const fetchCloud =
      `<div class="ws-cloud">` +
      `<div class="ws-cloud-tag">${icon('sparkles', 14)} 交给模型 / 供应商云端处理</div>` +
      `<ul class="ws-support">` +
      `<li><b>Gemini</b>：url_context 工具读取链接内容</li>` +
      `<li><b>Claude</b>（Anthropic 官方接口）：web_fetch 服务端工具</li>` +
      `<li><b>OpenRouter</b>：openrouter:web_fetch</li>` +
      `<li><b>DeepSeek</b>：声明官方服务端工具 <code>deepseek_read_url</code>，由 DeepSeek 服务端阅读消息中的链接（官方 API 及上游为 DeepSeek 官方 API 的中转站均可用）</li>` +
      `</ul>` +
      `<div class="hint">其它普通 OpenAI 兼容中转或模型不支持云端抓取，会提示改用本地抓取。</div>` +
      `</div>`;

    const fetchLocal =
      `<div class="ws-local">` +
      `<div class="ws-note-block">${icon('globe', 15)}<span>与原版 APP 的 kelivo_fetch 保持一致：支持 GET / POST、自定义 Headers 与 Body、max_length（默认 5,000，最大 20,000）、start_index 续读与 raw 原文；HTML 会压缩为 Markdown 正文。无需额外配置。</span></div>` +
      `<div class="hint">与原版一样只读取对话中出现过的 URL；需要登录或付费墙的页面无法读取。请求由 WebUI 服务端发出，因此受服务器所在网络环境限制。</div>` +
      `</div>`;

    return (
      `<h3>网页搜索</h3>` +
      `<p class="sec-desc">Web Search（网页搜索）与 Web Fetch（网页抓取）统一在这里管理，不会出现在助手设置的「本地工具」里。每个工具都可以选择由 WebUI 本地执行，或交给模型 / 供应商在云端处理。</p>` +

      `<div class="ws-card${cfg.search.enabled ? '' : ' off'}">` +
      `<div class="ws-head">` +
      `<span class="ws-ic">${icon('search', 19)}</span>` +
      `<div class="ws-head-main"><div class="ws-title">Web Search<span class="ws-tag">网页搜索</span></div>` +
      `<div class="ws-sub">让助手在回答前检索互联网上的实时信息、新闻与资料，并在回答中标注引用来源。</div></div>` +
      sw(cfg.search.enabled, 'data-action="ws-toggle" data-tool="search"') +
      `</div>` +
      `<div class="ws-body">` +
      `<div class="ws-line"><div class="ws-label">执行方式</div><div class="segmented ws-seg">` +
      seg('ws-mode', 'search', searchMode, 'local', '本地搜索') +
      seg('ws-mode', 'search', searchMode, 'cloud', '云端处理') +
      `</div></div>` +
      `<div class="ws-mode-desc">${searchMode === 'local' ? '本地搜索：WebUI 服务端调用搜索 API，把结果通过 function calling 交给模型，引用以 [cite:id] 标注并渲染成可点击的来源。' : '云端处理：请求里附带供应商原生的服务端工具（如 Gemini google_search、Claude web_search、DeepSeek deepseek_web_search、OpenRouter 等），由云端完成搜索与引用。'}</div>` +
      (searchMode === 'local' ? searchLocal : searchCloud) +
      `</div>` +
      `</div>` +

      `<div class="ws-card${cfg.fetch.enabled ? '' : ' off'}">` +
      `<div class="ws-head">` +
      `<span class="ws-ic">${icon('file-text', 19)}</span>` +
      `<div class="ws-head-main"><div class="ws-title">Web Fetch<span class="ws-tag">网页抓取</span></div>` +
      `<div class="ws-sub">让助手打开搜索结果或你给出的链接，读取网页正文来回答问题。</div></div>` +
      sw(cfg.fetch.enabled, 'data-action="ws-toggle" data-tool="fetch"') +
      `</div>` +
      `<div class="ws-body">` +
      `<div class="ws-line"><div class="ws-label">执行方式</div><div class="segmented ws-seg">` +
      seg('ws-mode', 'fetch', fetchMode, 'local', '本地抓取') +
      seg('ws-mode', 'fetch', fetchMode, 'cloud', '云端处理') +
      `</div></div>` +
      `<div class="ws-mode-desc">${fetchMode === 'local' ? '本地抓取：WebUI 服务端按原版 kelivo_fetch 协议抓取网页并返回文本，工具名、参数与返回内容与 APP 端一致。' : '云端处理：请求里附带供应商原生的服务端抓取工具（如 Gemini url_context、Claude web_fetch、DeepSeek deepseek_read_url 等），由云端读取网页。'}</div>` +
      (fetchMode === 'local' ? fetchLocal : fetchCloud) +
      `</div>` +
      `</div>` +

      `<div class="ws-tip">${icon('info', 15)}<span>抓取工具使用原版名称 kelivo_fetch，仅在 Web Fetch 开启时可用；只读取对话中出现的链接。修改会立即作用于下一次回复。</span></div>`
    );
  }

  async function runWsTest() {
    const input = document.getElementById('wsTestQuery');
    const query = input ? input.value.trim() : '';
    if (!query) {
      toast('请输入测试关键词');
      return;
    }
    const cfg = webSearchCfg();
    wsTestState = { query, loading: true };
    const box = document.getElementById('wsTestResult');
    if (box) box.innerHTML = wsTestResultHtml();
    try {
      const res = await fetch('/api/websearch/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, webTools: buildWebToolsPayload(cfg) }),
      });
      let j;
      try {
        j = await res.json();
      } catch (err) {
        j = { ok: false, error: `本地服务返回异常（${res.status}）` };
      }
      wsTestState = j && j.ok
        ? { query, ok: true, backend: j.backend, items: j.items || [] }
        : { query, ok: false, error: (j && j.error) || '测试失败' };
    } catch (err) {
      wsTestState = { query, ok: false, error: '无法连接本地服务' };
    }
    const box2 = document.getElementById('wsTestResult');
    if (box2) box2.innerHTML = wsTestResultHtml();
    const btn = document.querySelector('[data-action="ws-test"]');
    if (btn) btn.textContent = '测试';
  }

  function prefsHtml() {
    const t = state.settings.theme || 'system';
    return (
      `<h3>偏好设置</h3>` +
      `<p class="sec-desc">外观与个人偏好。</p>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">主题</div><div class="sr-desc">浅色、深色，或跟随操作系统。</div></div>` +
      `<div class="segmented">` +
      [
        ['light', '浅色'],
        ['dark', '深色'],
        ['system', '跟随系统'],
      ]
        .map(
          ([v, label]) =>
            `<button type="button" class="${t === v ? 'active' : ''}" data-action="set-theme" data-value="${v}">${label}</button>`
        )
        .join('') +
      `</div>` +
      `</div>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">用户昵称</div><div class="sr-desc">用于系统提示词中的 <code>{nickname}</code> 变量，留空时显示「用户」。</div></div>` +
      `<input id="setNickname" class="form-input setting-input" type="text" value="${esc(state.settings.nickname || '')}" placeholder="用户" autocomplete="off" />` +
      `</div>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">显示 Token 和上下文统计</div><div class="sr-desc">在输入栏右侧显示上下文用量环，并在每条回复底部显示 Token 用量（点开可看明细）。</div></div>` +
      sw(state.settings.showTokenStats !== false, 'data-action="toggle-token-stats"') +
      `</div>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">在用量详情中显示话题累计 Token</div><div class="sr-desc">在回复的 Token 用量详情里额外统计当前话题的累计输入、输出与缓存命中率。</div></div>` +
      sw(state.settings.showConversationTokens !== false, 'data-action="toggle-conv-tokens"') +
      `</div>` +
      `<div class="preview-card">` +
      `<div class="preview-user">你能总结一下这段对话吗？</div>` +
      `<div class="preview-assistant"><span class="preview-avatar">${logoSvg(18)}</span>` +
      `<div><div class="preview-name">助手</div><div class="preview-text">当然——这是这段对话的简短摘要。</div></div></div>` +
      `</div>`
    );
  }

  // -------------------------------------------------------------------------
  // Settings → 记忆 page + memory overlay dialogs (list / edit / profile …)
  // -------------------------------------------------------------------------

  function memoryModelLabel() {
    const m = memCfg();
    if (!m.model || !m.modelProviderId) return '未选择';
    const p = state.providers.find((x) => x.id === m.modelProviderId);
    return p ? `${p.name || p.id} / ${m.model}` : m.model;
  }

  function memoryPromptLangLabel(v) {
    return v === 'zh' ? '中文' : v === 'en' ? 'English' : '自动';
  }

  function memoryHtml() {
    const m = memCfg();
    const total = state.memoryEntries.length;
    const langRows = [
      ['auto', '自动', '跟随界面语言（中文用 zh，否则用 en）'],
      ['zh', '中文', '始终使用中文记忆提示词与工具描述'],
      ['en', 'English', '始终使用英文记忆提示词与工具描述'],
    ]
      .map(
        ([val, label, sub]) =>
          `<button class="mem-lang-row${m.promptLang === val ? ' active' : ''}" type="button" data-action="mem-set-lang" data-value="${val}">` +
          `<span class="mem-lang-main"><span class="mem-lang-title">${label}</span><span class="mem-lang-sub">${sub}</span></span>` +
          `${m.promptLang === val ? `<span class="mem-lang-check">${icon('check', 17)}</span>` : ''}` +
          `</button>`
      )
      .join('');
    const promptRows = MEMORY_PROMPT_META.map(
      (p) =>
        `<button class="mem-nav-row" type="button" data-action="mem-open-prompt" data-key="${p.key}">` +
        `<span class="mem-nav-main"><span class="mem-nav-title">${esc(p.title)}</span><span class="mem-nav-sub">${esc(p.desc)}</span></span>` +
        `<span class="mem-nav-chev">${icon('chevron-right', 17)}</span>` +
        `</button>`
    ).join('');
    const allRows = [
      ['mem-open-list', '记忆列表', '浏览、编辑、归档与删除记忆', total ? `${total}` : ''],
      ['mem-open-profile', '用户画像', '供模型使用的结构化身份字段', state.profileFields.length ? `${state.profileFields.filter((f) => String(f.value || '').trim()).length}` : ''],
      ['mem-open-legacy', '旧版记忆', '来自旧版本的记忆', ''],
      ['mem-open-trace', '流程追踪', '逐步查看每次后台记忆处理的全过程', ''],
      ['mem-open-about', '记忆说明', '了解记忆如何运作与触发', ''],
    ]
      .map(
        ([action, title, sub, badge]) =>
          `<button class="mem-nav-row" type="button" data-action="${action}">` +
          `<span class="mem-nav-main"><span class="mem-nav-title">${esc(title)}</span><span class="mem-nav-sub">${esc(sub)}</span></span>` +
          `${badge ? `<span class="mem-nav-badge">${esc(badge)}</span>` : ''}<span class="mem-nav-chev">${icon('chevron-right', 17)}</span>` +
          `</button>`
      )
      .join('');
    return (
      `<div class="mem-settings">` +
      `<h3>记忆</h3>` +
      `<p class="sec-desc">记忆模式、模型与提示词。每个助手可以在自己的「记忆」分页里决定是否使用长期记忆。</p>` +
      `<div class="mem-sec-title">记忆模式</div>` +
      `<div class="mem-card">` +
      `<div class="mem-toggle-row"><div class="mem-toggle-main"><div class="mem-row-title">使用旧版记忆</div><div class="mem-row-sub">全局设置，影响所有助手</div></div>${sw(m.legacyMode, 'data-action="mem-toggle-legacy"')}</div>` +
      `</div>` +
      `<div class="mem-sec-title mem-sec-with-ic">记忆模型<span class="mem-tip" title="开启「自动整理记忆」后，后台会频繁调用此模型，建议选择便宜且速度快的模型。">${icon('info', 15)}</span></div>` +
      `<div class="mem-card">` +
      `<button class="mem-nav-row" type="button" data-action="mem-pick-model">` +
      `<span class="mem-nav-main"><span class="mem-nav-title">处理模型</span><span class="mem-nav-sub">${esc(memoryModelLabel())}</span></span>` +
      `<span class="mem-nav-chev">${icon('chevron-right', 17)}</span>` +
      `</button>` +
      `<div class="mem-toggle-row"><div class="mem-toggle-main"><div class="mem-row-title">启用思考</div><div class="mem-row-sub">在模型支持时允许记忆模型使用推理</div></div>${sw(m.thinkingEnabled, 'data-action="mem-toggle-thinking"')}</div>` +
      `</div>` +
      `<div class="mem-sec-title">记忆注入</div>` +
      `<div class="mem-card">` +
      `<button class="mem-nav-row" type="button" data-action="mem-edit-inject">` +
      `<span class="mem-nav-main"><span class="mem-nav-title">每类注入条数</span></span>` +
      `<span class="mem-nav-value"><span class="mem-tip">${icon('info', 14)}</span><span>${m.injectMaxItems}</span>${icon('chevron-right', 17)}</span>` +
      `</button>` +
      `</div>` +
      `<div class="mem-sec-title">提示词语言</div>` +
      `<div class="mem-card mem-lang-card">${langRows}</div>` +
      `<div class="mem-sec-title">提示词模板</div>` +
      `<div class="mem-card">${promptRows}</div>` +
      `<div class="mem-sec-title">全部记忆</div>` +
      `<div class="mem-card">${allRows}</div>` +
      `</div>`
    );
  }

  function memUi() {
    if (!state.ui.memoryUi) {
      state.ui.memoryUi = {
        view: 'list',
        search: '',
        scope: 'all',
        type: 'all',
        status: 'all',
        selectMode: false,
        selected: new Set(),
        editing: null,
        profileEdit: null,
        promptKey: '',
        promptDraft: '',
      };
    }
    return state.ui.memoryUi;
  }

  function openMemoryView(view) {
    const ui = memUi();
    ui.view = view;
    ui.editing = null;
    ui.profileEdit = null;
    renderMemoryOverlay();
  }

  function closeMemoryOverlay() {
    state.ui.memoryUi = null;
    if (elMemoryRoot) elMemoryRoot.innerHTML = '';
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
  }

  function refreshMemoryUi() {
    renderMemoryOverlay();
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
  }

  function memDate(ts) {
    const d = new Date(Number(ts) || Date.now());
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function memoryFilteredEntries() {
    const ui = memUi();
    const q = String(ui.search || '').trim().toLowerCase();
    return state.memoryEntries
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .filter((m) => {
        if (ui.scope === 'global' && m.scope !== 'global') return false;
        if (ui.scope === 'assistant' && m.scope !== 'assistant') return false;
        if (ui.type !== 'all' && m.type !== ui.type) return false;
        if (ui.status === 'active' && m.status !== 'active') return false;
        if (ui.status === 'archived' && m.status !== 'archived') return false;
        if (q) {
          const hay = `${m.content || ''} ${m.scope === 'assistant' ? memoryAssistantName(m.assistantId) : '全局'}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }

  function memoryCardHtml(m) {
    const ui = memUi();
    const sel = ui.selected.has(m.id);
    const tags =
      `<span class="mem-type-tag t-${m.type}">${memTypeLabel(m.type)}</span>` +
      (m.scope === 'assistant'
        ? `<span class="mem-asst-tag">${esc(memoryAssistantName(m.assistantId))}</span>`
        : `<span class="mem-asst-tag global">全局</span>`) +
      (m.status === 'archived' ? `<span class="mem-archived-tag">已归档</span>` : '');
    const actions = ui.selectMode
      ? `<button class="mem-check${sel ? ' on' : ''}" type="button" data-action="mem-toggle-select" data-id="${esc(m.id)}" aria-label="${sel ? '取消选择' : '选择'}">${sel ? icon('check', 14) : ''}</button>`
      : `<button class="icon-btn mem-card-edit" type="button" data-action="mem-edit" data-id="${esc(m.id)}" title="编辑" aria-label="编辑">${icon('pencil', 18)}</button>` +
        `<button class="icon-btn mem-card-del" type="button" data-action="mem-delete" data-id="${esc(m.id)}" title="删除" aria-label="删除">${icon('trash', 18)}</button>`;
    const content = esc(m.content || '').replace(/\n/g, '<br>');
    return (
      `<article class="mem-card-item${sel ? ' selected' : ''}" data-action="${ui.selectMode ? 'mem-toggle-select' : 'mem-edit'}" data-id="${esc(m.id)}" role="button" tabindex="0">` +
      `<div class="mem-card-head"><div class="mem-card-tags">${tags}</div><div class="mem-card-actions">${actions}</div></div>` +
      `<div class="mem-card-content">${content}</div>` +
      `<div class="mem-card-meta">更新于 ${memDate(m.updatedAt)} · ${memSourceLabel(m.source)}</div>` +
      `</article>`
    );
  }

  function refreshMemoryCards() {
    const box = document.getElementById('memCards');
    if (!box) return;
    const list = memoryFilteredEntries();
    box.innerHTML = list.length
      ? list.map(memoryCardHtml).join('')
      : `<div class="mem-empty">没有符合条件的记忆</div>`;
    const count = document.getElementById('memCountLabel');
    if (count) count.textContent = `共 ${list.length} 条`;
  }

  function memDropdown(label, field, options) {
    const ui = memUi();
    const cur = options.find((o) => o[0] === ui[field]);
    const items = options
      .map(
        ([val, text]) =>
          `<button class="mem-dd-item${ui[field] === val ? ' active' : ''}" type="button" data-action="mem-filter" data-field="${field}" data-value="${val}">` +
          `<span>${esc(text)}</span>${ui[field] === val ? icon('check', 15) : ''}</button>`
      )
      .join('');
    return (
      `<details class="mem-dd"><summary class="mem-dd-btn"><span>${esc(cur ? cur[1] : label)}</span>${icon('chevron-down', 14)}</summary>` +
      `<div class="mem-dd-menu">${items}</div></details>`
    );
  }

  function memoryListOverlayHtml() {
    const ui = memUi();
    const list = memoryFilteredEntries();
    const cards = list.length
      ? list.map(memoryCardHtml).join('')
      : `<div class="mem-empty">${ui.search.trim() ? '没有找到匹配的记忆' : '还没有记忆，点「添加记忆」创建一条，或从原版 Kelivo 备份导入。'}</div>`;
    const footer = ui.selectMode
      ? `<div class="mem-select-bar"><span class="mem-select-count">已选择 ${ui.selected.size} 条</span><div class="mem-select-actions">` +
        `<button class="mem-btn ghost" type="button" data-action="mem-batch-archive">归档</button>` +
        `<button class="mem-btn ghost" type="button" data-action="mem-batch-unarchive">恢复</button>` +
        `<button class="mem-btn danger" type="button" data-action="mem-batch-delete">删除</button>` +
        `<button class="mem-btn ghost" type="button" data-action="mem-toggle-select-mode">完成</button>` +
        `</div></div>`
      : '';
    return (
      `<div class="mem-dialog mem-list-dialog" role="dialog" aria-modal="true" aria-label="全部记忆">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-title">全部记忆</div><button class="icon-btn mem-x" type="button" data-action="mem-close" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-search">${icon('search', 18)}<input id="memSearchInput" type="text" placeholder="搜索记忆" value="${esc(ui.search)}" autocomplete="off" spellcheck="false" /></div>` +
      `<div class="mem-toolbar">` +
      memDropdown('全部范围', 'scope', [['all', '全部范围'], ['global', '仅全局'], ['assistant', '助手']]) +
      memDropdown('全部类型', 'type', [['all', '全部类型'], ...MEMORY_TYPES.map((t) => [t.id, t.label])]) +
      memDropdown('全部状态', 'status', [['all', '全部状态'], ['active', '活跃'], ['archived', '已归档']]) +
      `<button class="mem-tool-btn${ui.selectMode ? ' active' : ''}" type="button" data-action="mem-toggle-select-mode">多选</button>` +
      `<button class="mem-tool-btn add" type="button" data-action="mem-create">${icon('plus', 16)} 添加记忆</button>` +
      `</div>` +
      `<div class="mem-cards" id="memCards">${cards}</div>` +
      footer +
      `</div>`
    );
  }

  function memoryEditOverlayHtml() {
    const ui = memUi();
    const ed = ui.editing;
    if (!ed) return '';
    const isNew = !ed.id;
    const scope = ed.scope === 'assistant' ? 'assistant' : 'global';
    const assist = state.assistants;
    const aId = ed.assistantId || '';
    const canSave = String(ed.content || '').trim().length > 0 && (scope === 'global' || (!!aId && !!findAssistant(aId)));
    const typeChips = MEMORY_TYPES.map(
      (t) =>
        `<button class="mem-chip${ed.type === t.id ? ' selected' : ''}" type="button" data-action="mem-edit-type" data-value="${t.id}">${t.label}</button>`
    ).join('');
    const scopeChips =
      `<button class="mem-chip${scope === 'global' ? ' selected' : ''}" type="button" data-action="mem-edit-scope" data-value="global">全局</button>` +
      `<button class="mem-chip${scope === 'assistant' ? ' selected' : ''}" type="button" data-action="mem-edit-scope" data-value="assistant">仅本助手</button>`;
    const asstChips = assist.length
      ? assist
          .map(
            (a) =>
              `<button class="mem-chip asst${aId === a.id ? ' selected' : ''}" type="button" data-action="mem-edit-assistant" data-value="${esc(a.id)}">${esc((a.name || '新助手').trim() || '新助手')}</button>`
          )
          .join('')
      : `<div class="mem-edit-hint">还没有助手，请先在「设置 → 助手」中创建一个助手。</div>`;
    return (
      `<div class="mem-edit-layer" data-action="mem-edit-backdrop">` +
      `<div class="mem-dialog mem-edit-dialog" role="dialog" aria-modal="true" aria-label="${isNew ? '新建记忆' : '编辑记忆'}">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-title">${isNew ? '新建记忆' : '编辑记忆'}</div><button class="icon-btn mem-x" type="button" data-action="mem-edit-cancel" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-edit-body">` +
      `<div class="mem-textarea-wrap"><textarea id="memEditContent" placeholder="${isNew ? '输入记忆内容' : '输入记忆内容…'}" spellcheck="false">${esc(ed.content || '')}</textarea></div>` +
      `<div class="mem-field-label">类型</div><div class="mem-chips">${typeChips}</div>` +
      `<div class="mem-field-label">范围</div><div class="mem-chips">${scopeChips}</div>` +
      `<div class="mem-asst-wrap${scope === 'assistant' ? '' : ' hidden'}"><div class="mem-field-label">助手</div><div class="mem-chips">${asstChips}</div></div>` +
      `</div>` +
      `<div class="mem-edit-actions">` +
      `<button class="mem-btn cancel" type="button" data-action="mem-edit-cancel">${icon('x', 17)} 取消</button>` +
      `<button class="mem-btn primary" id="memSaveBtn" type="button" data-action="mem-edit-save"${canSave ? '' : ' disabled'}>${icon('check', 17)} 保存</button>` +
      `</div>` +
      `</div></div>`
    );
  }

  function profileRowHtml(field, isCustom) {
    const val = String(field.value || '').trim();
    return (
      `<button class="mem-profile-row" type="button" data-action="mem-profile-edit" data-key="${esc(field.id)}">` +
      `<span class="mem-profile-main"><span class="mem-profile-label">${esc(profileLabel(field.id))}</span>` +
      `<span class="mem-profile-value${val ? '' : ' empty'}">${esc(val || '未设置')}</span></span>` +
      `<span class="mem-profile-chev">${icon('chevron-right', 17)}</span>` +
      `</button>`
    );
  }

  function memoryProfileOverlayHtml() {
    const ui = memUi();
    const byKey = new Map(state.profileFields.map((f) => [f.id, f]));
    const knownRows = PROFILE_FIELDS.map((def) => profileRowHtml(byKey.get(def.id) || { id: def.id, value: '' })).join('');
    const customFields = state.profileFields.filter((f) => String(f.id).startsWith('custom.')).sort((a, b) => a.id.localeCompare(b.id));
    const customRows = customFields.length
      ? customFields.map((f) => profileRowHtml(f, true)).join('')
      : `<div class="mem-profile-empty">还没有自定义字段</div>`;
    let editLayer = '';
    const pe = ui.profileEdit;
    if (pe) {
      const isNewCustom = !!pe.isNew;
      const valueControl = `<input id="memProfileValue" class="mem-input" type="text" value="${esc(pe.value || '')}" placeholder="${isNewCustom ? '字段值' : '输入内容'}" autocomplete="off" />`;
      const keyControl = isNewCustom
        ? `<div class="mem-field-label">字段名称</div><input id="memProfileKey" class="mem-input" type="text" value="${esc(pe.keyName || '')}" placeholder="例如：爱好" autocomplete="off" />` +
          `<div class="mem-field-label mem-mt">字段值</div>${valueControl}`
        : `<div class="mem-field-label">字段值</div>${valueControl}`;
      editLayer =
        `<div class="mem-edit-layer profile-layer" data-action="mem-profile-edit-backdrop">` +
        `<div class="mem-dialog mem-profile-edit-dialog" role="dialog" aria-modal="true" aria-label="${esc(pe.label)}">` +
        `<div class="mem-dialog-head"><div class="mem-dialog-title">${esc(pe.label)}</div><button class="icon-btn mem-x" type="button" data-action="mem-profile-edit-cancel" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
        `<div class="mem-edit-body">${keyControl}</div>` +
        `<div class="mem-edit-actions">` +
        `<button class="mem-btn cancel" type="button" data-action="mem-profile-edit-cancel">${icon('x', 17)} 取消</button>` +
        `<button class="mem-btn primary" type="button" data-action="mem-profile-edit-save">${icon('check', 17)} 保存</button>` +
        `</div>` +
        `</div></div>`;
    }
    return (
      editLayer +
      `<div class="mem-backdrop${pe ? ' layered' : ''}" data-action="mem-close-backdrop">` +
      `<div class="mem-dialog mem-profile-dialog" role="dialog" aria-modal="true" aria-label="用户画像">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-title">用户画像</div><button class="icon-btn mem-x" type="button" data-action="mem-close" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-profile-body">` +
      `<div class="mem-profile-card">${knownRows}</div>` +
      `<div class="mem-profile-sub">自定义字段</div>` +
      `<div class="mem-profile-card">${customRows}</div>` +
      `<button class="mem-add-field" type="button" data-action="mem-profile-add">${icon('plus', 18)} 添加自定义字段</button>` +
      `</div>` +
      `</div></div>`
    );
  }

  function memoryPromptOverlayHtml() {
    const ui = memUi();
    const key = ui.promptKey;
    const meta = key === 'legacyRules' ? { title: '旧版记忆规则', desc: '注入到旧版记忆模式的系统提示中' } : MEMORY_PROMPT_META.find((p) => p.key === key) || MEMORY_PROMPT_META[0];
    const isDefault = !(memCfg().prompts && typeof memCfg().prompts[key] === 'string' && memCfg().prompts[key].trim());
    return (
      `<div class="mem-backdrop" data-action="mem-close-backdrop">` +
      `<div class="mem-dialog mem-prompt-dialog" role="dialog" aria-modal="true" aria-label="${esc(meta.title)}">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-head-main"><div class="mem-dialog-title">${esc(meta.title)}</div><div class="mem-dialog-sub">${esc(meta.desc || '')}</div></div><button class="icon-btn mem-x" type="button" data-action="mem-close" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-edit-body"><textarea id="memPromptInput" class="mem-prompt-textarea" spellcheck="false">${esc(ui.promptDraft || memoryPromptValue(key))}</textarea>` +
      `<div class="mem-edit-hint">${isDefault ? '当前使用内置默认模板，修改并保存后会作为自定义模板；清空后恢复默认。' : '当前使用自定义模板；清空并保存可恢复默认模板。'}</div></div>` +
      `<div class="mem-edit-actions">` +
      `<button class="mem-btn ghost" type="button" data-action="mem-prompt-reset">恢复默认</button>` +
      `<div class="mem-edit-actions-right"><button class="mem-btn cancel" type="button" data-action="mem-close">取消</button><button class="mem-btn primary" type="button" data-action="mem-prompt-save">${icon('check', 17)} 保存</button></div>` +
      `</div>` +
      `</div></div>`
    );
  }

  function memoryLegacyOverlayHtml() {
    const items = [];
    for (const a of state.assistants) {
      for (const mm of a.memories || []) {
        const c = String(mm && mm.content ? mm.content : '').trim();
        if (c) items.push({ content: c, assistant: a.name || '新助手' });
      }
    }
    const body = items.length
      ? items
          .map(
            (it) =>
              `<div class="mem-legacy-item"><span class="mem-asst-tag">${esc(it.assistant)}</span><div class="mem-legacy-content">${esc(it.content)}</div></div>`
          )
          .join('')
      : `<div class="mem-empty big"><strong>暂无旧版记忆</strong>旧版记忆来自助手的「记忆」分页，开启「使用旧版记忆」后会注入到系统提示中。</div>`;
    return (
      `<div class="mem-backdrop" data-action="mem-close-backdrop">` +
      `<div class="mem-dialog mem-list-dialog" role="dialog" aria-modal="true" aria-label="旧版记忆">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-title">旧版记忆</div><button class="icon-btn mem-x" type="button" data-action="mem-close" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-cards">${body}</div>` +
      `</div></div>`
    );
  }

  function memoryTraceOverlayHtml() {
    const m = memCfg();
    const body = m.traceEnabled
      ? `<div class="mem-empty big"><strong>暂无追踪记录</strong>后台记忆流程运行后，记录会显示在这里。WebUI 暂未接入自动整理与流程追踪，但可以导入原版备份里已经整理好的记忆。</div>`
      : `<div class="mem-empty big"><strong>记录已关闭</strong>开启记录后，下一次后台记忆运行才会被捕获。</div>`;
    return (
      `<div class="mem-backdrop" data-action="mem-close-backdrop">` +
      `<div class="mem-dialog mem-list-dialog" role="dialog" aria-modal="true" aria-label="记忆流程追踪">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-title">记忆流程追踪</div><button class="icon-btn mem-x" type="button" data-action="mem-close" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-trace-top"><div class="mem-toggle-main"><div class="mem-row-title">记录流程追踪</div><div class="mem-row-sub">仅在内存中保留最近几次后台运行的提示词、模型回复与实际改动</div></div>${sw(m.traceEnabled, 'data-action="mem-toggle-trace"')}</div>` +
      `<div class="mem-cards">${body}</div>` +
      `</div></div>`
    );
  }

  function memoryAboutOverlayHtml() {
    return (
      `<div class="mem-backdrop" data-action="mem-close-backdrop">` +
      `<div class="mem-dialog mem-about-dialog" role="dialog" aria-modal="true" aria-label="记忆说明">` +
      `<div class="mem-dialog-head"><div class="mem-dialog-title">记忆说明</div><button class="icon-btn mem-x" type="button" data-action="mem-close" title="关闭" aria-label="关闭">${icon('x', 22)}</button></div>` +
      `<div class="mem-about-body">` +
      `<section><h4>三步上手</h4><p>1. 在「记忆列表」里添加记忆，或从原版 Kelivo 备份导入已经整理好的记忆；2. 在助手详情的「记忆」分页开启「使用长期记忆」；3. 之后与该助手的对话会自动带上用户画像和记忆。</p></section>` +
      `<section><h4>记忆类型</h4><p><b>身份</b>：关于用户是谁的稳定事实；<b>工作流</b>：用户习惯的做事方式；<b>语气</b>：偏好的交流风格；<b>指令</b>：希望助手长期遵守的要求。</p></section>` +
      `<section><h4>全局与助手范围</h4><p><b>全局</b>记忆对所有助手生效；<b>仅本助手</b>的记忆只在对应助手的话题里生效。</p></section>` +
      `<section><h4>记忆如何注入</h4><p>开启助手的长期记忆后，WebUI 会把用户画像与当前生效的记忆按类型整理成 &lt;user_profile&gt; / &lt;user_memory&gt; 区块附在系统提示词后面，并受「每类注入条数」限制。</p></section>` +
      `<section><h4>原生记忆工具</h4><p>与原版 APP 保持一致：开启长期记忆后，支持函数调用的模型会获得 memory_read、memory_search_profile、memory_update、memory_edit、memory_delete、update_user_profile；开启「允许回忆过去对话」还会获得 chat_search。使用旧版记忆模式时则提供 create_memory、edit_memory、delete_memory。工具名称、参数、返回 JSON 与使用规则均对齐原版。</p></section>` +
      `<section><h4>后台整理</h4><p>原版 Kelivo 可以在对话后自动调用记忆模型判断、提取、去重并提炼画像；WebUI 不运行独立的后台自动整理任务，但 memory_update 会像原版一样调用已配置的记忆模型执行 Smart Add 去重（未配置时退化为精确重复 SKIP / 新增 NEW）。</p></section>` +
      `<section><h4>常见问题</h4><p><b>为什么没记住？</b>请确认当前助手开启了「使用长期记忆」，并检查记忆范围是否属于该助手或全局。开启「使用旧版记忆」后改为只使用助手的旧版记忆列表。</p></section>` +
      `</div></div></div>`
    );
  }

  function renderMemoryOverlay() {
    if (!elMemoryRoot) return;
    const ui = state.ui.memoryUi;
    if (!ui) {
      elMemoryRoot.innerHTML = '';
      return;
    }
    let inner = '';
    if (ui.editing) {
      inner = memoryEditOverlayHtml();
    } else if (ui.view === 'profile') {
      inner = memoryProfileOverlayHtml();
    } else if (ui.view === 'legacy') {
      inner = memoryLegacyOverlayHtml();
    } else if (ui.view === 'trace') {
      inner = memoryTraceOverlayHtml();
    } else if (ui.view === 'about') {
      inner = memoryAboutOverlayHtml();
    } else if (ui.view === 'prompt') {
      inner = memoryPromptOverlayHtml();
    } else {
      inner = `<div class="mem-backdrop" data-action="mem-close-backdrop">${memoryListOverlayHtml()}</div>`;
    }
    elMemoryRoot.innerHTML = inner;
    const editContent = document.getElementById('memEditContent');
    if (editContent) {
      editContent.focus();
      const len = editContent.value.length;
      try { editContent.setSelectionRange(len, len); } catch (err) { /* ignore */ }
    }
  }

  function openMemoryEdit(id) {
    const ui = memUi();
    const existing = id ? state.memoryEntries.find((m) => m.id === id) : null;
    if (id && !existing) return;
    if (existing) {
      ui.editing = {
        id: existing.id,
        content: existing.content || '',
        type: existing.type || 'identity',
        scope: existing.scope === 'assistant' ? 'assistant' : 'global',
        assistantId: existing.assistantId || '',
      };
    } else {
      const curScope = assistantScope();
      ui.editing = {
        id: null,
        content: '',
        type: 'identity',
        scope: 'global',
        assistantId: curScope || (state.assistants[0] ? state.assistants[0].id : ''),
      };
    }
    renderMemoryOverlay();
  }

  function syncMemoryEditDraft() {
    const ui = state.ui.memoryUi;
    if (!ui || !ui.editing) return;
    const ta = document.getElementById('memEditContent');
    if (ta) ui.editing.content = ta.value;
  }

  function cancelMemoryEdit() {
    const ui = state.ui.memoryUi;
    if (!ui) return;
    ui.editing = null;
    renderMemoryOverlay();
  }

  function saveMemoryEdit() {
    const ui = state.ui.memoryUi;
    if (!ui || !ui.editing) return;
    syncMemoryEditDraft();
    const ed = ui.editing;
    const content = String(ed.content || '').trim();
    if (!content) {
      toast('请输入记忆内容');
      return;
    }
    const scope = ed.scope === 'assistant' ? 'assistant' : 'global';
    const aid = scope === 'assistant' ? String(ed.assistantId || '') : '';
    if (scope === 'assistant' && !findAssistant(aid)) {
      toast('请选择一个助手');
      return;
    }
    const now = Date.now();
    if (ed.id) {
      const entry = state.memoryEntries.find((m) => m.id === ed.id);
      if (!entry) return;
      entry.content = content;
      entry.type = MEMORY_TYPES.some((t) => t.id === ed.type) ? ed.type : 'identity';
      entry.scope = scope;
      entry.assistantId = aid;
      entry.updatedAt = now;
      if (entry.scope === 'assistant' && !aid) entry.scope = 'global';
    } else {
      const entry = normalizeMemoryEntry({
        id: newMemoryId(),
        scope,
        assistantId: aid,
        type: ed.type,
        status: 'active',
        content,
        source: 'manual',
        relatedIds: [],
        createdAt: now,
        updatedAt: now,
      });
      state.memoryEntries.push(entry);
    }
    ui.editing = null;
    saveSoon(200);
    refreshMemoryUi();
    toast(ed.id ? '已保存记忆' : '已添加记忆');
  }

  function deleteMemoryById(id) {
    const idx = state.memoryEntries.findIndex((m) => m.id === id);
    if (idx < 0) return;
    state.memoryEntries.splice(idx, 1);
    const ui = state.ui.memoryUi;
    if (ui) ui.selected.delete(id);
    saveSoon(200);
    refreshMemoryUi();
    toast('已删除记忆');
  }

  function batchMemoryAction(kind) {
    const ui = state.ui.memoryUi;
    if (!ui) return;
    const ids = Array.from(ui.selected);
    if (!ids.length) {
      toast('请先选择记忆');
      return;
    }
    if (kind === 'delete') {
      confirmDialog({
        title: '删除所选记忆？',
        message: `将删除选中的 ${ids.length} 条记忆，此操作无法撤销。`,
        confirmText: '删除',
        danger: true,
        onConfirm: () => {
          const set = new Set(ids);
          state.memoryEntries = state.memoryEntries.filter((m) => !set.has(m.id));
          ui.selected.clear();
          saveSoon(200);
          refreshMemoryUi();
          toast(`已删除 ${ids.length} 条记忆`);
        },
      });
      return;
    }
    const now = Date.now();
    const set = new Set(ids);
    for (const m of state.memoryEntries) {
      if (!set.has(m.id)) continue;
      m.status = kind === 'archive' ? 'archived' : 'active';
      m.updatedAt = now;
    }
    ui.selected.clear();
    saveSoon(200);
    refreshMemoryUi();
    toast(kind === 'archive' ? `已归档 ${ids.length} 条记忆` : `已恢复 ${ids.length} 条记忆`);
  }

  function openProfileEdit(keyOrNew) {
    const ui = memUi();
    if (keyOrNew === 'new') {
      ui.profileEdit = { isNew: true, key: '', keyName: '', label: '添加自定义字段', value: '' };
    } else {
      const field = state.profileFields.find((f) => f.id === keyOrNew);
      ui.profileEdit = { isNew: false, key: keyOrNew, label: profileLabel(keyOrNew), value: field ? field.value || '' : '' };
    }
    renderMemoryOverlay();
  }

  function cancelProfileEdit() {
    const ui = state.ui.memoryUi;
    if (!ui) return;
    ui.profileEdit = null;
    renderMemoryOverlay();
  }

  function saveProfileEdit() {
    const ui = state.ui.memoryUi;
    if (!ui || !ui.profileEdit) return;
    const pe = ui.profileEdit;
    const input = document.getElementById('memProfileValue');
    const value = input ? input.value.trim() : '';
    const now = Date.now();
    if (pe.isNew) {
      const nameInput = document.getElementById('memProfileKey');
      const name = nameInput ? nameInput.value.trim() : '';
      if (!name) {
        toast('请输入字段名称');
        return;
      }
      if (!/^[A-Za-z0-9_\-]{1,32}$/.test(name)) {
        toast('字段名称只能包含字母、数字、下划线和短横线');
        return;
      }
      if (!value) {
        toast('请输入字段值');
        return;
      }
      const key = `custom.${name}`;
      if (!PROFILE_CUSTOM_KEY_RE.test(key)) {
        toast('字段名称过长');
        return;
      }
      const existing = state.profileFields.find((f) => f.id === key);
      if (existing) {
        existing.value = value;
        existing.source = 'manual';
        existing.updatedAt = now;
      } else {
        state.profileFields.push({ id: key, value, source: 'manual', updatedAt: now });
      }
      toast('已添加自定义字段');
    } else {
      const existing = state.profileFields.find((f) => f.id === pe.key);
      if (!value) {
        state.profileFields = state.profileFields.filter((f) => f.id !== pe.key);
        toast('已清除该字段');
      } else if (existing) {
        existing.value = value;
        existing.source = 'manual';
        existing.updatedAt = now;
        toast('已保存');
      } else {
        state.profileFields.push({ id: pe.key, value, source: 'manual', updatedAt: now });
        toast('已保存');
      }
    }
    ui.profileEdit = null;
    saveSoon(200);
    refreshMemoryUi();
  }

  function openPromptEditor(key) {
    const ui = memUi();
    ui.view = 'prompt';
    ui.promptKey = key;
    ui.promptDraft = memoryPromptValue(key);
    renderMemoryOverlay();
  }

  function savePromptEditor() {
    const ui = state.ui.memoryUi;
    if (!ui || ui.view !== 'prompt') return;
    const ta = document.getElementById('memPromptInput');
    const text = ta ? ta.value : '';
    const m = memCfg();
    const def = memoryDefaultPrompt(ui.promptKey);
    if (!m.prompts || typeof m.prompts !== 'object') m.prompts = {};
    if (!text.trim() || text.trim() === String(def).trim()) delete m.prompts[ui.promptKey];
    else m.prompts[ui.promptKey] = text;
    saveSoon(200);
    closeMemoryOverlay();
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
    toast('已保存提示词模板');
  }

  function resetPromptEditor() {
    const ui = state.ui.memoryUi;
    if (!ui || ui.view !== 'prompt') return;
    const m = memCfg();
    if (m.prompts) delete m.prompts[ui.promptKey];
    ui.promptDraft = memoryDefaultPrompt(ui.promptKey);
    const ta = document.getElementById('memPromptInput');
    if (ta) ta.value = ui.promptDraft;
    saveSoon(200);
    toast('已恢复默认模板');
  }

  function cloudBackupHtml() {
    return (
      `<h3>数据备份</h3>` +
      `<div class="ws-note-block">${icon('earth', 16)}<div>当前运行在<b>云端部署</b>模式：设置、供应商、助手、话题、记忆与用户画像会像本地版一样自动保存在平台存储（Cloudflare KV / EdgeOne Blob）里，换设备打开同一个地址即可继续使用。<br/>原版 Kelivo ZIP 备份的导入 / 导出与 WebDAV 备份依赖本机文件系统和 SQLite，云端版暂不支持——需要这些功能时请在本地运行 <code>node server.mjs</code>。</div></div>`
    );
  }

  function backupHtml() {
    if (state.cloud) return cloudBackupHtml();
    const cfg = webdavCfg();
    return (
      `<h3>数据备份</h3>` +
      `<p class="sec-desc">导出与原版 Kelivo 相同格式的备份（ZIP，含 kelivo.db 与 settings.json，记忆与用户画像也在其中），可直接交给原版 Kelivo 恢复；也能导入原版 Kelivo 的 ZIP 备份。</p>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">导出备份</div><div class="sr-desc">下载 <code>kelivo_backup_时间.zip</code>（含聊天图片），原版 Kelivo 与 WebUI 都能恢复。</div></div>` +
      `<button class="btn-primary" type="button" data-action="backup-export">导出备份</button>` +
      `</div>` +
      `<div class="setting-row">` +
      `<div><div class="sr-title">从文件恢复</div><div class="sr-desc">支持原版 Kelivo 的 <code>.zip</code> 备份与 WebUI 旧的 JSON 备份；导入后会覆盖当前所有数据。</div></div>` +
      `<button class="btn-ghost" type="button" data-action="backup-import">选择备份文件…</button>` +
      `<input id="backupFile" type="file" accept=".zip,.json,.kbackup,application/json,application/zip" hidden />` +
      `</div>` +
      `<div class="dav-card">` +
      `<div class="dav-card-head">` +
      `<div><div class="dav-title">WebDAV 备份</div><div class="sr-desc">把备份上传到自己的 WebDAV 目录（如坚果云、Nextcloud、Alist 或自建服务），之后可列出云端备份并一键恢复。</div></div>` +
      `</div>` +
      `<div class="form-field"><label for="davUrl">服务器地址</label>` +
      `<input id="davUrl" class="form-input" type="text" data-dav="url" value="${esc(cfg.url)}" placeholder="https://dav.example.com/kelivo_backups" spellcheck="false" autocomplete="off" />` +
      `<div class="hint">指向存放备份的目录；不存在时备份会自动尝试创建。</div></div>` +
      `<div class="form-row">` +
      `<div class="form-field"><label for="davUser">用户名</label>` +
      `<input id="davUser" class="form-input" type="text" data-dav="username" value="${esc(cfg.username)}" autocomplete="off" spellcheck="false" placeholder="留空表示匿名访问" /></div>` +
      `<div class="form-field"><label for="davPass">密码</label>` +
      `<input id="davPass" class="form-input" type="password" data-dav="password" value="${esc(cfg.password)}" autocomplete="new-password" placeholder="留空表示无密码" /></div>` +
      `</div>` +
      `<div class="dav-actions">` +
      `<span class="dav-status" id="davStatus"></span>` +
      `<button class="btn-ghost btn-sm" type="button" data-action="dav-test">测试连接</button>` +
      `<button class="btn-primary btn-sm" type="button" data-action="dav-backup">${icon('upload', 15)} 立即备份</button>` +
      `</div>` +
      `</div>` +
      `<div class="dav-list-head">` +
      `<div><div class="sr-title">云端备份</div><div class="dav-list-sub">识别本 WebUI 的 JSON 备份与原版 Kelivo 的 ZIP 备份</div></div>` +
      `<button class="btn-ghost btn-sm" type="button" data-action="dav-refresh">${icon('rotate-cw', 14)} 刷新列表</button>` +
      `</div>` +
      `<div class="dav-list" id="davList"><div class="dav-empty">正在读取云端备份列表…</div></div>`
    );
  }

  function aboutHtml() {
    return (
      `<div class="about-wrap">` +
      `<div class="about-logo">${logoSvg(44)}</div>` +
      `<h3>Kelivo WebUI</h3>` +
      `<p>这是 Kelivo 开源 LLM 客户端的网页复刻版。自带模型，数据留在你自己的机器上——对话保存在服务端旁边的 <code>data/store.json</code> 里。</p>` +
      `<p style="font-size:12.5px">设计与产品灵感来自 <a href="https://github.com/Chevey339/kelivo" target="_blank" rel="noopener noreferrer">Chevey339/kelivo</a>（AGPL-3.0）。本页面是独立的网页实现，并非原项目的官方界面。</p>` +
      `<div class="about-links">` +
      `<a class="btn-ghost" href="https://github.com/Chevey339/kelivo" target="_blank" rel="noopener noreferrer">${icon('file-text', 16)} 原项目仓库</a>` +
      `</div>` +
      `</div>`
    );
  }

  // -------------------------------------------------------------------------
  // Assistants — list page, detail modal & tab content
  // -------------------------------------------------------------------------

  function sw(on, attrs) {
    return `<button class="switch${on ? ' on' : ''}" type="button" role="switch" aria-checked="${on ? 'true' : 'false'}" ${attrs || ''}></button>`;
  }

  function asstAvatarHtml(a, big) {
    const letter = a.name ? a.name.trim().slice(0, 1).toLowerCase() : '?';
    return `<div class="assistant-avatar${big ? ' big' : ''}">${esc(letter || '?')}</div>`;
  }

  function assistantsListHtml() {
    const cards = state.assistants
      .map((a) => {
        const preview = String(a.systemPrompt || '').replace(/\s+/g, ' ').trim();
        return (
          `<div class="assistant-card" data-action="assistant-open" data-id="${a.id}" role="button" tabindex="0">` +
          asstAvatarHtml(a) +
          `<div class="assistant-info">` +
          `<div class="assistant-name">${esc(a.name || '新助手')}</div>` +
          `<div class="assistant-preview">${esc(preview || '暂无提示词')}</div>` +
          `</div>` +
          `<div class="assistant-actions">` +
          `<button class="icon-btn assistant-act copy" type="button" data-action="assistant-duplicate" data-id="${a.id}" title="复制助手" aria-label="复制助手">${icon('copy', 17)}</button>` +
          `<button class="icon-btn assistant-act del" type="button" data-action="assistant-delete" data-id="${a.id}" title="删除助手" aria-label="删除助手">${icon('trash', 17)}</button>` +
          `</div>` +
          `</div>`
        );
      })
      .join('');
    return (
      `<div class="assistants-head">` +
      `<div class="assistants-title">助手列表</div>` +
      `<button class="icon-btn assistants-add" type="button" data-action="assistant-add" title="添加助手" aria-label="添加助手">${icon('plus', 20)}</button>` +
      `</div>` +
      (cards
        ? `<div class="assistant-list">${cards}</div>`
        : `<div class="empty-card"><strong>还没有助手</strong>点击右上角的 + 创建一个助手，为它设置系统提示词、模型参数与本地工具。</div>`)
    );
  }

  function sliderParamRow(a, key, title, enabledKey, min, max, step, ticks, fmt, help) {
    const value = Number(a[key]);
    const v = Number.isFinite(value) ? value : min;
    const enabled = !!a[enabledKey];
    return (
      `<div class="asst-param">` +
      `<div class="asst-param-head">` +
      `<div class="asst-param-name">${title}<span class="help" title="${esc(help || '')}">?</span></div>` +
      sw(enabled, `data-action="asst-toggle" data-field="${enabledKey}" data-id="${a.id}"`) +
      `</div>` +
      `<div class="asst-param-body${enabled ? '' : ' off'}">` +
      `<div class="slider-col">` +
      `<input type="range" min="${min}" max="${max}" step="${step}" value="${v}" data-asst-range="${key}" data-id="${a.id}"${enabled ? '' : ' disabled'} />` +
      `<div class="slider-ticks">${ticks.map((t) => `<span>${t}</span>`).join('')}</div>` +
      `</div>` +
      `<span class="val-badge" data-val="${key}">${fmt(v)}</span>` +
      `</div>` +
      `</div>`
    );
  }

  function asstBasicHtml(a) {
    const eff = resolveAssistantModel(a);
    const chatBrand = eff.model ? resolveBrand(eff.model, eff.provider) : '';
    const chatModelDot = chatBrand
      ? `<span class="model-dot has-brand">${brandIconHtml(chatBrand, 17)}</span>`
      : `<span class="model-dot">${esc((eff.provider ? eff.provider.name : '?').trim().slice(0, 1).toUpperCase())}</span>`;
    const tempFmt = (v) => Number(v).toFixed(2);
    const countFmt = (v) => String(Math.round(Number(v)));
    return (
      `<div class="asst-card asst-basic-head">` +
      asstAvatarHtml(a, true) +
      `<label class="asst-name-field"><span>助手名称</span>` +
      `<input id="asstNameInput" type="text" value="${esc(a.name || '')}" data-asst-text="name" data-id="${a.id}" autocomplete="off" />` +
      `</label>` +
      `</div>` +
      `<div class="asst-card">` +
      sliderParamRow(a, 'temperature', '温度', 'temperatureEnabled', 0, 2, 0.1, ['0.00', '0.40', '0.80', '1.20', '1.60', '2.00'], tempFmt, '控制回复的随机性：越高越发散，越低越稳定。') +
      sliderParamRow(a, 'topP', 'Top-p', 'topPEnabled', 0, 1, 0.05, ['0.00', '0.25', '0.50', '0.75', '1.00'], tempFmt, '核采样阈值：模型只从累积概率达到该值的最小候选集合中采样。') +
      sliderParamRow(a, 'contextCount', '上下文消息数量', 'contextCountEnabled', 1, 4096, 1, ['1', '64', '128', '256', '512', '1024', '2048', '4096'], countFmt, '每次请求最多携带的历史消息条数。') +
      `<div class="asst-param">` +
      `<div class="asst-param-head">` +
      `<div class="asst-param-name">最大 Token 数<span class="help" title="限制单次回复生成的最大 token 数">?</span></div>` +
      sw(!!a.maxTokensEnabled, `data-action="asst-toggle" data-field="maxTokensEnabled" data-id="${a.id}"`) +
      `</div>` +
      `<div class="asst-param-body${a.maxTokensEnabled ? '' : ' off'}">` +
      `<input class="asst-input" type="number" min="0" step="1" value="${a.maxTokensEnabled ? esc(a.maxTokens || '') : ''}" placeholder="无限制" data-asst-number="maxTokens" data-id="${a.id}"${a.maxTokensEnabled ? '' : ' disabled'} />` +
      `</div>` +
      `</div>` +
      `</div>` +
      `<div class="asst-card">` +
      `<button class="asst-row asst-row-btn" type="button" data-action="asst-workspace">` +
      `<span class="asst-row-ic">${icon('folder', 20)}</span>` +
      `<span class="asst-row-main"><span class="asst-row-title">默认工作区</span><span class="asst-row-desc">新建对话时自动绑定，已有对话不受影响。</span></span>` +
      `<span class="asst-row-right asst-row-value">无 ${icon('chevron-right', 16)}</span>` +
      `</button>` +
      `<div class="asst-row"><div class="asst-row-main"><div class="asst-row-title">使用助手头像</div></div>${sw(!!a.useAvatar, `data-action="asst-toggle" data-field="useAvatar" data-id="${a.id}"`)}</div>` +
      `<div class="asst-row"><div class="asst-row-main"><div class="asst-row-title">使用助手名字</div></div>${sw(!!a.useName, `data-action="asst-toggle" data-field="useName" data-id="${a.id}"`)}</div>` +
      `<div class="asst-row"><div class="asst-row-main"><div class="asst-row-title">流式输出</div><div class="asst-row-desc">关闭后等模型生成完毕再一次性显示。</div></div>${sw(a.streaming !== false, `data-action="asst-toggle" data-field="streaming" data-id="${a.id}"`)}</div>` +
      `</div>` +
      `<div class="asst-section-title-row">` +
      `<div class="asst-field-label">聊天模型</div>` +
      `<button class="icon-btn" type="button" data-action="asst-reset-model" data-id="${a.id}" title="使用默认模型" aria-label="使用默认模型">${icon('rotate-cw', 17)}</button>` +
      `</div>` +
      `<button class="asst-model-row" type="button" data-action="asst-pick-model" data-id="${a.id}">` +
      chatModelDot +
      `<span class="asst-model-name">${esc(eff.model || '选择模型')}</span>` +
      (eff.isDefault ? `<span class="asst-model-tag">默认</span>` : '') +
      icon('chevron-down', 15) +
      `</button>` +
      `<div class="asst-field-label asst-mt">聊天背景</div>` +
      `<button class="asst-wallpaper-btn" type="button" data-action="asst-wallpaper" data-id="${a.id}">${icon('image', 16)} 选择背景图片</button>`
    );
  }

  function asstPromptHtml(a) {
    const d = state.ui.assistantDetail || {};
    const chips = PROMPT_VARS.map(
      (v) =>
        `<button class="var-chip${v.ok ? '' : ' warn'}" type="button" data-action="asst-insert-var" data-target="prompt" data-var="${esc(v.code)}" title="${v.ok ? '点击插入到光标处' : 'WebUI 暂不支持此变量'}">${v.label}: <code>${esc(v.code)}</code>${v.ok ? '' : icon('alert-circle', 11)}</button>`
    ).join('');
    const tplChips = TPL_VARS.map(
      (v) =>
        `<button class="var-chip" type="button" data-action="asst-insert-tpl" data-var="${esc(v.code)}" title="点击插入到光标处">${v.label}: <code>${esc(v.code)}</code></button>`
    ).join('');
    const presets = (a.presets || [])
      .map(
        (p, i) =>
          `<div class="asst-preset-row">` +
          `<span class="preset-role ${p.role === 'assistant' ? 'is-assistant' : ''}">${p.role === 'assistant' ? '助手' : '你'}</span>` +
          `<input class="asst-input" type="text" value="${esc(p.content || '')}" placeholder="${p.role === 'assistant' ? '预设助手消息…' : '预设用户消息…'}" data-asst-preset="${i}" data-id="${a.id}" />` +
          `<button class="icon-btn" type="button" data-action="asst-del-preset" data-index="${i}" data-id="${a.id}" title="删除">${icon('trash', 16)}</button>` +
          `</div>`
      )
      .join('');
    const sample = applyChatTemplate(a.chatTemplate, '你好啊', 'user');
    return (
      `<div class="asst-section-head">` +
      `<div class="asst-field-label">系统提示词</div>` +
      `<div class="asst-section-actions">` +
      `<button class="icon-btn" type="button" data-action="asst-expand-prompt" title="放大编辑" aria-label="放大编辑">${icon('maximize-2', 17)}</button>` +
      `<button class="btn-ghost btn-sm" type="button" data-action="asst-import-prompt">${icon('upload', 15)} 从文件导入</button>` +
      `</div>` +
      `</div>` +
      `<textarea id="asstPromptInput" class="asst-textarea${d.expanded ? ' expanded' : ''}" placeholder="输入系统提示词，例如：你是 {assistant_name}，一位乐于助人的 AI 助手。" data-asst-text="systemPrompt" data-id="${a.id}">${esc(a.systemPrompt || '')}</textarea>` +
      `<input id="asstPromptFile" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" hidden />` +
      `<div class="var-section-label">可用变量:</div>` +
      `<div class="var-chips">${chips}</div>` +
      `<div class="asst-card asst-mt">` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('file-text', 20)}</span><span class="asst-row-main"><span class="asst-row-title">独立对话系统提示</span><span class="asst-row-desc">允许每个对话设置自己的系统提示词。</span></span>${sw(!!a.independentPrompt, `data-action="asst-toggle" data-field="independentPrompt" data-id="${a.id}"`)}</div>` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('layers', 20)}</span><span class="asst-row-main"><span class="asst-row-title">独立对话指令注入</span><span class="asst-row-desc">每个对话单独选择指令注入和世界书，默认不选中。</span></span>${sw(!!a.independentInstruction, `data-action="asst-toggle" data-field="independentInstruction" data-id="${a.id}"`)}</div>` +
      `</div>` +
      `<div class="asst-card">` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('clock', 20)}</span><span class="asst-row-main"><span class="asst-row-title">追加当前时间</span><span class="asst-row-desc">在每条用户消息末尾追加发送时间。时间在请求末尾，不影响 Prompt 缓存。</span></span><span class="asst-info-ic" title="时间会附加到每条用户消息的末尾">${icon('info', 15)}</span>${sw(!!a.promptAddTime, `data-action="asst-toggle" data-field="promptAddTime" data-id="${a.id}"`)}</div>` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('clock', 20)}</span><span class="asst-row-main"><span class="asst-row-title">使用 ISO 8601 格式</span><span class="asst-row-desc">包含时区偏移，例如 2026-08-08T14:30:05+08:00</span></span>${sw(!!a.promptIsoTime, `data-action="asst-toggle" data-field="promptIsoTime" data-id="${a.id}"`)}</div>` +
      `</div>` +
      `<div class="asst-field-label">聊天内容模板</div>` +
      `<textarea id="asstTemplateInput" class="asst-textarea small" placeholder="{{ message }}" data-asst-text="chatTemplate" data-id="${a.id}">${esc(a.chatTemplate || '{{ message }}')}</textarea>` +
      `<div class="var-chips">${tplChips}</div>` +
      `<div class="asst-field-label asst-mt">预览</div>` +
      `<div class="tpl-preview asst-card">` +
      `<div class="tpl-msg tpl-user"><div class="tpl-meta">2026-12-31 15:23:02</div><div class="tpl-bubble-row"><div class="tpl-bubble" id="tplPreviewUser">${esc(sample)}</div><span class="tpl-avatar user">${icon('user', 14)}</span></div></div>` +
      `<div class="tpl-msg tpl-bot"><div class="tpl-meta">2026-12-31 15:23:02</div><div class="tpl-text">你好，有什么我可以帮你的吗？</div><div class="tpl-actions">${icon('copy', 14)}${icon('rotate-cw', 14)}${icon('volume-2', 14)}${icon('sparkles', 14)}${icon('more-horizontal', 14)}</div></div>` +
      `</div>` +
      `<div class="asst-section-head asst-mt">` +
      `<div class="asst-field-label">预设对话信息</div>` +
      `<div class="asst-section-actions">` +
      `<button class="chip-btn" type="button" data-action="asst-add-preset" data-role="user" data-id="${a.id}">${icon('user', 14)} 添加预设用户信息</button>` +
      `<button class="chip-btn" type="button" data-action="asst-add-preset" data-role="assistant" data-id="${a.id}">${icon('bot', 14)} 添加预设助手信息</button>` +
      `</div>` +
      `</div>` +
      (presets ? `<div class="preset-list">${presets}</div>` : `<div class="asst-muted">暂无预设消息</div>`)
    );
  }

  function asstMemoryHtml(a) {
    const mcfg = memCfg();
    const legacy = !!mcfg.legacyMode;
    let list = '';
    let count = 0;
    if (legacy) {
      const legacyList = (a.memories || []).filter((m) => m && String(m.content || '').trim());
      count = legacyList.length;
      list = legacyList
        .map(
          (m, i) =>
            `<div class="mem-item">` +
            `<div class="mem-text">${esc(m.content || '')}</div>` +
            `<div class="mem-actions">` +
            `<button class="icon-btn" type="button" data-action="asst-edit-memory" data-index="${i}" data-id="${a.id}" title="编辑">${icon('pencil', 15)}</button>` +
            `<button class="icon-btn" type="button" data-action="asst-del-memory" data-index="${i}" data-id="${a.id}" title="删除">${icon('trash', 15)}</button>` +
            `</div>` +
            `</div>`
        )
        .join('');
    } else {
      const visible = state.memoryEntries
        .filter((m) => m && m.status === 'active' && String(m.content || '').trim() && (m.scope === 'global' || (m.scope === 'assistant' && String(m.assistantId) === String(a.id))))
        .sort((x, y) => (Number(y.updatedAt) || 0) - (Number(x.updatedAt) || 0));
      count = visible.length;
      list = visible
        .map(
          (m) =>
            `<div class="mem-item">` +
            `<div class="mem-text"><span class="mem-type-tag t-${esc(m.type || 'identity')}">${esc(memTypeLabel(m.type))}</span> ${esc(m.content || '')}</div>` +
            `</div>`
        )
        .join('');
    }
    const sub = a.memoryEnabled
      ? (count ? `共 ${count} 条记忆；自动注入，模型也可主动检索和更新` : '模型可通过记忆工具主动检索和更新')
      : '该助手未启用长期记忆';
    const scope = MEMORY_WRITE_SCOPES.includes(a.memoryWriteScope) ? a.memoryWriteScope : 'alwaysGlobal';
    const scopeLabel = MEMORY_SCOPE_LABELS[scope] || MEMORY_SCOPE_LABELS.alwaysGlobal;
    const scopeOpts = MEMORY_WRITE_SCOPES.map(
      (k) => `<option value="${k}"${k === scope ? ' selected' : ''}>${esc(MEMORY_SCOPE_LABELS[k][0])}</option>`
    ).join('');
    const actions = legacy
      ? `<div class="asst-section-actions">` +
        `<button class="text-btn" type="button" data-action="asst-memory-organize" data-id="${a.id}">${icon('sparkles', 15)} 整理记忆</button>` +
        `<button class="text-btn" type="button" data-action="asst-add-memory" data-id="${a.id}">${icon('plus', 15)} 添加记忆</button>` +
        `</div>`
      : '';
    return (
      `<div class="asst-card">` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('brain', 20)}</span><span class="asst-row-main"><span class="asst-row-title">使用长期记忆</span><span class="asst-row-desc">自动注入已有记忆，并允许模型主动检索、新增或更新记忆。</span></span><span class="asst-info-ic" title="开启后注入原版记忆规则，并注册 memory_read / memory_search_profile / memory_update / memory_edit / memory_delete / update_user_profile 工具">${icon('info', 15)}</span>${sw(!!a.memoryEnabled, `data-action="asst-toggle" data-field="memoryEnabled" data-id="${a.id}"`)}</div>` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('clock', 20)}</span><span class="asst-row-main"><span class="asst-row-title">允许回忆过去对话</span><span class="asst-row-desc">允许助手通过 chat_search 按关键词搜索并引用以前的对话内容。</span></span><span class="asst-info-ic" title="与原版一致：开启后注册 chat_search 工具并注入对应规则">${icon('info', 15)}</span>${sw(!!a.memoryRecall, `data-action="asst-toggle" data-field="memoryRecall" data-id="${a.id}"`)}</div>` +
      `<div class="asst-row"><span class="asst-row-ic">${icon('globe', 20)}</span><span class="asst-row-main"><span class="asst-row-title">记忆写入范围</span><span class="asst-row-desc">${esc(scopeLabel[1])}</span></span>` +
      `<select class="form-input asst-memory-scope" data-asst-memory-scope="1" data-id="${a.id}" style="width:auto;max-width:190px;padding:6px 10px;font-size:13px" aria-label="记忆写入范围">${scopeOpts}</select></div>` +
      `</div>` +
      `<button class="asst-card asst-link-card" type="button" data-action="asst-memory-settings">` +
      `<span class="asst-link-badge">${icon('brain', 18)}</span>` +
      `<span class="asst-row-main"><span class="asst-row-title">记忆</span><span class="asst-row-desc">记忆模式、模型与提示词</span></span>` +
      icon('chevron-right', 18) +
      `</button>` +
      `<div class="asst-section-head asst-mt">` +
      `<div><div class="asst-field-label">${legacy ? '本助手的旧版记忆' : '本助手可见的记忆'}</div><div class="asst-muted">${esc(sub)}</div></div>` +
      actions +
      `</div>` +
      (list ? `<div class="mem-list">${list}</div>` : `<div class="asst-muted">${legacy ? '暂无旧版记忆' : '暂无记忆'}</div>`)
    );
  }

  function asstToolsHtml(a) {
    const rows = LOCAL_TOOLS.map(
      (t) =>
        `<div class="asst-row">` +
        `<span class="asst-row-ic">${icon(t.ic, 20)}</span>` +
        `<span class="asst-row-main">` +
        `<span class="asst-row-title">${t.title}</span>` +
        `<span class="asst-row-desc">${t.desc}</span>` +
        (t.notice ? `<span class="asst-row-notice">${t.notice}</span>` : '') +
        `</span>` +
        `<span class="asst-row-side">` +
        (t.gear ? `<button class="icon-btn small" type="button" data-action="asst-tool-gear" data-tool="${t.key}" title="设置">${icon('settings', 16)}</button>` : '') +
        sw(!!(a.tools && a.tools[t.key]), `data-action="asst-toggle" data-field="tools.${t.key}" data-id="${a.id}"`) +
        `</span>` +
        `</div>`
    ).join('');
    return (
      `<div class="asst-card">${rows}</div>` +
      `<div class="asst-footnote">提示：在当前 WebUI 中，「时间信息」会实际生效（自动把当前时间注入系统提示词）；Web Search、Web Fetch 与记忆工具统一按原版工具协议接入，不在本地工具列表里；其余设备类开关会被保存，但暂未实现对应的工具能力。</div>`
    );
  }

  function asstStubHtml(tab) {
    const map = {
      skills: { title: '技能', desc: '技能（SKILL.md）的导入与启用属于原版 Kelivo 的能力，WebUI 版本暂未接入。' },
      mcp: { title: 'MCP', desc: 'Streamable HTTP、SSE、STDIO 等 MCP 服务器连接在 WebUI 版本中暂未接入。' },
      subagent: { title: '委派', desc: '把子任务委派给子助手的「委派」能力在 WebUI 版本中暂未接入。' },
    };
    const info = map[tab] || { title: '', desc: '暂未接入。' };
    return (
      `<div class="asst-card asst-stub">` +
      `<div class="asst-stub-ic">${icon('puzzle', 22)}</div>` +
      `<div><div class="asst-stub-title">${esc(info.title)}</div><p>${esc(info.desc)}</p></div>` +
      `</div>`
    );
  }

  function asstPhrasesHtml(a) {
    const list = (a.quickPhrases || [])
      .map(
        (p, i) =>
          `<div class="mem-item">` +
          `<div class="mem-text"><div class="phrase-title">${esc(p.title || '未命名')}</div><div class="phrase-body">${esc(p.content || '')}</div></div>` +
          `<div class="mem-actions">` +
          `<button class="icon-btn" type="button" data-action="asst-edit-phrase" data-index="${i}" data-id="${a.id}" title="编辑">${icon('pencil', 15)}</button>` +
          `<button class="icon-btn" type="button" data-action="asst-del-phrase" data-index="${i}" data-id="${a.id}" title="删除">${icon('trash', 15)}</button>` +
          `</div>` +
          `</div>`
      )
      .join('');
    return (
      `<div class="asst-section-head">` +
      `<div class="asst-field-label">快捷短语</div>` +
      `<button class="btn-ghost btn-sm" type="button" data-action="asst-add-phrase" data-id="${a.id}">${icon('plus', 15)} 添加快捷短语</button>` +
      `</div>` +
      `<p class="asst-hint">为当前助手准备常用的提示词片段，方便复用。</p>` +
      (list ? `<div class="mem-list">${list}</div>` : `<div class="asst-muted">还没有快捷短语</div>`)
    );
  }

  function asstCustomHtml(a) {
    return (
      `<div class="asst-field-label asst-mt-0">自定义请求头</div>` +
      `<textarea class="asst-textarea mono small" placeholder="每行一个，例如：&#10;X-Custom-Header: value" data-asst-text="customHeaders" data-id="${a.id}">${esc(a.customHeaders || '')}</textarea>` +
      `<div class="asst-hint">每行一个，格式为 <code>Name: Value</code>，会合并进该助手所有提供商请求的请求头。</div>` +
      `<div class="asst-field-label asst-mt">自定义请求体</div>` +
      `<textarea class="asst-textarea mono small" placeholder='{"top_k": 40}' data-asst-text="customBody" data-id="${a.id}">${esc(a.customBody || '')}</textarea>` +
      `<div class="asst-hint">合法的 JSON 对象，会合并进请求体；仅对 OpenAI 兼容接口生效，解析失败时自动忽略。</div>`
    );
  }

  function asstRegexHtml(a) {
    const rules = (a.regexRules || [])
      .map(
        (r, i) =>
          `<div class="regex-row asst-card">` +
          `<div class="regex-inputs">` +
          `<input class="asst-input mono" type="text" placeholder="匹配正则，例如：草稿|[\\s\\S]*?结束" value="${esc(r.pattern || '')}" data-asst-regex="pattern" data-index="${i}" data-id="${a.id}" spellcheck="false" />` +
          `<input class="asst-input mono" type="text" placeholder="替换为（留空即删除匹配内容）" value="${esc(r.replacement || '')}" data-asst-regex="replacement" data-index="${i}" data-id="${a.id}" spellcheck="false" />` +
          `</div>` +
          sw(r.enabled !== false, `data-action="asst-regex-toggle" data-index="${i}" data-id="${a.id}"`) +
          `<button class="icon-btn" type="button" data-action="asst-del-regex" data-index="${i}" data-id="${a.id}" title="删除">${icon('trash', 16)}</button>` +
          `</div>`
      )
      .join('');
    return (
      `<div class="asst-section-head asst-mt-0">` +
      `<div class="asst-field-label">正则替换</div>` +
      `<button class="btn-ghost btn-sm" type="button" data-action="asst-add-regex" data-id="${a.id}">${icon('plus', 15)} 添加规则</button>` +
      `</div>` +
      `<p class="asst-hint">在渲染该助手回复之前依次应用（JavaScript 正则语法），可用于隐藏标签内容或整理格式。</p>` +
      (rules ? `<div class="regex-list">${rules}</div>` : `<div class="asst-muted">还没有正则替换规则</div>`)
    );
  }

  function assistantTabHtml(a, tab) {
    switch (tab) {
      case 'basic':
        return asstBasicHtml(a);
      case 'prompt':
        return asstPromptHtml(a);
      case 'memory':
        return asstMemoryHtml(a);
      case 'tools':
        return asstToolsHtml(a);
      case 'phrases':
        return asstPhrasesHtml(a);
      case 'custom':
        return asstCustomHtml(a);
      case 'regex':
        return asstRegexHtml(a);
      default:
        return asstStubHtml(tab);
    }
  }

  function renderAssistantDetail() {
    const d = state.ui.assistantDetail;
    if (!d) {
      if (elAssistantRoot) elAssistantRoot.innerHTML = '';
      return;
    }
    const a = findAssistant(d.id);
    if (!a) {
      state.ui.assistantDetail = null;
      if (elAssistantRoot) elAssistantRoot.innerHTML = '';
      return;
    }
    const isActive = state.settings.activeAssistantId === a.id;
    const existing = elAssistantRoot ? elAssistantRoot.querySelector('.assistant-dialog') : null;
    if (existing) {
      // Patch in place for the same reason as the settings dialog: rebuilding
      // the dialog re-runs its entrance animation and reads as a flicker.
      const title = document.getElementById('asstHeadTitle');
      const name = a.name || '新助手';
      if (title && title.textContent !== name) title.textContent = name;
      const activeBtn = existing.querySelector('[data-action="assistant-set-active"]');
      if (activeBtn) {
        const wantClass = isActive ? 'btn-tonal btn-sm' : 'btn-ghost btn-sm';
        if (activeBtn.className !== wantClass) activeBtn.className = wantClass;
        const wantHtml = isActive ? icon('check', 14) + ' 当前助手' : '设为当前助手';
        if (activeBtn.dataset.want !== wantHtml) {
          activeBtn.innerHTML = wantHtml;
          activeBtn.dataset.want = wantHtml;
        }
      }
      existing.querySelectorAll('.asst-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === d.tab);
      });
      const content = document.getElementById('asstContent');
      if (content) {
        const key = `${d.id}|${d.tab}`;
        const changed = content.dataset.key !== key;
        const top = content.scrollTop;
        content.innerHTML = assistantTabHtml(a, d.tab);
        content.dataset.key = key;
        content.scrollTop = changed ? 0 : top;
      }
      return;
    }
    elAssistantRoot.innerHTML =
      `<div class="modal-backdrop asst-backdrop" data-action="close-assistant-backdrop">` +
      `<div class="assistant-dialog" role="dialog" aria-modal="true" aria-label="助手设置">` +
      `<div class="asst-head">` +
      `<div class="asst-head-title" id="asstHeadTitle">${esc(a.name || '新助手')}</div>` +
      `<div class="asst-head-actions">` +
      `<button class="btn-${isActive ? 'tonal' : 'ghost'} btn-sm" type="button" data-action="assistant-set-active" data-id="${a.id}">${isActive ? icon('check', 14) + ' 当前助手' : '设为当前助手'}</button>` +
      `<button class="icon-btn" type="button" data-action="close-assistant" title="关闭" aria-label="关闭">${icon('x', 20)}</button>` +
      `</div>` +
      `</div>` +
      `<div class="asst-body">` +
      `<nav class="asst-nav">${ASST_TABS.map((t) => `<button class="asst-tab${d.tab === t.id ? ' active' : ''}" type="button" data-action="asst-tab" data-tab="${t.id}">${t.label}</button>`).join('')}</nav>` +
      `<div class="asst-content" id="asstContent" data-key="${esc(`${d.id}|${d.tab}`)}">${assistantTabHtml(a, d.tab)}</div>` +
      `</div>` +
      `</div>` +
      `</div>`;
  }

  function openAssistantDetail(id, tab) {
    state.ui.assistantDetail = { id, tab: tab || 'basic', expanded: false };
    closePopovers();
    renderAssistantDetail();
  }

  function closeAssistantDetail() {
    state.ui.assistantDetail = null;
    renderAssistantDetail();
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
    renderSidebar();
    renderTopbar();
    renderChat();
    updateComposer();
  }

  function addAssistant() {
    const a = defaultAssistant('新助手');
    state.assistants.push(a);
    saveSoon(200);
    openAssistantDetail(a.id, 'basic');
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
  }

  function duplicateAssistant(id) {
    const src = findAssistant(id);
    if (!src) return;
    const copy = normalizeAssistant(JSON.parse(JSON.stringify(src)));
    copy.id = uid('a');
    copy.name = (src.name || '新助手') + ' 副本';
    copy.createdAt = Date.now();
    copy.updatedAt = Date.now();
    state.assistants.push(copy);
    saveSoon(200);
    renderSettingsModal();
    toast(`已复制为「${copy.name}」`);
  }

  function deleteAssistant(id) {
    const a = findAssistant(id);
    if (!a) return;
    confirmDialog({
      title: '删除助手？',
      message: `「${a.name || '新助手'}」将被删除，它的话题会归入默认助手（聊天记录保留）。`,
      confirmText: '删除',
      danger: true,
      onConfirm: () => {
        state.assistants = state.assistants.filter((x) => x.id !== id);
        const wasActive = state.settings.activeAssistantId === id;
        for (const c of state.conversations) {
          if (c.assistantId === id) c.assistantId = '';
        }
        forgetActiveFor(id);
        if (wasActive) {
          state.settings.activeAssistantId = '';
          if (!activeConv()) {
            const scoped = sortedConversations('');
            state.activeId = scoped.length ? scoped[0].id : null;
            if (state.activeId) localStorage.setItem('kelivo.activeId', state.activeId);
            else localStorage.removeItem('kelivo.activeId');
          }
        }
        if (state.ui.assistantDetail && state.ui.assistantDetail.id === id) closeAssistantDetail();
        saveSoon(200);
        renderAll();
        renderSettingsModal();
      },
    });
  }

  function formDialog(opts) {
    const fieldsHtml = (opts.fields || [])
      .map((f) => {
        const fid = `dlg_${f.key}`;
        const control =
          f.type === 'textarea'
            ? `<textarea id="${fid}" data-df="${f.key}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea>`
            : `<input id="${fid}" type="text" data-df="${f.key}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off" />`;
        return `<div class="dialog-field"><label for="${fid}">${esc(f.label)}</label>${control}</div>`;
      })
      .join('');
    openDialog(
      `<h3>${esc(opts.title)}</h3>` +
        (opts.hint ? `<p>${esc(opts.hint)}</p>` : '') +
        fieldsHtml +
        `<div class="dialog-actions">` +
        `<button class="btn-ghost" type="button" data-dialog="cancel">取消</button>` +
        `<button class="btn-primary" type="button" data-dialog="ok">${esc(opts.confirmText || '保存')}</button>` +
        `</div>`,
      (wrap, close) => {
        wrap.querySelector('[data-dialog="cancel"]').addEventListener('click', close);
        wrap.querySelector('[data-dialog="ok"]').addEventListener('click', () => {
          const out = {};
          wrap.querySelectorAll('[data-df]').forEach((el) => {
            out[el.dataset.df] = el.value;
          });
          close();
          if (opts.onConfirm) opts.onConfirm(out);
        });
      }
    );
  }

  function openWallpaperDialog(a) {
    const current = a.wallpaper || '';
    openDialog(
      `<h3>选择聊天背景</h3><p>仅对使用该助手的对话生效。</p>` +
        `<div class="wp-grid">${WALLPAPERS.map(
          (w) =>
            `<button class="wp-item${current === w.css ? ' selected' : ''}" type="button" data-wp="${esc(w.css)}"><span class="wp-preview"${w.css ? ` style="background-image:${esc(w.css)}"` : ''}></span><span>${w.label}</span></button>`
        ).join('')}</div>`,
      (wrap, close) => {
        wrap.querySelectorAll('[data-wp]').forEach((btn) => {
          btn.addEventListener('click', () => {
            a.wallpaper = btn.dataset.wp || '';
            a.updatedAt = Date.now();
            saveSoon(150);
            close();
            if (state.ui.assistantDetail) renderAssistantDetail();
            applyChatBackgroundNow();
          });
        });
      }
    );
  }

  function insertAtCursor(ta, text) {
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : start;
    const value = ta.value;
    ta.value = value.slice(0, start) + text + value.slice(end);
    const pos = start + text.length;
    try {
      ta.selectionStart = pos;
      ta.selectionEnd = pos;
    } catch (err) {
      /* ignore */
    }
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function exportBackup() {
    try {
      await saveNow();
      const res = await fetch('/api/backup/export-kelivo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store: {
            settings: state.settings,
            providers: state.providers,
            conversations: state.conversations,
            assistants: state.assistants,
            memoryEntries: state.memoryEntries,
            profileFields: state.profileFields,
          },
        }),
      });
      if (!res.ok) {
        let msg = `导出失败（${res.status}）`;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch (err) {
          /* ignore */
        }
        toast(msg);
        return;
      }
      const blob = await res.blob();
      const fname = res.headers.get('X-Kelivo-Filename') || 'kelivo_backup.zip';
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fname;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      toast(`已导出 Kelivo 格式备份（${fname}）`);
    } catch (err) {
      toast('导出失败：无法连接本地服务');
    }
  }

  function importKelivoZipFile(file) {
    confirmDialog({
      title: '导入原版 Kelivo 备份？',
      message: '将导入备份中的对话、消息、供应商、助手、记忆与用户画像，覆盖当前所有数据。导入前会自动在本机保留一份安全备份。',
      confirmText: '导入',
      danger: true,
      onConfirm: async () => {
        toast('正在解析原版 Kelivo 备份，文件较大时请稍候…');
        try {
          const res = await fetch('/api/backup/import-kelivo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/zip' },
            body: file,
          });
          let j;
          try {
            j = await res.json();
          } catch (err) {
            j = { ok: false, error: `服务返回异常（${res.status}）` };
          }
          if (!j || !j.ok) {
            toast((j && j.error) || '导入失败');
            return;
          }
          const st = j.stats || {};
          applyBackupData(
            j.store,
            `已导入 Kelivo 备份：${st.conversations || 0} 个话题、${st.messages || 0} 条消息、${st.images || 0} 张图片、${st.providers || 0} 个供应商、${st.assistants || 0} 个助手、${st.memories || 0} 条记忆、${st.profileFields || 0} 项画像`
          );
          if (state.ui.memoryUi) renderMemoryOverlay();
        } catch (err) {
          toast('导入失败：无法连接本地服务');
        }
      },
    });
  }

  function applyBackupData(data, okMessage, extra) {
    const prevDav = webdavCfg();
    state.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
    if (!state.settings.webdav || typeof state.settings.webdav !== 'object') {
      state.settings.webdav = { url: '', username: '', password: '' };
    }
    // Restoring an older backup that predates WebDAV settings should not wipe
    // the connection config the user already has on this device.
    if (!String(state.settings.webdav.url || '').trim() && prevDav.url.trim()) {
      state.settings.webdav = prevDav;
    }
    state.providers = Array.isArray(data.providers) ? data.providers : [];
    state.conversations = Array.isArray(data.conversations) ? data.conversations : [];
    state.assistants = Array.isArray(data.assistants) ? data.assistants.map(normalizeAssistant) : [];
    state.memoryEntries = Array.isArray(data.memoryEntries) ? data.memoryEntries : [];
    state.profileFields = Array.isArray(data.profileFields) ? data.profileFields : [];
    normalizeMemoryStore();
    memCfg();
    webSearchCfg();
    for (const c of state.conversations) {
      if (!Array.isArray(c.messages)) c.messages = [];
      if (isDefaultTitle(c.title)) c.title = DEFAULT_TITLE;
      if (c.assistantId && !findAssistant(c.assistantId)) c.assistantId = '';
    }
    if (state.settings.activeAssistantId && !findAssistant(state.settings.activeAssistantId)) {
      state.settings.activeAssistantId = '';
    }
    const sorted = sortedConversations();
    state.activeId = sorted.length ? sorted[0].id : null;
    if (state.activeId) localStorage.setItem('kelivo.activeId', state.activeId);
    else localStorage.removeItem('kelivo.activeId');
    rememberActiveFor(assistantScope(), state.activeId);
    state.ui.stickBottom = true;
    applyTheme();
    renderAll();
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
    saveSoon(200);
    toast(okMessage || '已从备份恢复');
  }

  function importBackupText(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      toast('备份文件不是有效的 JSON');
      return;
    }
    if (!data || typeof data !== 'object') {
      toast('备份文件格式不正确');
      return;
    }
    confirmDialog({
      title: '从备份恢复？',
      message: '当前所有的设置、供应商、助手、话题、记忆与用户画像都将被备份内容覆盖。',
      confirmText: '恢复',
      danger: true,
      onConfirm: () => {
        applyBackupData(data, '已从备份恢复');
        // The data no longer originates from the stored original archive.
        fetch('/api/backup/drop-source', { method: 'POST' }).catch(() => {});
      },
    });
  }

  // -------------------------------------------------------------------------
  // WebDAV backup / restore
  // -------------------------------------------------------------------------

  function webdavCfg() {
    const d = state.settings && state.settings.webdav;
    const c = d && typeof d === 'object' ? d : {};
    return {
      url: String(c.url || ''),
      username: String(c.username || ''),
      password: String(c.password || ''),
    };
  }

  function fmtBytes(n) {
    const b = Number(n) || 0;
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / 1024 / 1024).toFixed(1)} MB`;
  }

  function setDavStatus(text, kind) {
    const el = document.getElementById('davStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = `dav-status${kind ? ` ${kind}` : ''}`;
  }

  async function davPost(path, extra) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({}, webdavCfg(), extra || {})),
    });
    let j;
    try {
      j = await res.json();
    } catch (err) {
      j = { ok: false, error: `服务返回异常（${res.status}）` };
    }
    return j || { ok: false, error: '服务返回异常' };
  }

  async function runDavTest(btn) {
    const cfg = webdavCfg();
    if (!cfg.url.trim()) {
      setDavStatus('请先填写 WebDAV 服务器地址。', 'err');
      return;
    }
    setDavStatus('正在测试连接…', '');
    if (btn) btn.disabled = true;
    try {
      await saveNow();
      const j = await davPost('/api/webdav/test');
      if (j.ok) setDavStatus('连接成功，目录可访问。', 'ok');
      else setDavStatus(j.error || '连接失败', 'err');
    } catch (err) {
      setDavStatus('无法连接本地服务，请确认 Kelivo 服务正在运行。', 'err');
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  async function runDavBackup(btn) {
    const cfg = webdavCfg();
    if (!cfg.url.trim()) {
      setDavStatus('请先填写 WebDAV 服务器地址。', 'err');
      return;
    }
    setDavStatus('正在上传备份…', '');
    if (btn) btn.disabled = true;
    try {
      await saveNow();
      const j = await davPost('/api/webdav/backup');
      if (j.ok) {
        setDavStatus(`已上传 ${j.filename}（${fmtBytes(j.size)}）`, 'ok');
        toast('WebDAV 备份完成');
        davLoadList();
      } else {
        setDavStatus(j.error || '备份失败', 'err');
        toast(j.error || '备份失败');
      }
    } catch (err) {
      setDavStatus('无法连接本地服务，请确认 Kelivo 服务正在运行。', 'err');
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  let davListSeq = 0;
  async function davLoadList() {
    const box = document.getElementById('davList');
    if (!box) return;
    const cfg = webdavCfg();
    if (!cfg.url.trim()) {
      box.innerHTML = `<div class="dav-empty">先填写 WebDAV 服务器地址，再刷新列表。</div>`;
      return;
    }
    const seq = ++davListSeq;
    box.innerHTML = `<div class="dav-empty">正在读取云端备份列表…</div>`;
    let j;
    try {
      j = await davPost('/api/webdav/list');
    } catch (err) {
      j = { ok: false, error: '无法连接本地服务' };
    }
    const cur = document.getElementById('davList');
    if (!cur || seq !== davListSeq) return;
    if (!j.ok) {
      cur.innerHTML = `<div class="dav-empty err">${esc(j.error || '读取云端备份列表失败')}</div>`;
      return;
    }
    const files = Array.isArray(j.files) ? j.files : [];
    if (!files.length) {
      cur.innerHTML = `<div class="dav-empty">云端目录里还没有备份，点「立即备份」上传第一份。</div>`;
      return;
    }
    cur.innerHTML = files
      .map((f) => {
        const d = f.lastModified ? new Date(f.lastModified) : null;
        const dateText = d && !isNaN(d.getTime()) ? fmtClock(d.getTime()) : f.lastModified || '未知时间';
        const kind = f.type || (/kbackup$/i.test(f.name) ? 'kbackup' : /\.zip$/i.test(f.name) ? 'zip' : 'json');
        const badge =
          kind === 'zip'
            ? `<span class="dav-badge kelivo">Kelivo 原版</span>`
            : kind === 'kbackup'
              ? `<span class="dav-badge locked">加密</span>`
              : `<span class="dav-badge json">WebUI</span>`;
        const action =
          kind === 'kbackup'
            ? `<button class="btn-ghost btn-sm dav-disabled" type="button" disabled title="加密备份需要先在原版 Kelivo 中解密">需解密</button>`
            : `<button class="btn-tonal btn-sm" type="button" data-action="dav-restore" data-name="${esc(f.name)}">恢复</button>`;
        return (
          `<div class="dav-file">` +
          `<span class="dav-file-ic">${icon('file-text', 18)}</span>` +
          `<div class="dav-file-info">` +
          `<div class="dav-file-name"><span class="dav-file-name-text">${esc(f.name)}</span>${badge}</div>` +
          `<div class="dav-file-meta">${esc(dateText)} · ${esc(fmtBytes(f.size))}</div>` +
          `</div>` +
          action +
          `</div>`
        );
      })
      .join('');
  }

  function runDavRestore(filename) {
    if (!filename) return;
    if (/\.kbackup$/i.test(filename)) {
      toast('加密备份需要先在原版 Kelivo 中解密后才能导入');
      return;
    }
    const isZip = /\.zip$/i.test(filename);
    confirmDialog({
      title: isZip ? '导入原版 Kelivo 备份？' : '从 WebDAV 恢复？',
      message: isZip
        ? `将导入「${filename}」中的对话、消息、供应商、助手、记忆与用户画像到 WebUI（原版特有的设置项不会迁移）。当前数据会被覆盖，导入前会自动在本机保留一份安全备份。`
        : `将用云端备份「${filename}」覆盖当前所有设置、供应商、助手、话题、记忆与用户画像。恢复前会自动在本机保留一份安全备份。`,
      confirmText: isZip ? '导入' : '恢复',
      danger: true,
      onConfirm: async () => {
        setDavStatus(isZip ? '正在下载并导入原版 Kelivo 备份…' : '正在下载并恢复云端备份…', '');
        if (isZip) toast('正在下载并导入原版 Kelivo 备份，文件较大时请稍候…');
        let j;
        try {
          await saveNow();
          j = await davPost('/api/webdav/restore', { filename });
        } catch (err) {
          j = { ok: false, error: '无法连接本地服务' };
        }
        if (!j.ok) {
          setDavStatus(j.error || '恢复失败', 'err');
          toast(j.error || '恢复失败');
          return;
        }
        let msg;
        if (j.kind === 'kelivo-zip' && j.stats) {
          msg = `已导入 Kelivo 备份：${j.stats.conversations} 个话题、${j.stats.messages} 条消息、${j.stats.images || 0} 张图片、${j.stats.providers} 个供应商、${j.stats.assistants} 个助手、${j.stats.memories || 0} 条记忆、${j.stats.profileFields || 0} 项画像`;
        } else {
          msg = j.safetyFile ? '已从 WebDAV 恢复，原数据已自动备份' : '已从 WebDAV 恢复';
        }
        applyBackupData(j.store, msg);
      },
    });
  }

  // -------------------------------------------------------------------------
  // Provider form actions
  // -------------------------------------------------------------------------

  function startProviderForm(presetId) {
    const p = presetId ? PRESETS.find((x) => x.id === presetId) : null;
    state.ui.settings = {
      open: true,
      section: 'providers',
      editing: {
        id: null,
        name: p ? p.name : '',
        type: p ? p.type : 'openai',
        baseUrl: p ? p.baseUrl : '',
        apiKey: '',
        modelsText: p ? p.models || '' : '',
      },
    };
    renderSettingsModal();
    const first = document.getElementById(p ? 'pfKey' : 'pfName');
    if (first) setTimeout(() => first.focus(), 30);
  }

  function readProviderFormInputs() {
    const d = state.ui.settings && state.ui.settings.editing;
    if (!d) return;
    $$('[data-sf]').forEach((el) => {
      d[el.dataset.sf] = el.value;
    });
  }

  function setFormStatus(text, kind) {
    const el = document.getElementById('pfStatus');
    if (!el) return;
    el.className = `form-status${kind ? ' ' + kind : ''}`;
    el.textContent = text || '';
  }

  function applyPreset(id) {
    const d = state.ui.settings && state.ui.settings.editing;
    const p = PRESETS.find((x) => x.id === id);
    if (!d || !p) return;
    d.name = p.name;
    d.type = p.type;
    d.baseUrl = p.baseUrl;
    d.modelsText = p.models || '';
    renderSettingsModal();
  }

  function parseModels(text) {
    const out = [];
    const seen = new Set();
    for (const raw of String(text || '').split(/[\n,]+/)) {
      const s = raw.trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }

  function saveProviderForm() {
    const s = state.ui.settings;
    const d = s && s.editing;
    if (!d) return;
    readProviderFormInputs();
    const name = (d.name || '').trim();
    if (!name) {
      setFormStatus('请填写提供商名称。', 'err');
      const el = document.getElementById('pfName');
      if (el) el.focus();
      return;
    }
    const models = parseModels(d.modelsText);
    const type = ['openai', 'anthropic', 'gemini'].includes(d.type) ? d.type : 'openai';
    const payload = { name, type, baseUrl: (d.baseUrl || '').trim(), apiKey: (d.apiKey || '').trim(), models };
    let pid = d.id;
    if (pid) {
      const p = state.providers.find((x) => x.id === pid);
      if (p) Object.assign(p, payload);
    } else {
      pid = uid('p');
      state.providers.push(Object.assign({ id: pid }, payload));
    }
    if (!state.settings.defaultProviderId && models.length) {
      state.settings.defaultProviderId = pid;
      state.settings.defaultModel = models[0];
    }
    s.editing = null;
    saveSoon(200);
    renderSettingsModal();
    renderSidebar();
    renderTopbar();
    updateComposer();
  }

  async function fetchModels() {
    const s = state.ui.settings;
    const d = s && s.editing;
    if (!d) return;
    readProviderFormInputs();
    if (!d.baseUrl && d.type !== 'gemini') {
      setFormStatus('请先填写 API 地址。', 'err');
      return;
    }
    const btn = document.querySelector('[data-action="fetch-models"]');
    if (btn) btn.disabled = true;
    setFormStatus('正在获取模型…', '');
    try {
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: { type: d.type, baseUrl: d.baseUrl, apiKey: d.apiKey } }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `请求失败 (${res.status})`);
      const models = Array.isArray(j.models) ? j.models : [];
      if (!models.length) throw new Error('提供商没有返回任何模型。');
      d.modelsText = models.join('\n');
      const ta = document.getElementById('pfModels');
      if (ta) ta.value = d.modelsText;
      setFormStatus(`已获取 ${models.length} 个模型。`, 'ok');
    } catch (err) {
      setFormStatus(String((err && err.message) || err), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function deleteProvider(id) {
    const p = state.providers.find((x) => x.id === id);
    if (!p) return;
    confirmDialog({
      title: '删除提供商？',
      message: `“${p.name}”及其 API 密钥将从本机移除。`,
      confirmText: '删除',
      danger: true,
      onConfirm: () => {
        state.providers = state.providers.filter((x) => x.id !== id);
        if (state.settings.defaultProviderId === id) {
          const first = state.providers.find((x) => x.models && x.models.length);
          state.settings.defaultProviderId = first ? first.id : '';
          state.settings.defaultModel = first ? first.models[0] : '';
        }
        saveSoon(200);
        renderSettingsModal();
        renderSidebar();
        renderTopbar();
        updateComposer();
      },
    });
  }

  // -------------------------------------------------------------------------
  // Global event wiring
  // -------------------------------------------------------------------------

  document.addEventListener('pointerdown', (e) => {
    if (
      e.target.closest('.popover') ||
      e.target.closest('#modelBtn') ||
      e.target.closest('#ctxBtn') ||
      e.target.closest('.msg-usage-btn') ||
      e.target.closest('.conv-more')
    )
      return;
    if ($$('.popover').length) closePopovers();
  }, true);

  // Explicit press feedback for touch devices (tablets report a desktop UA and
  // do not always apply :active on tap). Add on press, clear on release/cancel.
  function clearActPress() {
    $$('.act-btn.is-pressing').forEach((b) => b.classList.remove('is-pressing'));
  }
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.act-btn') : null;
    if (btn && !btn.disabled) btn.classList.add('is-pressing');
  }, true);
  document.addEventListener('pointerup', clearActPress, true);
  document.addEventListener('pointercancel', clearActPress, true);
  window.addEventListener('blur', clearActPress);
  document.addEventListener('contextmenu', clearActPress, true);

  // Keep usage popovers anchored when the window resizes or rotates.
  window.addEventListener('resize', () => {
    const ctxPop = $('.ctx-popover');
    if (ctxPop && elCtxBtn && !elCtxBtn.hidden) positionPopover(ctxPop, elCtxBtn.getBoundingClientRect(), 'above-right');
    const up = $('.msg-usage-popover');
    if (up && up.dataset.mid) {
      const btn = document.querySelector(`.msg-usage-btn[data-mid="${up.dataset.mid}"]`);
      if (btn) positionPopover(up, btn.getBoundingClientRect(), 'above-right');
    }
  });

  // Markdown images that fail to load (blocked host, bad URL, offline) would
  // otherwise collapse into an invisible gap; show a readable placeholder chip.
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.classList || !img.classList.contains('md-img')) return;
    const chip = document.createElement('span');
    chip.className = 'md-img-broken';
    chip.title = img.getAttribute('src') || '';
    const label = document.createElement('span');
    label.className = 'md-img-broken-label';
    label.textContent = `图片加载失败${img.alt ? `：${img.alt}` : ''}`;
    chip.appendChild(label);
    img.replaceWith(chip);
  }, true);

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const action = t.dataset.action;

    switch (action) {
      case 'toggle-sidebar':
        toggleSidebar();
        break;
      case 'close-sidebar':
        state.ui.sidebarOpen = false;
        syncSidebarClasses();
        break;
      case 'new-chat':
        newChat();
        break;
      case 'focus-chat':
        if (state.ui.settings) closeSettings();
        if (isNarrow()) {
          state.ui.sidebarOpen = false;
          syncSidebarClasses();
        }
        break;
      case 'focus-search': {
        if (isNarrow()) {
          state.ui.sidebarOpen = true;
          syncSidebarClasses();
        } else if (state.ui.sidebarCollapsed) {
          state.ui.sidebarCollapsed = false;
          syncSidebarClasses();
        }
        const inp = document.getElementById('convSearch');
        if (inp) {
          inp.focus();
          inp.select();
        }
        break;
      }
      case 'select-conv':
        selectConversation(t.dataset.id);
        break;
      case 'conv-menu':
        e.stopPropagation();
        openConvMenu(t, t.dataset.id);
        break;
      case 'open-settings':
        openSettings();
        break;
      case 'auth-save-pw':
        authSavePassword();
        break;
      case 'auth-disable-pw':
        authDisablePassword();
        break;
      case 'auth-logout':
        authLogout();
        break;
      case 'open-system-prompt': {
        const conv = activeConv();
        const asst = assistantOfConv(conv);
        if (asst) openAssistantDetail(asst.id, 'prompt');
        else openSettings('defaults');
        break;
      }
      case 'open-chat-menu':
        e.stopPropagation();
        openChatMenu(t);
        break;
      case 'ctx-undo-op':
        undoContextOp(t.dataset.id || '');
        break;
      case 'close-settings':
        closeSettings();
        break;
      case 'close-settings-backdrop':
        if (!e.target.closest('.settings-dialog')) closeSettings();
        break;
      case 'settings-tab': {
        const s = state.ui.settings;
        if (!s) break;
        s.section = t.dataset.sec;
        s.editing = null;
        renderSettingsModal();
        break;
      }
      case 'ms-open': {
        const s = state.ui.settings;
        if (!s) break;
        s.section = t.dataset.sec || '';
        s.editing = null;
        s.search = '';
        renderSettingsModal();
        break;
      }
      case 'settings-back': {
        const s = state.ui.settings;
        if (!s) break;
        if (s.editing) s.editing = null;
        else s.section = '';
        s.search = '';
        renderSettingsModal();
        break;
      }
      case 'color-mode':
        openColorModeSheet();
        break;
      case 'set-color-mode': {
        const v = t.dataset.value || 'system';
        closeColorSheet();
        state.settings.theme = v;
        applyTheme();
        saveSoon(200);
        renderRail();
        if (state.ui.settings) renderSettingsModal();
        break;
      }
      case 'set-theme':
        state.settings.theme = t.dataset.value;
        applyTheme();
        saveSoon(200);
        renderRail();
        renderSettingsModal();
        break;
      case 'toggle-theme':
        state.settings.theme = isDarkActive() ? 'light' : 'dark';
        applyTheme();
        saveSoon(200);
        renderRail();
        if (state.ui.settings) renderSettingsModal();
        break;
      case 'provider-add':
        startProviderForm(null);
        break;
      case 'provider-preset': {
        const s = state.ui.settings;
        if (s && s.editing) applyPreset(t.dataset.preset);
        else startProviderForm(t.dataset.preset);
        break;
      }
      case 'provider-edit': {
        const p = state.providers.find((x) => x.id === t.dataset.id);
        if (!p || !state.ui.settings) break;
        state.ui.settings.editing = {
          id: p.id,
          name: p.name || '',
          type: p.type || 'openai',
          baseUrl: p.baseUrl || '',
          apiKey: p.apiKey || '',
          modelsText: (p.models || []).join('\n'),
        };
        renderSettingsModal();
        break;
      }
      case 'provider-cancel':
        if (state.ui.settings) {
          state.ui.settings.editing = null;
          renderSettingsModal();
        }
        break;
      case 'provider-save':
        saveProviderForm();
        break;
      case 'provider-delete':
        deleteProvider(t.dataset.id);
        break;
      case 'fetch-models':
        fetchModels();
        break;
      case 'pick-model':
        openModelMenu(t);
        break;
      case 'pick-assistant':
        openAssistantMenu(t);
        break;
      case 'open-context':
        openContextPopover(t);
        break;
      case 'ctx-refresh':
        invalidateContextCache();
        updateContextPill();
        break;
      case 'ctx-set-window':
        openContextWindowDialog();
        break;
      case 'open-msg-usage':
        openMsgUsage(t, t.dataset.mid || '');
        break;
      case 'toggle-token-stats':
        state.settings.showTokenStats = !(state.settings.showTokenStats !== false);
        saveSoon(200);
        if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
        updateComposer();
        renderChat();
        break;
      case 'toggle-conv-tokens':
        state.settings.showConversationTokens = !(state.settings.showConversationTokens !== false);
        saveSoon(200);
        if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
        break;
      case 'ws-toggle': {
        const cfg = webSearchCfg();
        const tool = t.dataset.tool === 'fetch' ? 'fetch' : 'search';
        cfg[tool].enabled = !cfg[tool].enabled;
        saveSoon(200);
        if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
        invalidateContextCache();
        updateComposer();
        break;
      }
      case 'ws-mode': {
        const cfg = webSearchCfg();
        const tool = t.dataset.tool === 'fetch' ? 'fetch' : 'search';
        cfg[tool].mode = t.dataset.value === 'cloud' ? 'cloud' : 'local';
        saveSoon(200);
        invalidateContextCache();
        if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
        break;
      }
      case 'ws-provider': {
        const cfg = webSearchCfg();
        cfg.provider = t.dataset.value === 'deepseek' ? 'deepseek' : 'brave';
        wsTestState = null;
        saveSoon(200);
        if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
        break;
      }
      case 'ws-test':
        runWsTest();
        break;
      case 'pick-image':
        if (elImageInput) elImageInput.click();
        break;
      case 'remove-pending-image':
        removePendingImage(t.dataset.key);
        break;
      case 'view-image':
        openImageViewer(t.dataset.src, t.dataset.name);
        break;
      case 'close-image-viewer':
        closeImageViewer();
        break;
      case 'send':
        if (state.sendingConvId && state.sendingConvId === state.activeId) stopGenerating();
        else doSend();
        break;
      case 'copy-message':
        copyMessage(t);
        break;
      case 'copy-code':
        copyCode(t);
        break;
      case 'edit-message':
        editMessage(t.dataset.mid);
        break;
      case 'delete-message':
        deleteMessage(t.dataset.mid);
        break;
      case 'regenerate':
        regenerateMessage(t.dataset.mid);
        break;
      case 'speak-message':
        speakMessage(t.dataset.mid);
        break;
      case 'toggle-think': {
        const id = t.dataset.mid;
        if (state.thinkOpen.has(id)) {
          state.thinkOpen.delete(id);
          state.thinkUserOpened.delete(id);
          state.thinkUserClosed.add(id);
        } else {
          state.thinkOpen.add(id);
          state.thinkUserClosed.delete(id);
          state.thinkUserOpened.add(id);
        }
        const conv = activeConv();
        const m = conv && conv.messages.find((x) => x.id === id);
        if (m) replaceMessageDom(conv, m);
        break;
      }
      case 'suggestion':
        elComposerInput.value = t.dataset.prompt || '';
        autoGrow();
        updateComposer();
        elComposerInput.focus();
        break;
      // --- assistants ---
      case 'assistant-add':
        addAssistant();
        break;
      case 'assistant-open':
        openAssistantDetail(t.dataset.id, 'basic');
        break;
      case 'assistant-duplicate':
        e.stopPropagation();
        duplicateAssistant(t.dataset.id);
        break;
      case 'assistant-delete':
        e.stopPropagation();
        deleteAssistant(t.dataset.id);
        break;
      case 'close-assistant':
        closeAssistantDetail();
        break;
      case 'close-assistant-backdrop':
        if (!e.target.closest('.assistant-dialog')) closeAssistantDetail();
        break;
      case 'asst-tab': {
        const d = state.ui.assistantDetail;
        if (!d) break;
        d.tab = t.dataset.tab;
        d.expanded = false;
        renderAssistantDetail();
        break;
      }
      case 'assistant-set-active': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        const targetId = state.settings.activeAssistantId === a.id ? '' : a.id;
        chooseAssistant(targetId);
        renderAssistantDetail();
        break;
      }
      case 'asst-toggle': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        const field = t.dataset.field;
        setByPath(a, field, !isTruthyField(getByPath(a, field)));
        a.updatedAt = Date.now();
        saveSoon(250);
        renderAssistantDetail();
        break;
      }
      case 'asst-workspace':
        toast('WebUI 暂不支持工作区');
        break;
      case 'asst-pick-model': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        openModelMenu(t, {
          current: { provider: { id: a.providerId }, model: a.model },
          onPick: (pid, model) => {
            a.providerId = pid;
            a.model = model;
            a.updatedAt = Date.now();
            saveSoon(200);
            if (state.ui.assistantDetail) renderAssistantDetail();
          },
        });
        break;
      }
      case 'asst-reset-model': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        a.providerId = '';
        a.model = '';
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        toast('已设为跟随默认模型');
        break;
      }
      case 'asst-wallpaper': {
        const a = findAssistant(t.dataset.id);
        if (a) openWallpaperDialog(a);
        break;
      }
      case 'asst-expand-prompt': {
        const ta = document.getElementById('asstPromptInput');
        const d = state.ui.assistantDetail;
        if (ta && d) {
          d.expanded = !d.expanded;
          ta.classList.toggle('expanded', d.expanded);
        }
        break;
      }
      case 'asst-import-prompt': {
        const input = document.getElementById('asstPromptFile');
        if (input) input.click();
        break;
      }
      case 'asst-insert-var':
      case 'asst-insert-tpl': {
        const code = t.dataset.var || '';
        const ta = document.getElementById(action === 'asst-insert-var' ? 'asstPromptInput' : 'asstTemplateInput');
        if (!ta) break;
        insertAtCursor(ta, code);
        ta.focus();
        break;
      }
      case 'asst-add-preset': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        (a.presets = a.presets || []).push({ role: t.dataset.role === 'assistant' ? 'assistant' : 'user', content: '' });
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        const box = document.getElementById('asstContent');
        const rows = box ? $$('.asst-preset-row input', box) : [];
        if (rows.length) rows[rows.length - 1].focus();
        break;
      }
      case 'asst-del-preset': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.presets || i < 0 || i >= a.presets.length) break;
        a.presets.splice(i, 1);
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        break;
      }
      case 'asst-memory-settings':
        toast('可在「设置 → 记忆」调整记忆模式、模型、提示词与原生记忆工具。');
        break;
      case 'asst-add-memory': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        promptDialog({
          title: '添加记忆',
          hint: '记忆会以列表形式附加到该助手的系统提示词中。',
          value: '',
          placeholder: '例如：用户喜欢简洁直接的回答',
          confirmText: '添加',
          onConfirm: (v) => {
            const content = v.trim();
            if (!content) return;
            (a.memories = a.memories || []).push({ id: uid('mem'), content, createdAt: Date.now() });
            a.updatedAt = Date.now();
            saveSoon(200);
            renderAssistantDetail();
          },
        });
        break;
      }
      case 'asst-edit-memory': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.memories || !a.memories[i]) break;
        const m = a.memories[i];
        promptDialog({
          title: '编辑记忆',
          value: m.content || '',
          confirmText: '保存',
          onConfirm: (v) => {
            const content = v.trim();
            if (!content) return;
            m.content = content;
            a.updatedAt = Date.now();
            saveSoon(200);
            renderAssistantDetail();
          },
        });
        break;
      }
      case 'asst-del-memory': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.memories || !a.memories[i]) break;
        a.memories.splice(i, 1);
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        break;
      }
      case 'asst-memory-organize': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        const seen = new Set();
        const next = [];
        for (const m of a.memories || []) {
          const c = String((m && m.content) || '').trim();
          if (!c || seen.has(c)) continue;
          seen.add(c);
          m.content = c;
          next.push(m);
        }
        const removed = (a.memories || []).length - next.length;
        a.memories = next;
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        toast(removed > 0 ? `已整理记忆：去重 ${removed} 条，保留 ${next.length} 条` : `已整理记忆，共 ${next.length} 条`);
        break;
      }
      case 'asst-tool-gear':
        toast('WebUI 暂不支持图像生成');
        break;
      case 'asst-add-phrase': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        formDialog({
          title: '添加快捷短语',
          fields: [
            { key: 'title', label: '标题', type: 'text', placeholder: '例如：精简回答' },
            { key: 'content', label: '内容', type: 'textarea', placeholder: '快捷短语内容…' },
          ],
          confirmText: '添加',
          onConfirm: (out) => {
            if (!out.content.trim() && !out.title.trim()) return;
            (a.quickPhrases = a.quickPhrases || []).push({ id: uid('qp'), title: out.title.trim() || '未命名', content: out.content.trim() });
            a.updatedAt = Date.now();
            saveSoon(200);
            renderAssistantDetail();
          },
        });
        break;
      }
      case 'asst-edit-phrase': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.quickPhrases || !a.quickPhrases[i]) break;
        const p = a.quickPhrases[i];
        formDialog({
          title: '编辑快捷短语',
          fields: [
            { key: 'title', label: '标题', type: 'text', value: p.title || '' },
            { key: 'content', label: '内容', type: 'textarea', value: p.content || '' },
          ],
          confirmText: '保存',
          onConfirm: (out) => {
            p.title = out.title.trim() || '未命名';
            p.content = out.content.trim();
            a.updatedAt = Date.now();
            saveSoon(200);
            renderAssistantDetail();
          },
        });
        break;
      }
      case 'asst-del-phrase': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.quickPhrases || !a.quickPhrases[i]) break;
        a.quickPhrases.splice(i, 1);
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        break;
      }
      case 'asst-add-regex': {
        const a = findAssistant(t.dataset.id);
        if (!a) break;
        (a.regexRules = a.regexRules || []).push({ id: uid('re'), pattern: '', replacement: '', enabled: true });
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        break;
      }
      case 'asst-del-regex': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.regexRules || !a.regexRules[i]) break;
        a.regexRules.splice(i, 1);
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        break;
      }
      case 'asst-regex-toggle': {
        const a = findAssistant(t.dataset.id);
        const i = Number(t.dataset.index);
        if (!a || !a.regexRules || !a.regexRules[i]) break;
        a.regexRules[i].enabled = a.regexRules[i].enabled === false;
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
        break;
      }
      // --- memory settings & dialogs ---
      case 'mem-toggle-legacy': {
        const m = memCfg();
        m.legacyMode = !m.legacyMode;
        saveSoon(200);
        refreshMemoryUi();
        toast(m.legacyMode ? '已开启旧版记忆模式' : '已关闭旧版记忆模式');
        break;
      }
      case 'mem-toggle-thinking': {
        const m = memCfg();
        m.thinkingEnabled = !m.thinkingEnabled;
        saveSoon(200);
        refreshMemoryUi();
        break;
      }
      case 'mem-toggle-trace': {
        const m = memCfg();
        m.traceEnabled = !m.traceEnabled;
        saveSoon(200);
        renderMemoryOverlay();
        break;
      }
      case 'mem-pick-model': {
        const m = memCfg();
        const cur = m.modelProviderId && m.model ? { provider: { id: m.modelProviderId }, model: m.model } : null;
        openModelMenu(t, {
          current: cur,
          onPick: (pid, model) => {
            const mm = memCfg();
            mm.modelProviderId = pid;
            mm.model = model;
            saveSoon(200);
            closePopovers();
            refreshMemoryUi();
            toast(`记忆处理模型已设为 ${model}`);
          },
        });
        break;
      }
      case 'mem-edit-inject': {
        const m = memCfg();
        promptDialog({
          title: '自定义注入条数',
          hint: '每种类型的记忆最多向提示词注入多少条（1–100）。',
          value: String(m.injectMaxItems),
          confirmText: '保存',
          onConfirm: (v) => {
            const n = Number(String(v).trim());
            if (!Number.isFinite(n) || n < 1 || n > 100) {
              toast('请输入 1–100 之间的整数');
              return;
            }
            memCfg().injectMaxItems = Math.round(n);
            saveSoon(200);
            refreshMemoryUi();
          },
        });
        break;
      }
      case 'mem-set-lang': {
        const v = t.dataset.value;
        if (!['auto', 'zh', 'en'].includes(v)) break;
        memCfg().promptLang = v;
        saveSoon(200);
        refreshMemoryUi();
        break;
      }
      case 'mem-open-prompt':
        openPromptEditor(t.dataset.key || 'rules');
        break;
      case 'mem-open-list': {
        const ui = memUi();
        ui.view = 'list';
        ui.editing = null;
        ui.profileEdit = null;
        renderMemoryOverlay();
        break;
      }
      case 'mem-open-profile':
        openMemoryView('profile');
        break;
      case 'mem-open-legacy':
        openMemoryView('legacy');
        break;
      case 'mem-open-trace':
        openMemoryView('trace');
        break;
      case 'mem-open-about':
        openMemoryView('about');
        break;
      case 'mem-close':
        closeMemoryOverlay();
        break;
      case 'mem-close-backdrop':
        if (e.target.classList && e.target.classList.contains('mem-backdrop')) closeMemoryOverlay();
        break;
      case 'mem-create': {
        openMemoryEdit(null);
        break;
      }
      case 'mem-edit': {
        e.stopPropagation();
        openMemoryEdit(t.dataset.id || '');
        break;
      }
      case 'mem-delete': {
        e.stopPropagation();
        const id = t.dataset.id || '';
        const entry = state.memoryEntries.find((m) => m.id === id);
        if (!entry) break;
        confirmDialog({
          title: '删除这条记忆？',
          message: `“${String(entry.content || '').slice(0, 60)}${String(entry.content || '').length > 60 ? '…' : ''}”将被永久删除。`,
          confirmText: '删除',
          danger: true,
          onConfirm: () => deleteMemoryById(id),
        });
        break;
      }
      case 'mem-edit-type': {
        const ui = state.ui.memoryUi;
        if (!ui || !ui.editing) break;
        syncMemoryEditDraft();
        ui.editing.type = t.dataset.value || 'identity';
        renderMemoryOverlay();
        break;
      }
      case 'mem-edit-scope': {
        const ui = state.ui.memoryUi;
        if (!ui || !ui.editing) break;
        syncMemoryEditDraft();
        const scope = t.dataset.value === 'assistant' ? 'assistant' : 'global';
        ui.editing.scope = scope;
        if (scope === 'assistant' && !ui.editing.assistantId) {
          const cur = assistantScope();
          ui.editing.assistantId = cur || (state.assistants[0] ? state.assistants[0].id : '');
        }
        renderMemoryOverlay();
        break;
      }
      case 'mem-edit-assistant': {
        const ui = state.ui.memoryUi;
        if (!ui || !ui.editing) break;
        syncMemoryEditDraft();
        ui.editing.assistantId = t.dataset.value || '';
        renderMemoryOverlay();
        break;
      }
      case 'mem-edit-cancel':
        cancelMemoryEdit();
        break;
      case 'mem-edit-save':
        saveMemoryEdit();
        break;
      case 'mem-edit-backdrop':
        if (e.target.classList && e.target.classList.contains('mem-edit-layer')) cancelMemoryEdit();
        break;
      case 'mem-filter': {
        const ui = memUi();
        const field = t.dataset.field;
        if (['scope', 'type', 'status'].includes(field)) {
          ui[field] = t.dataset.value || 'all';
          renderMemoryOverlay();
        }
        break;
      }
      case 'mem-toggle-select-mode': {
        const ui = memUi();
        ui.selectMode = !ui.selectMode;
        if (!ui.selectMode) ui.selected.clear();
        renderMemoryOverlay();
        break;
      }
      case 'mem-toggle-select': {
        const ui = memUi();
        const id = t.dataset.id || '';
        if (!id) break;
        if (ui.selected.has(id)) ui.selected.delete(id);
        else ui.selected.add(id);
        renderMemoryOverlay();
        break;
      }
      case 'mem-batch-archive':
        batchMemoryAction('archive');
        break;
      case 'mem-batch-unarchive':
        batchMemoryAction('unarchive');
        break;
      case 'mem-batch-delete':
        batchMemoryAction('delete');
        break;
      case 'mem-profile-edit':
        openProfileEdit(t.dataset.key || '');
        break;
      case 'mem-profile-add':
        openProfileEdit('new');
        break;
      case 'mem-profile-edit-cancel':
        cancelProfileEdit();
        break;
      case 'mem-profile-edit-save':
        saveProfileEdit();
        break;
      case 'mem-profile-edit-backdrop':
        if (e.target.classList && e.target.classList.contains('mem-edit-layer')) cancelProfileEdit();
        break;
      case 'mem-prompt-reset':
        resetPromptEditor();
        break;
      case 'mem-prompt-save':
        savePromptEditor();
        break;
      case 'backup-export':
        exportBackup();
        break;
      case 'backup-import': {
        const input = document.getElementById('backupFile');
        if (input) input.click();
        break;
      }
      case 'dav-test':
        runDavTest(t);
        break;
      case 'dav-backup':
        runDavBackup(t);
        break;
      case 'dav-refresh':
        davLoadList();
        break;
      case 'dav-restore':
        runDavRestore(t.dataset.name || '');
        break;
      default:
        break;
    }
  });

  // Only one memory filter dropdown stays open at a time.
  document.addEventListener('click', (e) => {
    const summary = e.target.closest ? e.target.closest('.mem-dd > summary') : null;
    document.querySelectorAll('.mem-dd[open]').forEach((d) => {
      if (!summary || d !== summary.parentElement) d.removeAttribute('open');
    });
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t === elComposerInput) {
      autoGrow();
      updateComposer();
      return;
    }
    if (t.id === 'convSearch') {
      state.ui.search = t.value;
      renderConvList();
      return;
    }
    if (t.id === 'settingsSearch') {
      if (state.ui.settings) {
        state.ui.settings.search = t.value;
        filterSettingsTabs();
      }
      return;
    }
    if (t.id === 'msSearch') {
      const s = state.ui.settings;
      if (s) {
        s.search = t.value;
        const box = document.getElementById('msGroups');
        if (box) box.innerHTML = mobileGroupsHtml(t.value);
      }
      return;
    }
    if (t.id === 'memSearchInput') {
      const mu = state.ui.memoryUi;
      if (mu) {
        mu.search = t.value;
        refreshMemoryCards();
      }
      return;
    }
    if (t.id === 'memEditContent') {
      const mu = state.ui.memoryUi;
      if (mu && mu.editing) {
        mu.editing.content = t.value;
        const btn = document.getElementById('memSaveBtn');
        if (btn) {
          const ed = mu.editing;
          const ok = t.value.trim().length > 0 && (ed.scope !== 'assistant' || (!!ed.assistantId && !!findAssistant(ed.assistantId)));
          btn.disabled = !ok;
        }
      }
      return;
    }
    if (t.id === 'memPromptInput') {
      const mu = state.ui.memoryUi;
      if (mu) mu.promptDraft = t.value;
      return;
    }
    if (t.dataset && t.dataset.wsKey) {
      const cfg = webSearchCfg();
      const which = t.dataset.wsKey === 'deepseek' ? 'deepseek' : 'brave';
      cfg[which].apiKey = t.value;
      wsTestState = null;
      saveSoon(500);
      return;
    }
    if (t.id === 'wsTestQuery' && wsTestState) {
      wsTestState = null;
      const box = document.getElementById('wsTestResult');
      if (box) box.innerHTML = '';
      return;
    }
    if (t.dataset && t.dataset.dav) {
      const key = t.dataset.dav;
      if (key === 'url' || key === 'username' || key === 'password') {
        const cfg = webdavCfg();
        cfg[key] = t.value;
        state.settings.webdav = cfg;
        saveSoon(500);
      }
      return;
    }
    if (t.id === 'setNickname') {
      state.settings.nickname = t.value;
      saveSoon();
      return;
    }
    if (t.dataset && t.dataset.asstText) {
      const a = findAssistant(t.dataset.id);
      if (!a) return;
      const field = t.dataset.asstText;
      a[field] = t.value;
      a.updatedAt = Date.now();
      if (field === 'name') {
        const head = document.getElementById('asstHeadTitle');
        if (head) head.textContent = t.value || '新助手';
        const avatar = document.querySelector('.asst-basic-head .assistant-avatar');
        if (avatar) avatar.textContent = (t.value || '?').trim().slice(0, 1).toLowerCase() || '?';
      }
      if (field === 'chatTemplate') {
        const prev = document.getElementById('tplPreviewUser');
        if (prev) prev.textContent = applyChatTemplate(t.value, '你好啊', 'user');
      }
      saveSoon(500);
      return;
    }
    if (t.dataset && t.dataset.asstRange) {
      const a = findAssistant(t.dataset.id);
      if (!a) return;
      const key = t.dataset.asstRange;
      const v = Number(t.value);
      a[key] = v;
      a.updatedAt = Date.now();
      const badge = document.querySelector(`[data-val="${key}"]`);
      if (badge) badge.textContent = key === 'contextCount' ? String(Math.round(v)) : Number(v).toFixed(2);
      saveSoon(600);
      return;
    }
    if (t.dataset && t.dataset.asstNumber) {
      const a = findAssistant(t.dataset.id);
      if (!a) return;
      a[t.dataset.asstNumber] = Math.max(0, Math.floor(Number(t.value) || 0));
      a.updatedAt = Date.now();
      saveSoon(500);
      return;
    }
    if (t.dataset && t.dataset.asstPreset !== undefined && t.dataset.asstPreset !== '') {
      const a = findAssistant(t.dataset.id);
      const i = Number(t.dataset.asstPreset);
      if (!a || !a.presets || !a.presets[i]) return;
      a.presets[i].content = t.value;
      a.updatedAt = Date.now();
      saveSoon(500);
      return;
    }
    if (t.dataset && t.dataset.asstRegex) {
      const a = findAssistant(t.dataset.id);
      const i = Number(t.dataset.index);
      if (!a || !a.regexRules || !a.regexRules[i]) return;
      a.regexRules[i][t.dataset.asstRegex] = t.value;
      a.updatedAt = Date.now();
      saveSoon(600);
      return;
    }
    if (t.dataset && t.dataset.sf) {
      const d = state.ui.settings && state.ui.settings.editing;
      if (d) d[t.dataset.sf] = t.value;
      return;
    }
    if (t.id === 'setSystem') {
      state.settings.systemPrompt = t.value;
      saveSoon();
      return;
    }
    if (t.id === 'setTemp') {
      state.settings.temperature = Number(t.value);
      const lab = document.getElementById('setTempVal');
      if (lab) lab.textContent = Number(t.value).toFixed(1);
      saveSoon();
    }
  });

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.asstMemoryScope) {
      const a = findAssistant(t.dataset.id);
      if (a) {
        a.memoryWriteScope = MEMORY_WRITE_SCOPES.includes(t.value) ? t.value : 'alwaysGlobal';
        a.updatedAt = Date.now();
        saveSoon(200);
        renderAssistantDetail();
      }
      return;
    }
    if (t.dataset && t.dataset.wsNum === 'resultSize') {
      const cfg = webSearchCfg();
      let v = Math.round(Number(t.value));
      if (!Number.isFinite(v)) v = 10;
      v = Math.min(20, Math.max(1, v));
      cfg.resultSize = v;
      t.value = String(v);
      wsTestState = null;
      invalidateContextCache();
      saveSoon(200);
      return;
    }
    if (t.id === 'backupFile') {
      const file = t.files && t.files[0];
      if (file) {
        if (/\.kbackup$/i.test(file.name)) toast('加密备份需要先在原版 Kelivo 中解密后才能导入');
        else if (/\.zip$/i.test(file.name)) importKelivoZipFile(file);
        else file.text().then(importBackupText).catch(() => toast('读取备份文件失败'));
      }
      t.value = '';
      return;
    }
    if (t.id === 'asstPromptFile') {
      const file = t.files && t.files[0];
      if (file) {
        file.text()
          .then((text) => {
            const d = state.ui.assistantDetail;
            const a = d && findAssistant(d.id);
            if (!a) return;
            a.systemPrompt = text;
            a.updatedAt = Date.now();
            const ta = document.getElementById('asstPromptInput');
            if (ta) ta.value = text;
            saveSoon(200);
            toast('已导入系统提示词');
          })
          .catch(() => toast('读取文件失败'));
      }
      t.value = '';
      return;
    }
    if (t.id === 'setModel') {
      const v = t.value;
      if (!v) return;
      const i = v.indexOf('::');
      if (i < 0) return;
      state.settings.defaultProviderId = v.slice(0, i);
      state.settings.defaultModel = v.slice(i + 2);
      saveSoon(200);
      renderTopbar();
      updateComposer();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('.img-viewer')) {
        closeImageViewer();
        return;
      }
      if ($$('.popover').length) {
        closePopovers();
        return;
      }
      if ($$('.ms-sheet-backdrop').length) {
        closeColorSheet();
        return;
      }
      const dialogs = $$('body > .modal-backdrop');
      if (dialogs.length) {
        dialogs[dialogs.length - 1].remove();
        return;
      }
      if (state.ui.memoryUi) {
        const mu = state.ui.memoryUi;
        if (mu.profileEdit) cancelProfileEdit();
        else if (mu.editing) cancelMemoryEdit();
        else closeMemoryOverlay();
        return;
      }
      if (state.ui.assistantDetail) {
        closeAssistantDetail();
        return;
      }
      if (state.ui.settings) {
        if (isMobileSettings() && state.ui.settings.section) {
          state.ui.settings.section = '';
          state.ui.settings.editing = null;
          renderSettingsModal();
        } else {
          closeSettings();
        }
        return;
      }
      if (isNarrow() && state.ui.sidebarOpen) {
        state.ui.sidebarOpen = false;
        syncSidebarClasses();
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && e.target === elComposerInput) {
      e.preventDefault();
      if (state.sendingConvId && state.sendingConvId === state.activeId) return;
      doSend();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'k') {
      e.preventDefault();
      const a = document.querySelector('[data-action="focus-search"]');
      if (a) a.click();
    }
  });

  // ---- composer image attachments (picker / paste / drag-drop) -------------
  if (elAttachBtn) elAttachBtn.innerHTML = icon('image', 18);
  if (elImageInput) {
    elImageInput.addEventListener('change', () => {
      const files = Array.from(elImageInput.files || []);
      elImageInput.value = '';
      if (files.length) addImageFiles(files);
    });
  }
  if (elComposerInput) {
    elComposerInput.addEventListener('paste', (e) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const files = [];
      for (const it of dt.items || []) {
        if (it && it.kind === 'file' && /^image\//.test(it.type || '')) {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (!files.length && dt.files) {
        for (const f of dt.files) if (f && /^image\//.test(f.type || '')) files.push(f);
      }
      if (files.length) {
        e.preventDefault();
        addImageFiles(files);
      }
    });
  }
  if (elComposer) {
    let dragDepth = 0;
    const dragHasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    elComposer.addEventListener('dragenter', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      elComposer.classList.add('drag-over');
    });
    elComposer.addEventListener('dragover', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    elComposer.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) elComposer.classList.remove('drag-over');
    });
    elComposer.addEventListener('drop', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      elComposer.classList.remove('drag-over');
      const files = Array.from(e.dataTransfer.files || []).filter((f) => f && IMAGE_TYPES.includes(f.type));
      if (files.length) addImageFiles(files);
      else toast('只能拖入图片文件（PNG / JPEG / WebP / GIF）');
    });
  }

  elChatScroll.addEventListener(
    'scroll',
    () => {
      state.ui.stickBottom = elChatScroll.scrollHeight - elChatScroll.scrollTop - elChatScroll.clientHeight < 120;
    },
    { passive: true }
  );

  window.addEventListener('resize', () => {
    if (isNarrow()) state.ui.sidebarCollapsed = false;
    else state.ui.sidebarOpen = false;
    syncSidebarClasses();
    if (state.ui.settings && state.ui.settings.open) renderSettingsModal();
  });

  // -------------------------------------------------------------------------
  // Access password (login gate + settings panel)
  // -------------------------------------------------------------------------

  const authInfo = {
    loaded: false,
    loading: false,
    enabled: false,
    authenticated: true,
    source: 'none',
    notice: '',
    noticeKind: '',
  };

  async function loadAuthInfo() {
    try {
      const res = await fetch('/api/auth/status', { cache: 'no-store' });
      if (res.ok) {
        const j = await res.json();
        authInfo.enabled = !!(j && j.enabled);
        authInfo.authenticated = !(j && j.enabled) || !!(j && j.authenticated);
        authInfo.source = (j && j.source) || 'none';
      }
    } catch (err) {
      /* older server without auth endpoints */
    }
    authInfo.loaded = true;
  }

  function showAuthGate() {
    document.body.classList.add('auth-locked');
    let gate = document.getElementById('authGate');
    if (!gate) {
      gate = document.createElement('div');
      gate.id = 'authGate';
      gate.className = 'auth-gate';
      document.body.appendChild(gate);
    }
    gate.hidden = false;
    gate.innerHTML =
      `<form class="auth-card" id="authForm" autocomplete="on">` +
      `<div class="auth-logo">${logoSvg(46)}</div>` +
      `<h1 class="auth-title">Kelivo</h1>` +
      `<p class="auth-sub">请输入访问密码</p>` +
      `<input class="auth-input" id="authPassword" type="password" name="password" placeholder="访问密码" autocomplete="current-password" aria-label="访问密码" />` +
      `<div class="auth-error" id="authError" role="alert"></div>` +
      `<button class="auth-submit" id="authSubmit" type="submit">解锁</button>` +
      `</form>`;
    const form = gate.querySelector('#authForm');
    const input = gate.querySelector('#authPassword');
    const err = gate.querySelector('#authError');
    const btn = gate.querySelector('#authSubmit');
    setTimeout(() => {
      try {
        input.focus();
      } catch (e) {
        /* ignore */
      }
    }, 40);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = input.value;
      if (!pw) {
        err.textContent = '请输入密码';
        input.focus();
        return;
      }
      btn.disabled = true;
      btn.textContent = '验证中…';
      err.textContent = '';
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: pw }),
        });
        let j = null;
        try {
          j = await res.json();
        } catch (e2) {
          j = null;
        }
        if (res.ok && j && j.ok) {
          document.body.classList.remove('auth-locked');
          gate.hidden = true;
          gate.innerHTML = '';
          authInfo.loaded = false;
          init();
          return;
        }
        err.textContent = (j && j.error) || '密码不正确';
        input.select();
      } catch (e3) {
        err.textContent = '无法连接服务器，请稍后再试';
      }
      btn.disabled = false;
      btn.textContent = '解锁';
    });
  }

  function authSettingsHtml() {
    const head = `<h3>访问密码</h3>` + `<p class="sec-desc">开启后，打开本 WebUI 需要先输入访问密码；一台设备输入一次后会永久保持登录，无需重复输入。</p>`;
    if (!authInfo.loaded) {
      return head + `<div class="empty-card"><strong>读取中…</strong>正在获取当前登录保护状态。</div>`;
    }
    const notice = authInfo.notice
      ? `<div class="auth-notice${authInfo.noticeKind === 'error' ? ' error' : ''}">${icon(authInfo.noticeKind === 'error' ? 'alert-circle' : 'check', 15)}<span>${esc(authInfo.notice)}</span></div>`
      : '';
    if (authInfo.source === 'env') {
      return (
        head +
        notice +
        `<div class="auth-status-card is-on">` +
        `<div class="auth-status-ico">${icon('lock', 20)}</div>` +
        `<div><div class="auth-status-title">登录保护已开启</div><div class="auth-status-desc">密码由服务器环境变量 <code>KELIVO_PASSWORD</code> 管理，无法在网页中修改。</div></div>` +
        `</div>` +
        `<div class="auth-actions"><button class="btn-ghost" type="button" data-action="auth-logout">退出当前设备</button></div>`
      );
    }
    if (state.cloud) {
      return (
        head +
        `<div class="empty-card"><strong>云端版请在部署平台配置</strong>设置环境变量 <code>KELIVO_PASSWORD</code> 后重新部署；设置后访问会要求输入该密码。</div>`
      );
    }
    if (authInfo.enabled) {
      return (
        head +
        notice +
        `<div class="auth-status-card is-on">` +
        `<div class="auth-status-ico">${icon('lock', 20)}</div>` +
        `<div><div class="auth-status-title">登录保护已开启</div><div class="auth-status-desc">已登录设备无需重复输入密码。修改密码后，其他设备需要重新登录。</div></div>` +
        `</div>` +
        `<div class="auth-form">` +
        `<div class="form-field"><label for="authNewPw">新密码</label><input id="authNewPw" class="form-input" type="password" placeholder="至少 4 个字符" autocomplete="new-password" /></div>` +
        `<div class="form-field"><label for="authNewPw2">确认新密码</label><input id="authNewPw2" class="form-input" type="password" placeholder="再次输入新密码" autocomplete="new-password" /></div>` +
        `<div class="auth-actions"><button class="btn-primary" type="button" data-action="auth-save-pw">更新密码</button><button class="btn-ghost" type="button" data-action="auth-disable-pw">关闭登录保护</button><button class="btn-ghost" type="button" data-action="auth-logout">退出当前设备</button></div>` +
        `</div>`
      );
    }
    return (
      head +
      notice +
      `<div class="auth-status-card">` +
      `<div class="auth-status-ico">${icon('lock', 20)}</div>` +
      `<div><div class="auth-status-title">登录保护未开启</div><div class="auth-status-desc">设置密码后，所有设备访问本 WebUI 都需要先输入密码。</div></div>` +
      `</div>` +
      `<div class="auth-form">` +
      `<div class="form-field"><label for="authNewPw">访问密码</label><input id="authNewPw" class="form-input" type="password" placeholder="至少 4 个字符" autocomplete="new-password" /></div>` +
      `<div class="form-field"><label for="authNewPw2">确认密码</label><input id="authNewPw2" class="form-input" type="password" placeholder="再次输入密码" autocomplete="new-password" /></div>` +
      `<div class="auth-actions"><button class="btn-primary" type="button" data-action="auth-save-pw">开启登录保护</button></div>` +
      `</div>`
    );
  }

  function rerenderAuthPanel() {
    const s = state.ui.settings;
    if (!s || s.section !== 'auth') return;
    if (isMobileSettings()) updateMobileSettings(s);
    else updateDesktopSettings(s);
  }

  async function ensureAuthPanelLoaded() {
    if (authInfo.loaded || authInfo.loading) return;
    authInfo.loading = true;
    await loadAuthInfo();
    authInfo.loading = false;
    rerenderAuthPanel();
  }

  function setAuthNotice(text, isError) {
    authInfo.notice = text;
    authInfo.noticeKind = isError ? 'error' : '';
    rerenderAuthPanel();
  }

  async function authSavePassword() {
    const p1 = (document.getElementById('authNewPw') || {}).value || '';
    const p2 = (document.getElementById('authNewPw2') || {}).value || '';
    if (p1.length < 4) return setAuthNotice('密码至少需要 4 个字符', true);
    if (p1 !== p2) return setAuthNotice('两次输入的密码不一致', true);
    try {
      const res = await fetch('/api/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: p1 }),
      });
      let j = null;
      try {
        j = await res.json();
      } catch (e) {
        j = null;
      }
      if (!res.ok || !j || !j.ok) return setAuthNotice((j && j.error) || '保存失败', true);
      await loadAuthInfo();
      authInfo.notice = j.enabled
        ? '访问密码已保存。下次在新设备或浏览器上打开时需要输入密码。'
        : '登录保护已关闭。';
      authInfo.noticeKind = '';
      rerenderAuthPanel();
    } catch (e) {
      setAuthNotice('保存失败：无法连接服务器', true);
    }
  }

  function authDisablePassword() {
    confirmDialog({
      title: '关闭登录保护',
      message: '关闭后，任何能打开这个地址的人都可以直接使用，无需输入密码。',
      confirmText: '关闭',
      danger: true,
      onConfirm: async () => {
        try {
          const res = await fetch('/api/auth/set-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newPassword: '' }),
          });
          let j = null;
          try {
            j = await res.json();
          } catch (e) {
            j = null;
          }
          if (!res.ok || !j || !j.ok) return setAuthNotice((j && j.error) || '关闭失败', true);
          await loadAuthInfo();
          authInfo.notice = '登录保护已关闭。';
          authInfo.noticeKind = '';
          rerenderAuthPanel();
        } catch (e) {
          setAuthNotice('关闭失败：无法连接服务器', true);
        }
      },
    });
  }

  async function authLogout() {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch (e) {
      /* ignore */
    }
    location.reload();
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  async function init() {
    try {
      const hres = await fetch('/api/health');
      if (hres.ok) {
        const h = await hres.json();
        state.cloud = !!(h && h.cloud);
      }
    } catch (err) {
      /* health is optional (older servers) */
    }
    // Access password: when enabled and this device has no long-lived cookie
    // yet, show the login screen before loading any personal data.
    try {
      const ares = await fetch('/api/auth/status', { cache: 'no-store' });
      if (ares.ok) {
        const auth = await ares.json();
        if (auth && auth.enabled && !auth.authenticated) {
          showAuthGate();
          return;
        }
      }
    } catch (err) {
      /* older server without auth endpoints */
    }
    try {
      const res = await fetch('/api/store');
      if (!res.ok) throw new Error('bad status');
      const data = await res.json();
      state.storeRev = Number(data._rev) || 0;
      state.syncedStore = storeSnapshotOf(data);
      state.storeDirty = false;
      state.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
      state.providers = Array.isArray(data.providers) ? data.providers : [];
      state.conversations = Array.isArray(data.conversations) ? data.conversations : [];
      state.assistants = Array.isArray(data.assistants) ? data.assistants.map(normalizeAssistant) : [];
      state.memoryEntries = Array.isArray(data.memoryEntries) ? data.memoryEntries : [];
      state.profileFields = Array.isArray(data.profileFields) ? data.profileFields : [];
    } catch (err) {
      toast('无法加载本地数据——请确认服务是否已经启动？');
    }

    normalizeMemoryStore();
    memCfg();
    webSearchCfg();
    compressionDefaults();
    normalizeCustomTemplates();

    for (const c of state.conversations) {
      if (!Array.isArray(c.messages)) c.messages = [];
      if (isDefaultTitle(c.title)) c.title = DEFAULT_TITLE;
      if (c.assistantId && !findAssistant(c.assistantId)) c.assistantId = '';
      if (!Array.isArray(c.contextOps)) c.contextOps = [];
      convCompression(c);
      convImageContext(c);
    }

    if (state.settings.activeAssistantId && !findAssistant(state.settings.activeAssistantId)) {
      state.settings.activeAssistantId = '';
    }

    const savedActive = localStorage.getItem('kelivo.activeId');
    const savedConv = savedActive ? state.conversations.find((c) => c.id === savedActive) : null;
    if (savedConv) {
      // The last open topic decides which assistant's space we land in.
      state.activeId = savedConv.id;
      const aid = savedConv.assistantId || '';
      state.settings.activeAssistantId = aid && findAssistant(aid) ? aid : '';
    } else {
      state.activeId = null;
    }
    const scoped = sortedConversations();
    if (!state.activeId || !scoped.some((c) => c.id === state.activeId)) {
      const remembered = activeMap()[assistantScope()];
      const target = scoped.find((c) => c.id === remembered) || scoped[0] || null;
      state.activeId = target ? target.id : null;
    }
    if (state.activeId) rememberActiveFor(assistantScope(), state.activeId);
    else localStorage.removeItem('kelivo.activeId');

    state.ui.stickBottom = true;
    applyTheme();
    renderAll();
    connectLiveEvents();
    // Fallback polling in case SSE drops; instant updates come from /api/events.
    setInterval(() => {
      if (!document.hidden) pollStoreFromServer();
    }, state.cloud ? 15000 : 4000);
    window.addEventListener('focus', () => pollStoreFromServer());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) pollStoreFromServer();
    });
  }

  init();
})();
