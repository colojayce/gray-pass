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
