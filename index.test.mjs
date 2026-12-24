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
    expect(req.url).toBe("/v1/models")
    expect(req.headers.authorization).toBe("Bearer test-key")
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({
      object: "list",
      data: [{ id: "custom-model", object: "model" }],
    }))
  })
  const base = await listen(server)
  try {
    const hooks = await GraycapAuthPlugin({}, {})
    const listed = await hooks.provider.models(
      { models: {} },
      { auth: { type: "api", key: "test-key", metadata: { url: base } } },
    )
    expect(listed["custom-model"].id).toBe("custom-model")
  } finally {
    await close(server)
  }
})
