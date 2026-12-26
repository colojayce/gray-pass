import { test } from "node:test"
import assert from "node:assert/strict"
import { createGraycapFetch } from "./fetch.mjs"
import { matches, pickJson, withSchemaPrompt } from "./structured.mjs"

const SCHEMA = { type: "object", properties: { order_number: { type: "string" } }, required: ["order_number"], additionalProperties: false }
const FORMAT = { type: "json_schema", json_schema: { name: "order", strict: true, schema: SCHEMA } }
const GOOD = '{"order_number":"12345678"}'
const FENCED = `\`\`\`json\n${GOOD}\n\`\`\`\n\nI don't have the schema, so I used a simple key (e.g., {"id": 1}).`

/** Asks through the plugin; the upstream answers with this text in small pieces. */
async function ask(answer, body = {}, finish = "stop") {
  const sent = []
  const chunk = (delta, end = null) => `data: ${JSON.stringify({ id: "x", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`
  const usage = `data: ${JSON.stringify({ id: "x", choices: [], usage: { prompt_tokens: 90, completion_tokens: 12, total_tokens: 102 } })}\n\n`
  const plugin = createGraycapFetch({
    upstreamBase: "http://up.local/v1",
    upstreamKey: "k",
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body))
      const pieces = answer.match(/[^]{1,7}/g).map((content) => chunk({ content }))
      return new Response([chunk({ reasoning_content: "hm" }), ...pieces, chunk({}, finish), usage, "data: [DONE]\n\n"].join(""), { headers: { "content-type": "text/event-stream" } })
    },
  })
  const res = await plugin("x", { body: JSON.stringify({ model: "m", max_tokens: 4096, messages: [{ role: "user", content: "hi" }], ...body }) })
  const text = await res.text()
  if (!body.stream) return { sent, text: JSON.parse(text).choices[0].message.content, usage: JSON.parse(text).usage }
  const deltas = text.split("\n\n").filter((line) => line && !line.includes("[DONE]")).map((line) => JSON.parse(line.slice(6)))
  const joined = (field) => deltas.map((one) => one.choices[0]?.delta[field] || "").join("")
  return { sent, text: joined("content"), reasoning: joined("reasoning_content"), usage: deltas.at(-1).usage }
}

test("JSON is freed of fences and words in both modes, with one request", async () => {
  for (const answer of [GOOD, FENCED, `First {"draft":1}, then ${GOOD}`]) {
    for (const stream of [false, true]) {
      const got = await ask(answer, { response_format: FORMAT, stream })
      assert.equal(got.text, GOOD)
      assert.equal(got.usage.completion_tokens, 12)
      assert.equal(got.sent.length, 1)
      assert.deepEqual(got.sent[0].response_format, FORMAT)
      assert.match(got.sent[0].messages[0].content, /"order_number"/)
      if (stream) assert.equal(got.reasoning, "hm")
    }
  }
})

test("an answer that does not fit is not made to look as if it did", async () => {
  for (const answer of ["I cannot do that.", '```json\n{"order_number":12345678}\n```', '{"order_number":"1","more":2} ok', '{"order_number":"123']) {
    assert.equal((await ask(answer, { response_format: FORMAT })).text, answer)
  }
  assert.equal((await ask(FENCED, { response_format: FORMAT }, "length")).text, FENCED)
})

test("json_object works without a cap and adds no prompt", async () => {
  const got = await ask('```\n{"a":[1,"}"]}\n```', { max_tokens: undefined, response_format: { type: "json_object" } })
  assert.equal(got.text, '{"a":[1,"}"]}')
  assert.equal(got.sent[0].messages.length, 1)
})

test("other requests keep their messages and their text", async () => {
  const got = await ask(FENCED)
  assert.equal(got.text, FENCED)
  assert.deepEqual(got.sent[0].messages, [{ role: "user", content: "hi" }])
})

test("the schema joins a system message that is there", () => {
  const messages = [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }]
  const out = withSchemaPrompt({ response_format: FORMAT, messages })
  assert.equal(out.messages.length, 2)
  assert.match(out.messages[0].content, /^Be brief\.\n\n.*JSON Schema/)
  assert.equal(messages[0].content, "Be brief.")
})

test("schemas are followed into lists, choices and references", () => {
  const schema = { type: "object", required: ["items"], properties: { items: { type: "array", items: { $ref: "#/$defs/item" } } }, $defs: { item: { type: "object", required: ["kind"], properties: { kind: { enum: ["a", "b"] }, n: { anyOf: [{ type: "integer" }, { type: "null" }] } }, additionalProperties: false } } }
  assert.ok(matches({ items: [{ kind: "a", n: null }, { kind: "b", n: 2 }] }, schema))
  for (const bad of [{}, { items: [{ kind: "c" }] }, { items: [{ kind: "a", n: "2" }] }, { items: [{ kind: "a", x: 1 }] }, { items: {} }]) assert.ok(!matches(bad, schema), JSON.stringify(bad))
  assert.equal(pickJson("[1, 2] or not", null), "[1, 2]")
})

test("a long text full of open braces is given up quickly", () => {
  const text = "{ ".repeat(100_000)
  const started = Date.now()
  assert.equal(pickJson(text, SCHEMA), text)
  assert.ok(Date.now() - started < 1000)
})
