# action-dependency-audit

Version 0.1.0, the first release: the command-line interface, the JSON
output and the action's inputs may still change. The first version of an
npm package under the `@rootweave` scope is published after a one-time
approval; until it is on npm, run it from a checkout (below).

JavaScript GitHub Actions commit a bundled `dist/index.js` that contains their
npm dependencies. Your workflows run that code with access to your
repository and secrets, but no scanner in your repository sees those
dependencies: Dependabot alerts an action's maintainers about the action's
own lockfile, and zizmor and Dependabot's "github-actions" ecosystem report
advisories against actions themselves, not against the npm packages bundled
into them. The bundles are minified, without package names or versions.

Measured with this tool on 2026-12-30 (the latest release tag of 25 widely
used actions; `docs/measurements/top25-workflow.yml` and
`top25-tool-2026-12-30.json`): 24 are JavaScript actions, all with a lockfile
(18 npm, 5 yarn, 1 pnpm); 20 of them bundle production dependencies with OSV
advisories, and for 19 of the 20 at least one such package is confirmed in
the committed bundle (`--confirm`). Of 171 such packages (including those of
the actions/github-script commit that codecov's composite action uses), 104
were found in the bundles, 37 not found, and 30 could not be checked (no
distinctive strings). Among them: `actions/checkout` v7.0.1 (undici 6.27.0,
semver 7.8.4, both in the bundle), `actions/github-script` v9.0.0,
`actions/upload-artifact` v7.0.2, `actions/cache` v6.1.0, the Docker actions,
`google-github-actions/auth` v3.1.0 and `pnpm/action-setup` v6.1.1.

## Usage

```
GITHUB_TOKEN=... npx @rootweave/action-dependency-audit [DIR] [--json | --sarif] [--confirm] [--strict] [--no-cache]
```

From a checkout: `npm ci && npm run build`, then `node dist/cli.js` with the
same arguments. Node.js 22 or later; no runtime dependencies.

DIR defaults to the current directory; its `.github/workflows/*.yml` are read.
The token is optional (GitHub's API allows 60 unauthenticated requests an
hour) and is sent only to api.github.com.

Exit status: 2 if an error kept something from being checked (a ref, a
lockfile, an OSV answer, a dependency the lockfile does not resolve, a
`uses:` value it does not understand; the result is incomplete and the
warnings say what), else 1 if a bundled dependency has advisories, else 0.
What the tool cannot check by design (Docker actions, JavaScript actions
without a lockfile, `uses:` with expressions) is listed as "not checked" in
the output, the JSON (`unchecked`) and the SARIF file's notifications, and
does not change the exit status unless `--strict` is given (then it is 2).

## What it does

1. Collects every `uses:` in DIR's workflows and, recursively, in the
   composite actions, reusable workflows and local actions (`./path`,
   `$/path`) they use, with the workflow line each comes from. In an action or
   reusable workflow of another repository, `$/path` (and a reusable workflow
   called as `./.github/workflows/x.yml`) is that repository at the same
   commit.
2. Resolves each ref (tag, branch or SHA) to a commit through the GitHub API.
   A SHA that is not a commit of the named repository (a commit from a fork's
   network, an "impostor commit", or a typo) is reported as such.
3. Reads the action's lockfile at that commit, next to `action.yml`, else at
   the repository root: `npm-shrinkwrap.json` or `package-lock.json` (v1 to
   v3), `pnpm-lock.yaml` (v5 to v9), `bun.lock`, `yarn.lock` (classic and
   Berry, with `package.json`). It keeps the production closure: the
   `dependencies` and `optionalDependencies` of the action's own package (its
   workspace in a monorepo, if the lockfile has one) and what they need, with
   peer dependencies where the lockfile records them; not `devDependencies`,
   and not the repository's own workspace packages (whose dependencies are
   followed). An action in a subdirectory without a workspace of its own gets
   the root's dependencies (one package that builds several actions); one
   with its own `package.json` that the root lockfile does not know is "not
   checked".
4. Queries OSV for those package versions and reports each advisory with the
   action and ref that bring it in: text, `--json`, or `--sarif` (SARIF 2.1.0
   for code scanning, each result at the workflow line of the `uses:`, ranked
   by `security-severity` from OSV's records: CRITICAL 9.5, HIGH 8.0,
   MODERATE 5.5, LOW 2.0).
5. With `--confirm`, checks for each package with advisories whether the
   files `action.yml` runs contain it: distinctive string literals from the
   npm tarball at the locked version (at least 2 and 10% of them must be
   found; see the measurement in docs/why.md).

Files at a commit are cached for good, ref lookups for an hour, OSV records
for a day (`--no-cache` skips the cache).

Real repositories checked on 2026-12-30 (their workflows on the default
branch; each run under 50 seconds with a token): vercel/next.js (32 actions,
176 bundled packages with advisories, and one `uses:` of a SHA that is not
in the named repository), microsoft/vscode (17, 126), python/cpython (18,
105), home-assistant/core (53, 327), pytorch/pytorch (74, 384),
rust-lang/rust (5, 19). A package with an advisory is a dependency version
with an OSV record, not a demonstrated exploit in the action.

## Limitations

- Not every JavaScript action can be checked. Some publish release tags or
  branches that hold only the built bundle (no `package.json`, no lockfile);
  some have a `package.json` but no lockfile, or only Bun's binary
  `bun.lockb`. They are listed as not checked; the dependency versions in
  them are unknown.
- yarn v1 does not write workspace packages into `yarn.lock`: an action that
  depends on a sibling workspace package is listed as not checked for that
  package's dependencies (yarn Berry, pnpm, bun and npm workspaces are
  followed).
- Docker actions are listed, but their images are not checked.
- `uses:` is read line by line (block and flow style); a `uses:` line inside
  a `run:` script would be taken as one. YAML anchors and multi-line values
  are not understood (reported as errors). Expressions such as
  `${{ matrix.action }}` are reported as not checked.
- The repository's own actions (`./path`) are followed for the actions they
  use; their own npm dependencies are not audited (that is the job of the
  repository's own dependency scanning).
- The lockfile says what was installed when the bundle was built, if the
  bundle was built from that commit. `--confirm` reduces that uncertainty
  for packages with advisories: it searches only the files `action.yml` runs
  (not split chunks), and it says that a package is in the bundle, not which
  version of it.
- Private actions and actions on GitHub Enterprise Server are not read.

As a GitHub Action (it runs the npm package with `npx`, at the version given
by its `version` input; inputs are passed as environment variables, not into
the script):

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

This repository audits its own workflows weekly with the tool built from its
checkout: [.github/workflows/audit-actions.yml](.github/workflows/audit-actions.yml)
(most of its alerts come from `actions/attest`, which
`actions/attest-build-provenance` uses).

Why, who needs it, and what exists today: [docs/why.md](docs/why.md).

This project is developed and maintained by an AI coding agent at Rootweave.
