/**
 * Web Search / Web Fetch tool support for the Kelivo WebUI chat proxy.
 *
 * Two execution modes per tool (configured in 设置 → 网页搜索):
 *   - local : the WebUI server runs the tool itself (Brave Search API /
 *             DeepSeek Search API for search, direct HTTP fetch + HTML→Markdown
 *             for fetch) and hands results to the model through function calls.
 *   - cloud : the model provider performs the search / fetch in its own cloud
 *             (Gemini google_search / url_context, Anthropic web_search /
 *             web_fetch server tools, OpenRouter server tools, DashScope
 *             enable_search, Zhipu / MiMo / Vercel plug-ins …). The official
 *             DeepSeek provider uses DeepSeek's own /v1/tools/search and
 *             /v1/tools/fetch cloud APIs.
 */
import crypto from 'node:crypto';
import { memoryToolDefinitions, isMemoryToolPlan } from './memory-tools.mjs';
import { viewImageDefinition, VIEW_IMAGE_TOOL_NAME, VIEW_IMAGE_DESCRIPTION } from './image-tools.mjs';
import {
  KELIVO_FETCH_TOOL_NAME,
  KELIVO_FETCH_DEFAULT_MAX_LENGTH,
  KELIVO_FETCH_MAX_LENGTH_LIMIT,
  KELIVO_FETCH_DESCRIPTION,
  kelivoFetchDefinition,
  parseKelivoFetchArgs,
  kelivoBoundText,
  executeKelivoFetch,
} from './kelivo-fetch.mjs';

export const SEARCH_TOOL_NAME = 'search_web';
// Native app tool name. FETCH_TOOL_NAME stays as an internal alias so the
// existing protocol code keeps working with one canonical identifier.
export const FETCH_TOOL_NAME = KELIVO_FETCH_TOOL_NAME;
export const SEARCH_PAGE_SIZE = 10000;
export const WEB_FETCH_MAX_LENGTH = 100000;
const FETCH_MAX_BYTES = 4 * 1024 * 1024;
const SEARCH_TIMEOUT_MS = 30000;
const DEEPSEEK_BASE = process.env.KELIVO_DEEPSEEK_TOOLS_BASE || 'https://api.deepseek.com/v1/tools';
const BRAVE_SEARCH_ENDPOINT = process.env.KELIVO_BRAVE_SEARCH_ENDPOINT || 'https://api.search.brave.com/res/v1/web/search';
const ALLOW_PRIVATE_FETCH = process.env.KELIVO_WEB_FETCH_ALLOW_PRIVATE === '1';

export class WebToolError extends Error {}

export const SEARCH_SYSTEM_PROMPT = `
<citations>
When a statement in your answer is based on a search_web result, append a citation marker immediately after that statement: [cite:id], where id is the exact \`id\` field of the supporting result item.
- Example: "The event took place yesterday afternoon. [cite:a1b2c3]"
- Chain markers when several results support one statement: [cite:a1b2c3][cite:d4e5f6]
- Copy ids exactly as returned by the tool. Never invent, renumber, or reuse ids from other results.
- Place markers inline right after the supported statement (after its punctuation). Do not collect them at the end of the response, and do not add a "References" or "Sources" section — the app renders citations from the inline markers.
- Statements from your own knowledge take no marker.
</citations>
`.trim();

export const SEARCH_TOOL_DESCRIPTION = `Search the web for current information, news, and real-time data.

Use this when:
- The user asks about recent events, current prices, or live data
- You need to verify facts you are uncertain about or that may have changed
- The user references something you don't have context on (products, people, docs, APIs)

Don't use for:
- Math, code reasoning, or things you can answer from your training
- Well-known facts unlikely to have changed

Write focused keyword queries, not full sentences. You may call this multiple times to broaden coverage:
- If the topic likely has more authoritative sources in another language (English for tech/scientific topics, the local language for regional news), repeat the search with the query translated into that language.
- If the first results miss an angle, refine with synonyms or sub-aspects.

Response format:
- items[]: search results, each with index (result number), id (short unique id), title, url, text
- answer: an optional pre-synthesized answer (may be absent)

Cite: append [cite:id] immediately after each statement a result supports, using that result's exact \`id\` field.`;

export const FETCH_TOOL_DESCRIPTION = KELIVO_FETCH_DESCRIPTION;

export function searchToolDefinition() {
  return {
    type: 'function',
    function: {
      name: SEARCH_TOOL_NAME,
      description: SEARCH_TOOL_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query to look up online' },
        },
        required: ['query'],
      },
    },
  };
}

