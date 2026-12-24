import { countOutputTokens, countTokens, takeWithinCap } from "./tokens.mjs"
import { encodeSse, readSseEvents, stripHopHeaders } from "./sse.mjs"

function messageText(messages) {
  if (!Array.isArray(messages)) return ""
  return messages
    .map((message) => {
      const content = typeof message?.content === "string" ? message.content : JSON.stringify(message?.content ?? "")
      return `${message?.role || ""}${content}`
    })
    .join("")
}

function promptTokensFrom(messages, upstreamUsage) {
  if (upstreamUsage && Number.isInteger(upstreamUsage.prompt_tokens)) return upstreamUsage.prompt_tokens
  return countTokens(messageText(messages))
}

function usageObject(promptTokens, completionTokens) {
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  }
}

function deltaReasoning(delta) {
  if (!delta || typeof delta !== "object") return ""
  if (typeof delta.reasoning_content === "string") return delta.reasoning_content
  if (typeof delta.reasoning === "string") return delta.reasoning
  return ""
}

function baseChunk(meta, choices, extra = {}) {
  return {
    id: meta.id,
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    choices,
    ...extra,
  }
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

function streamResponse(chunks) {
  const headers = stripHopHeaders({ "content-type": "text/event-stream" })
  return new Response(chunks.join(""), { status: 200, headers })
}

function abortError() {
  const error = new Error("aborted")
  error.name = "AbortError"
  return error
}

async function collectUpstream(upstream, cap, abortUpstream, signal, requestModel) {
  const contentType = upstream.headers.get("content-type") || ""
  if (contentType.includes("application/json")) {
    const body = await upstream.json()
    const message = body?.choices?.[0]?.message || {}
    return {
      meta: {
        id: body.id || "chatcmpl-graycap",
        created: body.created || Math.floor(Date.now() / 1000),
        model: body.model || requestModel || "",
      },
      reasoning: typeof message.reasoning_content === "string" ? message.reasoning_content : "",
      content: typeof message.content === "string" ? message.content : "",
      finishReason: body?.choices?.[0]?.finish_reason || "stop",
      usage: body.usage || null,
      truncated: false,
      roleSeen: true,
      fromJson: true,
      jsonBody: body,
    }
  }

  const meta = {
    id: "chatcmpl-graycap",
    created: Math.floor(Date.now() / 1000),
    model: requestModel || "",
  }
  let reasoning = ""
  let content = ""
  let finishReason = "stop"
  let usage = null
  let truncated = false
  let roleSeen = false
  const acceptedEvents = []

  for await (const event of readSseEvents(upstream)) {
    if (signal?.aborted) {
      abortUpstream()
      throw abortError()
    }
    if (event === "[DONE]") break
    let payload
    try {
      payload = JSON.parse(event)
    } catch {
      continue
    }
    if (payload.id) meta.id = payload.id
    if (payload.created) meta.created = payload.created
    if (payload.model) meta.model = payload.model
    if (payload.usage) usage = payload.usage

    const choice = payload.choices?.[0]
    if (!choice) continue
    if (choice.finish_reason) finishReason = choice.finish_reason
    const delta = choice.delta || {}
    if (delta.role) roleSeen = true

    const reasoningDelta = deltaReasoning(delta)
    const contentDelta = typeof delta.content === "string" ? delta.content : ""

    if (reasoningDelta) {
      const taken = takeWithinCap(reasoning, content, "reasoning", reasoningDelta, cap)
      reasoning = taken.reasoning
      content = taken.content
      if (taken.accepted) {
        acceptedEvents.push({ field: "reasoning", text: taken.accepted })
      }
      if (taken.reached) {
        truncated = true
        abortUpstream()
        break
      }
    }

    if (contentDelta) {
      const taken = takeWithinCap(reasoning, content, "content", contentDelta, cap)
      reasoning = taken.reasoning
      content = taken.content
      if (taken.accepted) {
        acceptedEvents.push({ field: "content", text: taken.accepted })
      }
      if (taken.reached) {
        truncated = true
        abortUpstream()
        break
      }
    }
  }

  return { meta, reasoning, content, finishReason, usage, truncated, roleSeen, acceptedEvents, fromJson: false }
}

function deliveredCompletionTokens(state, cap) {
  const counted = countOutputTokens(state.reasoning, state.content)
  if (state.truncated) return Math.min(counted, cap)
  if (state.usage && Number.isInteger(state.usage.completion_tokens)) return state.usage.completion_tokens
  return counted
}

export async function enforceChatStream(upstream, options) {
  const { cap, clientStream, requestMessages, requestModel, abortUpstream, signal } = options
  if (signal?.aborted) {
    abortUpstream?.()
    throw abortError()
  }
  const state = await collectUpstream(upstream, cap, abortUpstream || (() => {}), signal, requestModel)

  if (state.fromJson && !state.truncated) {
    const counted = countOutputTokens(state.reasoning, state.content)
    if (counted > cap) {
      const takenContent = takeWithinCap(state.reasoning, "", "content", state.content, cap)
      state.content = takenContent.content
      state.truncated = true
      abortUpstream?.()
    }
  }

  const finishReason = state.truncated ? "length" : state.finishReason || "stop"
  const completionTokens = deliveredCompletionTokens(state, cap)
  const promptTokens = state.truncated
    ? promptTokensFrom(requestMessages, null)
    : promptTokensFrom(requestMessages, state.usage)
  const usage = usageObject(promptTokens, completionTokens)

  if (!clientStream) {
    const message = { role: "assistant", content: state.content }
    if (state.reasoning) message.reasoning_content = state.reasoning
    return jsonResponse({
      id: state.meta.id,
      object: "chat.completion",
      created: state.meta.created,
      model: state.meta.model,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage: state.truncated ? usage : state.usage || usage,
    })
  }

  const chunks = []
  chunks.push(encodeSse(baseChunk(state.meta, [{ index: 0, delta: { role: "assistant" }, finish_reason: null }])))
  if (state.truncated || !state.fromJson) {
    const events = state.acceptedEvents || [
      ...(state.reasoning ? [{ field: "reasoning", text: state.reasoning }] : []),
      ...(state.content ? [{ field: "content", text: state.content }] : []),
    ]
    for (const event of events) {
      const delta = event.field === "reasoning" ? { reasoning_content: event.text } : { content: event.text }
      chunks.push(encodeSse(baseChunk(state.meta, [{ index: 0, delta, finish_reason: null }])))
    }
  } else if (state.content) {
    chunks.push(encodeSse(baseChunk(state.meta, [{ index: 0, delta: { content: state.content }, finish_reason: null }])))
  }
  chunks.push(encodeSse(baseChunk(state.meta, [{ index: 0, delta: {}, finish_reason: finishReason }])))
  chunks.push(encodeSse(baseChunk(state.meta, [], { usage: state.truncated ? usage : state.usage || usage })))
  chunks.push(encodeSse("[DONE]"))
  return streamResponse(chunks)
}
