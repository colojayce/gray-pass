import { createHash } from "node:crypto"
import { createGraycapFetch } from "./fetch.mjs"
import { magpieModelFromCapabilities, probeModelCapabilities } from "./probe.mjs"

const PROVIDER = "graycap"

function normalizeUrl(url) {
  if (typeof url !== "string") return ""
  return url.trim().replace(/\/$/, "")
}

function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function accountIdOf(url, key) {
  const hint = createHash("sha256").update(key).digest("hex").slice(0, 8)
  return `${hostOf(url)} · ${hint}`
}

function resolveAccount(auth, options = {}) {
  const url = normalizeUrl(auth?.metadata?.url || options.url || options.upstreamBase)
  const key = auth?.key || auth?.access || options.key || options.upstreamKey || ""
  return { url, key }
}

function answersOf(input, inputs) {
  if (input && typeof input === "object" && !Array.isArray(input) && ("url" in input || "key" in input || "apiKey" in input)) {
    return input
  }
  if (inputs && typeof inputs === "object" && !Array.isArray(inputs) && ("url" in inputs || "key" in inputs || "apiKey" in inputs)) {
    return inputs
  }
  if (input && typeof input === "object" && !Array.isArray(input)) return input
  if (inputs && typeof inputs === "object" && !Array.isArray(inputs)) return inputs
  return {}
}

function readSignIn(input, inputs, options = {}) {
  const obj = answersOf(input, inputs)
  const asked = typeof input === "string" || Object.hasOwn(obj, "key") || Object.hasOwn(obj, "apiKey")
  const key = String((typeof input === "string" && input) || obj.key || obj.apiKey || options.key || "").trim()
  const url = normalizeUrl(obj.url || options.url || options.upstreamBase)
  return { url, key, asked }
}

async function listUpstreamModels(url, key) {
  const res = await fetch(`${url}/models`, {
    headers: { authorization: `Bearer ${key}` },
  })
  if (!res.ok) return null
  const body = await res.json()
  const data = Array.isArray(body?.data) ? body.data : []
  return data.filter((model) => model && typeof model.id === "string" && model.id)
}

async function authorizeAccount(input, inputs, options = {}) {
  const { url, key, asked } = readSignIn(input, inputs, options)
  if (!/^https?:\/\//.test(url)) return { type: "failed", error: "URL must start with http:// or https://" }
  // Magpie's native API-key field is saved by the host. authorize only
  // receives prompt answers, so a missing key here is not an empty field.
  if (!key) {
    if (asked) return { type: "failed", error: "API key required" }
    return { type: "success", metadata: { url } }
  }
  try {
    const models = await listUpstreamModels(url, key)
    if (!models) return { type: "failed", error: "The upstream refused this URL or key" }
    return {
      type: "success",
      key,
      accountId: accountIdOf(url, key),
      metadata: { url, models: models.map((model) => model.id) },
    }
  } catch (error) {
    return { type: "failed", error: error?.message || "Could not reach the upstream" }
  }
}

function parseImport(text) {
  const raw = String(text || "").trim()
  const parsed = JSON.parse(raw)
  return {
    url: normalizeUrl(parsed.url || parsed.baseURL || parsed.baseUrl),
    key: String(parsed.key || parsed.apiKey || "").trim(),
  }
}

export const GraycapAuthPlugin = async (_input, options = {}) => {
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Graycap",
        npm: "@ai-sdk/openai-compatible",
        models: {},
      }
    },
    auth: {
      provider: PROVIDER,
      methods: [{
        type: "api",
        label: "OpenAI compatible URL and key",
        labels: { zh: "OpenAI 兼容地址和密钥" },
        placeholder: "sk-…",
        prompts: [{
          type: "text",
          key: "url",
          message: "OpenAI compatible base URL",
          messages: { zh: "OpenAI 兼容地址" },
          placeholder: "https://example.com/v1",
          validate: (value) => (/^https?:\/\//.test(String(value || "").trim()) ? undefined : "URL must start with http:// or https://"),
        }, {
          type: "password",
          key: "key",
          message: "API key",
          messages: { zh: "API 密钥" },
          placeholder: "sk-…",
          validate: (value) => (String(value || "").trim() ? undefined : "API key required"),
        }],
        authorize: (input, inputs) => authorizeAccount(input, inputs, options),
      }, {
        type: "oauth",
        label: "Import URL and key JSON",
        labels: { zh: "导入 URL 和密钥 JSON" },
        authorize: async () => ({
          url: "https://usemagpie.ai/docs/plugins",
          instructions: "Paste JSON with url and key, for example {\"url\":\"https://example.com/v1\",\"key\":\"sk-...\"}",
          method: "code",
          callback: async (code) => {
            try {
              const parsed = parseImport(code)
              return await authorizeAccount(parsed.key, parsed, options)
            } catch {
              return { type: "failed", error: "JSON must include url and key" }
            }
          },
        }),
      }],
      async loader(getAuth) {
        const auth = await getAuth()
        const { url, key } = resolveAccount(auth, options)
        if (!url || !key) return {}
        return {
          baseURL: url,
          apiKey: key,
          fetch: createGraycapFetch({
            upstreamBase: url,
            upstreamKey: key,
          }),
        }
      },
      async usage(getAuth) {
        const auth = await getAuth()
        const { url, key } = resolveAccount(auth, options)
        if (!url || !key) return { error: "Sign in with an upstream URL and key" }
        const models = Array.isArray(auth?.metadata?.models) ? auth.metadata.models : []
        return {
          plan: "OpenAI compatible",
          user: hostOf(url),
          windows: [{
            name: "models",
            display: models.length ? `${models.length} models` : "models listed after sign-in",
          }],
        }
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const { url, key } = resolveAccount(auth, options)
        if (!url || !key) return provider.models
        try {
          const listed = await listUpstreamModels(url, key)
          if (!listed) return provider.models
          const out = {}
          for (const model of listed) {
            const caps = await probeModelCapabilities({ url, key, model: model.id })
            out[model.id] = magpieModelFromCapabilities(model, caps)
          }
          return out
        } catch {
          return provider.models
        }
      },
    },
  }
}

export const _internal = {
  normalizeUrl,
  resolveAccount,
  parseImport,
  accountIdOf,
}
