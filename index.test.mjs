import { test } from "node:test"
import { expect } from "./expect.mjs"
import { GraycapAuthPlugin } from "./index.mjs"

test("declares provider graycap with chat completions", async () => {
  const hooks = await GraycapAuthPlugin({}, {})
  const cfg = {}
  await hooks.config(cfg)
  expect(hooks.auth.provider).toBe("graycap")
  expect(cfg.provider.graycap.npm).toBe("@ai-sdk/openai-compatible")
  expect(cfg.provider.graycap.models["gpt-6.3-astra"]).toBeTruthy()
})

test("loader fetch is created from plugin options and the signed-in key", async () => {
  const hooks = await GraycapAuthPlugin({}, {
    upstreamBase: "http://127.0.0.1:9/v1",
    upstreamModel: "supergpt/gpt-6.3-astra",
  })
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "test-key" }))
  expect(typeof loaded.fetch).toBe("function")
  expect(loaded.baseURL).toBe("http://127.0.0.1:9/v1")
})
