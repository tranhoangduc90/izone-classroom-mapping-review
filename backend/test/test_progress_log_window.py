"""Sanity checks for the read-only Progress Log operator report."""

import datetime as dt
import importlib.util
import json
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location(
    "progress_log_window", Path(__file__).resolve().parents[1] / "scripts" / "progress-log-window.py"
)
window = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(window)


class ReaderTests(unittest.TestCase):
    def test_populations_are_separate_even_when_the_request_is_the_same(self):
        rows = [
            'x [10/Dec/2026:11:20:00 +0000] "OPTIONS /mapping-api/api/learning/assignments/open HTTP/2.0" 204 0',
            'x [10/Dec/2026:11:20:25 +0000] "POST /mapping-api/api/learning/assignments/open?token=bad HTTP/2.0" 200 3080',
            'x [10/Dec/2026:11:20:59 +0000] "GET /api/learning/teacher/assignments/id/events HTTP/1.1" 200 5',
            'x [10/Dec/2026:11:21:00 +0000] "POST /mapping-api/api/learning/assignments/open HTTP/2.0" 500 100',
            json.dumps({"type": "progress_log_read", "durationMs": 11, "status": 200,
                        "operation": "assignment_open", "serverOccurredAt": "2026-12-10T11:20:25Z"}),
        ]
        v = window.report(rows, window.instant("2026-12-10T18:20:00+07:00"), window.instant("2026-12-10T18:21:00+07:00"))
        self.assertEqual(v["coverage"]["http"], 3)
        self.assertEqual(v["coverage"]["api"], 1)
        self.assertEqual(v["coverage"]["screens"], window.MISSING)
        self.assertEqual(v["http"], {"OPTIONS 204": 1, "ordinary 200": 1, "SSE 200": 1})
        self.assertNotIn("bad", json.dumps(v))
        self.assertIsNone(window.instant("2026-12-10T11:20:25"))
        message = json.dumps({"type": "progress_log_read", "operation": "portal_submission_window", "status": "active"})
        fallback = window.report(["2026-12-10T11:20:35.123456789Z " + message, message],
                                 window.instant("2026-12-10T18:20:00+07:00"), window.instant("2026-12-10T18:21:00+07:00"))
        self.assertEqual(fallback["counts"]["dockerTimeFallback"], 1)
        self.assertEqual(fallback["counts"]["undatedExcluded"], 1)
        self.assertEqual(fallback["readStatus"]["portal_submission_window.active"], 1)

    def test_teacher_draft_diagnostics_are_separate(self):
        row = 'x [10/Dec/2026:11:20:20 +0000] "POST /mapping-api/api/learning/teacher/draft-display-timings HTTP/2.0" 204 0'
        self.assertEqual(window.report([row])["http"], {"diagnostics 204": 1})

    def test_correlates_failure_retry_and_counts_only_requested_gets(self):
        token = "f7752120-bfd6-4c47-afa1-c2fd79d5cfaa"
        data = [
            dict(type="progress_log_read", operation="portal_schedule", status="failed",
                 httpStatus=429, background=True, upstreamGets=n, classId=3) for n in (1, 0)
        ] + [
            dict(type="progress_log_read", operation="attempt_start", status=201,
                 durationMs=n, attemptTrace="12" * 8, correlation=token) for n in (501, 5)
        ] + [
            dict(type="progress_log_screen", role="student", screen="worksheet",
                 source="retry", version="ab" * 8, outcome="ready", elapsedMs=42,
                 requests=2, bytes=51, retries=1, status=201, correlation=token),
            dict(type="progress_log_read", operation="submission_status", status=404,
                 error="NOT_FOUND", durationMs=1, secret="should-never-appear"),
            dict(type="progress_log_read", operation="portal_class_detail", status="ok"),
            dict(type="progress_log_read", operation="portal_class_roster", status="verified"),
            dict(type="progress_log_read", operation="portal_class_roster", status="unavailable",
                 httpStatus=429, upstreamGets=1, background=True, classId=12, reason="PORTAL_ROSTER_UNAVAILABLE"),
            dict(type="progress_log_read", operation="should-never-appear"),
            dict(type="progress_log_screen", role="teacher", screen="should-never-appear"),
        ]
        result = window.report(map(json.dumps, data))
        self.assertEqual(result["readStatus"]["portal_class_roster.verified"], 1)
        self.assertEqual(result["counts"]["source.portal_class_roster.unknownGets"], 1)
        self.assertEqual(result["counts"]["source.portal_class_roster.actual429.background"], 1)
        self.assertEqual(result["coverage"]["upstreamGets"], 2)
        self.assertTrue(result["coverage"]["partialGetCount"])
        self.assertEqual(result["counts"]["additionalResponsesSameAttempt"], 1)
        self.assertEqual(result["counts"]["linkedScreens"], 1)
        self.assertEqual(result["counts"]["screens.retries"], 1)
        self.assertEqual(result["counts"]["source.portal_schedule.actual429.background"], 1)
        self.assertEqual(result["apiMs"]["attempt_start.201"]["p95"], 501)
        self.assertEqual(result["errors"]["submission_status.404.NOT_FOUND"], 1)
        self.assertNotIn("should-never-appear", json.dumps(result))
        self.assertNotIn(token, json.dumps(result))


    def test_token_refresh_is_separate_from_legacy_and_request_time(self):
        rows = [
            dict(operation="portal_schedule_token", status="failed", requestId="do-not-print"),
            dict(operation="portal_token_refresh", status="ok", durationMs=85, retryInMs=0),
            dict(operation="assignment_open", status=200, durationMs=96,
                 tokenWaitMs=78, tokenRetryMs=0, tokenTrace="do-not-print")
        ]
        report = window.report([json.dumps(dict(type="progress_log_read", **r)) for r in rows])
        self.assertEqual(report["readStatus"]["portal_schedule_token.failed"], 1)
        self.assertEqual(report["apiMs"]["portal_token_refresh.ok"]["p95"], 85)
        self.assertEqual(report["stepsMs"]["assignment_open.tokenWaitMs"]["p95"], 78)
        self.assertNotIn("do-not-print", json.dumps(report))


