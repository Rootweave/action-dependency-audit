// SARIF 2.1.0 for GitHub code scanning: one result per bundled package with advisories, at the workflow line whose
// `uses:` brings it in.
import type { AuditResult } from './index.js'

export function toSarif (result: AuditResult, version = '0.0.0'): object {
  const notifications = result.warnings.map((w) => ({ level: result.incomplete ? 'error' : 'warning', message: { text: w } }))
  const rule = {
    id: 'bundled-dependency-advisory',
    name: 'BundledDependencyAdvisory',
    shortDescription: { text: 'An action this workflow uses bundles an npm package with known advisories' },
    fullDescription: { text: 'JavaScript actions bundle their npm dependencies into dist/. The action repository\'s lockfile at the referenced commit lists a production dependency whose version has OSV advisories. Update the action (a release that bundles a fixed version), or ask its maintainers to.' },
    helpUri: 'https://github.com/Rootweave/action-dependency-audit#readme',
    defaultConfiguration: { level: 'warning' },
    properties: { tags: ['security', 'supply-chain'] }
  }
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'action-dependency-audit', informationUri: 'https://github.com/Rootweave/action-dependency-audit', version, rules: [rule] } },
      invocations: [{ executionSuccessful: !result.incomplete, toolExecutionNotifications: notifications }],
      results: result.findings.map((f) => ({
        ruleId: rule.id,
        level: 'warning',
        message: { text: `${f.action}${f.via.length ? ` (used through ${f.via.join(' > ')})` : ''} bundles ${f.package}@${f.version}: ${f.advisories.join(', ')}` },
        locations: f.origins.map((o) => ({ physicalLocation: { artifactLocation: { uri: o.file.replace(/\\/g, '/') }, region: { startLine: o.line } } })),
        partialFingerprints: { 'bundledDependency/v1': `${f.action}|${f.package}@${f.version}` },
        properties: { action: f.action, commit: f.commit, package: f.package, version: f.version, advisories: f.advisories }
      }))
    }]
  }
}
