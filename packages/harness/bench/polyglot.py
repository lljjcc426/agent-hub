"""One repository-edit track using Aider's pinned Python tree-building exercise."""
import subprocess
from pathlib import Path

from humaneval import AGENTS, arguments, judge_source, trial

COMMIT = "7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f"
BASE = "python/exercises/practice/tree-building/"
INSTRUCTION = ("Read INSTRUCTIONS.md, tree_building.py and the existing public test suite. "
               "Refactor the implementation in tree_building.py to implement the specified tree behavior, "
               "passing the tests. Save the changed source file and finish. The grader runs an original "
               "copy of the official tests against your saved implementation.")


def grade_tree(code, row):
    # Import the candidate in memory. Run the original, out-of-band testcase
    # module; changes to the project's public copy do not affect the verdict.
    source = f"""
import sys, types, unittest
module = types.ModuleType("tree_building")
sys.modules[module.__name__] = module
exec(compile({code!r}, "tree_building.py", "exec"), module.__dict__)
tests = types.ModuleType("tree_building_test")
exec(compile({row['test']!r}, "tree_building_test.py", "exec"), tests.__dict__)
result = unittest.TextTestRunner(verbosity=0).run(unittest.defaultTestLoader.loadTestsFromModule(tests))
assert result.testsRun == {row['count']} and result.wasSuccessful()
"""
    return judge_source(source)


def blob(repo, path):
    return subprocess.check_output(["git", "-C", str(repo), "show", COMMIT + ":" + BASE + path], text=True)


def main():
    parser = arguments(__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--check-grader", action="store_true")
    opt = parser.parse_args()
    opt.output = opt.output.resolve()
    opt.cli = opt.cli.resolve()
    test = blob(opt.repo, "tree_building_test.py")
    row = {"task_id": "polyglot/python-tree-building", "filename": "tree_building.py",
           "prompt": blob(opt.repo, "tree_building.py"), "instruction": INSTRUCTION, "test": test,
           "count": len([line for line in test.splitlines() if line.startswith("    def test_")]),
           "extra_files": {"tree_building_test.py": test, "INSTRUCTIONS.md": blob(opt.repo, ".docs/instructions.md") +
                           "\n" + blob(opt.repo, ".docs/instructions.append.md")}}
    if row["count"] < 1:
        raise RuntimeError("Missing official tests")
    passed, error = grade_tree(blob(opt.repo, ".meta/example.py"), row)
    if not passed or grade_tree(row["prompt"], row)[0]:
        raise RuntimeError("Official reference/starter control failed: " + error)
    if opt.check_grader:
        print("Official positive/negative controls passed;", row["count"], "unittests")
        return
    for agent in opt.agents.split(","):
        if agent not in (*AGENTS, "harness-team"):
            raise ValueError("Unknown agent")
        case = row
        if agent == "harness-team":
            case = dict(row, instruction=INSTRUCTION +
                        " Use the delegate tool first. In one batch ask two read-only assistants for a "
                        "short review: one gets tree_building.py, the other gets INSTRUCTIONS.md and "
                        "tree_building_test.py. Use their findings to complete the edit yourself.")
        trial(agent, case, opt, grade_tree)


if __name__ == "__main__":
    main()
