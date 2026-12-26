export async function* readSseEvents(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      // A line end can be split between two reads, so the join is looked at as well.
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n")
      let splitAt
      while ((splitAt = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, splitAt)
        buffer = buffer.slice(splitAt + 2)
        const data = raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
        if (data) yield data
      }
    }
    const tail = buffer.trim()
    if (tail) {
      const data = tail
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
      if (data) yield data
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      // The upstream body may already be closed or aborted.
    }
    try {
      reader.releaseLock()
    } catch {
      // Ignore a lock that was already released with the cancelled stream.
    }
  }
}

export function encodeSse(payload) {
  const data = typeof payload === "string" ? payload : JSON.stringify(payload)
  return `data: ${data}\n\n`
}

export function stripHopHeaders(headers) {
  const next = new Headers(headers)
  next.delete("content-length")
  next.delete("content-encoding")
  return next
}
