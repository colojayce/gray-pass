import { createGraycapFetch } from "./fetch.mjs"

const PROVIDER = "graycap"

function normalizeUrl(url) {
  if (typeof url !== "string") return ""
  return url.trim().replace(/\/$/, "")
}

function resolveAccount(auth, options = {}) {
  const url = normalizeUrl(auth?.metadata?.url || options.url || options.upstreamBase)
  const key = auth?.key || options.key || options.upstreamKey || ""
  return { url, key }
}

async function listUpstreamModels(url, key) {
  const res = await fetch(`${url}/models`, {
    headers: { authorization: `Bearer ${key}` },
  })
  if (!res.ok) return null
  const body = await res.json()
  const data = Array.isArray(body?.data) ? body.data : []
  return Object.fromEntries(
    data
      .filter((model) => model && typeof model.id === "string" && model.id)
      .map((model) => [model.id, { id: model.id, name: model.name || model.id, tool_call: true }]),
  )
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
        label: "API key",
        placeholder: "sk-…",
        prompts: [{
          type: "text",
          key: "url",
          message: "OpenAI compatible base URL",
          placeholder: "https://example.com/v1",
          validate: (value) => (/^https?:\/\//.test(String(value || "").trim()) ? undefined : "URL must start with http:// or https://"),
        }],
      }],
      async loader(getAuth) {
        const auth = await getAuth()
        const { url, key } = resolveAccount(auth, options)
        if (auth?.type !== "api" || !url || !key) return {}
        return {
          baseURL: url,
          apiKey: key,
          fetch: createGraycapFetch({
            upstreamBase: url,
            upstreamKey: key,
          }),
        }
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const { url, key } = resolveAccount(auth, options)
        if (auth?.type !== "api" || !url || !key) return provider.models
        try {
          const listed = await listUpstreamModels(url, key)
          return listed || provider.models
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
}
