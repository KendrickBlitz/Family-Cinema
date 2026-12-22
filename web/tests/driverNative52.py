# Built-in worker smoke test. Never change desktop or driver settings.
import ctypes as c
import os
from pathlib import Path
import struct
import subprocess as sp

app = Path(os.environ.get("SRE_APP", "desktop/target/release")).resolve() / "SyncStage3D.exe"
kernel = c.WinDLL("kernel32", use_last_error=True)
kernel.CreateFileMappingW.restype = c.c_void_p


def check(w, h, x, y, high):
    size = w*h*4 + x*y*(8 if high else 4)
    handle = c.c_void_p(kernel.CreateFileMappingW(c.c_void_p(-1), None, 4, 0, size, None))
    if not handle:
        raise c.WinError(c.get_last_error())
    try:
        if not kernel.SetHandleInformation(handle, 1, 1):
            raise c.WinError(c.get_last_error())
        si = sp.STARTUPINFO()
        si.lpAttributeList = {"handle_list": [handle.value]}
        request = struct.pack("<QIIII", handle.value, w, h, x | (int(high)<<31), y)
        result = sp.run([app, "--rtx-driver-worker"], startupinfo=si, timeout=25,
                        input=request + b"\x01", stdout=sp.PIPE)
        if result.returncode == 0:
            assert result.stdout == b"\0\0", result.stdout
        else:
            assert result.stdout == bytes([result.returncode]), result.stdout
            assert result.returncode in ({42,43} if high and x>w else {43} if high else {42})
        print(w, h, x, y, "HDR" if high else "SDR", result.returncode)
        return result.returncode
    finally:
        kernel.CloseHandle(handle)


if __name__ == "__main__":
    results = [check(1280, 720, 1920, 1080, False), check(1920, 1080, 1920, 1080, True),
               check(1280, 720, 1920, 1080, True)]
    if os.environ.get("SRE_EXPECT_DRIVER_OFF") == "1":
        assert results[:2] == [42,43] and results[2] in (42,43), results
