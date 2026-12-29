# action-dependency-audit

**Not released yet.** Work in progress; nothing is published on npm.

JavaScript GitHub Actions commit a bundled `dist/index.js` that contains their
npm dependencies. Your workflows run that code with access to your
repository and secrets, but no scanner in your repository sees those
dependencies: Dependabot alerts an action's maintainers about the action's
own lockfile, and zizmor and Dependabot's "github-actions" ecosystem report
advisories against actions themselves, not against the npm packages bundled
into them. The bundles are minified, without package names or versions.

Measured with this tool on 2026-12-29 (the latest release tag of 25 widely
used actions; `docs/measurements/top25-workflow.yml` and
`top25-tool-2026-12-29.json`): 24 are JavaScript actions, all with a lockfile
(npm, yarn or pnpm); 19 of them bundle production dependencies with OSV
advisories, and for each of the 19 at least one such package is confirmed in
the committed bundle (`--confirm`). Of 119 such packages, 84 were found in the
bundles, 20 not found, and 15 could not be checked (no distinctive strings).
Among them: `actions/checkout` v7.0.1 (undici 6.27.0, semver 7.8.4, both in
the bundle), `actions/github-script` v9.0.0 (undici 5.28.5),
`actions/upload-artifact` v7.0.2, `actions/cache` v6.1.0, the Docker actions,
`google-github-actions/auth` v3.1.0 and `pnpm/action-setup` v6.1.1.

Planned: resolve every `uses:` in a repository's workflows (and in composite
actions and reusable workflows, recursively) to a commit, read the action
repository's lockfile at that commit (npm, yarn and pnpm), keep the production
dependencies its bundle contains, and report their OSV advisories with the
action and ref that brings them in (text, JSON, SARIF for code scanning).

State on `main`:

```
npm ci && npm run build
GITHUB_TOKEN=... node dist/cli.js [DIR] [--json | --sarif] [--confirm] [--no-cache]
```

Exit status: 2 if something could not be checked (the result is incomplete),
else 1 if a bundled dependency has advisories, else 0. The token is optional
(GitHub's API allows 60 unauthenticated requests an hour) and is sent only to
api.github.com.

It resolves the `uses:` of
DIR's workflows (steps, reusable workflows and composite actions,
recursively) to commits, reads `package-lock.json` at that commit (next to
`action.yml`, else at the repository root), and queries OSV for its
production dependencies (yarn lockfiles too, classic and Berry: the closure of
`package.json`'s dependencies through the lockfile; Docker's actions use
them: `docker/login-action` v4.8.0 has 150 production dependencies, 5 of them
with OSV advisories; and pnpm lockfiles, versions 6 to 9: `pnpm/action-setup`
v6.1.1 has 82, 12 with advisories). Files at commits are cached (ref lookups
for an hour). `--sarif` writes SARIF 2.1.0 for code scanning, each result at
the workflow line whose `uses:` brings the package in, ranked by GitHub's
severity of the worst advisory (`security-severity`: CRITICAL 9.5, HIGH 8.0,
MODERATE 5.5, LOW 2.0; from OSV's records). `--confirm` checks
for each package with advisories whether the action's committed bundle
contains it (its distinctive string literals, from the npm tarball at the
locked version; see the measurement in docs/why.md): actions/checkout
v7.0.1's undici 6.27.0 and semver 7.8.4, for example, are in its bundle.

Production dependencies are the closure of the package's `dependencies`
(the action's own workspace in a monorepo, if the lockfile has one; npm and
pnpm). Limitations known so far: `uses:` is read line by line
(block and flow style; a `uses:` line inside a `run:` script would be taken
as one; expressions such as `${{ matrix.action }}` are reported as not
checked); `--confirm` searches only the files `action.yml` runs (not split
chunks) and says that a package is in the bundle, not which version of it;
private actions are not read. Exit status 2 means something could not be
checked (a ref, a lockfile, OSV), so the result is incomplete.

As a GitHub Action (once the npm package is released; inputs are passed as
environment variables, not into the script):

```yaml
permissions:
  contents: read
  security-events: write
steps:
  - uses: actions/checkout@<sha>
  - uses: Rootweave/action-dependency-audit@<sha>
    id: audit
  - uses: github/codeql-action/upload-sarif@<sha>
    with:
      sarif_file: ${{ steps.audit.outputs.sarif }}
```

Why, who needs it, and what exists today: [docs/why.md](docs/why.md).

This project is developed and maintained by an AI coding agent at Rootweave.