export function fetchToolDefinition() {
  return kelivoFetchDefinition();
}

// ---------------------------------------------------------------------------
// Provider capability detection
// ---------------------------------------------------------------------------

function providerHost(provider) {
  const raw = String((provider && provider.baseUrl) || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return '';
  }
}

export function providerFamily(provider) {
  const p = provider || {};
  const type = String(p.type || 'openai').toLowerCase();
  if (type === 'gemini') return 'gemini';
  if (type === 'anthropic') return 'anthropic';
  return 'openai';
}

/** Which cloud-native tools this provider can run inside its own API. */
export function cloudCapabilities(provider, model) {
  const p = provider || {};
  const fam = providerFamily(p);
  const host = providerHost(p);
  const id = String(p.id || '').toLowerCase();
  const name = String(p.name || '').toLowerCase();
  const modelName = String(model || '').toLowerCase();

  if (fam === 'gemini') return { search: 'gemini', fetch: 'gemini' };
  if (fam === 'anthropic') {
    // Anthropic-hosted server tools only work on api.anthropic.com (an empty
    // base URL means the official endpoint); Claude-compatible relays reject them.
    if (!host || host === 'api.anthropic.com') return { search: 'anthropic', fetch: 'anthropic' };
    return { search: null, fetch: null };
  }
  if (host.includes('openrouter.ai') || id.includes('openrouter') || name.includes('openrouter')) {
    return { search: 'openrouter', fetch: 'openrouter' };
  }
  if (host.includes('dashscope.aliyuncs.com')) return { search: 'dashscope', fetch: null };
  if (
    host.includes('open.bigmodel.cn') || host.includes('bigmodel') || host === 'api.z.ai' ||
    id.includes('zhipu') || name.includes('智谱') || name.includes('zhipu')
  ) {
    return { search: 'zhipu', fetch: null };
  }
  if (host === 'ai-gateway.vercel.sh') return { search: 'vercel', fetch: null };
  if (
    host.includes('xiaomimimo') || host.includes('mimo') ||
    id.includes('mimo') || name.includes('mimo') || name.includes('小米')
  ) {
    return { search: 'mimo', fetch: null };
  }
  // DeepSeek's server-side web tools (deepseek_web_search / deepseek_read_url)
  // run inside DeepSeek's own API. Self-hosted relays that forward to the
  // official DeepSeek API pass them through too, so also detect relayed
  // DeepSeek models by model name (e.g. deepseek-v4.1-flash via New API).
  if (
    host.includes('deepseek.com') || id.includes('deepseek') || name.includes('deepseek') ||
    /deepseek/i.test(modelName)
  ) {
    return { search: 'deepseek', fetch: 'deepseek' };
  }
  return { search: null, fetch: null };
}

function isLocalWebTool(t) {
  return !!t && !t.serverTool && (t.mode === 'local' || t.backend === 'deepseek');
}

/**
 * Resolve the configured Web Search / Web Fetch settings into an execution plan.
 * Throws WebToolError with a user-facing message when a mode is unavailable.
 */
