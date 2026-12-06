"""python.run guardrails: workspace boundary, no network, no child processes.

The host runs the interpreter in isolated mode (-I -B) with a private HOME and no
inherited environment, so this module only has to keep one script inside the
workspace and sandbox it was given. It is a guardrail, not a hardened jail: the
host never claims a containment guarantee for arbitrary code.
"""
import io
import re
import json
import os
import sys
import types




MUTATION_EVENTS = {
    "os.remove": ((0, 1),),
    "os.rmdir": ((0, 1),),
    "os.mkdir": ((0, 2),),
    "os.chmod": ((0, 2),),
    "os.chown": ((0, 3),),
    "os.utime": ((0, 3),),
    "os.truncate": ((0, None),),
    "os.mkfifo": ((0, 2),),
    "os.mknod": ((0, None),),
    "os.rename": ((0, 2), (1, 3)),
    "os.replace": ((0, 2), (1, 3)),
    "os.setxattr": ((0, None),),
    "os.removexattr": ((0, None),),
}
CHILD_EVENTS = (
    "subprocess.",
    "socket.",
    "ctypes.",
    "os.exec",
    "os.spawn",
    "os.posix_spawn",
    "os.startfile",
    "os.fork",
    "os.forkpty",
)
DEVICE_PATHS = {"/dev/null", "/dev/urandom", "/dev/random"}


def canonical(value):
    return os.path.normcase(os.path.realpath(os.fsdecode(value)))


def inside(target, root):
    try:
        return os.path.commonpath([target, root]) == root
    except ValueError:
        return False


