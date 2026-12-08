// The JSON body of a small API request, read with a hard size limit. Every API module had its own copy of this loop.
//
//   fail(status, message)   throws the module's own error type (called for 413 and 400)
//   emptyValue              returned for a request without a body; leave it out to refuse such a request
//   emptyMessage            the 400 message for a refused empty body
//
// A request that already declares more than `maxBytes` is refused before a byte is read.

export const readJsonBody = async (request, { maxBytes, fail, emptyValue, emptyMessage = 'Ungültiges JSON.' }) => {
  const declared = Number(request.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) fail(413, 'Die Anfrage ist zu groß.')
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) fail(413, 'Die Anfrage ist zu groß.')
    chunks.push(chunk)
  }
  if (!chunks.length) {
    if (emptyValue === undefined) fail(400, emptyMessage)
    return emptyValue
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    return fail(400, 'Ungültiges JSON.')
  }
}