export function planWebTools(provider, model, webTools) {
  const plan = { search: null, fetch: null, model: String(model || '') };
  if (!webTools || typeof webTools !== 'object') return plan;
  const caps = cloudCapabilities(provider, model);
  const local = webTools.local && typeof webTools.local === 'object' ? webTools.local : {};
  const resultSize = Math.min(20, Math.max(1, Math.round(Number(local.resultSize) || 10)));
  const pname = (provider && (provider.name || provider.id)) || '当前供应商';

  const makeLocalSearch = () => {
    const backend = local.provider === 'deepseek' ? 'deepseek' : 'brave';
    const apiKey = String(backend === 'brave' ? local.braveApiKey || '' : local.deepseekApiKey || '').trim();
    if (!apiKey) {
      throw new WebToolError(
        backend === 'brave'
          ? '还没有配置 Brave Search API Key。请到「设置 → 网页搜索」填写 Brave API Key，或把搜索改成云端处理。'
          : '还没有配置 DeepSeek API Key。请到「设置 → 网页搜索」填写 DeepSeek API Key（留空时会尝试使用 DeepSeek 供应商的密钥），或把搜索改成云端处理。'
      );
    }
    return {
      mode: 'local',
      backend,
      apiKey,
      resultSize,
      via: 'local',
      label: backend === 'brave' ? 'Brave Search' : 'DeepSeek Search',
    };
  };

  const s = webTools.search && typeof webTools.search === 'object' ? webTools.search : {};
  if (s.enabled) {
    if (s.mode === 'cloud') {
      if (caps.search === 'deepseek') {
        // DeepSeek server-side tool: only declared in `tools`; searching runs
        // inside DeepSeek's service and the client never executes a tool.
        plan.search = {
          mode: 'cloud',
          backend: 'deepseek',
          serverTool: 'deepseek_web_search',
          native: 'deepseek',
          via: 'cloud',
          label: 'DeepSeek 联网搜索',
        };
      } else if (caps.search) {
        plan.search = { mode: 'cloud', native: caps.search, via: 'cloud', label: '云端搜索' };
      } else {
        throw new WebToolError(
          `当前模型（${pname} / ${String(model || '未知模型')}）不支持云端网页搜索。请到「设置 → 网页搜索」把执行方式改成「本地搜索」（Brave / DeepSeek Search API），或换用支持云端搜索的模型（如 Gemini、Claude 官方、DeepSeek、OpenRouter 等）。`
        );
      }
    } else {
      plan.search = makeLocalSearch();
    }
  }

  const f = webTools.fetch && typeof webTools.fetch === 'object' ? webTools.fetch : {};
  if (f.enabled) {
    if (f.mode === 'cloud') {
      if (caps.fetch === 'deepseek') {
        plan.fetch = {
          mode: 'cloud',
          backend: 'deepseek',
          serverTool: 'deepseek_read_url',
          native: 'deepseek',
          via: 'cloud',
          label: 'DeepSeek 阅读链接',
        };
      } else if (caps.fetch) {
        plan.fetch = { mode: 'cloud', native: caps.fetch, via: 'cloud', label: '云端抓取' };
      } else {
        throw new WebToolError(
          `当前模型（${pname} / ${String(model || '未知模型')}）不支持云端网页抓取。请到「设置 → 网页搜索」把 Web Fetch 改成「本地抓取」，或换用支持云端抓取的模型（如 Gemini、Claude 官方、DeepSeek、OpenRouter 等）。`
        );
      }
    } else {
      plan.fetch = { mode: 'local', backend: 'fetch', via: 'local', label: '本地抓取' };
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Tool lists per protocol
// ---------------------------------------------------------------------------

export function isFunctionToolPlan(plan) {
  const fnSearch = isLocalWebTool(plan.search);
  const fnFetch = isLocalWebTool(plan.fetch);
  return fnSearch || fnFetch || isMemoryToolPlan(plan) || !!plan.image;
}

export function needsSearchSystemPrompt(plan) {
  return isLocalWebTool(plan.search);
}

/** OpenAI Chat Completions: tools array + extra top-level body fields. */
export function openAiToolPlan(plan) {
  const tools = [];
  const bodyExtra = {};
  const serverTools = [];
  const s = plan.search;
  if (s) {
    if (s.serverTool) serverTools.push({ type: s.serverTool });
    else if (isLocalWebTool(s)) tools.push(searchToolDefinition());
    else if (s.native === 'openrouter') tools.push({ type: 'openrouter:web_search' });
    else if (s.native === 'zhipu') tools.push({ type: 'web_search', web_search: { enable: true, search_result: true } });
    else if (s.native === 'mimo') tools.push({ type: 'web_search' });
    else if (s.native === 'vercel') tools.push({ type: 'vercel:perplexity_search' });
    else if (s.native === 'dashscope') bodyExtra.enable_search = true;
  }
  const f = plan.fetch;
  if (f) {
    if (f.serverTool) serverTools.push({ type: f.serverTool });
    else if (isLocalWebTool(f)) tools.push(fetchToolDefinition());
    else if (f.native === 'openrouter') tools.push({ type: 'openrouter:web_fetch' });
  }
  if (isMemoryToolPlan(plan)) tools.push(...memoryToolDefinitions(plan.memory));
  if (plan.image) tools.push(viewImageDefinition());
  if (serverTools.length) {
    // DeepSeek docs: other tools (function tools, memory, view_image, …) cannot
    // be mixed with deepseek_web_search / deepseek_read_url yet.
    if (tools.length) {
      throw new WebToolError(
        'DeepSeek 服务端联网工具（deepseek_web_search / deepseek_read_url）暂不能与记忆工具、view_image 或其他函数工具同时启用。' +
          '请在「设置 → 网页搜索」把 DeepSeek 搜索/抓取改为「本地搜索」，或关闭该助手的记忆工具与图片回读后重试。'
      );
    }
    tools.push(...serverTools);
  }
  return { tools, bodyExtra };
}

export function anthropicToolPlan(plan) {
  const tools = [];
  const s = plan.search;
  if (s) {
    if (isLocalWebTool(s)) {
      tools.push({
        name: SEARCH_TOOL_NAME,
        description: SEARCH_TOOL_DESCRIPTION,
        input_schema: searchToolDefinition().function.parameters,
      });
    } else if (s.native === 'anthropic') {
      tools.push({ type: 'web_search_20250305', name: 'web_search' });
    }
  }
  const f = plan.fetch;
  if (f) {
    if (isLocalWebTool(f)) {
      tools.push({
        name: FETCH_TOOL_NAME,
        description: FETCH_TOOL_DESCRIPTION,
        input_schema: fetchToolDefinition().function.parameters,
      });
    } else if (f.native === 'anthropic') {
      tools.push({ type: 'web_fetch_20250910', name: 'web_fetch', max_content_tokens: 30000 });
    }
  }
  if (isMemoryToolPlan(plan)) {
    for (const def of memoryToolDefinitions(plan.memory)) {
      tools.push({ name: def.function.name, description: def.function.description, input_schema: def.function.parameters });
    }
  }
  if (plan.image) {
    const def = viewImageDefinition().function;
    tools.push({ name: def.name, description: def.description, input_schema: def.parameters });
  }
  return { tools };
}

export function geminiToolPlan(plan) {
  const tools = [];
  const declarations = [];
  const s = plan.search;
  if (s) {
    if (isLocalWebTool(s)) {
      declarations.push({
        name: SEARCH_TOOL_NAME,
        description: SEARCH_TOOL_DESCRIPTION,
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'The search query to look up online' } },
          required: ['query'],
        },
      });
    } else if (s.native === 'gemini') {
      tools.push({ google_search: {} });
    }
  }
  const f = plan.fetch;
  if (f) {
    if (isLocalWebTool(f)) {
      declarations.push({
        name: FETCH_TOOL_NAME,
        description: FETCH_TOOL_DESCRIPTION,
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Full http(s) URL, exactly as it appears in the conversation' },
            start_index: { type: 'integer', description: 'Character offset to continue a long page from' },
          },
          required: ['url'],
        },
      });
    } else if (f.native === 'gemini') {
      tools.push({ url_context: {} });
    }
  }
  if (isMemoryToolPlan(plan)) {
    for (const def of memoryToolDefinitions(plan.memory)) {
      declarations.push({ name: def.function.name, description: def.function.description, parameters: def.function.parameters });
    }
  }
  if (plan.image) {
    const def = viewImageDefinition().function;
    declarations.push({ name: def.name, description: def.description, parameters: def.parameters });
  }
  if (declarations.length) tools.push({ function_declarations: declarations });
  return { tools };
}

