export const INSTALL_NODE: string
export function scriptKey(script: string): string | null
export function withKey(script: string, pem: string): string
export function signSums(sums: Buffer, pem: string, script?: string): Buffer
