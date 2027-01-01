"""Kiln's notebook kernel bridge: one IPython kernel (ipykernel, started with jupyter_client) behind JSON lines.

Kiln's server starts this under `unshare --net`, so the kernel and the code in the cells have no network at all.
The kernel's own sockets are Unix sockets (transport ipc), which need no network.

stdin, one JSON object per line:
  {"op": "run", "cells": [{"id": "<cell id>", "code": "..."}]}   queued; cells run one after another, and the
                                                   rest of a batch (Run All) is skipped after an error
  {"op": "interrupt"}  {"op": "restart"}  {"op": "stop"}
stdout, one JSON object per line:
  {"ev": "ready", "python": "3.12.1", "executable": "..."}
  {"ev": "missing", "module": "ipykernel"}          then the bridge exits
  {"ev": "output", "id": ..., "output": {nbformat 4 output}}
  {"ev": "clear", "id": ..., "wait": false}
  {"ev": "done", "id": ..., "status": "ok" | "error" | "aborted", "count": 3}
  {"ev": "restarted"}  {"ev": "dead", "message": "..."}
"""
import json
import os
import queue
import sys
import tempfile
import threading
import uuid

MAX_LINE = 4 * 1024 * 1024  # one output line; bigger outputs are replaced by a short note
WRITE = threading.Lock()


def send(obj):
    line = json.dumps(obj)
    if len(line) > MAX_LINE and obj.get("ev") == "output":
        line = json.dumps({"ev": "output", "id": obj["id"], "output": {
            "output_type": "stream", "name": "stderr", "text": "Kiln: this output is over 4 MB, so it is not shown.\n"}})
    with WRITE:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


try:
    import ipykernel  # noqa: F401  (the kernel the notebook runs in)
except ImportError:
    send({"ev": "missing", "module": "ipykernel"})
    sys.exit(3)
try:
    from jupyter_client.manager import KernelManager
except ImportError:
    send({"ev": "missing", "module": "jupyter_client"})
    sys.exit(3)


def output_of(msg):
    """The nbformat 4 output for an iopub message, or None."""
    t, c = msg["msg_type"], msg["content"]
    if t == "stream":
        return {"output_type": "stream", "name": c.get("name", "stdout"), "text": c.get("text", "")}
    if t == "execute_result":
        return {"output_type": "execute_result", "execution_count": c.get("execution_count"),
                "data": c.get("data", {}), "metadata": c.get("metadata", {})}
    if t in ("display_data", "update_display_data"):
        return {"output_type": "display_data", "data": c.get("data", {}), "metadata": c.get("metadata", {})}
    if t == "error":
        return {"output_type": "error", "ename": c.get("ename", ""), "evalue": c.get("evalue", ""),
                "traceback": c.get("traceback", [])}
    return None


def main():
    cwd = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    prefix = os.path.join(tempfile.gettempdir(), "kiln-nb-" + uuid.uuid4().hex[:12])
    km = KernelManager(kernel_name="python3")
    km.transport = "ipc"  # Unix sockets: the kernel needs no network, and has none
    km.ip = prefix
    km.connection_file = prefix + "-kernel.json"
    km.start_kernel(cwd=cwd)
    kc = km.client()
    kc.start_channels()
    try:
        kc.wait_for_ready(timeout=60)
    except RuntimeError as e:
        send({"ev": "dead", "message": "The Python kernel did not start: %s" % e})
        km.shutdown_kernel(now=True)
        return
    send({"ev": "ready", "python": "%d.%d.%d" % sys.version_info[:3], "executable": sys.executable})

    runs = queue.Queue()
    stopping = threading.Event()

    def read_ops():
        for line in sys.stdin:
            try:
                op = json.loads(line)
            except ValueError:
                continue
            kind = op.get("op")
            if kind == "run" and isinstance(op.get("cells"), list):
                runs.put(op)
            elif kind == "interrupt":
                km.interrupt_kernel()
            elif kind in ("restart", "stop"):
                runs.put(op)
                if kind == "stop":
                    break
        stopping.set()
        runs.put({"op": "stop"})

    threading.Thread(target=read_ops, daemon=True).start()

    def drop_queued(status):
        while True:
            try:
                op = runs.get_nowait()
            except queue.Empty:
                return
            if op.get("op") == "run":
                for cell in op["cells"]:
                    send({"ev": "done", "id": cell.get("id"), "status": status, "count": None})
            else:
                runs.put(op)
                return

    def run(op):
        msg_id = kc.execute(op["code"], store_history=True, allow_stdin=False, stop_on_error=True)
        count = None
        while True:
            try:
                msg = kc.get_iopub_msg(timeout=0.5)
            except queue.Empty:
                if not km.is_alive():
                    send({"ev": "done", "id": op["id"], "status": "error", "count": count})
                    send({"ev": "dead", "message": "The Python kernel stopped. Restart it to run cells again."})
                    return False
                continue
            if msg.get("parent_header", {}).get("msg_id") != msg_id:
                continue
            t = msg["msg_type"]
            if t == "execute_input":
                count = msg["content"].get("execution_count")
            elif t == "clear_output":
                send({"ev": "clear", "id": op["id"], "wait": bool(msg["content"].get("wait"))})
            elif t == "status" and msg["content"].get("execution_state") == "idle":
                break
            else:
                out = output_of(msg)
                if out is not None:
                    send({"ev": "output", "id": op["id"], "output": out})
        status = "ok"
        try:
            while True:
                reply = kc.get_shell_msg(timeout=5)
                if reply.get("parent_header", {}).get("msg_id") == msg_id:
                    status = reply["content"].get("status", "ok")
                    count = reply["content"].get("execution_count", count)
                    break
        except queue.Empty:
            pass
        send({"ev": "done", "id": op["id"], "status": status, "count": count})
        return status == "ok"

    try:
        while True:
            op = runs.get()
            kind = op.get("op")
            if kind == "stop":
                break
            if kind == "restart":
                drop_queued("aborted")
                km.restart_kernel(now=True)
                kc.wait_for_ready(timeout=60)
                send({"ev": "restarted"})
                continue
            cells = [c for c in op["cells"] if isinstance(c, dict) and isinstance(c.get("code"), str)]
            for i, cell in enumerate(cells):
                if not run(cell):  # like Jupyter: after an error, the cells waiting in Run All do not run
                    for rest in cells[i + 1:]:
                        send({"ev": "done", "id": rest.get("id"), "status": "aborted", "count": None})
                    drop_queued("aborted")
                    break
    finally:
        kc.stop_channels()
        km.shutdown_kernel(now=True)


if __name__ == "__main__":
    main()
