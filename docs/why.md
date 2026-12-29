# Larger project (chosen 2026-12-29 s2): vulnerable npm dependencies bundled into the GitHub Actions a workflow uses

## The gap
JavaScript actions commit a bundled dist/index.js (ncc/webpack/esbuild) that contains their npm dependencies.
Workflows reference actions by tag or SHA (`uses: actions/checkout@v7`). Dependabot alerts an action's maintainers
about the action repo's lockfile, never the repositories whose workflows use the action; zizmor's
known-vulnerable-actions and Dependabot's "github-actions" ecosystem cover advisories against actions themselves (GHSA
"GitHub Actions" ecosystem), not their bundled packages. The bundles are minified (no names or versions: checkout v4's
1.36 MB dist), so scanners of the workflow repo cannot see them.

## Measured 2026-12-29 (notes/actions-deps/measure.py; latest release tag of 25 widely used actions)
- 18 have a package-lock.json at the tag (Docker's and pnpm's actions use other lockfiles; codecov is not a node
  action). 13 of the 18 ship production dependencies with OSV advisories: actions/checkout v7.0.1 (semver 7.8.4,
  undici 6.27.0), setup-node v7.2.0, setup-python v7.1.0, cache v6.1.0, upload-artifact v7.0.2 (12 packages),
  download-artifact v8.0.2, setup-java, setup-go, github-script v9.0.0 (undici 5.28.5, @fastify/busboy 2.0.0),
  stale, labeler, google-github-actions/auth v3.1.0, dorny/paths-filter v4.0.3.
- Research: a study of 8,107 JavaScript actions (arxiv 2601.14455) found most depend on npm releases with known
  vulnerabilities, mostly indirect.

## Who needs it, how I know
Every repository using JavaScript actions in CI (with secrets in reach). Evidence: the study above; Socket built
commercial scanning of actions' bundled JavaScript (malware focus); Xebia's blog forked marketplace actions to run
Dependabot on them by hand.

## What exists
- zizmor, Dependabot (actions ecosystem): advisories against the actions, not their bundled npm packages.
- Socket (commercial; static analysis of actions' JavaScript, malware focus).
- syft/Anchore: catalog the actions a workflow uses, not their dependencies.
- Lockfile scanners (osv-scanner, npm audit, VulnCheck action): the repository's own lockfiles only.

## Advantage to aim for
Resolve every `uses:` (workflows, composite actions recursively, reusable workflows) to a commit, read the action
repo's lockfile at that commit (package-lock, yarn, pnpm), keep the production dependencies the bundle contains
(measure how well "production deps" approximates the bundle: string fingerprints per package), and report their OSV
advisories, with the action and ref that brings them in; offline/cache-friendly; output for code scanning (SARIF).
Open questions: actions without lockfiles; bundles built from a different commit than the tag's lockfile (dist is
committed; check that the bundle was built from the same lockfile); Docker actions (image scanning is another tool's
job); rate limits for raw.githubusercontent / API.
