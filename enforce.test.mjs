import { test } from "node:test"
import { expect } from "./expect.mjs"
import { enforceChatStream } from "./enforce.mjs"

function sseResponse(chunks) {
  const body = chunks.map((chunk) => `data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`).join("")
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
}

function deltaChunk(content, extra = {}) {
  return {
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 1,
    model: "supergpt/gpt-6.3-astra",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
    ...extra,
  }
}

function longChunks() {
  const text = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau"
  const parts = text.split(" ")
  return [
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
    },
    ...parts.map((part, index) => deltaChunk(index === 0 ? part : ` ${part}`)),
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [],
      usage: { prompt_tokens: 12, completion_tokens: 40, total_tokens: 52 },
    },
    "[DONE]",
  ]
}

function shortStopChunks() {
  return [
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: { role: "assistant", content: "hey" }, finish_reason: null }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [],
      usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
    },
    "[DONE]",
  ]
}

function parseSse(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
}

test("non-stream cap returns length and completion_tokens within 16", async () => {
  let aborted = false
  const res = await enforceChatStream(sseResponse(longChunks()), {
    cap: 16,
    clientStream: false,
    requestMessages: [{ role: "user", content: "write a long essay" }],
    abortUpstream() {
      aborted = true
    },
  })
  const body = await res.json()
  expect(body.choices[0].finish_reason).toBe("length")
  expect(body.usage.completion_tokens).toBeLessThanOrEqual(16)
  expect(body.choices[0].message.content.length).toBeGreaterThan(0)
  expect(aborted).toBe(true)
})

test("stream cap ends with length, usage, and DONE", async () => {
  const res = await enforceChatStream(sseResponse(longChunks()), {
    cap: 16,
    clientStream: true,
    requestMessages: [{ role: "user", content: "write a long essay" }],
    abortUpstream() {},
  })
  const text = await res.text()
  const events = parseSse(text)
  expect(text).toContain("\"finish_reason\":\"length\"")
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
  const usageEvent = events
    .filter((event) => event !== "[DONE]")
    .map((event) => JSON.parse(event))
    .find((event) => event.usage)
  expect(usageEvent.usage.completion_tokens).toBeLessThanOrEqual(16)
  expect(usageEvent.choices).toEqual([])
})

function toolCallChunks(orderNumber = "ORD-88") {
  return [
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index: 0,
            id: "call_order_1",
            type: "function",
            function: { name: "get_order_status", arguments: "" },
          }],
        },
        finish_reason: null,
      }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index: 0,
            function: { arguments: `{"order_number":"${orderNumber}"}` },
          }],
        },
        finish_reason: null,
      }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    },
    {
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [],
      usage: { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 },
    },
    "[DONE]",
  ]
}

test("buffered cap keeps a tool call with id, name, and order number", async () => {
  const res = await enforceChatStream(sseResponse(toolCallChunks()), {
    cap: 64,
    clientStream: false,
    requestMessages: [{ role: "user", content: "查订单" }],
    abortUpstream() {},
  })
  const body = await res.json()
  const calls = body.choices[0].message.tool_calls
  expect(Array.isArray(calls)).toBe(true)
  expect(calls.length).toBe(1)
  expect(body.choices[0].finish_reason).toBe("tool_calls")
  expect(calls[0].id).toBe("call_order_1")
  expect(calls[0].function.name).toBe("get_order_status")
  expect(JSON.parse(calls[0].function.arguments)).toEqual({ order_number: "ORD-88" })
})

test("streamed cap keeps a tool call with id, name, and order number", async () => {
  const res = await enforceChatStream(sseResponse(toolCallChunks()), {
    cap: 64,
    clientStream: true,
    requestMessages: [{ role: "user", content: "查订单" }],
    abortUpstream() {},
  })
  const text = await res.text()
  const events = parseSse(text)
    .filter((event) => event !== "[DONE]")
    .map((event) => JSON.parse(event))
  const deltas = events.flatMap((event) => event.choices?.[0]?.delta?.tool_calls || [])
  const finish = events.map((event) => event.choices?.[0]?.finish_reason).find(Boolean)
  const id = deltas.map((call) => call.id).find(Boolean)
  const name = deltas.map((call) => call.function?.name).find(Boolean)
  const args = deltas.map((call) => call.function?.arguments || "").join("")
  expect(finish).toBe("tool_calls")
  expect(id).toBe("call_order_1")
  expect(name).toBe("get_order_status")
  expect(JSON.parse(args)).toEqual({ order_number: "ORD-88" })
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
})

test("tool call answer ends with tool_calls even if upstream says stop", async () => {
  const chunks = toolCallChunks()
  chunks[3] = {
    ...chunks[3],
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  }
  const res = await enforceChatStream(sseResponse(chunks), {
    cap: 64,
    clientStream: false,
    requestMessages: [{ role: "user", content: "查订单" }],
    abortUpstream() {},
  })
  const body = await res.json()
  expect(body.choices[0].message.tool_calls[0].id).toBe("call_order_1")
  expect(body.choices[0].finish_reason).toBe("tool_calls")
})

test("keeps stop when upstream finishes under the cap", async () => {
  let aborted = false
  const res = await enforceChatStream(sseResponse(shortStopChunks()), {
    cap: 16,
    clientStream: false,
    requestMessages: [{ role: "user", content: "hi" }],
    abortUpstream() {
      aborted = true
    },
  })
  const body = await res.json()
  expect(body.choices[0].finish_reason).toBe("stop")
  expect(body.usage.completion_tokens).toBe(3)
  expect(body.choices[0].message.content).toBe("hey")
  expect(aborted).toBe(false)
})

function rawResponse(parts) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })
}

test("no text is lost wherever the network splits a CRLF stream", async () => {
  const bytes = new TextEncoder().encode([
    deltaChunk("{\"order_number\""),
    deltaChunk(":\"十二\"}"),
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    "[DONE]",
  ].map((chunk) => `data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\r\n\r\n`).join(""))
  for (let at = 1; at < bytes.length; at += 1) {
    const res = await enforceChatStream(rawResponse([bytes.slice(0, at), bytes.slice(at)]), { cap: 4096, clientStream: false, requestMessages: [] })
    expect((await res.json()).choices[0].message.content).toBe("{\"order_number\":\"十二\"}")
  }
})

test("an upstream error inside a 200 answer keeps its status and message", async () => {
  const cases = [
    [{ message: "no such schema", code: 400 }, 400],
    [{ message: "slow down", type: "rate_limit_error" }, 429],
    [{ message: "oops" }, 502],
  ]
  for (const [error, status] of cases) {
    for (const clientStream of [false, true]) {
      const asJson = new Response(JSON.stringify({ error }), { status: 200, headers: { "content-type": "application/json" } })
      for (const upstream of [sseResponse([deltaChunk("part"), { error }]), asJson]) {
        const res = await enforceChatStream(upstream, { cap: 4096, clientStream, requestMessages: [] })
        expect(res.status).toBe(status)
        expect((await res.json()).error.message).toBe(error.message)
      }
    }
  }
})

test("an answer that breaks off is an error, one without only [DONE] is not", async () => {
  const broken = await enforceChatStream(sseResponse([deltaChunk("{\"order_num")]), { cap: 4096, clientStream: false, requestMessages: [] })
  expect(broken.status).toBe(502)
  expect((await broken.json()).error.code).toBe("upstream_unavailable")
  const ended = await enforceChatStream(sseResponse(shortStopChunks().slice(0, -1)), { cap: 4096, clientStream: false, requestMessages: [] })
  expect(ended.status).toBe(200)
  expect((await ended.json()).choices[0].message.content).toBe("hey")
})
