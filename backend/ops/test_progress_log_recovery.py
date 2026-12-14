"""Ca đọc ngược dòng cũ/mới, không xuất dữ liệu riêng và không đếm đôi."""
import json
import unittest

from progress_log_recovery import recovery_report


def event(op, status, when="2026-12-14T11:00:00Z", kind="progress_log_read", **values):
    return json.dumps(dict(type=kind, operation=op, status=status, serverOccurredAt=when, **values))


class ReportTest(unittest.TestCase):
    def test_old_new_and_unknown(self):
        rows = ["not json", "[]", "{}", '{"type":[]}', "X"*70001,
                event("draft_save", 500),
                event("draft_save", 200, requestedRevision=0, acceptedRevision=0, phase="accepted"),
                event("draft_save", 400, reason="NUMBER_SCORE_INVALID", phase="definition"),
                event("submit_part", 400, reason="PRIVATE", phase="input", body="PRIVATE"),
                event("portal_schedule_token", "failed", requestId="PRIVATE"),
                json.dumps(dict(message=event("portal_token_refresh", "failed", reason="tls",
                                               tokenTrace="PRIVATE", durationMs=29)))]
        data = recovery_report(rows)
        self.assertNotIn("PRIVATE", json.dumps(data))
        self.assertEqual(data["alertsToReconcile"], {"draft_save.5xx": 1, "checkCredentialsOrSource": 1})
        self.assertEqual(data["events"]["legacyTokenDiagnostic"], 1)
        self.assertEqual(data["events"]["sameDraftRevision"], 1)
        self.assertEqual(data["events"]["reject.submit_part.unknown"], 1)
        self.assertEqual(data["events"]["reject.draft_save.NUMBER_SCORE_INVALID"], 1)
        self.assertEqual(data["measurements"]["refresh.failed.durationMs"]["p95"], 29)
        self.assertEqual(data["refreshFlights"], 0)

    def test_correlation_window_and_duplicates(self):
        trace = "44444444-5555-4444-a111-222222222222"
        req = "44444444-5555-4444-a111-222222222223"
        rows = [event("portal_token_refresh", "failed", tokenTrace=trace, reason="dns"),
                event("portal_token_refresh", "ok", tokenTrace=trace, attempt=2),
                event("teacher_options", 503, tokenTrace=trace, correlation=req, tokenSource="shared"),
                event("/teacher/classes", 503, kind="progress_log_operation", tokenTrace=trace, correlation=req),
                "2026-12-14T11:01:00Z " + event("assignment_open", 503, when=None,
                                               tokenSource="backoff", tokenRetryMs=1300),
                event("assignment_status", 503, when="2026-12-14T11:02:01Z", tokenSource="backoff")]
        data = recovery_report(reversed(rows))
        self.assertEqual(data["http503"], {"portalToken": 3})
        self.assertEqual(data["alertsToReconcile"], {"repeated503.portalToken": 1})
        self.assertEqual(data["refreshFlights"], 1)
        self.assertEqual(data["linkedTokenFlights"], 1)
        self.assertNotIn(trace, json.dumps(data))
        self.assertEqual(data["measurements"]["tokenRetryMs.backoff"]["p95"], 1300)

    def test_unknown_comment_cannot_imply_sent(self):
        def comment(action, status, **values):
            return event("/teacher/session-comments/" + action, status, kind="progress_log_operation", **values)
        rows = [comment("send", 503), comment("operation-status", 200, commentResult="not_recorded"),
                comment("operation-status", 200, commentResult="accepted"),
                comment("operation-status", 503), comment("operation-status", 200, commentResult="PRIVATE")]
        data = recovery_report(rows)
        self.assertEqual(data["events"]["commentCheck.accepted"], 1)
        self.assertEqual(data["events"]["commentCheck.not_recorded"], 1)
        self.assertEqual(data["alertsToReconcile"]["commentCheckUnresolved"], 2)
        self.assertEqual(data["alertsToReconcile"]["commentWriteNeedsCheck"], 1)
        self.assertNotIn("PRIVATE", json.dumps(data))


if __name__ == "__main__":
    unittest.main()
