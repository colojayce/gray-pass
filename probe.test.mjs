import http from "node:http"
import { test } from "node:test"
import { expect } from "./expect.mjs"
import { probeModelCapabilities, capabilitiesFromMetadata } from "./probe.mjs"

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

test("metadata alone does not invent tools or vision", () => {
  const caps = capabilitiesFromMetadata({ id: "plain" })
  expect(caps.tools).toBe(false)
  expect(caps.vision).toBe(false)
  expect(caps.reasoning).toBe(false)
  expect(caps.structured_output).toBe(false)
})

test("vision probe passes only when the answer names the color and order number", async () => {
  const server = http.createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || "{}")
    const content = body.messages?.[0]?.content
    if (Array.isArray(content)) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Red ORD-PROBE" } }],
      }))
      return
    }
    res.writeHead(400, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: "no" } }))
  })
  const base = await listen(server)
  try {
    const { probeVisionOnly } = await import("./probe.mjs")
    const ok = await probeVisionOnly({
      url: base,
      key: "test-key",
      model: "custom-model",
      orderNumber: "ORD-PROBE",
    })
    expect(ok).toBe(true)
  } finally {
    await close(server)
  }
})

test("probe marks only the capabilities the upstream actually answers", async () => {
  const server = http.createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req) || "{}")
    if (Array.isArray(body.tools)) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        choices: [{
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            tool_calls: [{
              id: "call_1",
              type: "function",
              function: { name: "get_order_status", arguments: "{\"order_number\":\"ORD-PROBE\"}" },
            }],
          },
        }],
      }))
      return
    }
    if (body.response_format) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "{\"order_number\":\"ORD-PROBE\"}" } }],
      }))
      return
    }
    if (body.reasoning_effort) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ORD-PROBE" } }],
      }))
      return
    }
    const content = body.messages?.[0]?.content
    if (Array.isArray(content)) {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "image input is not supported" } }))
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ORD-PROBE" } }],
    }))
  })
  const base = await listen(server)
  try {
    const caps = await probeModelCapabilities({
      url: base,
      key: "test-key",
      model: "custom-model",
      orderNumber: "ORD-PROBE",
    })
    expect(caps.tools).toBe(true)
    expect(caps.structured_output).toBe(true)
    expect(caps.reasoning).toBe(true)
    expect(caps.vision).toBe(false)
  } finally {
    await close(server)
  }
})
