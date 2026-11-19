"""Keep one published release and the newest workflow/cache generation.

Dry-run by default. Tokens stay in the environment; only repository object IDs
and counts are printed. Run from the trusted default branch, never PR code.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

REPOSITORY = "OAO11/MyGateway"
CLEANUP_WORKFLOW = "Repository Retention"


class GitHub:
    def __init__(self, token, repository=REPOSITORY):
        if repository != REPOSITORY:
            raise ValueError("Unexpected repository; refusing cleanup")
        self.base = "https://api.github.com/repos/" + repository
        self.headers = {"Authorization": "Bearer " + token,
                        "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28",
                        "User-Agent": "MyGateway-retention"}

    def request(self, path, method="GET"):
        request = urllib.request.Request(self.base + path, headers=self.headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=40) as response:
                raw = response.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as error:
            if method == "DELETE" and error.code == 404:
                return None  # Another authorized cleanup already removed it.
            raise RuntimeError(f"GitHub {method} {path}: HTTP {error.code}") from None

    def pages(self, path, key=None):
        result = []
        for page in range(1, 1001):
            data = self.request(f"{path}?per_page=100&page={page}")
            rows = data[key] if key else data
            result.extend(rows)
            if len(rows) < 100:
                return result
        raise RuntimeError("Pagination limit exceeded; refusing partial cleanup")

    def snapshot(self):
        return {"latest": self.request("/releases/latest"),
                "releases": self.pages("/releases"),
                "runs": self.pages("/actions/runs", "workflow_runs"),
                "caches": self.pages("/actions/caches", "actions_caches"),
                "artifacts": self.pages("/actions/artifacts", "artifacts")}


def newest(rows):
    return max(rows, key=lambda row: (row.get("created_at", ""), row["id"]))


def plan_cleanup(snapshot):
    latest = snapshot["latest"]
    match = re.fullmatch(r"v(\d+\.\d+\.\d+)", latest["tag_name"])
    if not match or latest["draft"] or latest["prerelease"]:
        raise ValueError("A stable versioned release is required")
    version = match[1]
    expected = {f"My-Gateway-Setup-{version}-win-x64.exe",
                f"My-Gateway-Update-{version}-win-x64.zip", "latest.json", "SHA256SUMS.txt"}
    assets = {a["name"] for a in latest["assets"] if a["size"] > 0 and a.get("state", "uploaded") == "uploaded"}
    if not expected.issubset(assets):
        raise ValueError("Latest release is incomplete; retaining all history")
    if latest["id"] not in {r["id"] for r in snapshot["releases"]}:
        raise ValueError("Release changed during inventory; retry cleanup")
    active = [r for r in snapshot["runs"] if r["status"] != "completed" and r["name"] != CLEANUP_WORKFLOW]
    if active:
        return {"release": latest["tag_name"], "release_id": latest["id"],
                "deferred": [r["id"] for r in active], "delete": []}

    # Keep the newest record for each workflow, plus any currently active runs.
    workflows = {}
    for run in snapshot["runs"]:
        workflows.setdefault(run["workflow_id"], []).append(run)
    keep_runs = {newest(rows)["id"] for rows in workflows.values()}
    keep_runs.update(r["id"] for r in snapshot["runs"] if r["status"] != "completed")

    # One Go cache and one npm cache. Prefer main for identical keys so the next
    # version can restore them; obsolete tag/PR caches are not carried forward.
    families = {}
    for cache in snapshot["caches"]:
        if cache["ref"] not in {"refs/heads/main", "refs/tags/" + latest["tag_name"]}:
            continue
        family = "go" if cache["key"].startswith("setup-go-") else "npm" if cache["key"].startswith("node-cache-") else None
        if family:
            families.setdefault(family, []).append(cache)
    keep_caches = set()
    for rows in families.values():
        latest_cache = newest(rows)
        candidates = [c for c in rows if c["key"] == latest_cache["key"]]
        main = [c for c in candidates if c["ref"] == "refs/heads/main"]
        keep_caches.add(newest(main or candidates)["id"])

    deletions = []
    for release in snapshot["releases"]:
        # Local Windows uploads assets to a draft while the previous release is still latest.
        if release["id"] != latest["id"] and not release.get("draft"):
            deletions.append(f"/releases/{release['id']}")
    for artifact in snapshot["artifacts"]:
        if (artifact.get("workflow_run") or {}).get("id") not in keep_runs:
            deletions.append(f"/actions/artifacts/{artifact['id']}")
    for run in snapshot["runs"]:
        if run["id"] not in keep_runs:
            deletions.append(f"/actions/runs/{run['id']}")
    for cache in snapshot["caches"]:
        if cache["id"] not in keep_caches:
            deletions.append(f"/actions/caches/{cache['id']}")
    return {"release": latest["tag_name"], "release_id": latest["id"],
            "keep_runs": sorted(keep_runs), "keep_caches": sorted(keep_caches),
            "deferred": [], "delete": deletions}


def apply_plan(api, plan):
    for path in plan["delete"]:
        # A new publication supersedes the whole inventory, including cache refs.
        if api.request("/releases/latest")["id"] != plan["release_id"]:
            raise RuntimeError("Latest release changed; stopping cleanup")
        if path.startswith("/actions/runs/"):
            run = api.request(path)
            if run["status"] != "completed":
                raise RuntimeError("Workflow became active; stopping cleanup")
        print("DELETE", path, flush=True)
        api.request(path, "DELETE")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not token:
        raise RuntimeError("GH_TOKEN or GITHUB_TOKEN is required")
    api = GitHub(token, os.environ.get("GITHUB_REPOSITORY", REPOSITORY))
    plan = plan_cleanup(api.snapshot())
    print(json.dumps(plan, indent=2), flush=True)
    if args.apply and not plan["deferred"]:
        apply_plan(api, plan)
        after = plan_cleanup(api.snapshot())
        if not after["deferred"] and after["delete"]:
            raise RuntimeError("New obsolete records appeared; run cleanup again")
        print("Retention verified:", json.dumps(after), flush=True)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as file:
            file.write(f"Retained release: {plan['release']}. Planned deletions: {len(plan['delete'])}. "
                       f"Apply: {args.apply}. Active runs deferred: {plan['deferred']}.\n")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, ValueError, urllib.error.URLError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
