"""Test stand-in for jupyter_client's KernelManager: runs cells with exec() inside the bridge process and answers with
the same iopub and shell messages a real kernel sends. It lets the tests check kernel_bridge.py and the network block
on a machine without ipykernel. The real kernel is checked by hand (see HANDOFF.md)."""
import contextlib
import io
import os
import queue
import traceback


class FakeClient:
    def __init__(self):
        self.iopub, self.shell, self.count, self.ns = queue.Queue(), queue.Queue(), 0, {}

    def start_channels(self):
        pass

    def stop_channels(self):
        pass

    def wait_for_ready(self, timeout=None):
        pass

    def execute(self, code, **kw):
        self.count += 1
        ph = {"msg_id": "m%d" % self.count}
        put = lambda t, c: self.iopub.put({"msg_type": t, "content": c, "parent_header": ph})
        put("status", {"execution_state": "busy"})
        put("execute_input", {"execution_count": self.count})
        out, status, err = io.StringIO(), "ok", None
        try:
            with contextlib.redirect_stdout(out):
                exec(code, self.ns)
        except Exception as e:  # noqa: BLE001
            status, err = "error", e
        if out.getvalue():
            put("stream", {"name": "stdout", "text": out.getvalue()})
        if "CLEAR" in code:
            put("clear_output", {"wait": False})
        if "IMAGE" in code:
            put("display_data", {"data": {"image/png": "iVBORw0KGgo=", "text/plain": "<Figure>"}, "metadata": {}})
        if err is not None:
            put("error", {"ename": type(err).__name__, "evalue": str(err), "traceback": traceback.format_exception_only(type(err), err)})
        put("status", {"execution_state": "idle"})
        self.shell.put({"parent_header": ph, "content": {"status": status, "execution_count": self.count}})
        return ph["msg_id"]

    def get_iopub_msg(self, timeout=None):
        return self.iopub.get(timeout=timeout)

    def get_shell_msg(self, timeout=None):
        return self.shell.get(timeout=timeout)


class KernelManager:
    def __init__(self, kernel_name=None):
        self.c = FakeClient()

    def start_kernel(self, cwd=None, **kw):
        os.chdir(cwd)

    def client(self):
        return self.c

    def is_alive(self):
        return True

    def interrupt_kernel(self):
        pass

    def restart_kernel(self, now=False):
        self.c.ns.clear()
        self.c.count = 0

    def shutdown_kernel(self, now=False):
        pass
