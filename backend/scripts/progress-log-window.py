#!/usr/bin/env python3
"""Summarize Progress Log logs without printing request paths, IDs or free text.

Accept service NDJSON (including Docker --timestamps) and/or Nginx access logs on stdin.
Use an explicitly offset --since / --until pair for an exact half-open interval.
Input sources are independent populations. Never add their totals together.
"""

import argparse
import collections
import datetime
import json
import math
import re
import sys


LOCAL = datetime.timezone(datetime.timedelta(hours=7))
MISSING = "chưa ghi nhận"
OPERATIONS = set("""
frontend_release assignment_open assignment_status submission_status attempt_start attempt_resume
draft_save submit_final submit_part course_journey course_status portal_calendar course_session_detail
session_comments live_updates course_skills course_questions course_overview teacher_dashboard
teacher_entry teacher_labels teacher_options definition_warmup portal_class_directory_page
portal_class_directory portal_class_queue portal_class_roster portal_class_detail portal_schedule portal_schedule_warmup
portal_upcoming portal_schedule_read portal_schedule_token portal_token_refresh portal_submission_window preflight
""".split())
SOURCES = {"portal_class_directory_page", "portal_class_roster", "portal_class_detail", "portal_schedule"}
SCREENS = set("picker worksheet journey session classes dashboard overview statistics editor calendar comments status".split())
ACTIONS = set("direct journey restore login background resume retry navigation reload".split())
LATENCIES = """
poolWaitMs lockMs scheduleGuardMs windowMs writeMs attendanceMs deadlineMs definitionMs
assignmentSqlMs classMetadataMs classMetadataAgeMs portalBindingMs portalScheduleMs portalScheduleAgeMs
scheduleMs testsMs analyticsMs detailMs commentsMs portalTestsMs queueMs tokenWaitMs tokenRetryMs retryInMs
""".split()
ACCESS = re.compile(
    r'\[([^\]]+)\]\s+"(GET|POST|OPTIONS|PATCH|PUT|DELETE) '
    r'(?:/mapping-api)?/api/learning/([^?\s"]+)(?:\?[^"\s]*)? HTTP/[\d.]+" (\d{3}) (\d+|-)'
)
UUID = re.compile(r"[0-9a-fA-F-]{36}")
DIGEST = re.compile(r"[0-9a-f]{16}")


def instant(text):
    if not isinstance(text, str):
        return None
    try:
        value = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
        return value.astimezone(LOCAL) if value.tzinfo else None
    except (ValueError, OverflowError):
        return None


