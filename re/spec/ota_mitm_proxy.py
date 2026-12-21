#!/usr/bin/env python3
"""
ota_mitm_proxy.py -- Mac-only reverse-proxy MITM for a STOCK Oclean X Ultra 20.

No ARP spoofing, no iptables/pf, no root. It relies on the brush's "http_domain"
NVS value already pointing at this box (set over BLE with ble_ota_flash.py). The
brush then sends ALL its cloud traffic here as plain HTTP; this proxy forwards it
to the genuine Oclean cloud over HTTPS, returns the real replies unchanged (so the
brush's normal flow completes and it does NOT reboot-loop), and rewrites ONLY:

  POST .../OTA/v1/V1Brush/OTAUpGrade
      request : downgrade the reported ota/voice/img versions to OLD_VERSION, so the
                cloud offers a genuine upgrade instead of "already up to date".
      response: force data.otaFilePath -> http://<this-host>/ota.bin and isAppDown.

  GET  /ota.bin  ->  the local custom image, with HTTP Range (206) support.

Everything else is proxied verbatim. Logic mirrors flash/oclean_flash_addon.py.

Usage:
    python3 ota_mitm_proxy.py --bind 0.0.0.0 --port 8080 \
        --self-host 192.168.178.141:8080 --fw oclean_custom_ota.bin
"""
import argparse
import http.client
import json
import os
import ssl
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CLOUD_HOST = "hwapicore.oclean.com"   # genuine Oclean cloud (upstream)
OLD_VERSION = "0.0.0.1"               # version the OTAUpGrade request is downgraded to
TARGET_VERSION = "1.3.3.7"            # advertised newOTAVersion (cosmetic)

FW_PATH = None
SELF_HOST = None                      # "ip:port" the brush reaches us on
APP_DOWN = False                      # isAppDown in the rewritten reply

# request headers we must not forward verbatim upstream
_DROP_REQ_HEADERS = {"host", "content-length", "accept-encoding", "connection",
                     "proxy-connection", "keep-alive", "transfer-encoding"}
# response headers we regenerate ourselves
_DROP_RESP_HEADERS = {"content-length", "transfer-encoding", "connection",
                      "content-encoding", "keep-alive"}


def _log(msg):
    print(msg, flush=True)


def _forward(method, path, body, in_headers):
    """Forward a request to the genuine cloud over HTTPS. Returns (status, headers, body)."""
    headers = {k: v for k, v in in_headers.items() if k.lower() not in _DROP_REQ_HEADERS}
    headers["Host"] = CLOUD_HOST
    headers["Accept-Encoding"] = "identity"
    if body is not None:
        headers["Content-Length"] = str(len(body))
    ctx = ssl.create_default_context()
    conn = http.client.HTTPSConnection(CLOUD_HOST, 443, timeout=20, context=ctx)
    try:
        conn.request(method, path, body=body, headers=headers)
        r = conn.getresponse()
        data = r.read()
        resp_headers = [(k, v) for k, v in r.getheaders()
                        if k.lower() not in _DROP_RESP_HEADERS]
        return r.status, resp_headers, data
    finally:
        conn.close()


def _downgrade_otaupgrade(body):
    try:
        obj = json.loads(body.decode("utf-8", "replace"))
    except Exception as e:
        _log(f"    [!] OTAUpGrade request not JSON ({e}) -- forwarding unchanged")
        return body
    orig = {k: obj.get(k) for k in ("ota", "voice", "img")}
    for k in ("ota", "voice", "img"):
        if k in obj:
            obj[k] = OLD_VERSION
    _log(f"    <<< request downgraded: {orig} -> {OLD_VERSION}")
    return json.dumps(obj).encode()


