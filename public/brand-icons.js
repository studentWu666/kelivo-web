/* AI brand icons (providers + models) backed by Lobe Icons.
 *
 * Assets: @lobehub/icons-static-svg (MIT), vendored into icons/lobehub/ by
 * tools/sync-lobe-icons.mjs and described in public/lobe-icons-manifest.js.
 * Resolution order follows the @lobehub/icons ProviderIcon / ModelIcon keyword
 * tables (https://icons.lobehub.com), adapted for plain browser JS.
 */
(function (global) {
  const manifest = global.LOBE_ICONS || { slugs: [], color: [] };
  const SLUGS = new Set(manifest.slugs || []);
  const COLOR = new Set(manifest.color || []);

  // Provider detection runs on "baseUrl name id" (lower-cased). More specific
  // vendors come before generic ones so e.g. a "OpenAI 兼容" provider pointed at
  // dashscope still resolves to Qwen.
  const PROVIDER_RULES = [
    [/openrouter/, 'openrouter'],
    [/siliconflow|siliconcloud|硅基流动/, 'siliconcloud'],
    [/aihubmix/, 'aihubmix'],
    [/newapi|new-api|oneapi|one-api/, 'newapi'],
    [/modelscope|魔搭/, 'modelscope'],
    [/dashscope|aliyuncs|百炼|bailian/, 'bailian'],
    [/通义|千问|qwen|alibaba|阿里/, 'qwen'],
    [/groq/, 'groq'],
    [/cerebras/, 'cerebras'],
    [/sambanova/, 'sambanova'],
    [/fireworks/, 'fireworks'],
    [/deepinfra/, 'deepinfra'],
    [/together/, 'together'],
    [/perplexity|pplx/, 'perplexity'],
    [/nvidia/, 'nvidia'],
    [/huggingface|hf\.co/, 'huggingface'],
    [/cloudflare/, 'cloudflare'],
    [/qiniu|七牛/, 'qiniu'],
    [/jina/, 'jina'],
    [/githubcopilot/, 'githubcopilot'],
    [/github/, 'github'],
    [/reka/, 'reka'],
    [/nousresearch|nous research/, 'nousresearch'],
    [/internlm|intern-ai|书生/, 'internlm'],
    [/baichuan|百川/, 'baichuan'],
    [/minimax|minimaxi/, 'minimax'],
    [/stepfun|阶跃/, 'stepfun'],
    [/mistral/, 'mistral'],
    [/deepseek|深度求索/, 'deepseek'],
    [/moonshot|kimi|月之暗面/, 'moonshot'],
    [/bigmodel|zhipu|智谱|glm/, 'zhipu'],
    [/doubao|豆包/, 'doubao'],
    [/volcengine|volces|火山|方舟/, 'volcengine'],
    [/bytedance|字节/, 'bytedance'],
    [/hunyuan|混元/, 'hunyuan'],
    [/tencent|腾讯/, 'tencent'],
    [/qianfan|baidubce|百度|wenxin|文心/, 'baidu'],
    [/xf-yun|xfyun|iflytek|讯飞|星火|spark/, 'spark'],
    [/零一万物|zeroone|lingyi|01\.ai/, 'zeroone'],
    [/(^|[\\/:._-])x\.ai|grok|xai/, 'xai'],
    [/azureai|services\.ai\.azure/, 'azureai'],
    [/azure/, 'azure'],
    [/vertex/, 'vertexai'],
    [/bedrock/, 'bedrock'],
    [/amazonaws|(^|[\\/:._-])aws([\\/:._-]|$)/, 'aws'],
    [/generativelanguage|googleapis|gemini|google|谷歌/, 'gemini'],
    [/openai\.com|^openai$|chatgpt|(^|[\\/:._-])openai([\\/:._-]|$)/, 'openai'],
    [/anthropic|claude/, 'anthropic'],
    [/ollama/, 'ollama'],
    [/lmstudio|lm studio/, 'lmstudio'],
    [/vllm/, 'vllm'],
  ];

  // Model family detection, ordered from specific to broad. Mirrors the keyword
  // table used by @lobehub/icons ModelIcon.
  const MODEL_RULES = [
    [/nano-?banana/, 'gemini'],
    [/jimeng|seedream|seededit|seedance/, 'jimeng'],
    [/sora/, 'sora'],
    [/claude/, 'claude'],
    [/gemini/, 'gemini'],
    [/gemma/, 'gemma'],
    [/deepseek/, 'deepseek'],
    [/qwen|qwq|qvq|wanx|tongyi|gte-rerank/, 'qwen'],
    [/glm-?[0-9.]*v|[\\/-]glm-.*v/, 'glmv'],
    [/(^|[\\/-])glm-?[45]/, 'zhipu'],
    [/glm|chatglm/, 'chatglm'],
    [/kimi|moonshot/, 'kimi'],
    [/(^|[\\/:._-])o[134](-|$|[\\/:._-])/, 'openai'],
    [/(^|[\\/:._-])gpt-|^chatgpt|dall-?e|davinci|text-embedding|whisper|(^|[\\/:._-])tts-|^codex|computer-use|gpt-oss/, 'openai'],
    [/doubao|skylark/, 'doubao'],
    [/(^|[\\/:._-])ep-/, 'doubao'],
    [/grok/, 'grok'],
    [/llama|(^|[\\/:._-])l3($|[\\/:._-])/, 'meta'],
    [/mistral|mixtral|codestral|mathstral|pixtral|ministral|magistral|devstral|voxtral/, 'mistral'],
    [/minimax|abab/, 'minimax'],
    [/(^|[\\/-])step([\\/-]|$)|stepfun/, 'stepfun'],
    [/baichuan/, 'baichuan'],
    [/^yi-|[\\/-]yi-/, 'yi'],
    [/ernie|irag|wenxin/, 'wenxin'],
    [/hunyuan|(^|[\\/:._-])hy[34]($|[\\/:._-])/, 'hunyuan'],
    [/(^|[\\/:._-])spark|generalv3|4\.0ultra|pro-128k|max-32k/, 'spark'],
    [/nemotron|nvidia/, 'nvidia'],
    [/internlm|internvl/, 'internlm'],
    [/sonar|pplx/, 'perplexity'],
    [/(^|[\\/:._-])command/, 'cohere'],
    [/kling/, 'kling'],
    [/flux/, 'flux'],
    [/runway/, 'runway'],
    [/vidu/, 'vidu'],
    [/suno/, 'suno'],
    [/^composer/, 'cursor'],
  ];

  function firstMatch(rules, haystack) {
    if (!haystack) return '';
    for (const [re, slug] of rules) {
      if (SLUGS.has(slug) && re.test(haystack)) return slug;
    }
    return '';
  }

  function providerHaystack(provider) {
    if (!provider) return '';
    if (typeof provider === 'string') return provider.toLowerCase();
    const parts = [provider.baseUrl, provider.name, provider.id]
      .filter((x) => x !== undefined && x !== null && x !== '')
      .map((x) => String(x).toLowerCase());
    return parts.join(' ');
  }

  /** Resolve a Lobe icon slug for a provider object { name, baseUrl, id, type }. */
  function resolveProviderBrand(provider) {
    const slug = firstMatch(PROVIDER_RULES, providerHaystack(provider));
    if (slug) return slug;
    // Protocol-specific fallbacks only when the provider is clearly that vendor.
    const type = provider && typeof provider === 'object' ? String(provider.type || '').toLowerCase() : '';
    if (type === 'anthropic' && !provider.baseUrl) return 'anthropic';
    if (type === 'gemini' && !provider.baseUrl) return 'gemini';
    return '';
  }

  /** Resolve a Lobe icon slug for a model id (e.g. "deepseek-chat"). */
  function resolveModelBrand(model) {
    if (!model) return '';
    return firstMatch(MODEL_RULES, String(model).toLowerCase());
  }

  /** Model brand first, then the provider it is served from. */
  function resolveBrand(model, provider) {
    return resolveModelBrand(model) || resolveProviderBrand(provider) || '';
  }

  /**
   * HTML for a brand icon. Color marks are served as <img>, monochrome marks as
   * a CSS mask so they follow currentColor in both light and dark themes.
   */
  function brandIconHtml(slug, size, cls) {
    if (!slug || !SLUGS.has(slug)) return '';
    const s = Number(size) || 16;
    const c = cls ? ' ' + cls : '';
    if (COLOR.has(slug)) {
      return (
        `<img class="brand-ic brand-ic-color${c}" src="icons/lobehub/${slug}-color.svg" ` +
        `width="${s}" height="${s}" alt="" aria-hidden="true" draggable="false" decoding="async" />`
      );
    }
    return (
      `<span class="brand-ic brand-ic-mono${c}" style="width:${s}px;height:${s}px;` +
      `--brand-icon:url('icons/lobehub/${slug}.svg')" aria-hidden="true"></span>`
    );
  }

  global.resolveProviderBrand = resolveProviderBrand;
  global.resolveModelBrand = resolveModelBrand;
  global.resolveBrand = resolveBrand;
  global.brandIconHtml = brandIconHtml;
})(typeof window !== 'undefined' ? window : globalThis);