def stats(values):
    if not values:
        return {"n": 0, "p95": MISSING}
    seq = sorted(values)
    n = len(seq)
    answer = {"n": n, "p50": seq[(n-1)//2], "p95": seq[math.ceil(.95*n)-1], "max": seq[-1]}
    if n <= 10:
        answer["observations"] = values
    return answer


def number(v):
    return type(v) in (float, int) and 0 <= v <= 1e12


def code(v):
    if type(v) is int and 0 <= v <= 599:
        return str(v)
    if isinstance(v, str) and (v in {"ok", "verified", "failed", "active", "unavailable", "cancelled", "closed", "pending", "partial", "moved", "invalid"}
                               or re.fullmatch("PORTAL_CLASS_[A-Z_]{1,48}", v)):
        return v
    return MISSING


def bucket(at, width):
    if not at:
        return MISSING
    return at.replace(minute=at.minute//width*width).strftime("%Y-%m-%d %H:%M")


def cache(row):
    names = {"hit", "miss", "error_cache", "fresh", "coalesced", "stale", "bypass"}
    return "/".join(v if isinstance(v, str) and v in names else MISSING for v in (
        row.get("classMetadataCache"), row.get("portalScheduleCache")))


def report(lines, since=None, until=None):
    count = collections.Counter()
    http = collections.Counter()
    errors = collections.Counter()
    reads = collections.defaultdict(list)
    stages = collections.defaultdict(list)
    screen = collections.defaultdict(list)
    paths = collections.defaultdict(list)
    minute = collections.Counter()
    window = collections.defaultdict(list)
    per_class = collections.Counter()
    cache_hits = collections.Counter()
    screen_status = collections.Counter()
    by_op = collections.Counter()
    transfer = collections.Counter()
    attempts = set()
    links = {}
    events = []
    for raw in lines:
        if not raw or len(raw) > 65536:
            continue
        moment = None
        received = None
        if re.match(r"^\d{4}-\d\d-\d\dT\S+ \{", raw):
            stamp, raw = raw.split(" ", 1)
            received = instant(stamp)
        if raw.startswith("{"):
            try:
                row = json.loads(raw)
            except (ValueError, RecursionError):
                count["unreadable"] += 1
                continue
            if not isinstance(row, dict) or row.get("type") not in (
                "progress_log_read", "progress_log_operation", "progress_log_screen"
            ):
                continue
            moment = instant(row.get("serverOccurredAt"))
            if moment is None and received:
                moment = received
        else:
            match = ACCESS.search(raw)
            if not match:
                continue
            stamp, method, path, status, size = match.groups()
            try:
                moment = datetime.datetime.strptime(stamp, "%d/%b/%Y:%H:%M:%S %z").astimezone(LOCAL)
            except ValueError:
                count["unreadable"] += 1
                continue
            row = None
        if (since or until) and moment is None:
            count["undatedExcluded"] += 1
            continue
        if (since and moment < since) or (until and moment >= until):
            continue
        if received and row is not None and instant(row.get("serverOccurredAt")) is None:
            count["dockerTimeFallback"] += 1
        if row is None:
            group = "ordinary"
            if method == "OPTIONS":
                group = "OPTIONS"
            elif path.endswith("/events"):
                group = "SSE"
            elif path.endswith("/live-updates"):
                group = "live-updates"
            elif path in ("screen-timings", "display-timings", "draft-display-timings", "teacher/draft-display-timings"):
                group = "diagnostics"
            if method == "POST" and path == "attempts/start" and status == "201":
                count["httpAttemptStarts201"] += 1
            count["http"] += 1
            count["http."+group] += 1
            http[group+" "+status] += 1
            if size.isdigit() and len(size) <= 16:
                count["httpBytes."+group] += int(size)
            continue
        kind = row.get("type")
        if kind == "progress_log_operation":
            # Some routes also emit a read event. Count these as diagnostics only.
            count["legacyOperationEvents"] += 1
            if str(row.get("operation", "")).endswith("/events"):
                count["closedSseEvents"] += 1
            continue
        token = row.get("correlation")
        token = token if isinstance(token, str) and UUID.fullmatch(token) else None
        if kind == "progress_log_screen":
            role, screen_id, source, release, result = (row.get(k) for k in
                ("role", "screen", "source", "version", "outcome"))
            if not (all(isinstance(v, str) for v in (role, screen_id, source, release, result))
                    and role in ("student", "teacher") and screen_id in SCREENS
                    and source in ACTIONS and DIGEST.fullmatch(release)
                    and result in ("ready", "failed", "timeout", "cancelled") and number(row.get("elapsedMs"))):
                count["invalidScreen"] += 1
                continue
            label = ".".join((role, screen_id, source, release, result))
            screen[label].append(row["elapsedMs"])
            screen_status[label+"."+code(row.get("status"))] += 1
            count["screens"] += 1
            count["screens."+result] += 1
            for key in ("requests", "bytes", "retries"):
                if number(row.get(key)):
                    count["screens."+key] += row[key]
            events.append((token, label, row["elapsedMs"], bucket(moment, 5)))
            continue
        op = row.get("operation")
        if not isinstance(op, str) or op not in OPERATIONS:
            count["otherReads"] += 1
            continue
        if op == "preflight":
            count["preflightDiagnostics"] += 1
            continue
        count["readEvents"] += 1
        status = code(row.get("status"))
        by_op[op+"."+status] += 1
        detail = row.get("error") or (row.get("reason") if op == "portal_class_roster" else None)
        if row.get("cancelled"):
            count["cancelled"] += 1
        if isinstance(detail, str) and re.fullmatch("[A-Z][A-Z0-9_]{1,63}", detail):
            errors[f"{op}.{status}.{detail}"] += 1
        elif (status.isdigit() and int(status) >= 400) or status.startswith("PORTAL_CLASS_") or status == "failed":
            errors[f"{op}.{status}"] += 1
        if op == "attempt_start" and status == "201":
            count["attemptStarts201"] += 1
            digest = row.get("attemptTrace")
            if isinstance(digest, str) and DIGEST.fullmatch(digest):
                count["attemptStartsTraced"] += 1
                attempts.add(digest)
        millis = row.get("durationMs")
        state = cache(row)
        group = op+"."+status
        if op in ("assignment_open", "assignment_status", "course_journey", "course_status"):
            cache_hits[op+"."+state] += 1
            group += "."+state
        if number(millis):
            reads[group].append(millis)
            window[bucket(moment, 5)+"|api."+group].append(millis)
            if token:
                links[token] = (op, state, millis)
        if number(row.get("responseBytes")):
            count["responseBytes"] += row["responseBytes"]
            count["responseBytesKnown"] += 1
            transfer[op] += row["responseBytes"]
        for key in LATENCIES:
            if number(row.get(key)):
                stages[op+"."+key].append(row[key])
        if op in SOURCES:
            background = row.get("background")
            mode = ("background" if background else "interactive") if isinstance(background, bool) else MISSING
            class_id = str(row.get("classId", ""))
            if not re.fullmatch("[1-9][0-9]{0,17}", class_id):
                class_id = "directory" if op == "portal_class_directory_page" else MISSING
            category = ".".join((op, mode, class_id))
            count["source."+op+".events"] += 1
            if row.get("httpStatus") == 429:
                count["source."+op+".limited."+mode] += 1
            attempts_made = row.get("upstreamGets")
            if type(attempts_made) is int and 0 <= attempts_made <= 4:
                minute[bucket(moment, 1)+"|"+category] += attempts_made
                per_class[category] += attempts_made
                count["source."+op+".gets"] += attempts_made
                if row.get("httpStatus") == 429:
                    count["source."+op+".actual429."+mode] += int(attempts_made > 0)
            else:
                count["source."+op+".unknownGets"] += 1
    if count["attemptStartsTraced"]:
        count["distinctAttemptsTraced"] = len(attempts)
        count["additionalResponsesSameAttempt"] = count["attemptStartsTraced"] - len(attempts)
    for token, label, elapsed, time_bin in events:
        lookup = links.get(token)
        op, state = lookup[:2] if lookup else (MISSING, MISSING)
        count["linkedScreens" if lookup else "unmatchedScreens"] += 1
        # Wall times are measured independently; the last correlated API is not every call.
        paths[label+"|"+op+"|"+state].append(elapsed)
        window[time_bin+"|screen."+label+"|"+state].append(elapsed)
    def aggregate(groups):
        return {key: stats(value) for key, value in sorted(groups.items())}
    coverage = {
        "screens": count.get("screens", MISSING),
        "startTraces": count.get("attemptStartsTraced", MISSING),
        "bodyBytes": count.get("responseBytesKnown", MISSING),
        "http": count.get("http", MISSING),
        "api": count.get("readEvents", MISSING),
        "upstreamGets": sum(minute.values()) if minute else MISSING,
        "partialGetCount": any(k.endswith(".unknownGets") and n for k, n in count.items()),
    }
    return {
        "timezone": "Asia/Ho_Chi_Minh", "missing": MISSING, "coverage": coverage,
        "counts": dict(count), "http": dict(http), "errors": dict(errors),
        "screenStatus": dict(screen_status), "readStatus": dict(by_op), "responseBytesByOp": dict(transfer),
        "screensMs": aggregate(screen), "apiMs": aggregate(reads), "stepsMs": aggregate(stages),
        "metadataAndSchedule": dict(cache_hits), "screensWithLastApiMs": aggregate(paths),
        "fiveMinutes": aggregate(window), "portalGetsByMinute": dict(minute),
        "portalGetsByClass": dict(per_class)
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since")
    parser.add_argument("--until")
    params = parser.parse_args()
    start, end = instant(params.since), instant(params.until)
    if (params.since or params.until) and (not start or not end or start >= end):
        parser.error("Specify two ordered ISO-8601 timestamps with an explicit timezone.")
    json.dump(report(sys.stdin, start, end), sys.stdout, ensure_ascii=False, indent=2)
    print()
