import http from "node:http"
import { test } from "node:test"
import { expect } from "./expect.mjs"
import { GraycapAuthPlugin } from "./index.mjs"

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      resolve(`http://127.0.0.1:${port}/v1`)
    })
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.closeAllConnections()
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

test("declares provider graycap without a default model", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const cfg = {}
  await hooks.config(cfg)
  expect(hooks.auth.provider).toBe("graycap")
  expect(cfg.provider.graycap.npm).toBe("@ai-sdk/openai-compatible")
  expect(cfg.provider.graycap.models["gpt-6.3-astra"]).toBeUndefined()
  expect(Object.keys(cfg.provider.graycap.models || {})).toEqual([])
})

test("login asks for an OpenAI compatible URL and an API key", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const method = hooks.auth.methods[0]
  expect(method.type).toBe("api")
  expect(method.prompts[0].key).toBe("url")
  expect(method.prompts.some((prompt) => prompt.key === "key" && prompt.type === "password")).toBe(true)
})

test("Magpie API sign-in passes only prompt answers, not the typed key field", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const result = await hooks.auth.methods[0].authorize(
    { url: "https://example.com/v1" },
    { signal: undefined },
  )
  expect(result.type).toBe("success")
  expect(result.key).toBeUndefined()
  expect(result.metadata.url).toBe("https://example.com/v1")
})

test("two keys for the same URL stay separate accounts", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ object: "list", data: [{ id: "custom-model" }] }))
      return
    }
    res.writeHead(404).end()
  })
  const base = await listen(server)
  try {
    const hooks = await GraycapAuthPlugin({}, {})
    const first = await hooks.auth.methods[0].authorize(
      { url: base, key: "key-one" },
      { signal: undefined },
    )
    const second = await hooks.auth.methods[0].authorize(
      { url: base, key: "key-two" },
      { signal: undefined },
    )
    expect(first.type).toBe("success")
    expect(second.type).toBe("success")
    expect(first.key).toBe("key-one")
    expect(second.key).toBe("key-two")
    expect(first.accountId).not.toBe(second.accountId)
  } finally {
    await close(server)
  }
})

test("login also offers a JSON import method", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  expect(hooks.auth.methods.length).toBeGreaterThan(1)
  expect(hooks.auth.methods.some((method) => method.type === "oauth")).toBe(true)
})

test("loader uses the signed-in URL and key", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const loaded = await hooks.auth.loader(async () => ({
    type: "api",
    key: "test-key",
    metadata: { url: "http://127.0.0.1:9/v1" },
  }))
  expect(typeof loaded.fetch).toBe("function")
  expect(loaded.baseURL).toBe("http://127.0.0.1:9/v1")
})

test("loader stays empty when the URL is missing", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "test-key" }))
  expect(loaded.fetch).toBeUndefined()
})

test("models hook lists the upstream OpenAI models", async () => {
  const server = http.createServer((req, res) => {
    expect(req.headers.authorization).toBe("Bearer test-key")
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({
        object: "list",
        data: [{ id: "custom-model", object: "model" }],
      }))
      return
    }
    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: "not found" } }))
  })
  const base = await listen(server)
  try {
    const hooks = await GraycapAuthPlugin({}, {})
    const listed = await hooks.provider.models(
      { models: {} },
      { auth: { type: "api", key: "test-key", metadata: { url: base } } },
    )
    expect(listed["custom-model"].id).toBe("custom-model")
    expect(listed["custom-model"].tool_call).not.toBe(true)
  } finally {
    await close(server)
  }
})

test("usage card reports the signed-in host", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const usage = await hooks.auth.usage(async () => ({
    type: "api",
    key: "test-key",
    metadata: { url: "https://example.com/v1" },
  }))
  expect(usage.user).toBe("example.com")
  expect(String(usage.plan).length).toBeGreaterThan(0)
})
