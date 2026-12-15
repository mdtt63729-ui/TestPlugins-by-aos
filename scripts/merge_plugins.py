import json
import os
from pathlib import Path

published = Path("plugins.json")
existing = json.loads(published.read_text()) if published.exists() else []
current = json.loads(Path("../src/build/plugins.json").read_text())

merged = {}
for plugin in existing + current:
    key = plugin.get("internalName") or plugin.get("name") or plugin.get("url")
    if key:
        merged[key] = plugin

repo = json.loads(Path("repo.json").read_text())
repo["pluginLists"] = [
    "https://raw.githubusercontent.com/"
    + os.environ["GITHUB_REPOSITORY"]
    + "/builds/plugins.json"
]
Path("repo.json").write_text(json.dumps(repo, indent=2, ensure_ascii=False) + "\n")
published.write_text(json.dumps(list(merged.values()), indent=2, ensure_ascii=False) + "\n")
print("plugins.json entries:", len(merged))
