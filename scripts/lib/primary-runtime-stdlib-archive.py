"""Pack the standard library's pure Python into the archive the interpreter looks for first (CORP-DSH-PLAN-026 §4.3 P2-4).

Run as ``<the payload's Python> -I -B -X pycache_prefix=<scratch> <this file> <stdlib dir> <archive path>``.
It is the interpreter's own: the bytecode it writes is what that interpreter reads.

What goes in is decided once. A top-level module goes in whole. A package — a
directory that holds a module anywhere below it — goes in with every file it
has, its data files with its modules, because a package that reads its data
through ``importlib.resources`` must find it where its modules are: half of a
package in the archive is a package without its wheel, its grammar or its
scripts. A directory that holds no module is not Python's and stays where it is,
as do the packages installed into the library and the platform's extensions.
``venv`` and ``ensurepip`` also stay unpacked: CPython's venv copies its launcher
and activation scripts from its package directory, and ensurepip writes pip from
its bundled wheel.

Each module travels with its bytecode beside it, under the module's own name
(``json/__init__.pyc``): that is where ``zipimport`` looks, and nothing is ever
written back into an archive, so without the bytecode every process would
compile every module it imports, every time. The bytecode is validated by the
source's hash and not by a timestamp: an archive records local time, and a
timestamp written in one time zone is stale in another. The file name embedded
in the bytecode is the module's path in the library, the same whatever machine
packs it.

The archive is deterministic: entries in sorted order, one fixed timestamp, one
compression level. What was packed is printed as JSON, for the caller to verify
before it removes anything.
"""

import importlib.util
import json
import os
import py_compile
import sys
import tempfile
import zipfile

# Not the standard library's pure Python: what is installed into it, the platform's extensions, and what an interpreter at work writes.
SKIPPED = {"site-packages", "lib-dynload", "__pycache__", "DLLs"}
# CPython's venv copies its launcher and activation scripts from its own package
# directory, and ensurepip writes pip out of the bundled wheel: both read files
# from disk, so both stay unpacked instead of moving into the archive.
UNPACKED = {"venv", "ensurepip"}
TIMESTAMP = (1980, 1, 1, 0, 0, 0)
COMPRESSION = zipfile.ZIP_DEFLATED
LEVEL = 6


def is_module(name):
    return name.endswith(".py")


def holds_module(directory):
    """Whether a directory holds a module anywhere below it."""
    for _, subdirectories, files in os.walk(directory):
        subdirectories[:] = [name for name in subdirectories if name != "__pycache__"]
        if any(is_module(name) for name in files):
            return True
    return False


def members(stdlib):
    """The files to pack, by their `/`-separated path from the standard library, in sorted order."""
    found = []
    for name in sorted(os.listdir(stdlib)):
        path = os.path.join(stdlib, name)
        if name in SKIPPED or name in UNPACKED or name.startswith("config-"):
            continue
        if os.path.isfile(path):
            if is_module(name):
                found.append(name)
            continue
        if not os.path.isdir(path) or not holds_module(path):
            continue
        for current, subdirectories, files in os.walk(path):
            subdirectories[:] = sorted(name for name in subdirectories if name != "__pycache__")
            for file in sorted(files):
                if not file.endswith(".pyc"):
                    found.append(os.path.relpath(os.path.join(current, file), stdlib).replace(os.sep, "/"))
    return sorted(found)


def bytecode_of(path, name, scratch):
    """The module's bytecode, validated by its source's hash and named by its path in the library."""
    target = os.path.join(scratch, "module.pyc")
    py_compile.compile(path, cfile=target, dfile=name, doraise=True, invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
    with open(target, "rb") as handle:
        return handle.read()


def main():
    # -I keeps the user's site-packages and PYTHON* variables out; -B keeps the payload as staged.
    assert sys.flags.isolated and sys.flags.dont_write_bytecode, "run with -I -B"
    stdlib, archive = sys.argv[1], sys.argv[2]
    names = members(stdlib)
    sources = [name for name in names if is_module(name)]
    with tempfile.TemporaryDirectory(prefix="stdlib-archive-") as scratch:
        with zipfile.ZipFile(archive, "w", compression=COMPRESSION, compresslevel=LEVEL) as packed:

            def write(name, data):
                info = zipfile.ZipInfo(name, date_time=TIMESTAMP)
                info.compress_type = COMPRESSION
                info.external_attr = 0o644 << 16
                packed.writestr(info, data)

            for name in names:
                path = os.path.join(stdlib, *name.split("/"))
                with open(path, "rb") as handle:
                    write(name, handle.read())
                if is_module(name):
                    write(name[:-3] + ".pyc", bytecode_of(path, name, scratch))
    print(json.dumps({
        "magic": importlib.util.MAGIC_NUMBER.hex(),
        "entries": sorted(names + [name[:-3] + ".pyc" for name in sources]),
        "sources": len(sources),
        "dataFiles": len(names) - len(sources),
    }))


if __name__ == "__main__":
    main()
