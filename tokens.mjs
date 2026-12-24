import { encode } from "gpt-tokenizer"

const ENCODE_OPTIONS = { disallowedSpecial: new Set() }

export function countTokens(text) {
  if (!text) return 0
  return encode(String(text), ENCODE_OPTIONS).length
}

export function countOutputTokens(reasoning, content) {
  return countTokens(`${reasoning || ""}${content || ""}`)
}

export function takeWithinCap(reasoning, content, nextField, delta, cap) {
  const currentReasoning = reasoning || ""
  const currentContent = content || ""
  const incoming = delta || ""
  if (countOutputTokens(currentReasoning, currentContent) >= cap) {
    return {
      reasoning: currentReasoning,
      content: currentContent,
      accepted: "",
      reached: true,
    }
  }

  const chars = Array.from(incoming)
  let low = 0
  let high = chars.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const prefix = chars.slice(0, mid).join("")
    const nextReasoning = nextField === "reasoning" ? currentReasoning + prefix : currentReasoning
    const nextContent = nextField === "content" ? currentContent + prefix : currentContent
    if (countOutputTokens(nextReasoning, nextContent) <= cap) low = mid
    else high = mid - 1
  }

  const accepted = chars.slice(0, low).join("")
  const nextReasoning = nextField === "reasoning" ? currentReasoning + accepted : currentReasoning
  const nextContent = nextField === "content" ? currentContent + accepted : currentContent
  const reached = countOutputTokens(nextReasoning, nextContent) >= cap
  return {
    reasoning: nextReasoning,
    content: nextContent,
    accepted,
    reached,
  }
}
