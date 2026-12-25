const RED_PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsAtx/ZMZxgi+hcEKLNO+FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBywKqxUDxqh7TUQAAAABJRU5ErkJggg=="

const probeCache = new Map()

function completionsUrl(url) {
  return `${String(url).replace(/\/$/, "")}/chat/completions`
}

function cacheKey(url, key, model) {
  return `${url}\n${key}\n${model}`
}

export function cachedCapabilities(url, key, model) {
  return probeCache.get(cacheKey(url, key, model)) || null
}

export function capabilitiesFromMetadata(model) {
  const modalities = model?.modalities?.input || model?.capabilities?.input || []
  const inputs = Array.isArray(modalities) ? modalities : Object.keys(modalities).filter((key) => modalities[key])
  return {
    tools: model?.tool_call === true || model?.capabilities?.toolcall === true,
    reasoning: model?.reasoning === true || model?.capabilities?.reasoning === true,
    vision: inputs.includes("image") || model?.attachment === true,
    structured_output: false,
  }
}

async function postChat(url, key, body, fetchImpl) {
  const res = await fetchImpl(completionsUrl(url), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { ok: res.ok, status: res.status, json, text }
}

function messageOf(result) {
  return result.json?.choices?.[0]?.message || {}
}

function contentOf(result) {
  const content = messageOf(result).content
  return typeof content === "string" ? content : ""
}

async function probeTools(url, key, model, orderNumber, fetchImpl) {
  const result = await postChat(url, key, {
    model,
    stream: false,
    max_tokens: 128,
    tool_choice: "auto",
    tools: [{
      type: "function",
      function: {
        name: "get_order_status",
        parameters: {
          type: "object",
          properties: { order_number: { type: "string" } },
          required: ["order_number"],
        },
      },
    }],
    messages: [{ role: "user", content: `Call get_order_status with order_number ${orderNumber} and nothing else.` }],
  }, fetchImpl)
  const call = messageOf(result).tool_calls?.[0]
  return Boolean(
    result.ok
    && result.json?.choices?.[0]?.finish_reason === "tool_calls"
    && call?.id
    && call?.function?.name === "get_order_status"
    && String(call?.function?.arguments || "").includes(orderNumber),
  )
}

async function probeStructured(url, key, model, orderNumber, fetchImpl) {
  const result = await postChat(url, key, {
    model,
    stream: false,
    max_tokens: 128,
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "order_answer",
        strict: true,
        schema: {
          type: "object",
          properties: { order_number: { type: "string" } },
          required: ["order_number"],
          additionalProperties: false,
        },
      },
    },
    messages: [{ role: "user", content: `Return only the order number ${orderNumber} as JSON.` }],
  }, fetchImpl)
  if (!result.ok) return false
  try {
    const parsed = JSON.parse(contentOf(result))
    return parsed && parsed.order_number === orderNumber && Object.keys(parsed).length === 1
  } catch {
    return false
  }
}

async function probeReasoning(url, key, model, orderNumber, fetchImpl) {
  const result = await postChat(url, key, {
    model,
    stream: false,
    max_tokens: 128,
    reasoning_effort: "low",
    messages: [{ role: "user", content: `Reply with exactly this order number and nothing else: ${orderNumber}` }],
  }, fetchImpl)
  return result.ok && contentOf(result).includes(orderNumber)
}

export async function probeVisionOnly({ url, key, model, orderNumber = "ORD-PROBE", fetchImpl = fetch } = {}) {
  return probeVision(url, key, model, orderNumber, fetchImpl)
}

async function probeVision(url, key, model, orderNumber, fetchImpl) {
  const result = await postChat(url, key, {
    model,
    stream: false,
    max_tokens: 128,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: `Name the image color in English, then the order number ${orderNumber}.` },
        { type: "image_url", image_url: { url: `data:image/png;base64,${RED_PNG}` } },
      ],
    }],
  }, fetchImpl)
  const text = contentOf(result).toLowerCase()
  return result.ok && text.includes(orderNumber.toLowerCase()) && (text.includes("red") || text.includes("红"))
}

export async function probeModelCapabilities({
  url,
  key,
  model,
  orderNumber = "ORD-PROBE",
  fetchImpl = fetch,
  cache = true,
} = {}) {
  const id = cacheKey(url, key, model)
  if (cache && probeCache.has(id)) return probeCache.get(id)
  const caps = {
    tools: await probeTools(url, key, model, orderNumber, fetchImpl),
    structured_output: await probeStructured(url, key, model, orderNumber, fetchImpl),
    reasoning: await probeReasoning(url, key, model, orderNumber, fetchImpl),
    vision: await probeVision(url, key, model, orderNumber, fetchImpl),
  }
  if (cache) probeCache.set(id, caps)
  return caps
}

export function magpieModelFromCapabilities(model, caps) {
  const input = caps.vision ? ["text", "image"] : ["text"]
  return {
    id: model.id,
    name: model.name || model.id,
    tool_call: caps.tools === true,
    reasoning: caps.reasoning === true,
    attachment: caps.vision === true,
    modalities: { input, output: ["text"] },
    capabilities: {
      tools: caps.tools === true,
      structured_output: caps.structured_output === true,
      reasoning: caps.reasoning === true,
      vision: caps.vision === true,
    },
  }
}
