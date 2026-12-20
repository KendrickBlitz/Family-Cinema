"""Private workstation tool. Requires SSH access to the coordinator host."""
import base64
from datetime import datetime
import json
import os
import re
import subprocess
import tkinter as tk
from tkinter import ttk, messagebox

TARGET = os.getenv("SYNCSTAGE_ADMIN_SSH", "fundoomask@192.168.0.119")
STATES = {"active": "已授权", "pending": "待兑换", "revoked": "已撤销", "expired": "已过期"}


def request(action, label="", days=0, grant_id=""):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.@-]*", TARGET):
        raise ValueError("请检查 SSH 地址。")
    if action == "issue":
        label = label.strip()
        if not label.isprintable() or not 1 <= len(label.encode("utf-16-le")) // 2 <= 40:
            raise ValueError("请填写 1 至 40 个字的设备备注。")
        if not isinstance(days, int) or not 0 <= days <= 3650:
            raise ValueError("授权天数应在 0 至 3650 之间。")
        encoded = base64.urlsafe_b64encode(label.encode()).decode().rstrip("=")
        operation = f"issue {encoded} {days}"
    elif action == "revoke" and re.fullmatch("[a-f0-9]{16}", grant_id):
        operation = "revoke " + grant_id
    elif action == "list":
        operation = "list"
    else:
        raise ValueError("操作或授权编号无效。")
    result = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", TARGET,
         "docker exec cinema-lab node --no-warnings /app/dist/deviceAccess.js " + operation],
        capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise RuntimeError("无法管理设备，请检查服务器连接和 SSH 权限。")
    return json.loads(result.stdout)


def stamp(ms):
    return datetime.fromtimestamp(ms / 1000).strftime("%Y-%m-%d %H:%M") if ms else "长期"


class DeviceManager:
    def __init__(self, root):
        self.root = root
        root.title("SyncStage · 智能开房授权")
        root.minsize(740, 420)
        root.columnconfigure(0, weight=1)
        root.rowconfigure(0, weight=1)
        pane = ttk.Frame(root, padding=16)
        pane.grid(sticky="nsew")
        pane.columnconfigure(0, weight=1)
        pane.rowconfigure(4, weight=1)
        self.note, self.days = tk.StringVar(), tk.StringVar(value="0")
        self.code, self.info = tk.StringVar(), tk.StringVar()
        self.latest = None
        ttk.Label(pane, text="设备备注").grid(row=0, column=0, sticky="w")
        ttk.Label(pane, text="授权天数（从现在起，0 表示长期）").grid(row=0, column=1, sticky="w")
        ttk.Entry(pane, textvariable=self.note).grid(row=1, column=0, sticky="ew", padx=(0, 12))
        ttk.Spinbox(pane, textvariable=self.days, from_=0, to=3650).grid(row=1, column=1, sticky="ew", padx=(0, 12))
        ttk.Button(pane, text="生成设备邀请码", command=self.issue).grid(row=1, column=2, sticky="ew")
        ttk.Entry(pane, textvariable=self.code, state="readonly").grid(row=2, column=0, columnspan=2, sticky="ew", padx=(0, 12), pady=10)
        ttk.Button(pane, text="复制邀请码", command=self.copy).grid(row=2, column=2, sticky="ew")
        ttk.Label(pane, text="请私下发给房主，24 小时内限一台设备兑换。关闭窗口或再次生成后无法找回原邀请码。").grid(row=3, column=0, columnspan=3, sticky="w")
        columns = ("设备备注", "状态", "签发时间", "可兑换至", "授权到期")
        self.rows = ttk.Treeview(pane, columns=columns, selectmode="browse", show="headings", height=12)
        for name, width in zip(columns, [200, 80, 150, 150, 150]):
            self.rows.heading(name, text=name)
            self.rows.column(name, width=width)
        self.rows.grid(row=4, column=0, columnspan=3, sticky="nsew", pady=12)
        scroll = ttk.Scrollbar(pane, command=self.rows.yview)
        scroll.grid(row=4, column=3, sticky="ns", pady=12)
        self.rows.config(yscrollcommand=scroll.set)
        ttk.Label(pane, textvariable=self.info).grid(row=5, column=0, sticky="w")
        ttk.Button(pane, text="刷新", command=self.refresh).grid(row=5, column=1, sticky="e", padx=12)
        ttk.Button(pane, text="撤销所选授权", command=self.revoke).grid(row=5, column=2, sticky="ew")

    def refresh(self):
        records = request("list")
        self.rows.delete(*self.rows.get_children())
        for row in records:
            pending = row["status"] == "pending"
            self.rows.insert("", "end", iid=row["id"], values=(
                row["label"], STATES[row["status"]], stamp(row["created"]),
                stamp(row["redeemBy"]) if pending else "—", stamp(row["expires"])))
            if self.latest == row["id"] and not pending:
                self.code.set("")
        self.info.set(f"共 {len(records)} 条记录 · 撤销仅影响后续开房")

    def issue(self):
        if not re.fullmatch("[0-9]{1,4}", self.days.get()):
            raise ValueError("请填写授权天数。")
        grant = request("issue", self.note.get(), int(self.days.get()))
        self.latest = grant["id"]
        self.code.set(grant["code"])
        self.refresh()

    def copy(self):
        if not self.code.get():
            raise ValueError("请先生成设备邀请码。")
        self.root.clipboard_clear()
        self.root.clipboard_append(self.code.get())
        self.info.set("已复制，请私下发送给对应房主。")

    def revoke(self):
        selection = self.rows.selection()
        if not selection:
            raise ValueError("请先选择设备。")
        label, status, *_ = self.rows.item(selection[0], "values")
        if status not in ("待兑换", "已授权"):
            raise ValueError("该授权已失效。")
        if messagebox.askyesno("撤销授权", f"确认撤销「{label}」的开房授权？", default="no"):
            request("revoke", grant_id=selection[0])
            self.refresh()


if __name__ == "__main__":
    window = tk.Tk()
    window.report_callback_exception = lambda _, exc, tb: messagebox.showerror("操作失败", str(exc))
    manager = DeviceManager(window)
    window.after_idle(manager.refresh)
    window.mainloop()
