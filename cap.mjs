function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0
}

export function readOutputCap(body) {
  if (!body || typeof body !== "object") return null
  if (isPositiveInt(body.max_completion_tokens)) return body.max_completion_tokens
  if (isPositiveInt(body.max_tokens)) return body.max_tokens
  return null
}

export function buildUpstreamBody(body, { upstreamModel, cap }) {
  const out = { ...body, model: upstreamModel }
  if (cap == null) return out
  out.stream = true
  out.stream_options = { ...(body.stream_options || {}), include_usage: true }
  return out
}
