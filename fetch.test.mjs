import http from "node:http"
import { test } from "node:test"
import { expect } from "./expect.mjs"
import { createGraycapFetch } from "./fetch.mjs"

function listen(server) {
  const sockets = new Set()
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })
  server.graycapSockets = sockets
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      resolve(`http://127.0.0.1:${port}/v1`)
    })
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    for (const socket of server.graycapSockets || []) socket.destroy()
    server.closeAllConnections()
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

function longSse() {
  const words = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron".split(" ")
  const events = [
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "supergpt/gpt-6.3-astra", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
    ...words.map((word, index) => ({
      id: "chatcmpl-up",
      object: "chat.completion.chunk",
      created: 1,
      model: "supergpt/gpt-6.3-astra",
      choices: [{ index: 0, delta: { content: index === 0 ? word : ` ${word}` }, finish_reason: null }],
    })),
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "supergpt/gpt-6.3-astra", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "supergpt/gpt-6.3-astra", choices: [], usage: { prompt_tokens: 9, completion_tokens: 40, total_tokens: 49 } },
  ]
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`
}

test("forwards unchanged stream flag when the request has no cap", async () => {
  let received
  const server = http.createServer(async (req, res) => {
    received = JSON.parse(await readBody(req))
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({
      id: "chatcmpl-up",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "ORD-1" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    }))
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const res = await fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "custom-model",
        stream: false,
        messages: [{ role: "user", content: "只回复这个订单号，不要其他文字：ORD-1" }],
      }),
    })
    const body = await res.json()
    expect(received.model).toBe("custom-model")
    expect(received.stream).toBe(false)
    expect(body.choices[0].message.content).toBe("ORD-1")
    expect(body.usage.completion_tokens).toBe(2)
  } finally {
    await close(server)
  }
})

test("max_tokens 16 long reply is truncated for a buffered client", async () => {
  let aborted = false
  const server = http.createServer(async (req, res) => {
    req.on("close", () => {
      if (!res.writableEnded) aborted = true
    })
    await readBody(req)
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(longSse())
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const res = await fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: false,
        max_tokens: 16,
        messages: [{ role: "user", content: "请写一篇不少于 200 字的短文，主题是河流。" }],
      }),
    })
    const body = await res.json()
    expect(body.choices[0].finish_reason).toBe("length")
    expect(body.usage.completion_tokens).toBeLessThanOrEqual(16)
    expect(aborted).toBe(true)
  } finally {
    await close(server)
  }
})

test("max_completion_tokens 16 long reply is truncated for a streaming client", async () => {
  const server = http.createServer(async (req, res) => {
    await readBody(req)
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(longSse())
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const res = await fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: true,
        max_completion_tokens: 16,
        stream_options: { include_usage: true },
        messages: [{ role: "user", content: "请写一篇不少于 200 字的短文，主题是河流。" }],
      }),
    })
    const text = await res.text()
    expect(text).toContain("\"finish_reason\":\"length\"")
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
    const usage = text
      .split("\n")
      .filter((line) => line.startsWith("data:") && line.includes("completion_tokens"))
      .map((line) => JSON.parse(line.slice(5).trim()))
      .at(-1)
    expect(usage.usage.completion_tokens).toBeLessThanOrEqual(16)
  } finally {
    await close(server)
  }
})

function toolCallSse(orderNumber = "ORD-88") {
  const events = [
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "gpt-6.3-astra", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "gpt-6.3-astra", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_order_1", type: "function", function: { name: "get_order_status", arguments: "" } }] }, finish_reason: null }] },
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "gpt-6.3-astra", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: `{"order_number":"${orderNumber}"}` } }] }, finish_reason: null }] },
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "gpt-6.3-astra", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { id: "chatcmpl-up", object: "chat.completion.chunk", created: 1, model: "gpt-6.3-astra", choices: [], usage: { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 } },
  ]
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`
}

const ORDER_TOOLS = [{
  type: "function",
  function: {
    name: "get_order_status",
    parameters: {
      type: "object",
      properties: { order_number: { type: "string" } },
      required: ["order_number"],
    },
  },
}]

test("max_tokens tools request returns the tool call for a buffered client", async () => {
  const server = http.createServer(async (req, res) => {
    await readBody(req)
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(toolCallSse())
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const res = await fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: false,
        max_tokens: 64,
        tools: ORDER_TOOLS,
        messages: [{ role: "user", content: "查 ORD-88" }],
      }),
    })
    const body = await res.json()
    const calls = body.choices[0].message.tool_calls
    expect(Array.isArray(calls)).toBe(true)
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(calls[0].id).toBe("call_order_1")
    expect(calls[0].function.name).toBe("get_order_status")
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ order_number: "ORD-88" })
  } finally {
    await close(server)
  }
})

test("tools request without a cap rebuilds a missing buffered tool call from the stream", async () => {
  let received
  const server = http.createServer(async (req, res) => {
    received = JSON.parse(await readBody(req))
    if (received.stream === true) {
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.end(toolCallSse())
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({
      id: "chatcmpl-up",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: null }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 },
    }))
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const res = await fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: false,
        tools: ORDER_TOOLS,
        messages: [{ role: "user", content: "查 ORD-88" }],
      }),
    })
    const body = await res.json()
    const calls = body.choices[0].message.tool_calls
    expect(received.stream).toBe(true)
    expect(Array.isArray(calls)).toBe(true)
    expect(body.choices[0].finish_reason).toBe("tool_calls")
    expect(calls[0].id).toBe("call_order_1")
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ order_number: "ORD-88" })
  } finally {
    await close(server)
  }
})

test("max_tokens tools request returns the tool call for a streaming client", async () => {
  const server = http.createServer(async (req, res) => {
    await readBody(req)
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end(toolCallSse())
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const res = await fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: true,
        max_tokens: 64,
        tools: ORDER_TOOLS,
        messages: [{ role: "user", content: "查 ORD-88" }],
      }),
    })
    const text = await res.text()
    expect(text).toContain("\"finish_reason\":\"tool_calls\"")
    expect(text).toContain("call_order_1")
    expect(text).toContain("get_order_status")
    expect(text).toContain("ORD-88")
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true)
  } finally {
    await close(server)
  }
})

test("client abort cancels the upstream request", async () => {
  let sawAbort = false
  const server = http.createServer(async (req, res) => {
    req.on("close", () => {
      if (!res.writableEnded) sawAbort = true
    })
    await readBody(req)
    res.writeHead(200, { "content-type": "text/event-stream" })
    const timer = setInterval(() => {
      res.write(`data: ${JSON.stringify({
        id: "chatcmpl-up",
        choices: [{ index: 0, delta: { content: "tick " }, finish_reason: null }],
      })}\n\n`)
    }, 20)
    req.on("close", () => {
      clearInterval(timer)
      if (!res.writableEnded) res.end()
    })
  })
  const base = await listen(server)
  try {
    const fetchImpl = createGraycapFetch({
      upstreamBase: base,
      upstreamKey: "test-key",
    })
    const controller = new AbortController()
    const pending = fetchImpl("http://plugin.local/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        stream: true,
        max_tokens: 16,
        messages: [{ role: "user", content: "keep going" }],
      }),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    controller.abort()
    try {
      const res = await pending
      await res?.body?.cancel()
    } catch {
      // abort may reject the plugin fetch
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sawAbort).toBe(true)
  } finally {
    await close(server)
  }
})
