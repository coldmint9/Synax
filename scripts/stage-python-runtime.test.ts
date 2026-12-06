import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  copyDirectory,
  installDirectory,
  prunePythonRuntime,
  pythonArchives,
  pythonRuntimeLayout,
  validatePythonArchiveLayout,
  verifyPythonArchive,
} from "./stage-python-runtime.js";

describe("Python distribution staging", () => {
  it("pins every supported platform/architecture to a SHA-256", () => {
    expect(Object.keys(pythonArchives).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]);
    for (const archive of Object.values(pythonArchives)) expect(archive.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it("rejects modified downloads before extraction", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-python-checksum-"));
    try {
      const file = path.join(dir, "archive"); fs.writeFileSync(file, "verified fixture");
      const digest = createHash("sha256").update("verified fixture").digest("hex");
      await expect(verifyPythonArchive(file, digest)).resolves.toBeUndefined();
      fs.appendFileSync(file, "tampered");
      await expect(verifyPythonArchive(file, digest)).rejects.toThrow(/SHA-256 mismatch/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it("accepts install_only layouts and rejects absolute/traversing members", () => {
    expect(() => validatePythonArchiveLayout("python/\npython/bin/python3\npython/lib/libpython.dylib\n")).not.toThrow();
    for (const list of ["", "/python/bin/python3", "python/../escape", "other/file", "python/..\\escape"])
      expect(() => validatePythonArchiveLayout(list)).toThrow(/layout/);
  });
});

const supportsSymlinks = (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "synax-symlink-probe-"));
  try {
    fs.symlinkSync("target", path.join(probe, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
})();

describe("Python runtime installation", () => {
  const workspace = () => fs.mkdtempSync(path.join(os.tmpdir(), "synax-python-install-"));

  it.skipIf(!supportsSymlinks)("keeps archive links relative instead of resolving them", async () => {
    const root = workspace();
    try {
      const source = path.join(root, "source");
      fs.mkdirSync(path.join(source, "bin"), { recursive: true });
      fs.writeFileSync(path.join(source, "bin", "python3.12"), "runtime");
      fs.symlinkSync("python3.12", path.join(source, "bin", "python3"), "file");
      const copied = path.join(root, "copied");
      await copyDirectory(source, copied);
      expect(fs.readlinkSync(path.join(copied, "bin", "python3"))).toBe("python3.12");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!supportsSymlinks)("installs the staged tree and drops the previous one", async () => {
    const root = workspace();
    try {
      const source = path.join(root, "source");
      fs.mkdirSync(path.join(source, "bin"), { recursive: true });
      fs.writeFileSync(path.join(source, "bin", "python3.12"), "runtime");
      fs.symlinkSync("python3.12", path.join(source, "bin", "python3"), "file");
      const installed = path.join(root, "installed");
      fs.mkdirSync(installed);
      fs.writeFileSync(path.join(installed, "stale"), "old");
      await installDirectory(source, installed);
      expect(fs.readlinkSync(path.join(installed, "bin", "python3"))).toBe("python3.12");
      expect(fs.existsSync(path.join(installed, "stale"))).toBe(false);
      expect(fs.readdirSync(root).filter((name) => name.endsWith(".bak"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});


function writeTree(root: string, files: string[]): void {
  for (const file of files) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file);
  }
}

const exists = (root: string, relative: string): boolean => fs.existsSync(path.join(root, relative));

describe("Python runtime pruning", () => {
  const workspace = () => fs.mkdtempSync(path.join(os.tmpdir(), "synax-python-prune-"));

  it("maps posix and windows trees to their own layout", () => {
    expect(pythonRuntimeLayout("darwin")).toMatchObject({
      stdlib: "lib/python3.12",
      sitePackages: "lib/python3.12/site-packages",
      scripts: "bin",
      libraries: "lib",
      tclRoots: ["lib"],
    });
    expect(pythonRuntimeLayout("linux")).toEqual(pythonRuntimeLayout("darwin"));
    expect(pythonRuntimeLayout("win32")).toMatchObject({
      stdlib: "Lib",
      sitePackages: "Lib/site-packages",
      scripts: "Scripts",
      libraries: "DLLs",
      tclRoots: ["."],
    });
  });

  it("keeps the interpreter and wheels but drops pip, Tcl/Tk, headers and bytecode", async () => {
    const root = workspace();
    try {
      writeTree(root, [
        "bin/python3",
        "bin/python3.12",
        "bin/pip3",
        "bin/pip3.12",
        "bin/idle3.12",
        "bin/2to3",
        "bin/2to3-3.12",
        "include/python3.12/Python.h",
        "lib/libpython3.12.dylib",
        "lib/libtcl9.0.dylib",
        "lib/libtcl9tk9.0.dylib",
        "lib/libtk9.0.dylib",
        "lib/tcl9/9.0/tcl.tcl",
        "lib/tcl9.0/init.tcl",
        "lib/tk9.0/tk.tcl",
        "lib/itcl4.3.8/itcl.tcl",
        "lib/thread3.0.6/thread.tcl",
        "lib/python3.12/os.py",
        "lib/python3.12/__pycache__/os.cpython-312.pyc",
        "lib/python3.12/importlib/__init__.py",
        "lib/python3.12/importlib/__pycache__/__init__.cpython-312.pyc",
        "lib/python3.12/ensurepip/__init__.py",
        "lib/python3.12/idlelib/__init__.py",
        "lib/python3.12/lib2to3/__init__.py",
        "lib/python3.12/tkinter/__init__.py",
        "lib/python3.12/site-packages/README.txt",
        "lib/python3.12/site-packages/pip/__init__.py",
        "lib/python3.12/site-packages/pip-26.2.2.dist-info/METADATA",
        "lib/python3.12/site-packages/imageio_ffmpeg/__init__.py",
        "lib/python3.12/site-packages/imageio_ffmpeg/binaries/ffmpeg-darwin-arm64-v7.1",
        "lib/python3.12/site-packages/imageio_ffmpeg-0.6.0.dist-info/METADATA",
      ]);
      await prunePythonRuntime(root, "darwin");
      for (const kept of [
        "bin/python3",
        "bin/python3.12",
        "lib/libpython3.12.dylib",
        "lib/python3.12/os.py",
        "lib/python3.12/importlib/__init__.py",
        "lib/python3.12/site-packages/imageio_ffmpeg/__init__.py",
        "lib/python3.12/site-packages/imageio_ffmpeg/binaries/ffmpeg-darwin-arm64-v7.1",
        "lib/python3.12/site-packages/imageio_ffmpeg-0.6.0.dist-info/METADATA",
      ]) {
        expect(exists(root, kept), kept).toBe(true);
      }
      for (const removed of [
        "bin/pip3",
        "bin/pip3.12",
        "bin/idle3.12",
        "bin/2to3",
        "bin/2to3-3.12",
        "include",
        "lib/libtcl9.0.dylib",
        "lib/libtcl9tk9.0.dylib",
        "lib/libtk9.0.dylib",
        "lib/tcl9",
        "lib/tcl9.0",
        "lib/tk9.0",
        "lib/itcl4.3.8",
        "lib/thread3.0.6",
        "lib/python3.12/__pycache__",
        "lib/python3.12/importlib/__pycache__",
        "lib/python3.12/ensurepip",
        "lib/python3.12/idlelib",
        "lib/python3.12/lib2to3",
        "lib/python3.12/tkinter",
        "lib/python3.12/site-packages/pip",
        "lib/python3.12/site-packages/pip-26.2.2.dist-info",
      ]) {
        expect(exists(root, removed), removed).toBe(false);
      }
      expect(exists(root, "lib/python3.12/site-packages/README.txt")).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prunes the windows layout from Lib, Scripts, tcl and DLLs", async () => {
    const root = workspace();
    try {
      writeTree(root, [
        "python.exe",
        "python312.dll",
        "include/Python.h",
        "tcl/init.tcl",
        "DLLs/_tkinter.pyd",
        "DLLs/tcl90.dll",
        "DLLs/tk90.dll",
        "DLLs/_socket.pyd",
        "Lib/os.py",
        "Lib/__pycache__/os.cpython-312.pyc",
        "Lib/ensurepip/__init__.py",
        "Lib/idlelib/__init__.py",
        "Lib/lib2to3/__init__.py",
        "Lib/tkinter/__init__.py",
        "Lib/site-packages/pip/__init__.py",
        "Lib/site-packages/pip-26.2.2.dist-info/METADATA",
        "Lib/site-packages/imageio_ffmpeg/__init__.py",
        "Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg-win32-amd64.exe",
        "Scripts/pip.exe",
        "Scripts/pip3.12.exe",
        "Scripts/idle3.exe",
      ]);
      await prunePythonRuntime(root, "win32");
      for (const kept of [
        "python.exe",
        "python312.dll",
        "DLLs/_socket.pyd",
        "Lib/os.py",
        "Lib/site-packages/imageio_ffmpeg/__init__.py",
        "Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg-win32-amd64.exe",
      ]) {
        expect(exists(root, kept), kept).toBe(true);
      }
      for (const removed of [
        "include",
        "tcl",
        "DLLs/_tkinter.pyd",
        "DLLs/tcl90.dll",
        "DLLs/tk90.dll",
        "Lib/__pycache__",
        "Lib/ensurepip",
        "Lib/idlelib",
        "Lib/lib2to3",
        "Lib/tkinter",
        "Lib/site-packages/pip",
        "Lib/site-packages/pip-26.2.2.dist-info",
        "Scripts/pip.exe",
        "Scripts/pip3.12.exe",
        "Scripts/idle3.exe",
      ]) {
        expect(exists(root, removed), removed).toBe(false);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips absent targets instead of failing", async () => {
    const root = workspace();
    try {
      await expect(prunePythonRuntime(root, "darwin")).resolves.toBeUndefined();
      await expect(prunePythonRuntime(path.join(root, "missing"), "win32")).resolves.toBeUndefined();
      writeTree(root, ["bin/python3"]);
      await expect(prunePythonRuntime(root, "darwin")).resolves.toBeUndefined();
      expect(exists(root, "bin/python3")).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
