"""Talks to the emulator with pyzk (an independent open-source ZK client) and prints what it read as JSON.

usage: python pyzk_client.py <host> <port> <comm key> <tcp|udp> [clear]
"""
import json
import sys

from zk import ZK

host, port, key, mode = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
clear = len(sys.argv) > 5 and sys.argv[5] == "clear"

zk = ZK(host, port=port, timeout=5, password=key, force_udp=(mode == "udp"), ommit_ping=True)
out = {"mode": mode}
try:
    conn = zk.connect()
except Exception as e:  # wrong comm key, no answer...
    print(json.dumps({"mode": mode, "connect_error": str(e)}))
    sys.exit(0)

conn.disable_device()
out["firmware"] = conn.get_firmware_version()
out["serial"] = conn.get_serialnumber()
out["platform"] = conn.get_platform()
out["device_name"] = conn.get_device_name()
out["pin_width"] = conn.get_pin_width()
out["time"] = str(conn.get_time())
conn.read_sizes()
out["sizes"] = {"users": conn.users, "records": conn.records, "users_cap": conn.users_cap, "rec_cap": conn.rec_cap}
out["users"] = [{"uid": u.uid, "user_id": u.user_id, "name": u.name} for u in conn.get_users()]
out["attendance"] = [
    {"user_id": a.user_id, "time": a.timestamp.strftime("%Y-%m-%d %H:%M:%S"), "verify": a.status, "state": a.punch}
    for a in conn.get_attendance()
]
out["templates"] = len(conn.get_templates())
if clear:
    conn.clear_attendance()
    conn.read_sizes()
    out["records_after_clear"] = conn.records
conn.enable_device()
conn.disconnect()
print(json.dumps(out))
