#!/usr/bin/env python3
"""Extract Python module import graph and top-level symbols using ast."""

from __future__ import annotations

import ast
import json
import os
import sys
import warnings
from typing import Any

warnings.filterwarnings("ignore", category=SyntaxWarning)

IGNORED_DIRS = {
    ".git",
    ".hg",
    ".svn",
    ".github",
    ".buildkite",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "dist",
    "build",
    ".eggs",
    "tools",
    "recipes",
}


def collect_py_files(root: str, include_tests: bool = False) -> list[str]:
    files: list[str] = []
    root = os.path.abspath(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [
            d
            for d in sorted(dirnames)
            if d not in IGNORED_DIRS
            and not d.endswith(".egg-info")
            and (include_tests or d not in {"tests", "test", "benchmarks", "examples", "docs"})
        ]
        for fn in sorted(filenames):
            if fn.endswith(".py"):
                abs_path = os.path.join(dirpath, fn)
                rel = os.path.relpath(abs_path, root).replace(os.sep, "/")
                files.append(rel)
    return files


def build_module_index(files: list[str]) -> dict[str, str]:
    mod_to_file: dict[str, str] = {}
    for rel in files:
        no_ext = rel[:-3]
        parts = no_ext.split("/")
        mod = ".".join(parts[:-1]) if parts[-1] == "__init__" else ".".join(parts)
        if mod:
            mod_to_file[mod] = rel
    return mod_to_file


def resolve_import_base(current_file: str, level: int, module: str | None) -> str | None:
    if level == 0:
        return module
    pkg_parts = current_file.split("/")[:-1]
    if level > 1:
        up = level - 1
        if up > len(pkg_parts):
            return None
        pkg_parts = pkg_parts[: len(pkg_parts) - up]
    base = ".".join(pkg_parts)
    if module:
        return f"{base}.{module}" if base else module
    return base or None


def parse_file_info(
    root: str,
    rel: str,
    mod_to_file: dict[str, str],
) -> dict[str, Any]:
    abs_path = os.path.join(root, rel)
    try:
        with open(abs_path, "r", encoding="utf-8", errors="ignore") as f:
            src = f.read()
    except OSError:
        return {"lineCount": 0, "imports": [], "symbols": []}

    line_count = src.count("\n") + (1 if src else 0)
    try:
        tree = ast.parse(src, filename=rel)
    except SyntaxError:
        return {"lineCount": line_count, "imports": [], "symbols": []}

    imports: set[str] = set()
    classes: list[dict[str, Any]] = []
    funcs: list[dict[str, Any]] = []

    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            classes.append({"name": node.name, "kind": "class", "line": node.lineno})
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if not node.name.startswith("_"):
                funcs.append({"name": node.name, "kind": "def", "line": node.lineno})

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                cand = alias.name
                while cand:
                    if cand in mod_to_file:
                        imports.add(mod_to_file[cand])
                        break
                    if "." not in cand:
                        break
                    cand = cand.rsplit(".", 1)[0]
        elif isinstance(node, ast.ImportFrom):
            base = resolve_import_base(rel, node.level, node.module)
            if not base:
                continue
            matched = False
            for alias in node.names:
                if alias.name == "*":
                    continue
                sub = f"{base}.{alias.name}"
                if sub in mod_to_file:
                    imports.add(mod_to_file[sub])
                    matched = True
            if not matched:
                cand = base
                while cand:
                    if cand in mod_to_file:
                        imports.add(mod_to_file[cand])
                        break
                    if "." not in cand:
                        break
                    cand = cand.rsplit(".", 1)[0]

    imports.discard(rel)
    symbols = (classes + funcs)[:15]
    return {
        "lineCount": line_count,
        "imports": sorted(imports),
        "symbols": symbols,
    }


def main() -> None:
    payload = json.loads(sys.stdin.read())
    root = os.path.abspath(payload["rootPath"])
    include_tests = bool(payload.get("includeTests", False))

    all_files = collect_py_files(root, include_tests=include_tests)
    mod_to_file = build_module_index(all_files)

    files_map: dict[str, Any] = {}
    for rel in all_files:
        files_map[rel] = parse_file_info(root, rel, mod_to_file)

    json.dump(
        {"totalPyFiles": len(all_files), "files": files_map},
        sys.stdout,
        ensure_ascii=False,
    )


if __name__ == "__main__":
    main()
