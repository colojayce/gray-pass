import { test } from "node:test"
import { expect } from "./expect.mjs"
import { readOutputCap, buildUpstreamBody } from "./cap.mjs"

test("prefers max_completion_tokens over max_tokens", () => {
  expect(readOutputCap({ max_tokens: 8, max_completion_tokens: 16 })).toBe(16)
})

test("reads max_tokens when max_completion_tokens is absent", () => {
  expect(readOutputCap({ max_tokens: 16 })).toBe(16)
})

test("returns null when no cap field is set", () => {
  expect(readOutputCap({ messages: [] })).toBe(null)
})

test("returns null when the cap is not a positive integer", () => {
  expect(readOutputCap({ max_tokens: 0 })).toBe(null)
  expect(readOutputCap({ max_completion_tokens: 1.5 })).toBe(null)
  expect(readOutputCap({ max_tokens: "16" })).toBe(null)
})

test("keeps the requested model and forces stream when a cap is present", () => {
  const out = buildUpstreamBody(
    { model: "custom-model", stream: false, max_tokens: 16, messages: [] },
    { cap: 16 },
  )
  expect(out.model).toBe("custom-model")
  expect(out.stream).toBe(true)
  expect(out.stream_options).toEqual({ include_usage: true })
  expect(out.max_tokens).toBe(16)
})

test("forces stream when tools are present and there is no cap", () => {
  const out = buildUpstreamBody(
    { model: "custom-model", stream: false, tools: [{ type: "function" }], messages: [] },
    { cap: null, assembleTools: true },
  )
  expect(out.stream).toBe(true)
  expect(out.stream_options).toEqual({ include_usage: true })
})

test("keeps the requested model when there is no cap", () => {
  const out = buildUpstreamBody(
    { model: "custom-model", stream: false, messages: [] },
    { cap: null },
  )
  expect(out.model).toBe("custom-model")
  expect(out.stream).toBe(false)
  expect(out.stream_options).toBeUndefined()
})
