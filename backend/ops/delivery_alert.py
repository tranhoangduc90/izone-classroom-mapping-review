"""Read only delivery checkpoint events. Persist a claim before Telegram I/O."""
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import sys
import time

LABELS = {
    "SCHEDULE_REVIEW": "Lịch cần đối chiếu",
    "TEACHER_ACCESS_UNVERIFIED": "Chưa xác minh quyền giáo viên",
    "EMPTY_ROSTER": "Danh sách trống",
    "CLASS_OR_SCHEDULE_UNAVAILABLE": "Chưa đọc được lịch lớp",
    "ROSTER_SOURCE_UNAVAILABLE": "Chưa đọc được danh sách Portal",
    "ROSTER_SOURCE_INCOMPLETE": "Danh sách chưa đủ",
    "PROGRESS_ROSTER_IDENTITY_CONFLICT": "Mã học viên chưa khớp",
}

def connect():
    # Reuse the pinned Team AI transport. No bot material in logs or in this deployment.
    path = Path("/usr/local/libexec/izone-nginx-body-telegram.py")
    if hashlib.sha256(path.read_bytes()).hexdigest() != "0d59f4b0af6655a263f7082cecddbda0234aea8fc1b1db93c1cc6b3972a49a33":
        raise RuntimeError("transport_changed")
    spec = importlib.util.spec_from_file_location("transport", path)
    api = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(api)
    unit = subprocess.check_output(["systemctl", "cat", "izone-nginx-body-telegram.service"], text=True, timeout=5)
    commands = [shlex.split(line[10:]) for line in unit.splitlines() if line.startswith("ExecStart=")]
    if len(commands) != 1 or commands[0][:2] != ["/usr/bin/python3", str(path)]:
        raise RuntimeError("target_changed")
    args = commands[0]
    config, binding = (Path(args[args.index(k)+1]) for k in ("--config", "--binding"))
    api.check(config, binding)
    def send(text):
        token, chat, topic = api.credential(config, binding)
        payload = {"chat_id": chat, "text": text}
        if topic is not None:
            payload["message_thread_id"] = topic
        result = api.call(token, "sendMessage", payload)
        mid = result.get("message_id")
        if (str(result.get("chat", {}).get("id")) != chat or type(mid) is not int or mid < 1
                or topic is not None and result.get("message_thread_id") != topic):
            raise RuntimeError("unknown")
        return mid
    return send

def init(db):
    db.execute("""CREATE TABLE IF NOT EXISTS notice (
        item TEXT, phase TEXT, sent INTEGER, receipt INTEGER, PRIMARY KEY(item,phase))""")

def process(db, event, now, send):
    if (event.get("type"),event.get("operation")) != ("progress_log_operation","delivery_readiness"):
        return
    name = str(event.get("className",""))
    number = event.get("sessionNumber")
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,47}",name)
            or type(number) is not int or not 1 <= number <= 100
            or not all(re.fullmatch(r"[1-9][0-9]{0,17}",str(event.get(k))) for k in ("classId","sessionId"))):
        return
    start = dt.datetime.strptime(event["startsAt"],"%Y-%m-%d %H:%M:%S").replace(tzinfo=dt.timezone(dt.timedelta(hours=7))).timestamp()
    observed = dt.datetime.strptime(event["serverOccurredAt"],"%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()
    if observed > now or now-observed > 300 or observed < start-1800 or now > start+3600:
        return
    item = f"{event['classId']}/{event['sessionId']}/{int(start)}"
    if event.get("status") == "blocked" and event.get("stage") == "final" and now <= start:
        phase = "blocked"
        label = LABELS.get(event.get("code"),"Chưa xác minh được danh sách")
    elif event.get("status") in ("recovered","ready","assigned"):
        prior = db.execute("SELECT receipt FROM notice WHERE item=? AND phase='blocked'",(item,)).fetchone()
        if not prior or not prior[0]:
            return
        phase = "recovered"
        label = "Đã phục hồi" if event["status"] != "assigned" else "Đã giao"
    else:
        return
    with db:
        if not db.execute("INSERT OR IGNORE INTO notice VALUES(?,?,?,NULL)",(item,phase,int(now))).rowcount:
            return
    try:
        receipt = send(f"{name} · Buổi {number} · {label}")
    except Exception as exc:
        # Only an explicitly unsent request may be retried. Never replay unknown delivery.
        if getattr(exc,"kind",None) in ("not_sent","rate_limited"):
            with db:
                db.execute("DELETE FROM notice WHERE item=? AND phase=? AND receipt IS NULL",(item,phase))
        raise
    with db:
        db.execute("UPDATE notice SET receipt=? WHERE item=? AND phase=?",(receipt,item,phase))
    print("delivery_notice",item,phase,receipt,flush=True)

def main():
    send = connect()
    if sys.argv[1:] == ["--check"]:
        print("team_ai_verified")
        return
    if sys.argv[1:] != ["--serve"]:
        raise ValueError("mode")
    db = sqlite3.connect("/var/lib/izone-progress-delivery/alerts.sqlite")
    init(db)
    while True:
        data = subprocess.check_output(["docker","logs","--since","5m","mapping-review-api"],
            stderr=subprocess.STDOUT,timeout=20)
        for raw in data.splitlines():
            if b'"operation":"delivery_readiness"' not in raw:
                continue
            try:
                process(db,json.loads(raw),time.time(),send)
            except Exception as error:
                print("delivery_notice_error",type(error).__name__,flush=True)
        time.sleep(30)

if __name__ == "__main__":
    main()