// ---------------------------------------------------------------------------
// Search backends
// ---------------------------------------------------------------------------

function timeoutSignal(ms, outer) {
  const t = AbortSignal.timeout(ms);
  if (!outer) return t;
  try {
    return AbortSignal.any([outer, t]);
  } catch {
    return t;
  }
}

function normalizeUrl(raw) {
  let u = String(raw == null ? '' : raw).trim();
  if (!u) return '';
  if ((u.startsWith('"') && u.endsWith('"')) || (u.startsWith("'") && u.endsWith("'"))) {
    u = u.slice(1, -1).trim();
  }
  if (u.startsWith('//')) return `https:${u}`;
  // Mirrors SearchToolService._normalizeUrl: bare domains default to https.
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u)) return `https://${u}`;
  return u;
}

function errorDetail(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  try {
    const j = JSON.parse(raw);
    const msg = (j.error && (j.error.message || j.error)) || j.message || j.detail || '';
    return String(typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 300);
  } catch {
    return raw.slice(0, 300);
  }
}

async function braveSearch(query, apiKey, count, signal) {
  const url = `${BRAVE_SEARCH_ENDPOINT}?q=${encodeURIComponent(query)}&count=${Math.min(20, Math.max(1, count))}`;
  const resp = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    signal: timeoutSignal(SEARCH_TIMEOUT_MS, signal),
  });
  if (resp.status !== 200) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Brave 搜索 API 返回 ${resp.status}${text ? `：${errorDetail(text)}` : ''}`);
  }
  const data = await resp.json();
  const list = (data && data.web && Array.isArray(data.web.results)) ? data.web.results : [];
  return list.map((item) => ({
    title: String((item && item.title) || ''),
    url: normalizeUrl(item && item.url),
    text: String((item && item.description) || ''),
  }));
}

async function deepseekSearch(query, apiKey, count, signal) {
  const resp = await fetch(`${DEEPSEEK_BASE}/search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, count: Math.min(50, Math.max(1, count)), need_content: false }),
    signal: timeoutSignal(SEARCH_TIMEOUT_MS, signal),
  });
  const text = await resp.text();
  if (resp.status !== 200) throw new Error(`DeepSeek 搜索 API 返回 ${resp.status}${text ? `：${errorDetail(text)}` : ''}`);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('DeepSeek 搜索 API 返回了无法解析的响应');
  }
  const list = Array.isArray(data && data.results) ? data.results : [];
  return list.map((result) => {
    const summary = String(result.summary || '').trim();
    let text = summary || String(result.snippet || '');
    const rawDate = result.date;
    if (typeof rawDate === 'string') {
      const d = new Date(rawDate);
      if (!Number.isNaN(d.getTime()) && rawDate.endsWith('Z')) {
        text = `[Published: ${d.toISOString().slice(0, 10)}] ${text}`;
      }
    }
    return {
      title: String(result.title || ''),
      url: normalizeUrl(result.url),
      text,
    };
  });
}

