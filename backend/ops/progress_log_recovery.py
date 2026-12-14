"""Tổng hợp khôi phục Progress Log từ JSONL cũ/mới hoặc docker logs --timestamps.

Đọc stdin theo một cửa sổ đã lọc. Chỉ xuất số liệu gộp. Không dùng thay
biên nhận DB, thao tác giáo viên hay kết quả GET đúng ô của Hub.
"""
import collections
import datetime
import json
import math
import re
import sys


class RecoveryMetrics:
    WRITES = frozenset(("draft_save", "submit_part", "submit_final"))
    INPUT = frozenset("""
        NUMBER_SCORE_INVALID CHECKLIST_SELECTION_INVALID RESPONSE_TYPE_MISMATCH
        CHOICE_OPTION_INVALID RESPONSE_ITEM_MISMATCH CONDITIONAL_RESPONSE_NOT_APPLICABLE
        MATCHING_RESPONSE_INVALID NUMBERED_TEXT_GROUP_INVALID RESPONSE_VALUE_INVALID
        RESPONSE_LIST_INVALID RESPONSE_COUNT_INVALID REQUEST_INVALID
    """.split())
    TOKEN = frozenset("""
        dns connection timeout tls request_failed upstream_http_error invalid_grant
        invalid_client unauthorized_client unsupported_grant_type invalid_token_lifetime
        credentials_unreadable credentials_invalid invalid_token_response invalid_json
    """.split())
    CONFIG = frozenset("""
        tls invalid_grant invalid_client unauthorized_client unsupported_grant_type
        credentials_unreadable credentials_invalid invalid_token_lifetime invalid_token_response invalid_json
    """.split())
    COMMENTS = frozenset("/teacher/session-comments/" + p for p in
                         ("draft", "send", "delete", "editor", "operation-status", "hide", "history"))
    READS = frozenset("""
        assignment_open assignment_status attempt_start attempt_resume course_journey
        teacher_options teacher_entry teacher_labels course_status teacher_dashboard
        course_overview portal_schedule portal_class_detail portal_class_roster
        portal_class_directory portal_class_directory_page portal_calendar
    """.split())
    TRACE = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
    HASH = re.compile(r"[a-f0-9]{16}")

    def __init__(self):
        self.count = collections.Counter()
        self.alert = collections.Counter()
        self.series = collections.defaultdict(list)
        self.failed_tokens = set()
        self.errors = []
        self.refresh_flights = set()
        self.tokens = set()
        self.recognized = set()

    @staticmethod
    def measure(samples):
        ordered = sorted(samples)
        n = len(samples)
        return {"n": n, "p50": ordered[(n - 1)//2],
                "p95": ordered[math.ceil(n * 0.95) - 1], "max": ordered[-1]}

    def add(self, name, value):
        if type(value) in (float, int) and 0 <= value <= 1_000_000_000:
            self.series[name].append(value)

    def consume(self, row, when):
        if not isinstance(row, dict):
            return
        kind, op, status = (row.get(k) for k in ("type", "operation", "status"))
        if not isinstance(op, str) or kind not in ("progress_log_read", "progress_log_operation"):
            return
        trace = str(row.get("tokenTrace", ""))
        trace = trace if self.TRACE.fullmatch(trace) else None
        code = str(status) if type(status) is int and 0 <= status <= 599 else "legacy"
        if op == "portal_schedule_token":
            # Dòng tương thích cũng xuất hiện khi đã có portal_token_refresh.
            # Tách riêng để tránh đếm hai lần cùng một lỗi nguồn.
            self.count["legacyTokenDiagnostic"] += 1
            return
        if op == "portal_token_refresh":
            if trace:
                self.refresh_flights.add(trace)
            result = "ok" if status == "ok" else "failed" if status == "failed" else "unknown"
            role = "background" if row.get("background") is True else "foreground"
            self.count["refresh." + role + "." + result] += 1
            if row.get("attempt") == 2:
                self.count["refresh.secondAttempt"] += 1
            http = row.get("httpStatus")
            if type(http) is int and 100 <= http <= 599:
                self.count["refresh.http." + str(http)] += 1
            for item in ("waiters", "durationMs", "retryInMs", "failures"):
                self.add("refresh." + result + "." + item, row.get(item))
            if result == "failed":
                if trace:
                    self.failed_tokens.add(trace)
                category = str(row.get("reason"))
                if category not in self.TOKEN:
                    category = "unknown"
                self.count["refresh.reason." + category] += 1
                if category in self.CONFIG or http in (401, 403):
                    self.alert["checkCredentialsOrSource"] += 1
            return

        # Các thao tác lớp có thể phát cả hai loại sự kiện. Không cộng hai
        # mẫu có cùng mã tương quan vào một cảnh báo.
        correlation = str(row.get("correlation", ""))
        key = correlation if self.TRACE.fullmatch(correlation) else None
        if status == 503 and (op in self.COMMENTS or op in self.READS or op in self.WRITES
                              or kind == "progress_log_operation"):
            if when is not None:
                self.errors.append((when.timestamp(), trace, key, row.get("tokenSource") == "backoff",
                                    op if op in self.COMMENTS | self.READS | self.WRITES else "other"))
            else:
                self.count["undated503"] += 1
        if kind == "progress_log_operation" and op in self.COMMENTS:
            action = op.rsplit("/", 1)[-1]
            self.count["comment." + action + "." + code] += 1
            self.add("comment." + action + ".durationMs", row.get("durationMs"))
            if action == "operation-status":
                result = row.get("commentResult")
                if result not in ("not_recorded", "accepted") or code != "200":
                    result = "unknown"
                    self.alert["commentCheckUnresolved"] += 1
                self.count["commentCheck." + result] += 1
            elif action in ("send", "delete", "draft") and (
                    code in ("0", "408", "429", "legacy") or code.startswith("5")):
                self.alert["commentWriteNeedsCheck"] += 1

        if kind == "progress_log_read" and op in self.WRITES:
            phase = row.get("phase")
            if phase not in ("input", "definition", "limited", "service", "accepted"):
                phase = "legacy"
            self.count["write." + op + "." + code + "." + phase] += 1
            if phase in ("input", "definition"):
                reason = str(row.get("reason", ""))
                self.count["reject." + op + "." + (reason if reason in self.INPUT else "unknown")] += 1
            if code.startswith("5"):
                self.alert[op + ".5xx"] += 1
            if op == "draft_save":
                requested, accepted = row.get("requestedRevision"), row.get("acceptedRevision")
                if code == "200" and type(requested) is int and type(accepted) is int:
                    if requested != accepted:
                        self.alert["differentDraftRevision"] += 1
                    else:
                        self.count["sameDraftRevision"] += 1
                if self.HASH.fullmatch(str(row.get("attemptTokenTrace", ""))):
                    self.count["draftTracePresent"] += 1
        if key and key in self.recognized:
            return
        source = row.get("tokenSource")
        if source in ("cache", "shared", "request", "backoff"):
            if key:
                self.recognized.add(key)
            self.count["tokenSource." + source] += 1
            if trace:
                self.tokens.add(trace)
            self.add("tokenWaitMs." + source, row.get("tokenWaitMs"))
            self.add("tokenRetryMs." + source, row.get("tokenRetryMs"))

    def summary(self):
        alerts = self.alert.copy()
        last = {}
        seen = set()
        dependencies = collections.Counter()
        for ts, trace, key, backoff, op in sorted(self.errors, key=lambda e: e[0]):
            if key and key in seen:
                continue
            if key:
                seen.add(key)
            # Gộp theo nguồn chỉ khi có bằng chứng liên quan. Trường hợp
            # khác báo theo đường gọi, không suy đoán nguồn gây gián đoạn.
            dep = "portalToken" if backoff or trace in self.failed_tokens else op
            dependencies[dep] += 1
            if dep != "other" and dep in last and ts - last[dep] <= 60:
                alerts["repeated503." + dep] += 1
            last[dep] = ts
        return {"events": dict(self.count), "alertsToReconcile": dict(alerts),
                "http503": dict(dependencies), "refreshFlights": len(self.refresh_flights),
                "linkedTokenFlights": len(self.tokens & self.refresh_flights),
                "measurements": {k: self.measure(v) for k, v in self.series.items()}}


def recovery_report(stream):
    metrics = RecoveryMetrics()
    for raw in stream:
        if len(raw) > 65536:
            continue
        try:
            prefix, _, content = raw.partition("{")
            row = json.loads("{" + content)
            if isinstance(row, dict) and isinstance(row.get("message"), str) and "type" not in row:
                row = json.loads(row["message"])
            if not isinstance(row, dict):
                continue
        except (ValueError, RecursionError):
            continue
        when = None
        for stamp in (row.get("serverOccurredAt"), prefix.strip()):
            if not isinstance(stamp, str):
                continue
            try:
                parsed = datetime.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
                if parsed.tzinfo:
                    when = parsed
                    break
            except (ValueError, OverflowError):
                continue
        metrics.consume(row, when)
    return metrics.summary()


if __name__ == "__main__":
    print(json.dumps(recovery_report(sys.stdin), sort_keys=True))
