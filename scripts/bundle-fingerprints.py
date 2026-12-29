"""Is each production dependency of an action's lockfile present in its committed dist bundle? Presence: at least two
of the package's distinctive string literals (>= 24 characters, from its npm tarball's .js files) occur in the bundle.
Usage: python3 fp.py OWNER/REPO REF"""
import io, json, re, sys, tarfile, urllib.request, subprocess
repo, ref = sys.argv[1], sys.argv[2]
def get(u):
    try:
        with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent":"research"}), timeout=60) as r: return r.read()
    except Exception: return None
sha = subprocess.run(["gh","api",f"repos/{repo}/commits/{ref}","-q",".sha"],capture_output=True,text=True).stdout.strip()
lock = json.loads(get(f"https://raw.githubusercontent.com/{repo}/{sha}/package-lock.json"))
yml = (get(f"https://raw.githubusercontent.com/{repo}/{sha}/action.yml") or b"").decode()
mains = re.findall(r"^\s*(?:main|pre|post):\s*['\"]?([^'\"\s]+)", yml, re.M)
bundle = "".join((get(f"https://raw.githubusercontent.com/{repo}/{sha}/{m}") or b"").decode("utf-8","replace") for m in mains)
deps = sorted({(k.split("node_modules/")[-1], v["version"]) for k,v in lock["packages"].items() if k.startswith("node_modules/") and not v.get("dev") and not v.get("devOptional") and v.get("version")})
present = absent = unknown = 0; rows = []
for name, ver in deps:
    meta = get(f"https://registry.npmjs.org/{name.replace('/','%2F')}/{ver}")
    if not meta: unknown += 1; continue
    tgz = get(json.loads(meta)["dist"]["tarball"])
    lits = set()
    with tarfile.open(fileobj=io.BytesIO(tgz)) as t:
        for m in t.getmembers():
            if m.isfile() and re.search(r"\.(c|m)?js$", m.name) and m.size < 2_000_000 and "/test" not in m.name:
                txt = t.extractfile(m).read().decode("utf-8","replace")
                lits |= {x for x in re.findall(r"'([^'\\\n]{24,120})'|\"([^\"\\\n]{24,120})\"", txt) for x in x if x}
    lits = {l for l in lits if not re.fullmatch(r"[\w./:-]+", l) or " " in l}  # prose-like strings
    if not lits: unknown += 1; rows.append((name, ver, "no literals")); continue
    hits = sum(1 for l in lits if l in bundle)
    ok = hits >= min(2, len(lits))
    present += ok; absent += not ok
    rows.append((name, ver, f"{hits}/{len(lits)}"))
print(repo, ref, sha[:10], "bundle", len(bundle), "bytes; deps", len(deps), "present", present, "absent", absent, "unknown", unknown)
for r in rows: print("  ", *r)
