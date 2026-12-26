// Structured output for upstreams that take response_format and then ignore it. Every request that asks for it is
// treated alike. The model is asked once, and only its own JSON is taken out of its answer: nothing is made up.

export function wantsJson(body) {
  const type = body?.response_format?.type
  return type === "json_schema" || type === "json_object"
}

export function schemaOf(body) {
  const schema = body?.response_format?.type === "json_schema" ? body.response_format.json_schema?.schema : null
  return schema && typeof schema === "object" ? schema : null
}

/** Also tells the model the schema in words. response_format itself is still sent as it came. */
export function withSchemaPrompt(body) {
  const schema = schemaOf(body)
  if (!schema || !Array.isArray(body.messages)) return body
  const told = `Your final answer must be exactly one JSON value that conforms to the JSON Schema below. Output only that JSON, without any explanation and without Markdown code fences.\n${JSON.stringify(schema)}`
  const [first, ...rest] = body.messages
  if (first?.role === "system" || first?.role === "developer") {
    if (typeof first.content === "string") return { ...body, messages: [{ ...first, content: `${first.content}\n\n${told}` }, ...rest] }
    if (Array.isArray(first.content)) return { ...body, messages: [{ ...first, content: [...first.content, { type: "text", text: told }] }, ...rest] }
  }
  return { ...body, messages: [{ role: "system", content: told }, ...body.messages] }
}

function typeMatches(value, type) {
  if (type === "null") return value === null
  if (type === "array") return Array.isArray(value)
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value)
  if (type === "integer") return Number.isInteger(value)
  return typeof value === type
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** The parts of JSON Schema that tell the answer from other JSON around it. A keyword it does not know passes. */
export function matches(value, schema, root = schema) {
  if (schema === false) return false
  if (!schema || typeof schema !== "object") return true
  if (typeof schema.$ref === "string") {
    if (!schema.$ref.startsWith("#/")) return true
    const target = schema.$ref.slice(2).split("/").reduce((at, key) => at?.[key.replace(/~1/g, "/").replace(/~0/g, "~")], root)
    // A reference to a reference could go round in circles.
    return !target || target.$ref ? true : matches(value, target, root)
  }
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((one) => matches(value, one, root))) return false
  if ("const" in schema && !same(value, schema.const)) return false
  if (Array.isArray(schema.enum) && !schema.enum.some((one) => same(one, value))) return false
  if (schema.type && ![schema.type].flat().some((type) => typeMatches(value, type))) return false
  if (Array.isArray(value)) return value.every((item) => matches(item, schema.items, root))
  if (value === null || typeof value !== "object") return true
  if ((schema.required || []).some((key) => !Object.hasOwn(value, key))) return false
  return Object.entries(value).every(([key, item]) => {
    const known = schema.properties && Object.hasOwn(schema.properties, key)
    return matches(item, known ? schema.properties[key] : schema.additionalProperties, root)
  })
}

/** Where the {...} or [...] that begins here ends, or -1. */
function endOf(text, start) {
  let depth = 0
  let quoted = false
  for (let at = start; at < text.length; at += 1) {
    const char = text[at]
    if (quoted) {
      if (char === "\\") at += 1
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === "{" || char === "[") depth += 1
    else if (char === "}" || char === "]") {
      depth -= 1
      if (depth === 0) return at
    }
  }
  return -1
}

/** Every outermost JSON object or list in a text. */
function jsonParts(text) {
  const parts = []
  let misses = 0
  for (let start = text.search(/[{[]/); start >= 0 && start < text.length && misses < 100; start += 1) {
    if (text[start] !== "{" && text[start] !== "[") continue
    const end = endOf(text, start)
    try {
      const part = text.slice(start, end + 1)
      parts.push({ part, value: JSON.parse(part) })
      start = end
    } catch {
      misses += 1
    }
  }
  return parts
}

/** The JSON in an answer, without fences and words around it. An answer without a fitting one stays as it is. */
export function pickJson(text, schema) {
  try {
    JSON.parse(text)
    return text
  } catch {
    // A model that corrects itself ends with what it means.
    return jsonParts(text).filter(({ value }) => matches(value, schema)).at(-1)?.part ?? text
  }
}
