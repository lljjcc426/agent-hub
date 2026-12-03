"""Rebuild the measured harness versions and place the drivers in a fresh run directory."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile


STUDY = Path(__file__).resolve().parent
BUILDS = json.loads((STUDY / "sources/builds.json").read_text())
CONFIG = ("package.json", "package-lock.json", "tsconfig.json")


def tree_digest(directory):
    checksum = hashlib.sha256()
    for path in sorted(directory.rglob("*")):
        if path.is_file():
            checksum.update(path.relative_to(directory).as_posix().encode())
            checksum.update(b"\0")
            checksum.update(path.read_bytes())
    return checksum.hexdigest()


def check(actual, expected, label):
    if actual != expected:
        raise ValueError(f"{label}: expected {expected}, got {actual}")


def prepare(arm, output):
    build = BUILDS[arm]
    if "sourceArchive" in build:
        payload = (STUDY / build["sourceArchive"]).read_bytes()
        check(hashlib.sha256(payload).hexdigest(), build["archiveSha256"], arm + " archive")
    else:
        repo = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=STUDY, text=True).strip()
        payload = subprocess.check_output(
            ["git", "archive", build["base"] + ":packages/harness", "src", *CONFIG], cwd=repo
        )

    target = output / "builds" / arm
    target.mkdir(parents=True)
    with tarfile.open(fileobj=io.BytesIO(payload)) as tar:
        for member in tar:
            if member.isdir():
                continue
            path = Path(member.name)
            if not member.isfile() or path.is_absolute() or ".." in path.parts:
                raise ValueError(member.name)
            if member.name not in CONFIG and path.parts[0] != "src":
                raise ValueError(member.name)
            (target / path).parent.mkdir(parents=True, exist_ok=True)
            (target / path).write_bytes(tar.extractfile(member).read())

    check(tree_digest(target / "src"), build["sourceDigest"], arm + " sources")
    lock = (target / "package-lock.json").read_bytes()
    check(hashlib.sha256(lock).hexdigest(), build["lockSha256"], arm + " lockfile")
    subprocess.run(["npm", "ci", "--prefer-offline", "--no-audit", "--no-fund"], cwd=target, check=True)
    subprocess.run(["npm", "run", "build"], cwd=target, check=True)
    check(tree_digest(target / "dist"), build["distDigest"], arm + " build")
    manifest = {**build, "frozen": str(target)}
    (output / f"build-{arm}.json").write_text(json.dumps(manifest, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new directory for builds and new observations")
    parser.add_argument("arms", nargs="+", choices=sorted(BUILDS))
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    for arm in dict.fromkeys(args.arms):
        prepare(arm, output)
    for driver in sorted((STUDY / "drivers").glob("*.mjs")):
        shutil.copyfile(driver, output / driver.name)
    shutil.copyfile(STUDY / "runs/baseline-direct-0.json", output / "calibration.json")
    print(f"Prepared {output}")


if __name__ == "__main__":
    main()
