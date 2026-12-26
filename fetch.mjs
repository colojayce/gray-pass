import { buildUpstreamBody, hasTools, readOutputCap } from "./cap.mjs"
import { enforceChatStream } from "./enforce.mjs"
import { schemaOf, withSchemaPrompt, wantsJson } from "./structured.mjs"

async function parseBody(body) {
  if (body == null) return {}
  if (typeof body === "string") return JSON.parse(body)
  if (body instanceof Uint8Array || Buffer.isBuffer(body)) {
    return JSON.parse(Buffer.from(body).toString("utf8"))
  }
  if (typeof body === "object" && typeof body.text === "function") {
    return JSON.parse(await body.text())
  }
  return JSON.parse(String(body))
}

function completionsUrl(upstreamBase) {
  return `${String(upstreamBase).replace(/\/$/, "")}/chat/completions`
}

export function createGraycapFetch({
  upstreamBase,
  upstreamKey,
  fetchImpl = fetch,
}) {
  return async function graycapFetch(_input, init = {}) {
    const body = await parseBody(init.body)
    const cap = readOutputCap(body)
    const assembleTools = hasTools(body)
    const clientStream = body.stream === true
    const json = wantsJson(body)
    const upstreamBody = withSchemaPrompt(buildUpstreamBody(body, { cap, assembleTools, json }))
    const controller = new AbortController()
    const abortUpstream = () => {
      if (!controller.signal.aborted) controller.abort()
    }
    if (init.signal) {
      if (init.signal.aborted) abortUpstream()
      else init.signal.addEventListener("abort", abortUpstream, { once: true })
    }
    let upstream
    try {
      upstream = await fetchImpl(completionsUrl(upstreamBase), {
        method: init.method || "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${upstreamKey}`,
          connection: "close",
        },
        body: JSON.stringify(upstreamBody),
        signal: controller.signal,
      })
    } catch (error) {
      abortUpstream()
      throw error
    }

    if (!upstream.ok || (cap == null && !assembleTools && !json)) return upstream
    try {
      return await enforceChatStream(upstream, {
        cap,
        clientStream,
        json: json ? { schema: schemaOf(body) } : null,
        requestMessages: body.messages,
        requestModel: body.model,
        signal: init.signal,
        abortUpstream,
      })
    } catch (error) {
      abortUpstream()
      try {
        await upstream.body?.cancel()
      } catch {
        // The aborted upstream body may already be unusable.
      }
      throw error
    }
  }
}
