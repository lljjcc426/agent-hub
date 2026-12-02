"""Manage a workspace-owned loopback llama.cpp server with a per-instance PID guard."""
import argparse
import fcntl
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import time


def json_write(file, data):
    pending = file.with_suffix(".tmp")
    pending.write_text(json.dumps(data, indent=2) + "\n")
    pending.chmod(0o600)
    pending.replace(file)


def identity(pid):
    result = subprocess.run(["ps", "-p", str(pid), "-o", "lstart=", "-o", "comm="],
                            capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ""


def health(port):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        conn.request("GET", "/health")
        r = conn.getresponse()
        return r.status == 200 and json.loads(r.read()).get("status") == "ok"
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("action", choices=["start", "status", "stop"])
    cli.add_argument("--state", required=True, type=Path, help="private directory for configuration, PID, log and slot cache")
    cli.add_argument("--server", type=Path, help="llama-server executable (first start)")
    cli.add_argument("--model-file", type=Path, help="GGUF weights (first start)")
    cli.add_argument("--port", type=int, default=19272)
    args = cli.parse_args()
    state = args.state.resolve()
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (state / "control.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        saved, active = state / "config.json", state / "process.json"
        record = json.loads(active.read_text()) if active.exists() else {}
        owned = bool(record.get("identity")) and identity(record["pid"]) == record["identity"]
        if args.action == "status":
            ok = owned and health(record["port"])
            print(json.dumps({"running": owned, "healthy": ok, "pid": record.get("pid") if owned else None,
                              "baseUrl": "http://127.0.0.1:" + str(record.get("port", args.port)) + "/v1",
                              "log": str(state / "server.log")}))
            return 0 if ok else 1
        if args.action == "stop":
            if not owned:
                raise SystemExit("No matching owned process. No signal was sent.")
            os.kill(record["pid"], signal.SIGINT)
            for _ in range(100):
                if identity(record["pid"]) != record["identity"]:
                    active.unlink()
                    print("Stopped owned server")
                    return 0
                time.sleep(0.1)
            raise SystemExit("Owned server is still exiting; inspect status and log.")
        if owned:
            print("Already running:", record["pid"])
            return 0
        conf = json.loads(saved.read_text()) if saved.exists() else {}
        if args.server and args.model_file:
            conf = {"binary": str(args.server.resolve(strict=True)), "model": str(args.model_file.resolve(strict=True)),
                    "port": args.port}
        if not conf or not os.access(conf["binary"], os.X_OK) or not Path(conf["model"]).is_file():
            raise SystemExit("Supply --server and --model-file for the first start")
        port = int(conf["port"])
        with socket.socket() as probe:
            probe.settimeout(1)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                raise SystemExit("Port is already in use. Refusing to adopt a different server.")
        slots = state / "slots"
        slots.mkdir(mode=0o700, exist_ok=True)
        cmd = [conf["binary"], "--model", conf["model"], "--alias", "qwen3-8b", "--host", "127.0.0.1",
               "--port", str(port), "--ctx-size", "32768", "--parallel", "2", "--temp", "0", "--seed", "42",
               "--jinja", "--reasoning", "off", "--cache-ram", "0", "--metrics", "--slot-save-path", str(slots)]
        with (state / "server.log").open("ab") as log:
            proc = subprocess.Popen(cmd, cwd=state, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                    start_new_session=True, close_fds=True)
        record = {"pid": proc.pid, "identity": identity(proc.pid), "port": port}
        json_write(active, record)
        json_write(saved, conf)
        for _ in range(120):
            if proc.poll() is not None:
                active.unlink(missing_ok=True)
                raise SystemExit("Server exited during startup. Inspect " + str(state / "server.log"))
            if health(port) and identity(proc.pid) == record["identity"]:
                # Check again after the first handshake so an occupied port cannot
                # make this process appear healthy while it is still starting.
                time.sleep(0.2)
                if proc.poll() is None:
                    print(json.dumps({"pid": proc.pid, "baseUrl": f"http://127.0.0.1:{port}/v1", "model": "qwen3-8b"}))
                    return 0
            time.sleep(0.5)
        if proc.poll() is None:
            proc.terminate()
        raise SystemExit("Server did not become healthy. Inspect " + str(state / "server.log"))


if __name__ == "__main__":
    raise SystemExit(main())
