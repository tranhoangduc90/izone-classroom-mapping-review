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
SCREENS = set("picker worksheet journey session classes dashboard overview statistics editor calendar comments status save_ack part_ack final_ack".split())
ACTIONS = set("direct journey restore login background resume retry navigation reload".split())
LATENCIES = """
poolWaitMs lockMs scheduleGuardMs windowMs writeMs attendanceMs boardVersionMs deadlineMs definitionMs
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


REQUEST_KEY = re.compile(r"[0-9a-f]{24}\.[1-9][0-9]{0,2}\.[0-9a-f]{24}")
CLIENT_STEPS = ("waitMs", "headerMs", "preRequestMs", "dnsMs", "connectMs", "ttfbMs",
                "downloadMs", "bodyMs", "parseMs", "apiMs")
SCREEN_STEPS = ("documentMs", "controllerMs", "sessionWaitMs", "applyMs", "interactiveMs",
                "frameMs", "elapsedMs")
CAUSES = ("offline", "abort", "invalid", "timeout", "failed", "http", "hidden", "failure",
          "deadline", "pagehide", "class_change", "superseded", "signed_out")


def request_key(row, browser=False):
    fields = ("action", "sequence", "key") if browser else ("clientAction", "clientSequence", "clientRequest")
    action, seq, key = (row.get(k) for k in fields)
    if not isinstance(action, str) or not isinstance(key, str) or type(seq) is not int:
        return None
    combined = f"{action}.{seq}.{key}"
    return combined if REQUEST_KEY.fullmatch(combined) else None


def proxy_time(row):
    if not isinstance(row.get("key"), str) or not REQUEST_KEY.fullmatch(row["key"]):
        return None
    seconds = row.get("finished")
    if isinstance(seconds, str) and re.fullmatch(r"[0-9]{10}\.[0-9]{3}", seconds):
        return datetime.datetime.fromtimestamp(float(seconds), LOCAL)
    return None


class TraceIndex:
    """Join only opaque triplets, never URLs or wall clocks from different devices."""
    def __init__(self):
        self.screens, self.calls, self.api, self.proxy = {}, {}, {}, {}
        self.ambiguous = set()
        self.acknowledged = []
        self.counts = collections.Counter()
        self.routes = collections.Counter()
        self.outcomes = collections.Counter()
        self.stages = collections.defaultdict(list)
        self.displays = collections.defaultdict(list)
        self.classes = collections.Counter()

    def add_proxy(self, row):
        key = row["key"]
        if key in self.proxy:
            self.ambiguous.add(key)
        durations = {}
        for name in ("duration", "headers", "upstream"):
            value = row.get(name)
            if isinstance(value, str) and re.fullmatch(r"\d{1,6}\.\d{3}", value):
                durations[name] = round(1000 * float(value))
        self.proxy[key] = (code(row.get("status")), durations)

    def add_api(self, row, moment):
        op = row.get("operation")
        if op in ("assignment_open", "assignment_status"):
            route = row.get("classMetadataRoute")
            if route not in ("pinned_class", "course_lookup", "no_directory", "no_course_filter"):
                route = "unknown"
            self.routes[op+"."+route+"."+cache(row)] += 1
        marker = row.get("boardTrace")
        if not isinstance(marker, str) or not DIGEST.fullmatch(marker):
            marker = None
        version = row.get("boardRevision")
        version = int(version) if isinstance(version, str) and re.fullmatch(r"\d{1,18}", version) else None
        if op == "submit_part" and row.get("status") == 201 and not row.get("replayed"):
            self.counts["parts"] += 1
            if marker and version is not None and moment:
                self.acknowledged.append((moment, marker, version))
            else:
                self.counts["partsWithoutRevision"] += 1
        key = request_key(row)
        if not key:
            return
        if key in self.api:
            self.ambiguous.add(key)
        class_id = str(row.get("classId", ""))
        if not re.fullmatch("[1-9][0-9]{0,17}", class_id):
            class_id = "unknown"
        op = op if isinstance(op, str) and op in OPERATIONS else "early"
        self.api[key] = (op, moment, marker, version, code(row.get("status")), class_id)

    def add_screen(self, row, moment):
        action = row.get("action")
        if not isinstance(action, str) or not re.fullmatch("[0-9a-f]{24}", action):
            self.counts["legacyScreens"] += 1
            return
        self.counts["v2Screens"] += 1
        device = row.get("device")
        entry = row.get("entry")
        outcome = row["outcome"]
        label = ".".join([row["role"], row["screen"], row["source"], row["version"],
                          device if device in ("mobile", "desktop", "tablet") else "unknown",
                          entry if entry in ("journey", "direct", "teacher", "reload") else "unknown", outcome])
        self.outcomes[label] += 1
        if row.get("reason") in CAUSES:
            self.counts["screen."+row["reason"]] += 1
        sent, elapsed = row.get("sentAfterMs"), row["elapsedMs"]
        if number(sent) and sent >= elapsed:
            self.stages[label+".batchWaitMs"].append(sent-elapsed)
        if outcome == "ready":
            for field in SCREEN_STEPS:
                if field == "frameMs" and row.get("paint") != "frame":
                    continue
                if number(row.get(field)):
                    self.stages[label+"."+field].append(row[field])
        if action in self.screens:
            self.counts["duplicateScreen"] += 1
            self.screens[action] = None
            return
        self.screens[action] = (label, moment, row.get("mode"), row.get("revision"),
                                row.get("paint"), sent, elapsed, outcome, row.get("hiddenEnd"))

    def add_call(self, row):
        key = request_key(row, True)
        if not key:
            self.counts["invalidRequest"] += 1
            return
        if key in self.calls:
            self.ambiguous.add(key)
        self.calls[key] = {k: row.get(k) for k in (*CLIENT_STEPS, "action", "stage", "problem", "network")}

    def summary(self):
        rendered = collections.defaultdict(list)
        self.counts.update({"browserCalls": len(self.calls), "apiCalls": len(self.api),
                            "proxyCalls": len(self.proxy), "ambiguous": len(self.ambiguous)})
        for key, call in self.calls.items():
            if key in self.ambiguous:
                continue
            screen = self.screens.get(call["action"])
            server, proxy = self.api.get(key), self.proxy.get(key)
            state = ("allThree" if server and proxy else "browserApi" if server else
                     "browserProxy" if proxy else "browserOnly")
            self.counts[state] += 1
            if call.get("problem") in CAUSES:
                self.counts["request."+call["problem"]] += 1
            if call["network"] != "observed":
                self.counts["networkUnavailable"] += 1
            if not screen:
                self.counts["noScreen"] += 1
                continue
            label, uploaded, mode, revision, paint, sent, elapsed, outcome, hidden = screen
            op = server[0] if server else "unlinked"
            group = label+"."+op+"."
            for field in CLIENT_STEPS:
                if number(call[field]):
                    self.stages[group+field].append(call[field])
            if proxy:
                status, times = proxy
                self.counts["proxy."+status] += 1
                for name, ms in times.items():
                    self.stages[group+"proxy."+name+"Ms"].append(ms)
            if not server:
                continue
            _, moment, marker, version, status, class_id = server
            self.classes[class_id+"."+label] += 1
            if (not marker or not moment or version is None or str(version) != revision
                    or status != "200" or outcome != "ready" or hidden or paint != "frame"
                    or (op, mode) not in (("teacher_dashboard", "poll"), ("live_updates", "live"))):
                continue
            # A server receipt minus the browser's batching duration is an estimate, not a DOM timestamp.
            display = None
            if uploaded and number(sent) and sent >= elapsed:
                display = uploaded-datetime.timedelta(milliseconds=sent-elapsed)
            rendered[marker].append((moment, version, mode, display))
        self.counts["apiWithoutBrowser"] = len(self.api.keys()-self.calls.keys())
        self.counts["proxyWithoutBrowser"] = len(self.proxy.keys()-self.calls.keys())
        for views in rendered.values():
            views.sort(key=lambda x:x[0])
        for at, marker, version in self.acknowledged:
            match = next((v for v in rendered.get(marker, ()) if v[0] >= at and v[1] >= version), None)
            if not match:
                self.counts["noRenderedBoardInWindow"] += 1
                continue
            end, _, mode, display = match
            self.displays[mode+".ackToBoardApiMs"].append(round((end-at).total_seconds()*1000))
            if display and display >= at:
                self.displays[mode+".ackToFrameEstimateMs"].append(round((display-at).total_seconds()*1000))
        return {"coverage": dict(self.counts), "metadataRoutes": dict(self.routes),
                "outcomes": dict(self.outcomes), "callsByClass": dict(self.classes),
                "times": {k:stats(v) for k,v in sorted(self.stages.items())},
                "board": {k:stats(v) for k,v in sorted(self.displays.items())}}


def report(lines, since=None, until=None):
    trace = TraceIndex()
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
            if not isinstance(row, dict):
                continue
            edge = proxy_time(row) if "type" not in row else None
            if edge is not None:
                if (not since or edge >= since) and (not until or edge < until):
                    trace.add_proxy(row)
                continue
            if row.get("type") not in (
                "progress_log_read", "progress_log_operation", "progress_log_screen",
                "progress_log_transport", "progress_log_request"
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
        if kind == "progress_log_request":
            trace.add_call(row)
            continue
        if kind in ("progress_log_read", "progress_log_transport"):
            trace.add_api(row, moment)
            if kind == "progress_log_transport":
                continue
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
            trace.add_screen(row, moment)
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
        "portalGetsByClass": dict(per_class), "transport": trace.summary()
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
