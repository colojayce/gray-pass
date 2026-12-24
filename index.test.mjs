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
