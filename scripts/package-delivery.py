"""Build a source and delivery bundle, excluding private runtime files."""
from pathlib import Path
import subprocess
import zipfile

root = Path(__file__).resolve().parent.parent
destination = root / "deliverables" / "京居项目交付.zip"
files = subprocess.check_output(["rg", "--files", "--hidden", "-g", "!.git"], cwd=root).decode().splitlines()
secrets = []
env_path = root / ".env"
if env_path.exists():
    for line in env_path.read_text().splitlines():
        key, sep, value = line.partition("=")
        if sep and ("TOKEN" in key or "KEY" in key) and len(value.strip()) >= 16:
            secrets.append(value.strip().strip("'\"").encode())
selected = []
for name in files:
    path = root / name
    if path == destination or name.startswith(("data/", "node_modules/", ".git/", "deliverables/private/")) or name == ".env":
        continue
    content = path.read_bytes()
    if any(secret in content for secret in secrets):
        raise SystemExit(f"Refusing to package a private credential: {name}")
    selected.append((name, content))
with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
    for name, content in selected:
        archive.writestr(name, content)
print(f"Created credential-free delivery archive: {destination.name} ({len(selected)} files)")
