// SARIF 2.1.0 for GitHub code scanning: one result per bundled package with advisories, at the workflow line whose
// `uses:` brings it in. security-severity: GitHub's severity of the worst advisory, as a score (CRITICAL 9.5, HIGH 8.0,
// MODERATE 5.5, LOW 2.0), so that code scanning ranks the results.
import type { AuditResult } from './index.js'

export function toSarif (result: AuditResult, version = '0.0.0'): object {
  const notifications = [
    ...result.warnings.map((w) => ({ level: result.incomplete ? 'error' : 'warning', message: { text: w } })),
    // What the tool cannot check by design (Docker actions, no lockfile, expressions): shown, so that a clean result
    // is not read as "everything checked".
    ...result.unchecked.map((u) => ({ level: 'warning', message: { text: `${u.action}: ${u.reason}` } }))
  ]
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
        level: f.severity === 'CRITICAL' || f.severity === 'HIGH' ? 'error' : f.severity === 'LOW' ? 'note' : 'warning',
        message: { text: `${f.action}${f.via.length ? ` (used through ${f.via.join(' > ')})` : ''} bundles ${f.package}@${f.version}: ${f.advisories.join(', ')}` },
        locations: f.origins.map((o) => ({ physicalLocation: { artifactLocation: { uri: o.file.replace(/\\/g, '/') }, region: { startLine: o.line } } })),
        partialFingerprints: { 'bundledDependency/v1': `${f.action}|${f.package}@${f.version}` },
        properties: {
          action: f.action, commit: f.commit, package: f.package, version: f.version, advisories: f.advisories,
          ...(f.severity !== undefined ? { severity: f.severity, 'security-severity': ({ CRITICAL: '9.5', HIGH: '8.0', MODERATE: '5.5', LOW: '2.0' } as Record<string, string>)[f.severity] } : {})
        }
      }))
    }]
  }
}
