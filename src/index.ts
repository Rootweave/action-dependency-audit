// @rootweave/action-dependency-audit: the npm dependencies bundled into the GitHub Actions a workflow uses, and their
// known vulnerabilities. Not released yet; see README.md.

/** A step's `uses:` value split into its parts, or null for local actions (./path) and Docker images (docker://). */
export interface ActionRef { owner: string, repo: string, path: string, ref: string }

export function parseUses (uses: string): ActionRef | null {
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)((?:\/[^@\s]+)?)@([^\s@]+)$/.exec(uses.trim())
  if (m === null) return null
  return { owner: m[1] as string, repo: m[2] as string, path: (m[3] as string).replace(/^\//, ''), ref: m[4] as string }
}
