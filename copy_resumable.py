import os, sys, time, hashlib, glob

SRC = r"D:\music backup nov 14"
DST = "E:\\"
STATE = r"D:\copy_state"
CHUNK = 256 * 1024          # 256 KB per write
FSYNC_EVERY = 4 * 1024 * 1024  # fsync every 4 MB
SLEEP = 0.05                # 50 ms between chunks

os.makedirs(STATE, exist_ok=True)

def usb_present():
    return os.path.isdir(DST) and os.access(DST, os.W_OK)

def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)

def file_hash(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()

def copy_file(src, dst):
    """Resumable trickle copy. Returns True on success."""
    size = os.path.getsize(src)
    state_file = os.path.join(STATE, os.path.basename(src) + ".pos")

    # already done?
    if os.path.exists(dst) and os.path.getsize(dst) == size:
        # verify hash once
        if file_hash(src) == file_hash(dst):
            return True
        os.remove(dst)

    pos = 0
    if os.path.exists(state_file):
        try:
            pos = int(open(state_file).read().strip())
        except Exception:
            pos = 0
    pos = min(pos, size)

    if pos == 0 and os.path.exists(dst):
        try:
            os.remove(dst)  # stale partial without state
        except OSError:
            pass

    mode = 'r+b' if pos > 0 else 'w+b'

    with open(src, 'rb') as s, open(dst, mode) as d:
        s.seek(pos); d.seek(pos)
        since_sync = 0
        while pos < size:
            if not usb_present():
                try:
                    d.flush()
                except Exception:
                    pass
                open(state_file, 'w').write(str(pos))
                return 'usb_gone'
            try:
                data = s.read(CHUNK)
                if not data:
                    break
                d.write(data)
                pos += len(data)
                since_sync += len(data)
                if since_sync >= FSYNC_EVERY:
                    d.flush(); os.fsync(d.fileno()); since_sync = 0
                time.sleep(SLEEP)
            except OSError:
                try:
                    d.flush()
                except Exception:
                    pass
                open(state_file, 'w').write(str(pos))
                return 'usb_gone'
        try:
            d.flush(); os.fsync(d.fileno())
        except OSError:
            open(state_file, 'w').write(str(pos))
            return 'usb_gone'

    # verify
    if os.path.getsize(dst) != size or file_hash(src) != file_hash(dst):
        log(f"  HASH/SIZE MISMATCH: {os.path.basename(src)} - will retry")
        try:
            os.remove(dst); os.remove(state_file)
        except OSError:
            pass
        return False

    try:
        os.remove(state_file)
    except OSError:
        pass
    return True

def main():
    files = sorted(glob.glob(os.path.join(SRC, "*.mp4")))
    total = len(files)
    done = skipped = failed = 0
    log(f"Starting: {total} files")
    for i, src in enumerate(files, 1):
        name = os.path.basename(src)
        dst = os.path.join(DST, name)
        # skip verified existing
        if os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(src):
            skipped += 1
            continue
        while True:
            if not usb_present():
                log(f"USB not present - waiting for replug... (at file {i}/{total}: {name})")
                time.sleep(5)
                continue
            try:
                res = copy_file(src, dst)
            except Exception as e:
                log(f"  error on {name}: {e} - retrying")
                time.sleep(3)
                continue
            if res == 'usb_gone':
                log(f"USB dropped during {name} - will resume after replug")
                time.sleep(3)
                continue
            if res is True:
                done += 1
            else:
                failed += 1
            break
        if i % 10 == 0 or i == total:
            log(f"progress: {i}/{total} files ({done} copied, {skipped} skipped, {failed} failed)")
    log(f"ALL DONE: {done} copied, {skipped} skipped, {failed} failed")

if __name__ == "__main__":
    main()
