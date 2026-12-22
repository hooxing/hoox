import { shellSingleQuote } from "./shell-quote.js";

export function resourceFilesystemCommand(
  action: "init" | "probe" | "assemble" | "cold" | "commit" | "publish" | "cleanup",
  staging: string,
  args: readonly string[] = [],
): string {
  return `set -eu
uid=$(id -u)
gid=$(id -g)
if [ "$uid" = 0 ]; then set --; else set -- sudo -n --; fi
exec "$@" python3 -IS -c ${shellSingleQuote(program)} ${shellSingleQuote(action)} ${shellSingleQuote(staging)} "$uid" "$gid" ${args.map(shellSingleQuote).join(" ")}`;
}

// 只接受 Worker 给出的路径、长度与摘要。上传内容是定长正文序列，不能声明输出路径或文件类型。
const program = String.raw`
import base64, errno, fcntl, gzip, hashlib, json, os, re, stat, sys
from contextlib import contextmanager
from pathlib import Path

action, stage_arg, uid, gid, *args = sys.argv[1:]
root = Path("/resources")
stage = Path(stage_arg)
incoming = stage / "incoming"
tree = stage / "tree"
direct_input = Path("/tmp") / stage.name
if not re.fullmatch(r"/\.hoox-resourcefs-[0-9a-f-]{36}", stage_arg):
    raise ValueError("invalid staging path")

def directory(path, mode=0o700):
    path.mkdir(mode=mode)
    path.chmod(mode)

@contextmanager
def open_regular(root_dir, relative):
    # 逐级打开目录，避免父路径或叶子中的符号链接重定向复制。
    parts = relative.split("/")
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
    fd = os.open(root_dir, flags)
    try:
        for part in parts[:-1]:
            next_fd = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        file_fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, "rb") as file:
            if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                raise OSError("not a regular file")
            yield file
    finally:
        os.close(fd)

def checked_manifest():
    source, sha, length = args[:3]
    size = int(length)
    if sha == "-":
        compressed = base64.b64decode(source, validate=True)
    else:
        with open_regular(incoming, source) as file:
            compressed = file.read(size + 1)
        if hashlib.sha256(compressed).hexdigest() != sha:
            raise ValueError("invalid manifest digest")
    if len(compressed) != size:
        raise ValueError("invalid manifest size")
    plan = json.loads(gzip.decompress(compressed))
    paths = [p for p, _, _ in plan["files"]] + [p for p, _ in plan["aliases"]] + plan["dirs"]
    if len(paths) != len(set(paths)):
        raise ValueError("duplicate path")
    for path in paths:
        if not isinstance(path, str) or len(path.encode()) > 4096 or "\0" in path:
            raise ValueError("invalid path")
        if any(part in ("", ".", "..") for part in path.split("/")):
            raise ValueError("unsafe path")
    for _, count, digest in plan["files"]:
        if type(count) is not int or count < 0 or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("invalid file descriptor")
    return plan

def permissions(info, mode):
    return info.st_uid == 0 and info.st_gid == 0 and stat.S_IMODE(info.st_mode) == mode

def verified(file, count, expected):
    digest = hashlib.sha256()
    remaining = count
    while remaining:
        data = file.read(min(remaining, 256 * 1024))
        if not data:
            return False
        digest.update(data)
        remaining -= len(data)
    return not file.read(1) and digest.hexdigest() == expected

def probe(plan):
    valid = []
    stats = []
    healthy = True
    for path, count, digest in plan["files"]:
        try:
            with open_regular(root, path) as file:
                info = os.fstat(file.fileno())
                good = info.st_size == count and verified(file, count, digest)
        except OSError:
            info, good = None, False
        valid.append("1" if good else "0")
        stats.append(info)
        healthy = healthy and good and permissions(info, 0o444)
    children = {path: set() for path in [""] + plan["dirs"]}
    for path in plan["dirs"] + [file[0] for file in plan["files"]] + [alias[0] for alias in plan["aliases"]]:
        parent, _, name = path.rpartition("/")
        children[parent].add(name)
    if healthy:
        try:
            for rel, expected in children.items():
                path = root / rel
                info = path.lstat()
                if not stat.S_ISDIR(info.st_mode) or not permissions(info, 0o555):
                    healthy = False
                    break
                with os.scandir(path) as entries:
                    left = expected.copy()
                    for entry in entries:
                        if entry.name not in left:
                            healthy = False
                            break
                        left.remove(entry.name)
                    if not healthy or left:
                        healthy = False
                        break
            if healthy:
                for path, index in plan["aliases"]:
                    info = (root / path).lstat()
                    if not stat.S_ISREG(info.st_mode) or not os.path.samestat(info, stats[index]):
                        healthy = False
                        break
            if healthy:
                healthy = all(link.is_symlink() and os.readlink(link) == str(target)
                              for link, target in entrypoints(plan["thread"]))
        except OSError:
            healthy = False
    print("view:" + ("1" if healthy else "0") + ":" + "".join(valid))

def transfer(file, item):
    path, size, expected = item
    with (tree / path).open("xb") as target:
        remaining = size
        digest = hashlib.sha256()
        while remaining:
            data = file.read(min(remaining, 256 * 1024))
            if not data:
                raise ValueError("truncated file")
            target.write(data)
            digest.update(data)
            remaining -= len(data)
        if digest.hexdigest() != expected:
            raise ValueError("file digest mismatch")
    (tree / path).chmod(0o444)

def assemble(plan):
    files = plan["files"]
    keep = plan["keep"]
    batches = plan["batches"]
    if sorted(keep + [index for group in batches for index in group]) != list(range(len(files))):
        raise ValueError("invalid input plan")
    previous = stage / "previous"
    source = root
    if plan["fromStaging"]:
        tree.rename(previous)
        source = previous
    directory(tree)
    for path in plan["dirs"]:
        directory(tree / path)
    for index in keep:
        item = files[index]
        try:
            with open_regular(source, item[0]) as file:
                if os.fstat(file.fileno()).st_size != item[1]:
                    raise ValueError("local source changed")
                transfer(file, item)
                if file.read(1):
                    raise ValueError("local source changed")
        except (OSError, ValueError):
            # 复用来源在探测之后发生漂移。Worker 将丢弃整棵 staging 并重建一次。
            sys.exit(75)
    for sequence, group in enumerate(batches, plan["batchBase"]):
        payload = direct_input if plan["direct"] else incoming / ("body-" + str(sequence))
        with open_regular(payload.parent, payload.name) as file:
            if os.fstat(file.fileno()).st_size != sum(files[index][1] for index in group):
                raise ValueError("unexpected payload size")
            for index in group:
                transfer(file, files[index])
            if file.read(1):
                raise ValueError("trailing payload")
        payload.unlink()
    for path, index in plan["aliases"]:
        os.link(tree / files[index][0], tree / path, follow_symlinks=False)
    for path in reversed(plan["dirs"]):
        (tree / path).chmod(0o555)
    tree.chmod(0o555)
    if plan["fromStaging"]:
        remove_tree(previous)

def entrypoints(thread):
    if not thread or "/" in thread or thread in (".", ".."):
        raise ValueError("unsafe thread")
    return [(Path("/history"), root / "history"),
            (Path("/thread-files"), root / ".thread-files" / thread / "files")]

def root_identity():
    try:
        info = root.lstat()
        return str(info.st_dev) + ":" + str(info.st_ino)
    except FileNotFoundError:
        return "-"

def reject_mounts(path):
    path = str(path)
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as mounts:
        for row in mounts:
            target = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), row.split()[4])
            if target == path or target.startswith(path + "/"):
                raise ValueError("snapshot contains a mount")

def remove_tree(path):
    if path.exists():
        import shutil
        reject_mounts(path)
        shutil.rmtree(path)

def publish(thread, expected):
    if root_identity() != expected:
        raise ValueError("previous snapshot changed")
    reject_mounts(root)
    stage.chmod(0o700)
    for link, target in entrypoints(thread):
        if link.is_symlink():
            if os.readlink(link) != str(target):
                raise ValueError("invalid entrypoint")
        else:
            if link.exists():
                link.rmdir()
            link.symlink_to(target)
    try:
        # 新模板的空目录可直接原子替换，重用非空目录时才加载交换所需的库。
        tree.replace(root)
    except OSError as error:
        if error.errno not in (errno.EEXIST, errno.ENOTEMPTY, errno.ENOTDIR, errno.EISDIR):
            raise
        import ctypes
        # RENAME_EXCHANGE 原子替换非空目录。旧目录移到私有 staging，由 cleanup 回收。
        rename = ctypes.CDLL(None, use_errno=True).renameat2
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        if rename(-100, os.fsencode(tree), -100, os.fsencode(root), 2):
            raise OSError(ctypes.get_errno(), "ResourceFS exchange failed")

@contextmanager
def publication_lock(register):
    # 这里只约束 guest 中可能延迟完成的 RPC。授权与内容身份仍由 Worker 决定。
    fd = os.open("/.hoox-resourcefs.lock",
                 os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CREAT, 0o600)
    with os.fdopen(fd, "r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        identity = stage.name.encode()
        if register:
            lock.truncate(0)
            lock.write(identity)
            lock.flush()
        elif lock.read(128) != identity:
            raise ValueError("snapshot preparation superseded")
        yield

def initialize():
    directory(stage, 0o711)
    directory(incoming)
    os.chown(incoming, int(uid), int(gid))

def commit(plan, expected):
    assemble(plan)
    publish(plan["thread"], expected)
    remove_tree(stage)
    direct_input.unlink(missing_ok=True)

if action == "init":
    initialize()
    with publication_lock(True):
        print(root_identity())
elif action == "probe":
    with publication_lock(True):
        probe(checked_manifest())
elif action == "assemble":
    assemble(checked_manifest())
elif action == "commit":
    with publication_lock(False):
        commit(checked_manifest(), args[3])
elif action == "cold":
    with publication_lock(True):
        initialize()
        expected = root_identity()
        plan = checked_manifest()
        assemble(plan)
        publish(plan["thread"], expected)
        if os.path.lexists(tree) or any(incoming.iterdir()):
            remove_tree(stage)
        else:
            incoming.rmdir()
            stage.rmdir()
elif action == "publish":
    with publication_lock(False):
        publish(*args)
        remove_tree(stage)
        direct_input.unlink(missing_ok=True)
elif action == "cleanup":
    remove_tree(stage)
    direct_input.unlink(missing_ok=True)
else:
    raise ValueError("invalid action")
`;