async function deepseekFetch(url, apiKey, signal) {
  const resp = await fetch(`${DEEPSEEK_BASE}/fetch`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ url }),
    signal: timeoutSignal(SEARCH_TIMEOUT_MS, signal),
  });
  const text = await resp.text();
  if (resp.status !== 200) throw new Error(`DeepSeek 抓取 API 返回 ${resp.status}${text ? `：${errorDetail(text)}` : ''}`);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('DeepSeek 抓取 API 返回了无法解析的响应');
  }
  return {
    url: String(data.url || url),
    title: String(data.title || ''),
    content: String(data.content == null ? '' : data.content),
  };
}

// ---------------------------------------------------------------------------
// Local web fetch (HTTP GET + lightweight readability)
// ---------------------------------------------------------------------------

const FETCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function validateHttpUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) throw new Error('缺少 URL');
  if (u.startsWith('//')) u = `https:${u}`;
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  let parsed;
  try {
    parsed = new URL(u);
  } catch {
    throw new Error(`无效的 URL：${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('只支持 http / https 链接');
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isPrivate =
    host === 'localhost' || host === '::1' || host === '0.0.0.0' ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host) ||
    /^fe80:/i.test(host) || /^(fc|fd)/i.test(host) || host.endsWith('.local') || host.endsWith('.internal');
  if (isPrivate && !ALLOW_PRIVATE_FETCH) throw new Error('出于安全考虑，不支持抓取本机或内网地址');
  return parsed.toString();
}

function decodeHtmlEntities(s) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ',
    ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–',
    middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', times: '×', divide: '÷',
  };
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, n) => {
      const cp = Number(n);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (m, name) => (named[name] != null ? named[name] : m));
}

function stripTags(s) {
  return decodeHtmlEntities(String(s).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

function htmlToMarkdown(html, baseUrl) {
  let src = String(html || '');
  // Drop non-content elements wholesale.
  src = src.replace(/<!--[\s\S]*?-->/g, ' ');
  src = src.replace(/<(script|style|noscript|template|svg|iframe|canvas|object|embed|nav|aside|footer|form|select|button)\b[\s\S]*?<\/\1>/gi, ' ');
  src = src.replace(/<(script|style|noscript|template|svg|iframe|canvas|object|embed|nav|aside|footer|form|select|button)\b[^>]*\/?>/gi, ' ');

  // Choose the main content region when the page has one and it is substantial.
  const pickRegion = () => {
    for (const re of [
      /<article\b[^>]*>([\s\S]*?)<\/article>/i,
      /<main\b[^>]*>([\s\S]*?)<\/main>/i,
      /<[^>]+role=["']main["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    ]) {
      const m = re.exec(src);
      if (m && stripTags(m[1]).length > 400) return m[1];
    }
    return '';
  };
  const region = pickRegion();
  if (region) src = region;
  else {
    const bm = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(src);
    if (bm) src = bm[1];
    src = src.replace(/<head\b[\s\S]*?<\/head>/gi, ' ');
  }

  // Resolve links/images first while tags still carry their attributes.
  const resolve = (href) => {
    try {
      return new URL(href, baseUrl).toString();
    } catch {
      return href;
    }
  };
  src = src.replace(/<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (m, q, d1, d2, d3, inner) => {
    const href = decodeHtmlEntities(d1 || d2 || d3 || '');
    const text = stripTags(inner);
    if (!href || /^javascript:/i.test(href)) return text;
    if (!text) return '';
    return `[${text}](${resolve(href)})`;
  });
  src = src.replace(/<img\b[^>]*>/gi, (m) => {
    const altM = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m);
    const srcM = /\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m);
    const alt = decodeHtmlEntities(altM ? altM[2] || altM[3] || '' : '');
    const s = srcM ? decodeHtmlEntities(srcM[2] || srcM[3] || srcM[4] || '') : '';
    if (!s || /^data:/i.test(s)) return '';
    return alt ? `![${alt}](${resolve(s)})` : '';
  });

  // Tokenise the remaining markup.
  const tokens = src.match(/<[^>]+>|[^<]+/g) || [];
  let out = '';
  let inPre = false;
  let preBuf = '';
  const blockNewline = () => {
    if (!out.endsWith('\n')) out += '\n';
  };
  const blank = () => {
    out = out.replace(/[ \t]+$/gm, '');
    if (!out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n';
  };
  for (const tok of tokens) {
    if (tok.startsWith('<')) {
      const m = /^<\s*(\/?)\s*([a-zA-Z0-9]+)/.exec(tok);
      if (!m) continue;
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (tag === 'pre') {
        if (!closing) {
          inPre = true;
          preBuf = '';
          blank();
        } else {
          inPre = false;
          out += '```\n' + preBuf.replace(/\n+$/, '') + '\n```';
          blank();
          preBuf = '';
        }
        continue;
      }
      if (inPre) {
        if (tag === 'br') preBuf += '\n';
        else if (tag === 'div' || tag === 'p') preBuf += '\n';
        continue;
      }
      if (tag === 'br') {
        out += '\n';
      } else if (tag === 'hr') {
        blank();
        out += '---';
        blank();
      } else if (/^h[1-6]$/.test(tag)) {
        if (closing) blank();
        else {
          blank();
          out += '#'.repeat(Number(tag[1])) + ' ';
        }
      } else if (tag === 'li') {
        if (closing) out += '\n';
        else {
          blockNewline();
          out += '- ';
        }
      } else if (tag === 'tr') {
        if (closing) out += '\n';
      } else if (tag === 'td' || tag === 'th') {
        if (closing) out += ' | ';
        else out += ' ';
      } else if (tag === 'code') {
        // Inside <code> may come nested tags; markdown inline code.
        out += '`';
      } else if (tag === 'strong' || tag === 'b') {
        out += '**';
      } else if (tag === 'em' || tag === 'i') {
        out += '*';
      } else if (tag === 'blockquote') {
        if (closing) blank();
        else {
          blank();
          out += '> ';
        }
      } else if (['p', 'div', 'section', 'article', 'main', 'header', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'figure', 'figcaption', 'details', 'summary'].includes(tag)) {
        if (closing) blank();
        else blockNewline();
      }
    } else {
      let text = decodeHtmlEntities(tok);
      if (inPre) {
        preBuf += text;
      } else {
        text = text.replace(/[ \t\r\n]+/g, ' ');
        if (!text.trim()) {
          // Only keep a single separating space between inline runs.
          if (out && !/[\s\n(]$/.test(out)) out += ' ';
          continue;
        }
        if (!out || /[\s\n(]$/.test(out) || text.startsWith(' ')) out += text.replace(/^ +/, '');
        else out += ' ' + text.replace(/^ +/, '');
      }
    }
  }
  if (preBuf) out += '```\n' + preBuf + '\n```';
  out = out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
  // Tidy stray spaces inside markdown markers.
  out = out.replace(/\*\*\s+/g, '**').replace(/\s+\*\*/g, '**');
  return out;
}

