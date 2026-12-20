"""The desktop package must include lazy local imports as well as startup imports."""
import ast
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class DesktopResources(unittest.TestCase):
    def test_backend_import_closure(self):
        resources = json.loads((ROOT / "desktop/package.json").read_text(encoding="utf8"))["build"]["extraResources"]
        patterns = next(r["filter"] for r in resources if r["to"] == "backend/super_agent")
        root = ROOT / "super_agent"
        shipped = {p.name for pattern in patterns for p in root.glob(pattern)}
        required = {"build.json"}
        pending = ["__init__", "local_backend"]
        while pending:
            name = pending.pop() + ".py"
            if name in required:
                continue
            required.add(name)
            tree = ast.parse((root / name).read_text(encoding="utf8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and (node.level or (node.module or "").startswith("super_agent")):
                    module = (node.module or "").removeprefix("super_agent").strip(".")
                    if module:
                        pending.append(module)
                    else:
                        pending.extend(a.name for a in node.names if (root / (a.name + ".py")).exists())
                elif isinstance(node, ast.Import):
                    pending.extend(a.name.split(".")[1] for a in node.names if a.name.startswith("super_agent."))
        self.assertEqual(shipped, required)
