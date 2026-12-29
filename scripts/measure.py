"""For popular JavaScript GitHub Actions at their latest release tag: the production npm dependencies in the action
repo's package-lock.json (what ncc/webpack bundle into dist/) and their OSV advisories.
Usage: python3 -I measure.py OUT.jsonl OWNER/REPO..."""
import json, subprocess, sys, urllib.request

def get(u):
    try:
        with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "research"}), timeout=60) as r:
            return r.read()
    except Exception:
        return None

out = open(sys.argv[1], "w")
for repo in sys.argv[2:]:
    tag = subprocess.run(["gh", "api", f"repos/{repo}/releases/latest", "-q", ".tag_name"], capture_output=True, text=True).stdout.strip()
    if not tag:
        out.write(json.dumps({"repo": repo, "error": "no release"}) + "\n"); continue
    action = get(f"https://raw.githubusercontent.com/{repo}/{tag}/action.yml") or get(f"https://raw.githubusercontent.com/{repo}/{tag}/action.yaml") or b""
    runs = "node" if b"using: 'node" in action or b'using: "node' in action or b"using: node" in action else "other"
    lock = get(f"https://raw.githubusercontent.com/{repo}/{tag}/package-lock.json")
    if not lock:
        out.write(json.dumps({"repo": repo, "tag": tag, "runs": runs, "error": "no package-lock.json"}) + "\n"); continue
    pk = json.loads(lock).get("packages", {})
    deps = sorted({(k.split("node_modules/")[-1], v["version"]) for k, v in pk.items() if k.startswith("node_modules/") and not v.get("dev") and not v.get("devOptional") and v.get("version")})
    vulns = []
    for i in range(0, len(deps), 500):
        chunk = deps[i:i + 500]
        q = {"queries": [{"package": {"name": n, "ecosystem": "npm"}, "version": v} for n, v in chunk]}
        res = json.loads(urllib.request.urlopen(urllib.request.Request("https://api.osv.dev/v1/querybatch", data=json.dumps(q).encode(), headers={"Content-Type": "application/json"}), timeout=120).read())
        vulns += [{"package": chunk[j][0], "version": chunk[j][1], "ids": [x["id"] for x in r.get("vulns", [])]} for j, r in enumerate(res.get("results", [])) if r.get("vulns")]
    out.write(json.dumps({"repo": repo, "tag": tag, "runs": runs, "production_deps": len(deps), "vulnerable": vulns}) + "\n")
    out.flush()
    print(repo, tag, runs, len(deps), len(vulns), [v["package"] + "@" + v["version"] for v in vulns][:5], file=sys.stderr)
