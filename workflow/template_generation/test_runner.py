import io
import json
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch

from workflow.template_generation import run


class RunnerTest(unittest.TestCase):
    """Transport doubles exercise the checkpoint and publication boundaries offline."""

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.directory = self.base / "run"
        self.source = self.base / "稿.txt"
        self.source.write_text("购买机会由场上搭档决定。", encoding="utf-8")
        self.output = self.base / "导出" / "话术.json"
        self.sidecar = self.output.with_name("话术-detail.json")
        self.calls = []
        self.bad = set()
        self.points = [
            {"id": pid, "source_refs": [{"quote": "场上搭档", "location": "第一句"}],
             "related_refs": [], "related_ids": [], "prerequisite": pid, "type": "联动", "knowledge": pid}
            for pid in ("甲", "乙")]
        self.barrier = threading.Barrier(2, timeout=10)
        replacements = (("prepare", self.prepare), ("forward", self.forward), ("assemble", self.assemble),
                        ("validate_phrase_drafts", self.validate_phrase_drafts))
        for key, function in replacements:
            mock = patch.object(run.nodes, key, function)
            mock.start()
            self.addCleanup(mock.stop)
        mock = patch.object(run.providers, "generate", self.generate)
        mock.start()
        self.addCleanup(mock.stop)

    def invoke(self, command, *args, expected=0):
        if command == "start":
            args = (self.source, "--output", self.output, "--model", "offline", *args)
        buf = io.StringIO()
        with redirect_stdout(buf), redirect_stderr(buf):
            code = run.main([command, "--run-dir", str(self.directory), *map(str, args)])
        self.assertEqual(expected, code, buf.getvalue())
        return buf.getvalue()

    @staticmethod
    def prepare(stage, source, point, previous):
        return json.dumps({"stage": stage, "point": point, "source": source, "previous": previous}, ensure_ascii=False)

    def generate(self, provider, model, prompt):
        args = json.JSONDecoder().raw_decode(prompt)[0]
        stage, point = args["stage"], args["point"]
        pid = point["id"] if point else None
        pair = (stage, pid)
        if "# 独立口播审读" not in prompt:
            self.calls.append(pair)
        if pair in self.bad:
            return "bad JSON"
        if stage == "identify":
            data = {"points": self.points}
        elif stage == "enrich":
            if self.calls.count(pair) == 1:
                self.barrier.wait()
            data = {"point_id": pid, "scope": "限定阵容", "knowledge": point["knowledge"]}
        elif stage == "events":
            data = {"point_id": pid, "events": [{"id": "buy", "event": "解释为何购买英雄", "expected": "说明联动"}]}
        elif stage == "conditions":
            data = {"point_id": pid, "conditions": [{
                "id": "partner", "event_id": "buy", "scope": {}, "expression": "我方.回合数 == 1",
                "lineup": args["previous"]["enrich"]["scope"], "reason": "第一回合有搭档",
                "limited": "第一回合", "not_limited": "后续商店", "expected": "介绍联动", "wording": "描述机会"}]}
        else:
            data = {"point_id": pid, "text": args["previous"]["conditions"]["conditions"][0]["lineup"],
                    "groups": [{"condition_id": "partner", "candidates": [{"id": "draft", "text": "可用话术"}],
                                "selected": ["draft"], "review": "审读", "writing": {
                        "limited": "第一回合", "not_limited": "后续商店", "expected": "介绍联动", "wording": "描述机会"}}]}
        return json.dumps(data, ensure_ascii=False)

    @staticmethod
    def validate_phrase_drafts(result, previous, *, allow_partial=False):
        return {row["condition_id"]: row for row in result["groups"]}

    @staticmethod
    def forward(stage, result, previous):
        if stage == "enrich" and result.get("scope") not in ("限定阵容", "已上场搭档"):
            raise ValueError("scope 无效")
        return result

    @staticmethod
    def assemble(branches):
        groups, links = [], {}
        for pid, branch in branches.items():
            gid, sid = "组" + pid, "句" + pid
            groups.append({"id": gid, "syntax_version": "0.4", "utterances": [
                {"id": sid, "text": branch["phrases"]["text"]}]})
            links[gid] = {sid: {"point_id": pid, "event_id": "buy", "condition_id": "partner"}}
        return {"schema_version": 3, "groups": groups}, links

    def revise(self, stage, data, pid=None, expected=0):
        path = self.base / "修订.json"
        run.save(path, data)
        args = ["--stage", stage, "--file", path]
        if pid:
            args.extend(["--point", pid])
        return self.invoke("revise", *args, expected=expected)

    def test_barrier_revisions_and_complete_trace(self):
        self.invoke("start", "--pause-after", "enrich")
        self.assertCountEqual(self.calls, [("identify", None), ("enrich", "甲"), ("enrich", "乙")])
        self.assertFalse(self.output.exists())
        invalid = self.revise("enrich", {"scope": "缺证据"}, "甲", expected=1)
        self.assertIn("scope 无效", invalid)
        self.revise("enrich", {"point_id": "甲", "scope": "已上场搭档", "knowledge": "解释搭档如何联动"}, "甲")
        self.invoke("resume")
        detail = run.read(self.sidecar)
        self.assertEqual(2, detail["schema_version"])
        self.assertNotIn("nodes", detail)
        self.assertEqual(detail["library_sha256"], run.digest(self.output.read_bytes()))
        group = detail["groups"]["组甲"]
        self.assertEqual(group["sentences"]["句甲"], "已上场搭档")
        self.assertEqual(set(group["prompt_ids"]), set(run.nodes.STAGES))
        self.assertEqual(detail["points"]["甲"]["knowledge"], "解释搭档如何联动")
        self.assertEqual(detail["library_name"], self.output.name)
        state = run.Run(self.directory)
        node = run.read(state.node_path("enrich", "甲"))
        self.assertEqual(node["selected_version"], "r2")
        self.assertEqual(json.loads(node["attempts"][0]["raw"])["scope"], "限定阵容")
        self.assertIn("scope", node["revisions"][0]["error"])
        downstream = run.read(state.node_path("events", "甲"))
        self.assertIn("已上场搭档", detail["prompts"][group["prompt_ids"]["events"]])
        self.assertEqual(downstream["input"]["versions"]["enrich:甲"], "r2")
        self.assertEqual(detail["groups"]["组乙"]["sentences"]["句乙"], "限定阵容")
        self.assertEqual(len(self.calls), 9)
        self.invoke("resume")
        self.assertEqual(len(self.calls), 9)

    def test_bad_model_output_does_not_hold_sibling_or_retry(self):
        self.bad.add(("conditions", "甲"))
        self.invoke("start")
        self.assertIn(("phrases", "乙"), self.calls)
        self.assertNotIn(("phrases", "甲"), self.calls)
        self.assertIn("conditions:甲", run.read(self.sidecar)["branch_errors"]["甲"])
        attempts = run.read(run.Run(self.directory).node_path("conditions", "甲"))["attempts"]
        self.assertEqual(len(attempts), 1)
        self.assertEqual(attempts[0]["raw"], "bad JSON")
        self.assertTrue(attempts[0]["error"])

    def test_node_config_routes_every_branch_and_survives_resume(self):
        config = self.base / "models.json"
        route = {"provider": "openai", "model": "self-hosted",
                 "base_url": "https://model.example/v1", "api_key_env": "PHRASES_KEY"}
        run.save(config, {"phrases": route})
        self.invoke("start", "--node-config", config, "--pause-after", "conditions")
        config.unlink()
        calls = {}

        def generate(provider, model, prompt, **options):
            info = json.JSONDecoder().raw_decode(prompt)[0]
            calls[(info["point"]["id"], "# 独立口播审读" in prompt)] = (provider, model, options)
            return self.generate(provider, model, prompt)

        with patch.object(run.providers, "generate", generate):
            self.invoke("resume")
        expected = ("openai", "self-hosted", {"base_url": "https://model.example/v1",
                                                "api_key_env": "PHRASES_KEY"})
        self.assertEqual(calls, {(pid, review): expected for pid in ("甲", "乙") for review in (False, True)})
        state = run.Run(self.directory)
        self.assertEqual(state.manifest["node_config"], {"phrases": route})
        self.assertEqual(run.read(state.node_path("identify", None))["attempts"][0]["provider"], "codex")
        self.assertEqual(run.read(state.node_path("phrases", "甲"))["attempts"][0]["model"], "self-hosted")

    def test_node_config_rejects_code_stages_before_start(self):
        config = self.base / "models.json"
        run.save(config, {"split": {"provider": "openai", "model": "self-hosted"}})
        self.assertIn("split", self.invoke("start", "--node-config", config, expected=1))
        self.assertFalse(self.directory.exists())
        self.assertFalse(self.calls)

    def test_revision_after_failed_model_reply_keeps_prompt(self):
        self.barrier = threading.Barrier(1)
        self.bad.add(("enrich", "甲"))
        self.invoke("start", "--pause-after", "enrich", expected=1)
        self.revise("enrich", {"point_id": "甲", "scope": "已上场搭档", "knowledge": "修订知识"}, "甲")
        self.invoke("resume")
        self.invoke("resume")
        trace = run.read(self.sidecar)
        group = trace["groups"]["组甲"]
        self.assertEqual(group["prompt_ids"]["enrich"], "enrich:甲/a1")
        self.assertEqual(trace["points"]["甲"]["knowledge"], "修订知识")

    def test_phrase_review_is_one_forward_step(self):
        self.invoke("start")
        self.assertEqual(self.calls.count(("phrases", "甲")), 1)
        self.assertEqual(self.calls.count(("phrases", "乙")), 1)
        state = run.Run(self.directory)
        attempts = run.read(state.node_path("phrases", "甲"))["attempts"]
        self.assertEqual(len(attempts), 1)
        self.assertIn("# 独立口播审读", attempts[0]["review_prompt"])
        self.assertIn("drafts", attempts[0])
        self.assertEqual(run.read(self.sidecar)["groups"]["组甲"]["prompt_ids"]["phrases"], "phrases:甲/a1")

    def test_failed_run_retains_pending_review_barrier_on_resume(self):
        self.bad.add(("identify", None))
        self.invoke("start", "--pause-after", "enrich", expected=1)
        self.bad.clear()
        self.invoke("resume")
        manifest = run.read(self.directory / "run.json")
        self.assertEqual(manifest["status"], "paused")
        self.assertEqual(manifest["checkpoint"]["stage"], "enrich")
        self.assertNotIn(("events", "甲"), self.calls)
        self.assertFalse(self.output.exists())
        self.invoke("resume")
        self.assertTrue(self.output.exists())

    def test_identify_revision_invalidates_only_changed_branch(self):
        self.invoke("start", "--pause-after", "conditions")
        self.points[0]["knowledge"] = "修订知识"
        self.points[0]["prerequisite"] = "修订前提"
        self.revise("identify", {"points": self.points})
        self.assertIn("识别结果已修订", self.revise("conditions", {}, "甲", expected=1))
        self.invoke("resume")
        for stage in ("enrich", "events", "conditions"):
            self.assertEqual(self.calls.count((stage, "甲")), 2)
            self.assertEqual(self.calls.count((stage, "乙")), 1)
        detail = run.read(self.sidecar)
        self.assertEqual(detail["groups"]["组甲"]["knowledge_list_id"], "r1")
        self.assertEqual(detail["groups"]["组乙"]["knowledge_list_id"], "a1")
        self.assertEqual(detail["knowledge_lists"]["r1"][0]["prerequisite"], "修订前提")
        self.assertEqual(detail["knowledge_lists"]["a1"][0]["prerequisite"], "甲")

    def test_provider_reply_wrappers_do_not_hide_prose_or_extra_objects(self):
        wrapped = '</think>\n```json\n{"point_id":"甲"}\n```'
        self.assertEqual(run.parse_reply(wrapped), {"point_id": "甲"})
        for invalid in [wrapped + "\n更多", "{} {}", "说明\n{}", '{"n":NaN}', '{"n":1e999}']:
            with self.assertRaises(ValueError):
                run.parse_reply(invalid)

    def test_resource_change_rechecks_selected_outputs(self):
        self.invoke("start", "--pause-after", "conditions")
        with patch.object(run, "resource_versions", return_value={"prompts/identify.md": "changed"}):
            self.invoke("resume")
        self.assertEqual(self.calls.count(("identify", None)), 2)
        self.assertEqual(len(run.read(self.directory / "run.json")["resource_versions"]), 2)
        identify = run.read(run.Run(self.directory).node_path("identify", None))
        self.assertEqual(identify["selected_version"], "a2")
        self.assertNotEqual(*(a["resource_version"] for a in identify["attempts"]))

    def test_publication_keeps_existing_pair(self):
        self.output.parent.mkdir()
        self.output.write_bytes(b"existing library")
        self.sidecar.write_bytes(b"existing detail")
        self.invoke("start", expected=1)
        self.assertEqual(self.output.read_bytes(), b"existing library")
        self.assertEqual(self.sidecar.read_bytes(), b"existing detail")

    def test_batch_is_readable_while_later_branch_is_running(self):
        visible = threading.Event()
        seen = []
        write = run.write_bytes

        def generate(provider, model, prompt):
            info = json.JSONDecoder().raw_decode(prompt)[0]
            if info["stage"] == "events" and info["point"]["id"] == "乙":
                self.assertTrue(visible.wait(2), "首批结果应在后续分支结束前可读")
                seen.extend(group["id"] for group in run.read(self.output)["groups"])
                self.assertEqual(run.read(self.sidecar)["library_sha256"], run.digest(self.output.read_bytes()))
            return self.generate(provider, model, prompt)

        def publish(path, data, *, exclusive=False):
            write(path, data, exclusive=exclusive)
            if path == self.output:
                visible.set()

        with patch.object(run, "BATCH_SECONDS", 0), \
             patch.object(run.providers, "generate", generate), patch.object(run, "write_bytes", publish):
            output = self.invoke("start")
        self.assertEqual(seen, ["组甲"])
        self.assertEqual([g["id"] for g in run.read(self.output)["groups"]], ["组甲", "组乙"])
        self.assertEqual(set(self.output.parent.iterdir()), {self.output, self.sidecar})
        for stage in run.STAGES:
            self.assertIn(stage, output)
        self.assertIn("已写出 2 组", output)

    def test_interrupted_increment_recovers_with_previous_groups(self):
        visible = threading.Event()
        write = run.write_bytes

        def generate(provider, model, prompt):
            info = json.JSONDecoder().raw_decode(prompt)[0]
            if info["stage"] == "events" and info["point"]["id"] == "乙":
                self.assertTrue(visible.wait(2), "首批结果应先写出")
            return self.generate(provider, model, prompt)

        def interrupt(path, data, *, exclusive=False):
            if path == self.output and visible.is_set():
                raise OSError("模拟增量写入中断")
            write(path, data, exclusive=exclusive)
            if path == self.output:
                visible.set()

        with patch.object(run, "BATCH_GROUPS", 1), \
             patch.object(run.providers, "generate", generate), patch.object(run, "write_bytes", interrupt):
            self.invoke("start", expected=1)
        self.assertEqual([g["id"] for g in run.read(self.output)["groups"]], ["组甲"])
        calls = list(self.calls)
        self.invoke("resume")
        self.assertEqual(self.calls, calls)
        self.assertEqual([g["id"] for g in run.read(self.output)["groups"]], ["组甲", "组乙"])
        self.assertEqual(run.read(self.sidecar)["library_sha256"], run.digest(self.output.read_bytes()))

    def test_interrupted_pair_publication_recovers_without_more_model_calls(self):
        write = run.write_bytes

        def interrupt(path, data, *, exclusive=False):
            if path == self.output and exclusive:
                raise OSError("模拟发布中断")
            write(path, data, exclusive=exclusive)

        with patch.object(run, "write_bytes", interrupt):
            self.invoke("start", expected=1)
        self.assertTrue(self.sidecar.exists())
        self.assertFalse(self.output.exists())
        calls = list(self.calls)
        with patch.object(run, "resource_versions", return_value={"prompts/identify.md": "changed"}):
            self.invoke("resume")
        self.assertEqual(self.calls, calls)
        self.assertEqual(run.read(self.sidecar)["library_sha256"], run.digest(self.output.read_bytes()))


if __name__ == "__main__":
    unittest.main()
