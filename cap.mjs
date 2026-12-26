function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0
}

export function readOutputCap(body) {
  if (!body || typeof body !== "object") return null
  if (isPositiveInt(body.max_completion_tokens)) return body.max_completion_tokens
  if (isPositiveInt(body.max_tokens)) return body.max_tokens
  return null
}

export function hasTools(body) {
  return Array.isArray(body?.tools) && body.tools.length > 0
}

export function buildUpstreamBody(body, { cap, assembleTools = false, json = false }) {
  const out = { ...body }
  if (cap == null && !assembleTools && !json) return out
  out.stream = true
  out.stream_options = { ...(body.stream_options || {}), include_usage: true }
  return out
}