report = window.report
start = dt.datetime(2026, 12, 15, 11, 20, tzinfo=dt.timezone.utc)
def t(ms):
    return start + dt.timedelta(milliseconds=ms)

a = "1"*24
k = "2"*24
ref = "11111111-2222-4333-8444-555555555555"


class WindowTest(unittest.TestCase):
    def test_legacy_and_new(self):
        action = {"type":"progress_log_screen","role":"teacher","version":"a"*16,
                  "screen":"dashboard","source":"background","elapsedMs":55,
                  "outcome":"ready","status":200,"correlation":ref,"device":"desktop"}
        api = {"type":"progress_log_read","operation":"teacher_dashboard","classId":"2140",
               "boardRevision":"9","boardTrace":"b"*16,"status":200,"correlation":ref,
               "clientAction":a,"clientSequence":1,"clientRequest":k,"durationMs":15}
        part = {"type":"progress_log_read","operation":"submit_part","status":201,
                "boardTrace":"b"*16,"boardRevision":"8","replayed":False}
        step = {"type":"progress_log_request","action":a,"key":k,"sequence":1,
                "headerMs":22,"bodyMs":18,"stage":"parsed","network":"unavailable"}
        proxy = {"key":a+".1."+k,"finished":f"{t(200).timestamp():.3f}",
                 "duration":"0.021","headers":"0.015","status":200}
        events = [dict(action,serverOccurredAt=t(0).isoformat()),
                  dict(action,action=a,entry="teacher",mode="poll",revision="9",paint="frame",
                       sentAfterMs=3000,serverOccurredAt=t(3200).isoformat()),
                  step, dict(api,serverOccurredAt=t(200).isoformat()),part,dict(part,replayed=True),
                  {**api,"operation":"assignment_open","clientRequest":None,
                   "classMetadataRoute":"pinned_class","portalScheduleCache":"hit"}]
        raw = [json.dumps(proxy)] + [t(100).isoformat()+" "+json.dumps(e) for e in events]
        output = report(raw, start, t(3500))
        self.assertEqual(output["counts"]["screens"], 2)
        trace = output["transport"]
        self.assertEqual(trace["coverage"]["allThree"], 1)
        self.assertEqual(trace["coverage"]["legacyScreens"], 1)
        self.assertEqual(trace["coverage"]["networkUnavailable"], 1)
        self.assertEqual(trace["coverage"]["parts"], 1)
        self.assertEqual(trace["board"]["poll.ackToBoardApiMs"]["p95"], 100)
        self.assertEqual(trace["board"]["poll.ackToFrameEstimateMs"]["p95"], 155)
        self.assertEqual(trace["metadataRoutes"], {"assignment_open.pinned_class.chưa ghi nhận/hit":1})
        self.assertEqual(report(raw, t(200), t(201))["transport"]["coverage"]["proxyCalls"], 1)
        self.assertEqual(report(raw, start, t(200))["transport"]["coverage"]["proxyCalls"], 0)
        self.assertFalse(any(secret in json.dumps(output) for secret in (a, k, ref)))
        dup = report(raw+[raw[0]])["transport"]
        self.assertEqual(dup["coverage"]["ambiguous"], 1)
        self.assertEqual(dup["board"], {})

    def test_missing_links_do_not_imply_server_success(self):
        step = dict(type="progress_log_request",action=a,key=k,sequence=1,stage="start",
                    problem="offline",token="should-be-absent")
        probe = report([json.dumps(step), '{"key": "bad", "status": 200}', "{"])["transport"]
        self.assertEqual(probe["coverage"]["browserOnly"],1)
        self.assertEqual(probe["coverage"]["request.offline"],1)
        self.assertEqual(probe["coverage"]["noScreen"],1)
        self.assertNotIn("should-be-absent",json.dumps(probe))


if __name__ == "__main__":
    unittest.main()