class Sandbox:
    def __init__(self, config):
        self.private = canonical(config["private"])
        self.guard = canonical(__file__)
        self.script = canonical(config["script"])
        self.root = canonical(config["sandbox"])
        self.read_roots = [canonical(root) for root in config["readRoots"]]
        self.write_roots = [canonical(root) for root in config["writeRoots"]]
        self.blocked = {extension.lower() for extension in config["blockedExtensions"]}
        self.max_depth = int(config["maxDepth"])
        self.restricted = bool(config["restricted"])
        self.workspace_roots = [canonical(root) for root in config.get("workspaceRoots", [])]
        self.process_scratch = canonical(config["processScratch"]) if config.get("processScratch") else None
        policy = config.get("processArtifacts") or {}
        self.process_directory_names = {name.lower() for name in policy.get("directoryNames", [])}
        self.process_directory_pattern = policy.get("directoryPattern") or ""
        self.root_screenshot_extensions = {ext.lower() for ext in policy.get("rootScreenshotExtensions", [])}
        self.root_asset_basenames = {name.lower() for name in policy.get("rootAssetBasenames", [])}
        self.runtime = canonical(sys.base_prefix)
        self.violation_file = os.path.join(self.private, "denied")
        self.violation = None
        self.denying = False

    
    @staticmethod
    def _root_of(target, roots):
        return next((root for root in roots if inside(target, root)), None)

    def _check_depth(self, target, root):
        depth = len([part for part in os.path.relpath(target, root).split(os.sep) if part not in ("", ".")])
        if depth > self.max_depth:
            raise PermissionError("Path depth %d exceeds the sandbox maximum of %d: %s" % (depth, self.max_depth, target))

    def _check_extension(self, target):
        extension = os.path.splitext(target)[1].lower()
        if extension in self.blocked:
            raise PermissionError("Blocked extension %s: %s" % (extension, target))

    def _is_process_directory(self, name):
        lowered = name.lower()
        if lowered in self.process_directory_names:
            return True
        return bool(self.process_directory_pattern and re.search(self.process_directory_pattern, lowered))

    def _check_process_artifact(self, target):
        if self.process_scratch and inside(target, self.process_scratch):
            return
        root = self._root_of(target, self.workspace_roots)
        if root is None or target == root:
            return
        relative = os.path.relpath(target, root)
        parts = [part for part in relative.split(os.sep) if part not in ("", ".")]
        if any(self._is_process_directory(part) for part in parts):
            raise PermissionError(
                "Process artifacts cannot be written inside the workspace (refused: %s). Write them under the session scratch directory instead: %s"
                % (relative.replace(os.sep, "/"), self.process_scratch or "")
            )
        if len(parts) == 1:
            name = parts[0]
            extension = os.path.splitext(name)[1].lower()
            base = os.path.splitext(name)[0].lower()
            if extension in self.root_screenshot_extensions and base not in self.root_asset_basenames:
                raise PermissionError(
                    "Process artifacts cannot be written inside the workspace (refused: %s). Write them under the session scratch directory instead: %s"
                    % (relative.replace(os.sep, "/"), self.process_scratch or "")
                )

    def check_read(self, target):
        if target in DEVICE_PATHS:
            return
        
        if target == self.guard:
            return
        if inside(target, self.runtime) or inside(target, self.private):
            return
        root = self._root_of(target, self.read_roots)
        if root is None:
            raise PermissionError("Read escapes the workspace: " + target)
        self._check_extension(target)
        self._check_depth(target, root)

    def check_write(self, target):
        if target in DEVICE_PATHS:
            return
        if inside(target, self.private):
            return
        self._check_process_artifact(target)
        if not self.restricted:
            return
        root = self._root_of(target, self.write_roots)
        if root is None:
            raise PermissionError("Write escapes the workspace or its assigned write scope: " + target)
        self._check_extension(target)
        self._check_depth(target, root)

    @staticmethod
    def _writing(mode, flags):
        if isinstance(mode, str) and any(character in mode for character in "wax+"):
            return True
        return isinstance(flags, int) and bool(
            flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
        )

    @staticmethod
    def _bare_name(value):
        separators = {separator for separator in (os.sep, os.altsep) if separator}
        return value not in ("", ".", "..") and not os.path.isabs(value) and not any(
            separator in value for separator in separators
        )

    @staticmethod
    def _fd_directory(fd):
        """Best-effort directory behind a descriptor; None when it cannot be read."""
        try:
            return canonical(os.readlink(os.path.join("/dev", "fd", str(fd))))
        except OSError:
            return None

    def _check_mutation(self, event, args):
        for path_index, dir_fd_index in MUTATION_EVENTS[event]:
            if path_index >= len(args):
                continue
            value = os.fsdecode(args[path_index])
            base = None
            if dir_fd_index is not None and dir_fd_index < len(args):
                fd = args[dir_fd_index]
                if isinstance(fd, int) and not isinstance(fd, bool) and fd != -1:
                    base = self._fd_directory(fd)
                    if base is None:
                        
                        
                        
                        if not self._bare_name(value):
                            raise PermissionError(
                                "Unresolvable dir_fd accepts only a plain file name: " + value
                            )
                        continue
            self.check_write(canonical(value if base is None else os.path.join(base, value)))

    
    def audit(self, event, args):
        
        if self.denying:
            return
        try:
            if event == "open":
                
                
                
                if not isinstance(args[0], (str, bytes, os.PathLike)):
                    return
                target = canonical(args[0])
                if self._writing(args[1], args[2]):
                    self.check_write(target)
                elif self.restricted:
                    self.check_read(target)
            elif event in ("os.listdir", "os.scandir", "os.chdir"):
                
                if args and not isinstance(args[0], (str, bytes, os.PathLike)):
                    return
                if not self.restricted:
                    return
                value = args[0] if args and args[0] is not None else os.getcwd()
                self.check_read(canonical(value))
            elif event in MUTATION_EVENTS:
                self._check_mutation(event, args)
            elif event in ("os.link", "os.symlink"):
                if not self.restricted:
                    return
                raise PermissionError("Links are not permitted in the python.run sandbox")
            elif event in ("os.system", "os.kill", "os.killpg", "_winapi.CreateProcess") or event.startswith(CHILD_EVENTS):
                if not self.restricted:
                    return
                raise PermissionError("Operation is blocked in the python.run sandbox: " + event)
        except (PermissionError, TypeError, ValueError) as error:
            self._deny(error)

    def _deny(self, error):
        self.violation = str(error)
        self.denying = True
        try:
            with open(self.violation_file, "w", encoding="utf-8") as failure:
                failure.write(self.violation[:8192])
        except OSError:
            pass
        finally:
            self.denying = False
        raise error if isinstance(error, PermissionError) else PermissionError(str(error))


def main():
    
    
    envelope = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    if envelope.get("version") != 1:
        raise ValueError("Unsupported python.run envelope version")
    sandbox = Sandbox(envelope["config"])
    
    
    program = compile(envelope["code"], sandbox.script, "exec")
    user_stdin = io.TextIOWrapper(io.BytesIO(envelope["stdin"].encode("utf-8")), encoding="utf-8")
    sys.stdin = sys.__stdin__ = user_stdin
    
    
    sys.argv[:] = [sandbox.script, *envelope["args"]]
    del envelope
    sys.addaudithook(sandbox.audit)
    
    
    sys.path.extend([os.getcwd(), sandbox.root])
    module = types.ModuleType("__main__")
    module.__file__ = sandbox.script
    module.__builtins__ = __builtins__
    sys.modules["__main__"] = module
    exec(program, module.__dict__)


if __name__ == "__main__":
    main()
