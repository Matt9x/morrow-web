"""Export and verify Morrow's public source without installing any dependencies."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
LIST = "scripts/public-files.txt"
ARCHIVE = "morrow-web-v0.1.0-alpha.zip"
BINARY_ASSETS = {
    "apps/web/src/assets/fonts/ibm-plex-mono-latin-400-normal.woff2",
    "apps/web/src/assets/fonts/ibm-plex-mono-latin-500-normal.woff2",
    "apps/web/src/assets/fonts/ibm-plex-mono-latin-600-normal.woff2",
    "apps/web/src/editions/art/film.webp",
    "apps/web/src/editions/art/island.webp",
    "apps/web/src/editions/art/night.webp",
    "apps/web/src/editions/art/rail.webp",
    "apps/web/src/editions/art/tea.webp",
    "apps/web/src/editions/fonts/anton-latin-400-normal.woff2",
    "apps/web/src/editions/fonts/bodoni-moda-latin-500-normal.woff2",
    "apps/web/src/editions/fonts/fredoka-latin-600-normal.woff2",
    "apps/web/src/island3d/assets/chengdu.glb",
    "apps/web/src/island3d/assets/chengdu.webp",
    "apps/web/src/island3d/assets/chongqing.glb",
    "apps/web/src/island3d/assets/chongqing.webp",
    "apps/web/src/island3d/assets/guangzhou.glb",
    "apps/web/src/island3d/assets/guangzhou.webp",
    "apps/web/src/island3d/assets/hangzhou.glb",
    "apps/web/src/island3d/assets/shanghai.glb",
    "apps/web/src/island3d/assets/shanghai.webp",
    "apps/web/src/island3d/assets/suzhou.glb",
    "apps/web/src/island3d/assets/suzhou.webp",
    "docs/alpha/conflict-repair.mp4",
    "scripts/island/chengdu.blend",
    "scripts/island/chongqing.blend",
    "scripts/island/guangzhou.blend",
    "scripts/island/hangzhou.blend",
    "scripts/island/shanghai.blend",
    "scripts/island/suzhou.blend",
    "apps/web/public/icons/apple-touch-icon.png",
    "apps/web/public/icons/icon-192.png",
    "apps/web/public/icons/icon-512.png",
    "apps/web/public/icons/icon-maskable-192.png",
    "apps/web/public/icons/icon-maskable-512.png",
}
PRIVATE_MARKERS = (
    rb"-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----",
    rb"\b(?:github_pat_[a-zA-Z0-9_]{25,}|gh[pousr]_[a-zA-Z0-9]{30,}|sk-[a-zA-Z0-9_-]{25,})\b",
    rb"(?i)\b[A-Z]:[\\/](?:Users[\\/]|CodexWorkspace[\\/]|wechat[\\/])",
    rb"(?i)\bwxid_[a-z0-9_]{8,}",
    rb"(?i)https?://[^/\s:@]+:[^/\s@]+@",
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def is_link(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def source_bytes(root, name):
    path = root
    for part in PurePosixPath(name).parts:
        path = path / part
        if is_link(path):
            raise ValueError(f"Linked or redirected input: {name}")
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError(f"Expected an unlinked regular file: {name}")
    return path.read_bytes()


def public_names():
    lines = source_bytes(ROOT, LIST).decode("utf-8-sig").splitlines()
    names = [line.strip() for line in lines if line.strip() and not line.startswith("#")]
    for name in names:
        p = PurePosixPath(name)
        if (str(p) != name or p.is_absolute() or ".." in p.parts or "\\" in name or ":" in name
                or any(s.startswith(".env") and s != ".env.example" for s in p.parts)
                or any(s in {".git", ".agents", ".cache", "node_modules", "outputs", "reference"} for s in p.parts)):
            raise ValueError(f"Invalid public path: {name}")
    if len({s.casefold() for s in names}) != len(names):
        raise ValueError("Duplicate case-insensitive public path")
    return sorted(names)


def read_public(name):
    # The downloadable sample is generated without enumerating or opening local configuration.
    if name == ".env.example":
        return ("# Optional server-side configuration for a self-hosted instance.\n"
                "LIVE_ENABLED=false\nEXISTING_QUOTA_CONFIRMED=false\n"
                "MORROW_MODEL_ID=agnes-3.0-flash\nMORROW_MODEL_BASE_URL=\nMORROW_MODEL_API_KEY=\n"
                "AMAP_WEB_KEY=\nAMAP_JS_KEY=\nAMAP_SECURITY_CODE=\n").encode()
    if name == ".npmrc":
        return b"registry=https://registry.npmjs.org/\nstore-dir=.pnpm-store\nmanage-package-manager-versions=false\n"
    if name == ".gitattributes":
        return b"* text=auto eol=lf\n*.mp4 binary\n*.blend binary\n*.glb binary\n*.webp binary\n*.woff2 binary\n*.png binary\n"
    if name == ".gitignore":
        return b"node_modules/\n.pnpm-store/\n.cache/\n.data/\ndist/\ndist-demo/\noutputs/\ntest-results/\nplaywright-report/\neval-results/\n.env\n.env.*\n!.env.example\n*.log\n*.tsbuildinfo\n__pycache__/\n"
    # Internal working-tree README discusses historical modules; the public entry is maintained separately.
    src = "README.web.md" if name == "README.md" and (ROOT / "README.web.md").exists() else name
    data = source_bytes(ROOT, src)
    if name == "package.json":
        pkg = json.loads(data)
        pkg.update(name="morrow-web", version="0.1.0-alpha", license="MIT")
        pkg["scripts"] = {key: value for key, value in pkg["scripts"].items() if key.startswith("web:")}
        data = json_bytes(pkg)
    elif name in {"packages/domain/package.json", "packages/protocol/package.json", "packages/amap/package.json"}:
        pkg = json.loads(data)
        pkg.pop("scripts", None)  # Internal test commands refer to siblings outside the public workspace.
        data = json_bytes(pkg)
    if name not in BINARY_ASSETS:
        data = data.decode("utf-8-sig").replace("\r\n", "\n").encode("utf-8")
    elif name.endswith(".mp4") and data[4:8] != b"ftyp":
        raise ValueError(f"Expected an MP4 video: {name}")
    elif name.endswith(".png") and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError(f"Expected a PNG image: {name}")
    if any(re.search(pattern, data) for pattern in PRIVATE_MARKERS):
        raise ValueError(f"Review a possible private value in allowlisted file: {name}")
    return data


def make_zip(path, files):
    with zipfile.ZipFile(path, "x") as archive:
        # Stored entries keep the checksum independent of the system zlib version.
        for name, data in files.items():
            item = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(item, data, compress_type=zipfile.ZIP_STORED)


def verify(folder, files, manifest):
    if (folder / "manifest.json").read_bytes() != manifest:
        raise ValueError("Candidate file manifest changed")
    source = folder / "source"
    if is_link(source):
        raise ValueError("Redirected public source directory")
    actual = set()
    for path in source.rglob("*"):
        if is_link(path):
            raise ValueError("Unexpected link in public source")
        if path.is_file():
            actual.add(path.relative_to(source).as_posix())
    if actual != set(files):
        raise ValueError("Candidate source paths differ from allowlist")
    with zipfile.ZipFile(folder / ARCHIVE) as archive:
        if archive.namelist() != list(files):
            raise ValueError("Archive paths differ from allowlist")
        for name, data in files.items():
            if source_bytes(source, name) != data or archive.read(name) != data:
                raise ValueError(f"Source/archive byte mismatch: {name}")
    digest = sha((folder / ARCHIVE).read_bytes())
    if (folder / "SHA256SUMS").read_bytes() != f"{digest}  {ARCHIVE}\n".encode("utf-8"):
        raise ValueError("Source archive SHA-256 mismatch")
    return digest


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the allowlist and print its digest without writing")
    args = parser.parse_args()
    files = {name: read_public(name) for name in public_names()}
    entries = [{"path": n, "bytes": len(b), "sha256": sha(b)} for n, b in files.items()]
    manifest = json_bytes({"format": "morrow-public-source-v1", "files": entries})
    tree = sha(manifest)
    if args.check:
        print(json.dumps({"files": len(files), "treeSha256": tree}))
        return
    base = ROOT / "outputs" / "oss"
    for path in (base.parent, base):
        path.mkdir(exist_ok=True)
        if is_link(path) or not path.is_dir():
            raise ValueError("Refusing redirected release outputs")
    target = base / tree
    if not target.exists():
        with tempfile.TemporaryDirectory(prefix=".build-", dir=base) as temp:
            stage = Path(temp) / "candidate"
            stage.mkdir()
            for name, data in files.items():
                path = stage / "source" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            (stage / "manifest.json").write_bytes(manifest)
            make_zip(stage / ARCHIVE, files)
            digest = sha((stage / ARCHIVE).read_bytes())
            (stage / "SHA256SUMS").write_bytes(f"{digest}  {ARCHIVE}\n".encode())
            verify(stage, files, manifest)
            try:
                stage.rename(target)
            except OSError:
                # A concurrent invocation may have completed this identical candidate.
                if not target.is_dir():
                    raise
    if is_link(target):
        raise ValueError("Refusing redirected candidate")
    digest = verify(target, files, manifest)
    print(json.dumps({"directory": target.relative_to(ROOT).as_posix(), "files": len(files),
                      "treeSha256": tree, "archiveSha256": digest}))


if __name__ == "__main__":
    try:
        run()
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
