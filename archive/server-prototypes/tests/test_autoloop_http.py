import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from super_agent.autoloop import AdapterError, TransportOutcomeUnknown
from super_agent.autoloop_http import EventsHTTPTransport, HTTPRejected, _RejectRedirects


class FakeResponse(io.BytesIO):
    def __init__(self, data, status=200, url="http://127.0.0.1:8080/v1/events"):
        super().__init__(data)
        self.status = status
        self.url = url

    def geturl(self):
        return self.url


class FakeOpener:
    def __init__(self, data=None, status=200, error=None, url=None):
        self.data = data if data is not None else b'{"event":34,"duplicate":false,"routed":["review"]}'
        self.status, self.error, self.url = status, error, url
        self.calls = []

    def open(self, request, timeout):
        self.calls.append((request, timeout))
        if self.error:
            raise self.error
        args = {"url": self.url} if self.url else {}
        return FakeResponse(self.data, self.status, **args)


class EventsHTTPTests(unittest.TestCase):
    def event(self, **patches):
        return {"id": "stable:1", "type": "review.requested", "hops": 3, **patches}

    def client(self, opener, **kwargs):
        return EventsHTTPTransport(token="fake-token", enabled=True, opener=opener, **kwargs)

    def test_disabled_by_default_and_missing_token(self):
        fake = FakeOpener()
        for client in (EventsHTTPTransport(opener=fake, token="fake-token"),
                       EventsHTTPTransport(opener=fake, enabled=True)):
            with self.assertRaises(AdapterError):
                client.submit_event(self.event())
        self.assertEqual(fake.calls, [])

    def test_exact_wire_fields_and_hops_not_reset(self):
        fake = FakeOpener()
        receipt = self.client(fake).submit_event(self.event(summary="资料"))
        request, timeout = fake.calls[0]
        self.assertEqual(request.full_url, "http://127.0.0.1:8080/v1/events")
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.get_header("Authorization"), "Bearer fake-token")
        self.assertEqual(json.loads(request.data), self.event(summary="资料"))
        self.assertEqual(timeout, 10)
        self.assertEqual(receipt.disposition, "accepted")
        self.assertFalse(receipt.execution_verified)
        self.assertFalse(hasattr(receipt, "hop_count"))
        self.assertFalse(hasattr(receipt, "trace_id"))

    def test_duplicate_and_unrouted_are_distinct(self):
        for duplicate, routed, disposition in ((True, ["review"], "duplicate"),
                                               (True, [], "duplicate"), (False, [], "unrouted")):
            fake = FakeOpener(json.dumps(dict(event=5, duplicate=duplicate, routed=routed)).encode())
            receipt = self.client(fake).submit_event(self.event())
            self.assertEqual(receipt.disposition, disposition)
            self.assertEqual(receipt.routed, tuple(routed))
            self.assertEqual(receipt.duplicate, duplicate)

    def test_loopback_only(self):
        for url in ("https://127.0.0.1", "http://example.com", "http://127.0.0.2",
                    "http://127.0.0.1.evil", "http://2130706433", "http://user@localhost",
                    "http://localhost/path", "http://localhost?x=y", "http://localhost#x",
                    "http://localhost?", "http://localhost#", "http://localhost:0",
                    "http://localhost:99999", "http://localhost\n", "file:///tmp/x"):
            with self.subTest(url=url), self.assertRaises(AdapterError):
                EventsHTTPTransport(url)

    def test_localhost_pinned_and_ipv6(self):
        for url, expected in (("http://localhost:8080/", "http://127.0.0.1:8080/v1/events"),
                              ("http://[::1]:8080", "http://[::1]:8080/v1/events")):
            fake = FakeOpener(url=expected)
            self.client(fake, base_url=url).submit_event(self.event())
            self.assertEqual(fake.calls[0][0].full_url, expected)

    def test_no_redirect_following(self):
        self.assertIsNone(_RejectRedirects().redirect_request(None, None, 302, "", {}, "http://evil"))
        for fake in (FakeOpener(status=302), FakeOpener(url="http://evil/v1/events"),
                     FakeOpener(error=HTTPError("http://localhost", 307, "secret", {}, None))):
            with self.assertRaises(TransportOutcomeUnknown):
                self.client(fake).submit_event(self.event())
            self.assertEqual(len(fake.calls), 1)

    def test_default_opener_disables_proxy_and_redirect(self):
        fake = FakeOpener()
        with patch("super_agent.autoloop_http.build_opener", return_value=fake) as build:
            self.client(None).submit_event(self.event())
        self.assertEqual(build.call_args.args[0].proxies, {})
        self.assertIsInstance(build.call_args.args[1], _RejectRedirects)

    def test_uncertain_failures_not_retried_or_leaked(self):
        for error in (TimeoutError("fake-token"), OSError("fake-token"),
                      HTTPError("http://localhost", 500, "fake-token", {}, None)):
            fake = FakeOpener(error=error)
            with self.assertRaises(TransportOutcomeUnknown) as caught:
                self.client(fake).submit_event(self.event())
            self.assertNotIn("fake-token", str(caught.exception))
            self.assertTrue(caught.exception.__suppress_context__)
            self.assertEqual(len(fake.calls), 1)

    def test_http_rejection_preserves_status_only(self):
        for fake in (FakeOpener(status=401),
                     FakeOpener(error=HTTPError("http://localhost", 401, "fake-token", {}, None))):
            with self.assertRaises(HTTPRejected) as caught:
                self.client(fake).submit_event(self.event())
            self.assertEqual(caught.exception.status, 401)
            self.assertNotIn("fake-token", str(caught.exception))

    def test_http_error_without_fp_or_broken_close_keeps_http_mapping(self):
        for status, expected in ((401, HTTPRejected), (307, TransportOutcomeUnknown), (500, TransportOutcomeUnknown)):
            with self.subTest(status=status):
                fake = FakeOpener(error=HTTPError("http://localhost", status, "secret", {}, None))
                with self.assertRaises(expected) as caught:
                    self.client(fake).submit_event(self.event())
                self.assertNotIn("secret", str(caught.exception))
                self.assertEqual(len(fake.calls), 1)

        class BrokenCloseHTTPError(HTTPError):
            def close(self):
                raise OSError("close failed with fake-token")

        with self.assertRaises(HTTPRejected) as caught:
            self.client(FakeOpener(error=BrokenCloseHTTPError("http://localhost", 403, "s", {}, None))).submit_event(self.event())
        self.assertEqual(caught.exception.status, 403)
        self.assertNotIn("fake-token", str(caught.exception))

    def test_malformed_responses_are_unknown(self):
        for body in (b"bad", b"[]", b"{}", b'x'*65537,
                     b'{"event":true,"duplicate":false,"routed":[]}',
                     b'{"event":1,"duplicate":"false","routed":[]}',
                     b'{"event":1,"duplicate":false,"routed":"review"}',
                     b'{"event":1,"duplicate":false,"routed":[1]}',
                     b'{"event":1,"event":2,"duplicate":false,"routed":[]}'):
            fake = FakeOpener(data=body)
            with self.subTest(body=body[:80]), self.assertRaises(TransportOutcomeUnknown):
                self.client(fake).submit_event(self.event())
            self.assertEqual(len(fake.calls), 1)

    def test_unknown_response_fields_do_not_invent_completion(self):
        fake = FakeOpener(b'{"event":1,"duplicate":false,"routed":[],"status":"completed","hops":0}')
        receipt = self.client(fake).submit_event(self.event())
        self.assertEqual(receipt.disposition, "unrouted")
        self.assertFalse(receipt.execution_verified)

    def test_schema_and_hop_rejections_prevent_send(self):
        for event in ({"id":"x", "type":"x"}, self.event(hops=True), self.event(hops=-1),
                      self.event(hops=9), self.event(id=""), self.event(type="UPPER"),
                      self.event(subject="injected words"), self.event(summary="x"*201),
                      self.event(detail="x"*4001), self.event(link="https://例子.com"),
                      self.event(trace_id="x"), self.event(command="rm")):
            fake = FakeOpener()
            with self.subTest(event=str(event)[:80]), self.assertRaises(AdapterError):
                self.client(fake).submit_event(event)
            self.assertEqual(fake.calls, [])

    def test_bad_credentials_and_timeouts_rejected(self):
        for token in ("", "abc\r\nInjected: x", "Bearer abc", "密钥"):
            with self.assertRaises(AdapterError):
                EventsHTTPTransport(token=token)
        for timeout in (True, 0, -1, float("inf"), float("nan")):
            with self.assertRaises(AdapterError):
                EventsHTTPTransport(timeout=timeout)


if __name__ == "__main__":
    unittest.main()