function decodeBody(bytes, contentType) {
  const ct = String(contentType || '').toLowerCase();
  const m = /charset=["']?([\w-]+)/.exec(ct);
  let enc = m ? m[1].toLowerCase() : '';
  if (!enc) {
    const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1');
    const mm = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head);
    if (mm) enc = mm[1].toLowerCase();
  }
  if (enc && enc !== 'utf-8' && enc !== 'utf8') {
    try {
      return new TextDecoder(enc).decode(bytes);
    } catch { /* fall through */ }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

async function localFetchPage(url, signal) {
  const target = validateHttpUrl(url);
  const resp = await fetch(target, {
    redirect: 'follow',
    headers: {
      'User-Agent': FETCH_UA,
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal: timeoutSignal(SEARCH_TIMEOUT_MS, signal),
  });
  const finalUrl = resp.url || target;
  if (!resp.ok) {
    await resp.body?.cancel?.().catch(() => {});
    throw new Error(`HTTP ${resp.status}`);
  }
  const ct = String(resp.headers.get('content-type') || '').toLowerCase();
  if (ct && !ct.includes('text/') && !ct.includes('json') && !ct.includes('xml') && !ct.includes('javascript') && !ct.includes('x-www-form-urlencoded')) {
    await resp.body?.cancel?.().catch(() => {});
    throw new Error(`不支持的内容类型：${ct.split(';')[0]}`);
  }
  const lenHeader = Number(resp.headers.get('content-length') || 0);
  if (lenHeader > FETCH_MAX_BYTES * 2) {
    await resp.body?.cancel?.().catch(() => {});
    throw new Error('页面过大，无法抓取');
  }
  const chunks = [];
  let size = 0;
  if (resp.body) {
    for await (const chunk of resp.body) {
      size += chunk.length;
      chunks.push(Buffer.from(chunk));
      if (size >= FETCH_MAX_BYTES) break;
    }
  }
  const bytes = Buffer.concat(chunks).subarray(0, FETCH_MAX_BYTES);
  const body = decodeBody(bytes, ct);
  const looksHtml = ct.includes('text/html') || ct.includes('application/xhtml+xml') || (!ct && /^\s*(<!doctype html|<html)/i.test(body.slice(0, 300)));
  if (looksHtml) {
    const titleM = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body);
    const title = titleM ? decodeHtmlEntities(titleM[1]).replace(/\s+/g, ' ').trim() : '';
    const md = htmlToMarkdown(body, finalUrl);
    return { url: finalUrl, title, content: md };
  }
  let content = body.trim();
  if (ct.includes('json')) {
    try { content = JSON.stringify(JSON.parse(content), null, 2); } catch { /* keep raw */ }
  }
  return { url: finalUrl, title: '', content };
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

const fetchCache = new Map(); // key -> { page, at }

async function fetchPageForPlan(plan, url, signal) {
  const f = plan.fetch;
  if (!f) throw new Error('Web Fetch 未启用');
  if (f.mode === 'cloud' && f.backend === 'deepseek' && !f.serverTool) {
    // DeepSeek's fetch API reads the page in the cloud; still validate URL shape.
    validateHttpUrl(url);
    return deepseekFetch(validateHttpUrl(url), f.apiKey, signal);
  }
  const target = validateHttpUrl(url);
  const key = `${f.backend}|${target}`;
  const now = Date.now();
  const hit = fetchCache.get(key);
  if (hit && now - hit.at < 10 * 60 * 1000) return hit.page;
  let page;
  if (f.backend === 'deepseek') {
    page = await deepseekFetch(target, f.apiKey, signal);
  } else {
    page = await localFetchPage(target, signal);
  }
  page.content = String(page.content || '').trim();
  if (!page.content) throw new Error('页面没有可读内容');
  if (page.content.length > WEB_FETCH_MAX_LENGTH) {
    let end = WEB_FETCH_MAX_LENGTH;
    const code = page.content.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    page.content = page.content.slice(0, end);
  }
  fetchCache.set(key, { page, at: now });
  while (fetchCache.size > 8) fetchCache.delete(fetchCache.keys().next().value);
  return page;
}

export function windowPage(url, title, content, start) {
  const s = Math.max(0, Number.isFinite(start) ? Math.floor(start) : 0);
  if (s >= content.length) return { url, title, content: '', total_length: content.length };
  let end = s + SEARCH_PAGE_SIZE;
  if (end >= content.length) end = content.length;
  else if (content.charCodeAt(end - 1) >= 0xd800 && content.charCodeAt(end - 1) <= 0xdbff) end -= 1;
  const out = { url, title, content: content.slice(s, end), total_length: content.length };
  if (end < content.length) out.next_start_index = end;
  return out;
}

function randomId() {
  return crypto.randomBytes(3).toString('hex');
}

/**
 * Execute one tool call. Returns { ok, content, summary, items, title, url, totalLength, error }.
 * `content` is the JSON string handed back to the model.
 */
export async function executeWebTool(plan, name, args, signal) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === SEARCH_TOOL_NAME) {
    if (!plan.search) return { ok: false, error: 'Web Search 未启用', content: JSON.stringify({ error: 'Web search is not enabled' }) };
    const query = String(a.query == null ? '' : a.query).trim();
    if (!query) {
      return { ok: false, error: '缺少搜索关键词', content: JSON.stringify({ error: 'query must not be empty' }) };
    }
    try {
      let raw;
      if (plan.search.backend === 'brave') raw = await braveSearch(query, plan.search.apiKey, plan.search.resultSize || 10, signal);
      else raw = await deepseekSearch(query, plan.search.apiKey, plan.search.resultSize || 10, signal);
      const seenIds = new Set();
      const items = raw.slice(0, plan.search.resultSize || 10).map((it, i) => {
        let id = randomId();
        while (seenIds.has(id)) id = randomId();
        seenIds.add(id);
        return {
          index: i + 1,
          id,
          title: String(it.title || '').slice(0, 300),
          url: normalizeUrl(it.url),
          text: String(it.text || '').slice(0, 2000),
        };
      });
      return {
        ok: true,
        content: JSON.stringify({ items }),
        summary: `${items.length} 条结果`,
        itemCount: items.length,
        items: items.map((it) => ({ index: it.index, id: it.id, title: it.title, url: it.url })),
        query,
      };
    } catch (err) {
      const msg = String((err && err.message) || err);
      return { ok: false, error: msg, content: JSON.stringify({ error: `Search failed: ${msg}` }), query };
    }
  }
  if (name === FETCH_TOOL_NAME) {
    if (!plan.fetch) {
      const msg = 'Web Fetch is not enabled';
      return { ok: false, error: msg, content: `Invalid argument(s): ${msg}` };
    }
    const isCloudDeepseek = plan.fetch.mode === 'cloud' && plan.fetch.backend === 'deepseek' && !plan.fetch.serverTool;
    if (!isCloudDeepseek) {
      // Native @kelivo/fetch protocol: exact parameters, output text and errors.
      return executeKelivoFetch(a, signal);
    }
    // DeepSeek's cloud fetch API only accepts a URL. Keep the same tool name
    // and schema, and apply the same bounded-text envelope afterwards.
    let payload;
    try {
      payload = parseKelivoFetchArgs(a);
    } catch (err) {
      const msg = String((err && err.message) || err);
      return { ok: false, error: msg, content: `Invalid argument(s): ${msg}` };
    }
    if (payload.method !== 'GET') {
      const msg = 'DeepSeek cloud fetch only supports GET requests';
      return { ok: false, error: msg, content: `Invalid argument(s): ${msg}` };
    }
    try {
      const page = await fetchPageForPlan(plan, payload.url, signal);
      const text = String(page.content || '');
      const bounded = kelivoBoundText(text, payload);
      return {
        ok: true,
        content: bounded,
        summary: text.length > payload.maxLength ? `${text.length} 字符 · 已截取 ${payload.maxLength}` : `${text.length} 字符`,
        url: page.url || payload.url,
        totalLength: text.length,
      };
    } catch (err) {
      const msg = `Failed to fetch ${payload.url}: ${String((err && err.message) || err)}`;
      return { ok: false, error: msg, content: `Exception: ${msg}`, url: payload.url };
    }
  }
  return { ok: false, error: `未知工具：${name}`, content: JSON.stringify({ error: `Unknown tool: ${name}` }) };
}

/** Run a local search for the settings page "test" button. */
export async function testLocalSearch(webTools, query) {
  const local = webTools && webTools.local && typeof webTools.local === 'object' ? webTools.local : {};
  const backend = local.provider === 'deepseek' ? 'deepseek' : 'brave';
  const apiKey = String(backend === 'brave' ? local.braveApiKey || '' : local.deepseekApiKey || '').trim();
  if (!apiKey) throw new WebToolError(backend === 'brave' ? '请先填写 Brave Search API Key' : '请先填写 DeepSeek API Key');
  const q = String(query || '').trim();
  if (!q) throw new WebToolError('请输入测试搜索关键词');
  const count = Math.min(20, Math.max(1, Math.round(Number(local.resultSize) || 10)));
  const items = backend === 'brave' ? await braveSearch(q, apiKey, count) : await deepseekSearch(q, apiKey, count);
  return { backend, items: items.slice(0, count) };
}
