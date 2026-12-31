# Changelog

## 0.1.1 (2026-12-31)

- yarn.lock: dependency lines parsed with a linear pattern (code scanning js/polynomial-redos on long lines).
- `--confirm`: the package name from a lockfile is fully encoded in the registry URL.

## 0.1.0 (2026-12-30)

First release.

- Resolves the `uses:` of a repository's workflows (and, recursively, of the
  composite actions, reusable workflows and local actions they use, including
  the `$/path` self-repository syntax) to commits through the GitHub API.
- Reads each JavaScript action's lockfile at that commit (npm-shrinkwrap.json,
  package-lock.json v1 to v3, pnpm-lock.yaml v5 to v9, bun.lock, yarn.lock
  classic and Berry), keeps the production dependency closure, and queries
  OSV for them.
- Text, `--json` and `--sarif` output (SARIF 2.1.0 for code scanning, at the
  workflow line of each `uses:`, with `security-severity` from OSV's
  records); `--confirm` checks that a package with advisories is in the
  action's committed bundle.
- Exit status 2 when an error made the result incomplete; what cannot be
  checked by design (Docker actions, actions without a lockfile, expressions)
  is listed, and `--strict` makes it exit status 2 too.
- A composite GitHub Action (`action.yml`) that runs the npm package and
  writes the SARIF file.
