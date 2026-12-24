import { test } from "node:test"
import { expect } from "./expect.mjs"
import { countTokens, countOutputTokens, takeWithinCap } from "./tokens.mjs"

test("counts with a tokenizer rather than character length", () => {
  const text = "hello hello hello hello"
  expect(countTokens(text)).toBeGreaterThan(0)
  expect(countTokens(text)).not.toBe(text.length)
})

test("counts reasoning and content together", () => {
  expect(countOutputTokens("think", "hello")).toBe(countTokens("thinkhello"))
})

test("keeps a delta that stays within the cap", () => {
  const result = takeWithinCap("", "hello", "content", " world", 16)
  expect(result.content).toBe("hello world")
  expect(result.accepted).toBe(" world")
  expect(result.reached).toBe(false)
})

test("truncates a delta so the delivered output does not exceed the cap", () => {
  const long = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda"
  const result = takeWithinCap("", "", "content", long, 4)
  expect(countTokens(result.content)).toBeLessThanOrEqual(4)
  expect(result.content.length).toBeLessThan(long.length)
  expect(result.reached).toBe(true)
})
