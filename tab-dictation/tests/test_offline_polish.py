"""No live Ollama, network traffic, model loads or private transcripts."""
import json
import unittest
from unittest.mock import Mock, patch

from offline_polish import MIB, MODELS, available_models, suggest

BODY = {"text": "你好", "context": ["你好"], "history": [{"user": "go", "assistant": "Go."}]}
BIG, SMALL = "qwen3.5:4b", "qwen3.5:2b"


def sample():
    return 8192 * MIB, 8192 * MIB, None


def tag(name, size=2600):
    return {"name": name, "model": name, "size": size * MIB, "digest": "a" * 64,
            "details": {"format": "gguf", "family": MODELS[name]}}


def info(name):
    return {"details": tag(name)["details"], "capabilities": ["completion", "thinking"]}


def chat(name):
    return {"done": True, "model": name, "message": {"role": "assistant",
            "content": json.dumps({"text": "你好。"}), "thinking": "never return this"}}


class LocalTests(unittest.TestCase):
    def setUp(self):
        self.conn = self.enterContext(patch("offline_polish.http.client.HTTPConnection"))
        self.conn.return_value.getresponse.side_effect = self.respond
        self.responses = []

    def respond(self):
        body = self.responses.pop(0)
        response = Mock(status=200)
        response.read.return_value = json.dumps(body).encode()
        return response

    @property
    def calls(self):
        return self.conn.return_value.request.call_args_list

    def test_local_only_exact_preference_and_bounded_request(self):
        self.responses = [{"models": [tag(SMALL), tag(BIG)]}, info(BIG), chat(BIG)]
        self.assertEqual(suggest(BODY, sample), {"text": "你好。", "model": BIG})
        self.assertEqual([c.args[:2] for c in self.calls],
                         [("GET", "/api/tags"), ("POST", "/api/show"), ("POST", "/api/chat")])
        self.assertTrue(all(c.args == ("127.0.0.1", 11434) for c in self.conn.call_args_list))
        self.assertEqual(json.loads(self.calls[1].args[2]), {"model": BIG})
        request = json.loads(self.calls[-1].args[2])
        self.assertFalse(request["think"])
        self.assertFalse(request["stream"])
        self.assertEqual(request["keep_alive"], 0)
        self.assertEqual(json.loads(request["messages"][1]["content"]), BODY)
        self.assertEqual(self.conn.return_value.close.call_count, 3)

    def test_auto_only_uses_checked_local_models(self):
        self.responses = [{"models": [tag(BIG), tag(SMALL)]}, info(SMALL), chat(SMALL)]
        self.assertEqual(suggest({**BODY, "models": [SMALL]}, sample)["model"], SMALL)
        self.assertEqual(json.loads(self.calls[1].args[2]), {"model": SMALL})
        for invalid in ([], ["cloud"], SMALL, [1]):
            self.assertIn("error", suggest({**BODY, "models": invalid}, sample))
        self.assertEqual(len(self.calls), 3)

    def test_no_chat_for_remote_or_untrusted_metadata(self):
        for model in [{**tag(BIG), "remote_host": "cloud"}, {**tag(BIG), "name": BIG+"-cloud"},
                      {**tag(BIG), "model": "other"}, tag(BIG, 1)]:
            self.responses = [{"models": [model]}]
            self.assertEqual(suggest(BODY, sample), {"error": "unavailable"})
        for model in [{**info(BIG), "remote_model": "cloud"}, {**info(BIG), "capabilities": []},
                      {**info(BIG), "details": {"format": "gguf", "family": "other"}}]:
            self.responses = [{"models": [tag(BIG)]}, model]
            self.assertEqual(suggest(BODY, sample), {"error": "unavailable"})
        self.assertFalse(any(c.args[1] == "/api/chat" for c in self.calls))

    def test_memory_rechecked_and_smaller_model_preferred_to_unsafe_load(self):
        for reading in [(None, None, None), (128, 99999, None), (8192*MIB, 256*MIB, None)]:
            self.assertEqual(suggest(BODY, lambda: reading), {"error": "memory"})
        self.conn.assert_not_called()
        self.responses = [{"models": [tag(BIG), tag(SMALL, 1300)]}, info(SMALL), chat(SMALL)]
        self.assertEqual(suggest(BODY, lambda: (4500*MIB, 5000*MIB, None))["model"], SMALL)
        self.responses = [{"models": [tag(BIG)]}, info(BIG)]
        self.assertEqual(suggest(BODY, Mock(side_effect=[sample(), sample(), (100, 100, None)])),
                         {"error": "memory"})
        self.assertEqual(self.calls[-1].args[1], "/api/show")

    def test_redirect_network_failure_and_unsafe_response(self):
        self.conn.return_value.getresponse.side_effect = [Mock(status=307), TimeoutError()]
        for _ in range(2):
            self.assertEqual(suggest(BODY, sample), {"error": "unavailable"})
        self.conn.return_value.getresponse.side_effect = self.respond
        for result in [{**chat(BIG), "done_reason": "length"}, {**chat(BIG), "model": "wrong"},
                       {**chat(BIG), "message": {"role": "assistant", "content": '{"text":"<think>"}'}},
                       {**chat(BIG), "message": {"role": "assistant", "tool_calls": ["untrusted"]}}]:
            self.responses = [{"models": [tag(BIG)]}, info(BIG), result]
            self.assertEqual(suggest(BODY, sample), {"error": "unavailable"})

    def test_invalid_body_never_sent(self):
        for body in [{**BODY, "token": "ignored"}, {**BODY, "text": "x"*513},
                     {**BODY, "history": [{"instruction": "untrusted"}]}, {**BODY, "context": [42]}]:
            self.assertEqual(suggest(body, sample), {"error": "unavailable"})
        self.conn.assert_not_called()

    def test_model_listing_only_reads_valid_installed_tags(self):
        self.responses = [{"models": [tag(SMALL, 1300), tag(BIG), tag(SMALL, 1300), None,
                                      {**tag("qwen3:4b"), "cloud": True},
                                      {**tag("qwen3:1.7b"), "digest": 42},
                                      {**tag("qwen3:0.6b"), "model": "other"},
                                      {**tag(BIG), "name": "qwen3.5:latest"}]}]
        self.assertEqual(available_models(), [{"name": BIG, "size": 2600*MIB},
                                              {"name": SMALL, "size": 1300*MIB}])
        self.assertEqual([c.args[:2] for c in self.calls], [("GET", "/api/tags")])
        self.conn.return_value.getresponse.side_effect = TimeoutError()
        self.assertEqual(available_models(), [])

    def test_explicit_model_never_falls_back(self):
        tags = {"models": [tag(BIG), tag(SMALL, 1300)]}
        self.responses = [tags, {"models": [tag(SMALL)]}, tags, info(SMALL), chat(SMALL)]
        self.assertEqual(suggest({**BODY, "model": BIG}, lambda: (4500*MIB, 5000*MIB, None)),
                         {"error": "memory"})
        self.assertEqual(suggest({**BODY, "model": BIG}, sample), {"error": "unavailable"})
        self.assertEqual(suggest({**BODY, "model": SMALL}, sample)["model"], SMALL)
        self.assertEqual([json.loads(c.args[2])["model"] for c in self.calls if c.args[0] == "POST"],
                         [SMALL, SMALL])

    def test_recent_and_context_are_bounded_without_mutating_input(self):
        for extra in [{"model": "qwen3:cloud"}, {"model": None}, {"recent": ["x"]*5},
                      {"recent": ["x"*257]}, {"recent": "x"}, {"context": ["x"]*33}]:
            self.assertEqual(suggest({**BODY, **extra}, sample), {"error": "unavailable"})
        self.conn.assert_not_called()
        for size in [1, 32]:
            self.responses = [{"models": [tag(BIG)]}, info(BIG), chat(BIG)]
            body = {**BODY, "model": "auto", "context": ["词"*size]*32,
                    "recent": [str(i)+"页"*(size*7) for i in range(4)]}
            self.assertEqual(suggest(body, sample)["model"], BIG)
            content = json.loads(self.calls[-1].args[2])["messages"][1]["content"]
            request = json.loads(content)
            self.assertLessEqual(len(content.encode()), 2700)
            self.assertEqual(request["text"], BODY["text"])
            self.assertEqual(request["recent"][-1], body["recent"][-1])
            self.assertEqual(len(body["context"]), 32)
            self.assertEqual(len(body["recent"]), 4)
            if size == 1:
                self.assertEqual(request["context"], body["context"])
                self.assertEqual(request["recent"], body["recent"])
