"""Run the pinned, visible Aider suite against the workspace using the existing local isolated judge."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
from polyglot import grade_tree
if __name__ == "__main__":
    test = Path(sys.argv[1]).read_text()
    source = Path("tree_building.py")
    if source.is_symlink() or not source.is_file():
        raise SystemExit("Missing implementation")
    count = sum(s.startswith("    def test_") for s in test.splitlines())
    passed, log = grade_tree(source.read_text(), {"test":test,"count":count})
    print(str(count)+" public tests passed" if passed else log)
    raise SystemExit(0 if passed else 1)
