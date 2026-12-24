import { createGraycapFetch } from "./fetch.mjs"

const PROVIDER = "graycap"
const DEFAULT_UPSTREAM_BASE = "https://llm-dsdai2iewnxisa2dsapjsa.magpie.cc.cd/v1"
const DEFAULT_UPSTREAM_MODEL = "supergpt/gpt-6.3-astra"
const PUBLIC_MODEL = "gpt-6.3-astra"

function resolveOptions(options = {}) {
  return {
    upstreamBase: options.upstreamBase || DEFAULT_UPSTREAM_BASE,
    upstreamModel: options.upstreamModel || DEFAULT_UPSTREAM_MODEL,
    upstreamKey: options.upstreamKey || "",
  }
}

export const GraycapAuthPlugin = async (_input, options) => {
  const resolved = resolveOptions(options)
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Graycap",
        npm: "@ai-sdk/openai-compatible",
        api: resolved.upstreamBase,
        models: {
          [PUBLIC_MODEL]: {
            name: "GPT-6.3 Astra",
            id: resolved.upstreamModel,
            limit: { context: 200000, output: 32000 },
            tool_call: true,
          },
        },
      }
    },
    auth: {
      provider: PROVIDER,
      methods: [{ type: "api", label: "Magpie gateway key", placeholder: "sk-magpie-…" }],
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return {
          baseURL: resolved.upstreamBase,
          apiKey: auth.key,
          fetch: createGraycapFetch({
            upstreamBase: resolved.upstreamBase,
            upstreamModel: resolved.upstreamModel,
            upstreamKey: resolved.upstreamKey || auth.key,
          }),
        }
      },
    },
  }
}

export const _internal = {
  resolveOptions,
  DEFAULT_UPSTREAM_BASE,
  DEFAULT_UPSTREAM_MODEL,
}
