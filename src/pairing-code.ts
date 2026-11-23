import { encode } from "uqr"

export function pairingQR(code: string, address: string) {
  return encode(JSON.stringify({ code, urls: [address] }), { border: 4, ecc: "M" }).data
}

export function pairingLink(code: string, address: string) {
  return new URL("/auth/connect/" + encodeURIComponent(code), address).href
}
