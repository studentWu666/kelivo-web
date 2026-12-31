/**
 * Native `view_image` tool support for conversation image recall.
 *
 * Mirrors the Kelivo APP's `view_image` tool name and purpose: when the
 * conversation has images that were folded out of context (auto image
 * management) or the model simply wants to look at an earlier picture again,
 * it can call view_image with the image id. The tool result carries the image
 * bytes so every provider protocol can attach them (OpenAI gets an extra
 * image user turn, Anthropic embeds image blocks in tool_result content,
 * Gemini adds inlineData parts after the functionResponse).
 *
 * Access is restricted to image ids that belong to the current conversation
 * (supplied by the client in payload.imageTools.images).
 */

export const VIEW_IMAGE_TOOL_NAME = 'view_image';

const IMAGE_ID_RE = /^(img_[a-f0-9]{8,32})\.(png|jpg|webp|gif)$/;
const IMAGE_ID_SCAN_RE = /(?:kw-)?(img_[a-f0-9]{8,32}\.(?:png|jpg|webp|gif))/i;

export const VIEW_IMAGE_DESCRIPTION = `View an image from this conversation's history by its image id (for example "img_1a2b3c4d.jpg").
Use this when an earlier image was removed from the context to save tokens, or when you need to inspect a picture again. Only images belonging to the current conversation can be viewed.`;

function isValidImageId(id) {
  return IMAGE_ID_RE.test(String(id || ''));
}

function mimeFromId(id) {
  const m = String(id || '').match(IMAGE_ID_RE);
  if (!m) return 'application/octet-stream';
  const ext = m[2];
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
}

export function viewImageDefinition() {
  return {
    type: 'function',
    function: {
      name: VIEW_IMAGE_TOOL_NAME,
      description: VIEW_IMAGE_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          image_id: {
            type: 'string',
            description: 'The image id shown in the conversation or summary, e.g. "img_1a2b3c4d.png"',
          },
          path: {
            type: 'string',
            description: 'Optional image path/URI that contains an image id (for example kelivo-file:///upload/kw-img_xxx.png)',
          },
        },
        additionalProperties: false,
      },
    },
  };
}

export function isImageToolName(name) {
  return name === VIEW_IMAGE_TOOL_NAME;
}

function toolError(plan, error, message, instruction) {
  const body = { type: 'tool_error', error, message, tool: VIEW_IMAGE_TOOL_NAME };
  if (instruction) body.instruction = instruction;
  const content = JSON.stringify(body);
  return { ok: false, error: `${error}: ${message}`, content };
}

/**
 * @param {object} payload chat request payload
 * @param {(id: string) => Promise<{mime?: string, base64?: string} | null>} loadImage
 */
export function createImageToolPlan(payload, loadImage) {
  const cfg = payload && payload.imageTools;
  if (!cfg || cfg.allowRecall !== true || typeof loadImage !== 'function') return null;
  const allowed = new Map();
  for (const im of Array.isArray(cfg.images) ? cfg.images : []) {
    if (!im || typeof im !== 'object') continue;
    const id = String(im.id || '').trim();
    if (!isValidImageId(id)) continue;
    allowed.set(id, {
      id,
      mime: String(im.mime || '') || mimeFromId(id),
      width: Number(im.width) > 0 ? Math.round(Number(im.width)) : 0,
      height: Number(im.height) > 0 ? Math.round(Number(im.height)) : 0,
    });
  }
  if (!allowed.size) return null;

  async function run(rawArgs) {
    let args = rawArgs;
    if (typeof args === 'string') {
      try { args = JSON.parse(args || '{}'); } catch { args = {}; }
    }
    if (!args || typeof args !== 'object') args = {};
    const raw = String(args.image_id || args.path || '').trim();
    if (!raw) {
      return toolError(null, 'invalid_arguments', 'image_id must be a non-empty string', 'Pass image_id as returned in the conversation, for example "img_1a2b3c4d.jpg".');
    }
    let id = raw;
    if (!isValidImageId(id)) {
      const m = raw.match(IMAGE_ID_SCAN_RE);
      if (m) id = m[1].replace(/^kw-/i, '');
    }
    if (!isValidImageId(id)) {
      return toolError(null, 'invalid_arguments', `invalid image id: ${raw}`, 'Use an image id like "img_1a2b3c4d.png" from this conversation.');
    }
    const meta = allowed.get(id);
    if (!meta) {
      return toolError(null, 'image_not_found', `image ${id} is not part of this conversation`);
    }
    let loaded = null;
    try {
      loaded = await loadImage(id);
    } catch {
      loaded = null;
    }
    if (!loaded || typeof loaded.base64 !== 'string' || !loaded.base64) {
      return toolError(null, 'image_unavailable', `image ${id} is no longer available`);
    }
    const mime = String(loaded.mime || meta.mime || mimeFromId(id));
    const size = meta.width > 0 && meta.height > 0 ? `${meta.width} x ${meta.height}` : 'unknown size';
    return {
      ok: true,
      content: `Image (${size}).\nImage id: ${id}`,
      images: [{ mime, base64: loaded.base64, id }],
      summary: meta.width > 0 && meta.height > 0 ? `${id} · ${meta.width}×${meta.height}` : id,
      imageId: id,
      mime,
      width: meta.width,
      height: meta.height,
    };
  }

  return {
    allowRecall: true,
    via: 'native',
    label: '历史图片回读',
    ids: allowed,
    run,
  };
}
