import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("retention", Path(__file__).parents[1] / "github-retention.py")
retention = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retention)


def release(identifier, version):
    return {"id": identifier, "tag_name": "v" + version, "draft": False, "prerelease": False,
            "assets": [{"name": name, "size": 10, "state": "uploaded"} for name in
                       [f"My-Gateway-Setup-{version}-win-x64.exe", f"My-Gateway-Update-{version}-win-x64.zip", "latest.json", "SHA256SUMS.txt"]]}


def run(identifier, workflow, name="Validate", status="completed"):
    return {"id": identifier, "workflow_id": workflow, "name": name, "status": status, "created_at": "2026-11-11"}


def cache(identifier, key, ref="refs/heads/main"):
    return {"id": identifier, "key": key, "ref": ref, "created_at": "2026-11-11"}


def snapshot():
    latest = release(2, "0.4.25")
    return {"latest": latest, "releases": [latest, release(1, "0.4.24")],
            "runs": [run(20, 1), run(10, 1), run(30, 2, "Windows Setup Release"),
                     run(40, 3, retention.CLEANUP_WORKFLOW, "in_progress"), run(35, 3, retention.CLEANUP_WORKFLOW)],
            "caches": [cache(1, "setup-go-old"), cache(2, "setup-go-current"),
                       cache(3, "node-cache-current"), cache(4, "node-cache-current", "refs/tags/v0.4.25"),
                       cache(5, "node-cache-legacy", "refs/tags/v0.4.24")],
            "artifacts": [{"id": 1, "workflow_run": {"id": 10}}, {"id": 2, "workflow_run": {"id": 30}}]}


class RetentionTests(unittest.TestCase):
    def test_does_not_delete_an_in_progress_local_release(self):
        data = snapshot()
        data["releases"].append(dict(release(3, "0.4.26"), draft=True, assets=[]))
        self.assertNotIn("/releases/3", retention.plan_cleanup(data)["delete"])

    def test_keeps_current_release_and_latest_run_per_workflow(self):
        plan = retention.plan_cleanup(snapshot())
        self.assertEqual(plan["keep_runs"], [20, 30, 40])
        self.assertEqual(plan["keep_caches"], [2, 3])
        self.assertEqual(set(plan["delete"]), {"/releases/1", "/actions/runs/10", "/actions/runs/35",
                                             "/actions/artifacts/1", "/actions/caches/1", "/actions/caches/4", "/actions/caches/5"})

    def test_does_not_change_inventory(self):
        data = snapshot()
        original = copy.deepcopy(data)
        retention.plan_cleanup(data)
        self.assertEqual(data, original)

    def test_waits_for_running_or_queued_build(self):
        for state in ["in_progress", "queued", "waiting"]:
            data = snapshot()
            data["runs"].append(run(50, 2, "Windows Setup Release", state))
            plan = retention.plan_cleanup(data)
            self.assertEqual(plan["delete"], [])
            self.assertEqual(plan["deferred"], [50])

    def test_preserves_every_active_cleanup_run(self):
        data = snapshot()
        data["runs"].append(run(50, 3, retention.CLEANUP_WORKFLOW, "queued"))
        plan = retention.plan_cleanup(data)
        self.assertIn(40, plan["keep_runs"])
        self.assertIn(50, plan["keep_runs"])

    def test_incomplete_release_prevents_all_deletions(self):
        for field in ["missing", "empty", "uploading", "draft", "prerelease"]:
            data = snapshot()
            if field == "missing": data["latest"]["assets"].pop()
            elif field == "empty": data["latest"]["assets"][0]["size"] = 0
            elif field == "uploading": data["latest"]["assets"][0]["state"] = "new"
            else: data["latest"][field] = True
            with self.assertRaises(ValueError): retention.plan_cleanup(data)

    def test_new_key_wins_over_recently_used_old_key(self):
        data = snapshot()
        data["caches"] = [cache(1, "setup-go-current"), cache(2, "setup-go-new", "refs/tags/v0.4.25")]
        data["caches"][0]["last_accessed_at"] = "2099-01-01"
        self.assertEqual(retention.plan_cleanup(data)["keep_caches"], [2])

    def test_empty_inventory_is_supported(self):
        data = snapshot()
        for key in ["runs", "caches", "artifacts"]: data[key] = []
        self.assertEqual(retention.plan_cleanup(data)["delete"], ["/releases/1"])

    def test_new_release_aborts_deletion(self):
        class API:
            def request(self, path, method="GET"):
                if method == "DELETE": raise AssertionError("must not delete")
                return {"id": 99}
        with self.assertRaisesRegex(RuntimeError, "release changed"):
            retention.apply_plan(API(), retention.plan_cleanup(snapshot()))

    def test_restarted_run_aborts_deletion(self):
        class API:
            def request(self, path, method="GET"):
                if method == "DELETE": raise AssertionError("must not delete")
                return {"id": 2} if path == "/releases/latest" else {"status": "in_progress"}
        with self.assertRaisesRegex(RuntimeError, "became active"):
            retention.apply_plan(API(), {"release_id": 2, "delete": ["/actions/runs/10"]})

    def test_pagination_collects_every_page_before_deleting(self):
        class API(retention.GitHub):
            def request(self, path, method="GET"):
                page = int(path.rsplit("=", 1)[1])
                return {"items": list(range(100)) if page == 1 else [100]}
        self.assertEqual(API("unused").pages("/actions/runs", "items"), list(range(101)))

    def test_repository_scope_is_fixed(self):
        with self.assertRaises(ValueError): retention.GitHub("unused", "other/repository")


if __name__ == "__main__":
    unittest.main()
