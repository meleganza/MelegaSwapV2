/**
 * Node addresses carry the access key in the path (or query, or user info).
 * Anything sent to a browser keeps only `scheme://host`.
 */
export function redactNodeUrls(text: string): string {
  return text.replace(/\b((?:https?|wss?):\/\/)([^\s"'`<>\\,;)\]}]+)/gi, (_match, scheme: string, rest: string) => {
    const authority = rest.split(/[/?#]/, 1)[0]
    return `${scheme}${authority.slice(authority.lastIndexOf('@') + 1)}`
  })
}

/** Error text safe for a public response: ethers puts the full node url in its messages. */
export function publicErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? redactNodeUrls(cause.message) : fallback
}
