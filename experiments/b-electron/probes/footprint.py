"""渡した pid の physical footprint（MB）を JSON で出す。"""
import ctypes, json, sys
lib = ctypes.CDLL("/usr/lib/libproc.dylib")
out = {}
for pid in map(int, sys.argv[1:]):
    info = (ctypes.c_uint64 * 64)()
    # RUSAGE_INFO_V4。uuid が 16 バイト、そのあと 7 番目が ri_phys_footprint。
    if lib.proc_pid_rusage(pid, 4, info) == 0:
        out[pid] = round(info[2 + 7] / 1048576, 1)
print(json.dumps(out))
