import { countOutputTokens, countTokens, takeWithinCap } from "./tokens.mjs"
import { encodeSse, readSseEvents, stripHopHeaders } from "./sse.mjs"
import { pickJson } from "./structured.mjs"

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

function mergeToolCallDelta(calls, deltas) {
  if (!Array.isArray(deltas)) return
  for (const delta of deltas) {
    const index = Number.isInteger(delta?.index) ? delta.index : calls.length
    if (!calls[index]) {
      calls[index] = { id: "", type: "function", function: { name: "", arguments: "" } }
    }
    const current = calls[index]
    if (typeof delta.id === "string" && delta.id) current.id = delta.id
    if (typeof delta.type === "string" && delta.type) current.type = delta.type
    const fn = delta.function && typeof delta.function === "object" ? delta.function : {}
    if (typeof fn.name === "string" && fn.name) current.function.name = fn.name
    if (typeof fn.arguments === "string") current.function.arguments += fn.arguments
  }
}

function publicToolCalls(calls) {
  return (calls || [])
    .filter((call) => call && call.id && call.function?.name)
    .map((call) => ({
      id: call.id,
      type: call.type || "function",
      function: {
        name: call.function.name,
        arguments: call.function.arguments || "",
      },
    }))
}

function toolCallsFromMessage(message) {
  if (!Array.isArray(message?.tool_calls)) return []
  return publicToolCalls(message.tool_calls.map((call, index) => ({
    id: call?.id || "",
    type: call?.type || "function",
    function: {
      name: call?.function?.name || "",
      arguments: typeof call?.function?.arguments === "string" ? call.function.arguments : "",
    },
    index,
  })))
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

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function streamResponse(chunks) {
  const headers = stripHopHeaders({ "content-type": "text/event-stream" })
  return new Response(chunks.join(""), { status: 200, headers })
}

/** The upstream failed after it had answered 200. */
class UpstreamError extends Error {
  constructor(raw) {
    const error = raw && typeof raw === "object" ? raw : { message: String(raw) }
    super(String(error.message || "The upstream reported an error"))
    const given = [error.status, error.code].map(Number).find((code) => Number.isInteger(code) && code >= 400 && code <= 599)
    this.status = given || (/rate.?limit/i.test(`${error.code || ""} ${error.type || ""}`) ? 429 : 502)
    this.error = { ...error, message: this.message }
  }
}

function cutOff() {
  return new UpstreamError({
    message: "The upstream ended its answer before it was complete",
    type: "server_error",
    code: "upstream_unavailable",
  })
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
    if (body?.error) throw new UpstreamError(body.error)
    const message = body?.choices?.[0]?.message || {}
    return {
      meta: {
        id: body.id || "chatcmpl-graycap",
        created: body.created || Math.floor(Date.now() / 1000),
        model: body.model || requestModel || "",
      },
      reasoning: typeof message.reasoning_content === "string" ? message.reasoning_content : "",
      content: typeof message.content === "string" ? message.content : "",
      toolCalls: toolCallsFromMessage(message),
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
  let finishReason = null
  let done = false
  let usage = null
  let truncated = false
  let roleSeen = false
  const toolCallState = []
  const acceptedEvents = []

  for await (const event of readSseEvents(upstream)) {
    if (signal?.aborted) {
      abortUpstream()
      throw abortError()
    }
    if (event === "[DONE]") {
      done = true
      break
    }
    let payload
    try {
      payload = JSON.parse(event)
    } catch {
      continue
    }
    if (payload?.error) throw new UpstreamError(payload.error)
    if (!payload || typeof payload !== "object") continue
    if (payload.id) meta.id = payload.id
    if (payload.created) meta.created = payload.created
    if (payload.model) meta.model = payload.model
    if (payload.usage) usage = payload.usage

    const choice = payload.choices?.[0]
    if (!choice) continue
    if (choice.finish_reason) finishReason = choice.finish_reason
    const delta = choice.delta || {}
    if (delta.role) roleSeen = true

    mergeToolCallDelta(toolCallState, delta.tool_calls)
    const reasoningDelta = deltaReasoning(delta)
    const contentDelta = typeof delta.content === "string" ? delta.content : ""

    if (reasoningDelta) {
      if (cap == null) {
        reasoning += reasoningDelta
        acceptedEvents.push({ field: "reasoning", text: reasoningDelta })
      } else {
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
    }

    if (contentDelta) {
      if (cap == null) {
        content += contentDelta
        acceptedEvents.push({ field: "content", text: contentDelta })
      } else {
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
  }

  // Neither a finish reason nor [DONE]: what came is only a part of the answer.
  if (!truncated && !done && !finishReason) throw signal?.aborted ? abortError() : cutOff()

  return {
    meta,
    reasoning,
    content,
    toolCalls: publicToolCalls(toolCallState),
    finishReason: finishReason || "stop",
    usage,
    truncated,
    roleSeen,
    acceptedEvents,
    fromJson: false,
  }
}

function deliveredCompletionTokens(state, cap) {
  const counted = countOutputTokens(state.reasoning, state.content)
  if (state.truncated) return Math.min(counted, cap ?? counted)
  if (state.usage && Number.isInteger(state.usage.completion_tokens)) return state.usage.completion_tokens
  return counted
}

export async function enforceChatStream(upstream, options) {
  const { cap, clientStream, requestMessages, requestModel, abortUpstream, signal, json = null } = options
  if (signal?.aborted) {
    abortUpstream?.()
    throw abortError()
  }
  let state
  try {
    state = await collectUpstream(upstream, cap, abortUpstream || (() => {}), signal, requestModel)
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error
    // Nothing has been sent to the client yet, so it can still get a status that says so.
    return jsonResponse({ error: error.error }, error.status)
  }

  if (state.fromJson && !state.truncated && cap != null) {
    const counted = countOutputTokens(state.reasoning, state.content)
    if (counted > cap) {
      const takenContent = takeWithinCap(state.reasoning, "", "content", state.content, cap)
      state.content = takenContent.content
      state.truncated = true
      abortUpstream?.()
    }
  }

  // `json` is set when the request asked for JSON, with its schema or null. A tool call or a cut answer is left alone.
  if (json && !state.truncated && !state.toolCalls.length && state.finishReason !== "length") {
    const picked = pickJson(state.content, json.schema)
    if (picked !== state.content) {
      state.content = picked
      state.acceptedEvents = [
        ...(state.acceptedEvents || []).filter((event) => event.field === "reasoning"),
        { field: "content", text: picked },
      ]
    }
  }

  const finishReason = state.truncated
    ? "length"
    : (state.toolCalls || []).length
      ? "tool_calls"
      : state.finishReason || "stop"
  const completionTokens = deliveredCompletionTokens(state, cap)
  const promptTokens = state.truncated
    ? promptTokensFrom(requestMessages, null)
    : promptTokensFrom(requestMessages, state.usage)
  const usage = usageObject(promptTokens, completionTokens)

  if (!clientStream) {
    const toolCalls = state.toolCalls || []
    const message = {
      role: "assistant",
      content: toolCalls.length && !state.content ? null : state.content,
    }
    if (state.reasoning) message.reasoning_content = state.reasoning
    if (toolCalls.length) message.tool_calls = toolCalls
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
  for (const [index, call] of (state.toolCalls || []).entries()) {
    chunks.push(encodeSse(baseChunk(state.meta, [{
      index: 0,
      delta: {
        tool_calls: [{
          index,
          id: call.id,
          type: call.type || "function",
          function: { name: call.function.name, arguments: "" },
        }],
      },
      finish_reason: null,
    }])))
    if (call.function.arguments) {
      chunks.push(encodeSse(baseChunk(state.meta, [{
        index: 0,
        delta: {
          tool_calls: [{
            index,
            function: { arguments: call.function.arguments },
          }],
        },
        finish_reason: null,
      }])))
    }
  }
  chunks.push(encodeSse(baseChunk(state.meta, [{ index: 0, delta: {}, finish_reason: finishReason }])))
  chunks.push(encodeSse(baseChunk(state.meta, [], { usage: state.truncated ? usage : state.usage || usage })))
  chunks.push(encodeSse("[DONE]"))
  return streamResponse(chunks)
}