def _rewrite_otaupgrade(status, body):
    try:
        obj = json.loads(body.decode("utf-8", "replace"))
    except Exception as e:
        _log(f"    [!] OTAUpGrade reply not JSON ({e}) -- passing through")
        return body
    _log(f"    OTAUpGrade cloud reply (after downgrade): {json.dumps(obj)[:400]}")
    d = obj.get("data")
    if not isinstance(d, dict):
        d = {}
    base = f"http://{SELF_HOST}"
    before = {k: d.get(k) for k in ("newOTAVersion", "otaFilePath")}
    d["newOTAVersion"] = TARGET_VERSION
    d["newVoiceVersion"] = TARGET_VERSION
    d["newImgVersion"] = TARGET_VERSION
    d["otaFilePath"] = base + "/ota.bin"
    d["voiceFilePath"] = base + "/voc.bin"
    d["imgFilePath"] = base + "/img.bin"
    d["isAppDown"] = APP_DOWN
    obj["data"] = d
    obj["state"] = True
    obj["code"] = 0
    obj.setdefault("msg", "Success")
    _log(f"    >>> OTAUpGrade rewritten: {before} -> otaFilePath={d['otaFilePath']} "
         f"isAppDown={APP_DOWN}")
    return json.dumps(obj).encode()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, status, headers, body):
        self.send_response(status)
        sent = set()
        for k, v in headers:
            self.send_header(k, v)
            sent.add(k.lower())
        if "content-length" not in sent:
            self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _serve_image(self):
        try:
            size = os.path.getsize(FW_PATH)
            f = open(FW_PATH, "rb")
        except OSError as e:
            self._send(404, [("Content-Type", "text/plain")], f"no image: {e}".encode())
            return
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        partial = False
        if rng and rng.lower().startswith("bytes="):
            try:
                a, _, b = rng.split("=", 1)[1].split(",")[0].partition("-")
                start = int(a) if a else 0
                end = int(b) if b else size - 1
                end = min(end, size - 1)
                partial = True
                if start > end or start >= size:
                    f.close()
                    self._send(416, [("Content-Range", f"bytes */{size}")], b"")
                    return
            except Exception:
                start, end, partial = 0, size - 1, False
        f.seek(start)
        chunk = f.read(end - start + 1)
        f.close()
        hdrs = [("Content-Type", "application/octet-stream"), ("Accept-Ranges", "bytes")]
        if partial:
            hdrs.append(("Content-Range", f"bytes {start}-{end}/{size}"))
        self._send(206 if partial else 200, hdrs, chunk)
        kind = f"206 [{start}-{end}/{size}]" if partial else f"200 full {size}B"
        _log(f"    >>> SERVE ota.bin {kind} ({len(chunk)}B)")

    def _is_image(self, path):
        p = path.split("?", 1)[0]
        return p.endswith("/ota.bin") or p.endswith("ota.bin")

    def do_GET(self):
        if self._is_image(self.path):
            _log(f"[brush] GET {self.path.split('?',1)[0]}  -> local image")
            self._serve_image()
            return
        try:
            status, headers, body = _forward("GET", self.path, None, self.headers)
            self._send(status, headers, body)
        except Exception as e:
            _log(f"    [!] upstream GET failed: {e}")
            self._send(502, [("Content-Type", "text/plain")], b"upstream error")

    def do_POST(self):
        path = self.path
        body = self._read_body()
        is_ota = path.split("?", 1)[0].endswith("OTAUpGrade")
        tag = "  <<OTAUpGrade>>" if is_ota else ""
        _log(f"[brush] POST {path.split('?',1)[0]}{tag}")
        if is_ota and body:
            _log(f"    req-body: {body.decode('utf-8','replace')[:300]}")
            body = _downgrade_otaupgrade(body)
        try:
            status, headers, rbody = _forward("POST", path, body, self.headers)
        except Exception as e:
            _log(f"    [!] upstream POST failed: {e}")
            self._send(502, [("Content-Type", "text/plain")], b"upstream error")
            return
        if is_ota:
            rbody = _rewrite_otaupgrade(status, rbody)
            headers = [(k, v) for k, v in headers if k.lower() != "content-type"]
            headers.append(("Content-Type", "application/json"))
        self._send(status, headers, rbody)


def main():
    global FW_PATH, SELF_HOST, APP_DOWN
    ap = argparse.ArgumentParser(description="Mac-only reverse-proxy MITM for the Oclean OTA.")
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--fw", required=True, help="custom image to serve as ota.bin")
    ap.add_argument("--self-host", required=True, help='how the brush reaches us, "ip:port"')
    ap.add_argument("--app-down", choices=["true", "false"], default="false",
                    help="isAppDown in the rewritten reply (default false = device-side flash)")
    args = ap.parse_args()
    if not os.path.isfile(args.fw):
        sys.exit(f"image not found: {args.fw}")
    FW_PATH = os.path.abspath(args.fw)
    SELF_HOST = args.self_host
    APP_DOWN = (args.app_down == "true")
    srv = ThreadingHTTPServer((args.bind, args.port), Handler)
    _log(f"[*] reverse-proxy MITM on http://{args.bind}:{args.port} -> https://{CLOUD_HOST}")
    _log(f"[*] serving {FW_PATH} ({os.path.getsize(FW_PATH)} bytes) as ota.bin")
    _log(f"[*] OTAUpGrade: downgrade ota/voice/img -> {OLD_VERSION}; "
         f"rewrite otaFilePath -> http://{SELF_HOST}/ota.bin; isAppDown={APP_DOWN}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        _log("\n[*] bye")


if __name__ == "__main__":
    main()
