export function preferredHostname(input: string) {
  const hostname = input.trim().toLowerCase()
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname) ? hostname : undefined
}

export const hostnameHint = "Use 1–63 letters, numbers, or hyphens. Start and end with a letter or number."
