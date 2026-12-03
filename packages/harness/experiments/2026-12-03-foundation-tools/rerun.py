"""Repeat three archived repair tasks with identical tool grants and public tests in both arms."""
import argparse
import json
import sys
from pathlib import Path


parser = argparse.ArgumentParser()
for key in ('state', 'inputs', 'cli', 'polyglot'):
    parser.add_argument('--' + key, type=Path, required=True)
parser.add_argument('--endpoint', required=True)
parser.add_argument('--docker-host', required=True)
parser.add_argument('--bench', type=Path, default=Path(__file__).resolve().parents[2] / 'bench')
opt = parser.parse_args()
sys.path.insert(0, str(opt.bench.resolve()))
from repair_eval import execute
opt.timeout, opt.model, opt.harness_extended_files = 180, 'qwen3-8b', True
opt.before = opt.after = opt.cli
opt.state.mkdir(parents=True, exist_ok=True)
def load(name):
    return json.loads((opt.inputs / (name + '.json')).read_text())
images, plan = load('images'), load('plan')
records = {row['instance_id']: row for row in load('instances')}
opt.python_image_case = plan['swe_instances'][0]
for case, team in [('pallets__flask-5014', False), ('pytest-dev__pytest-10081', False), ('tree-building', True)]:
    if not team:
        archive = opt.state / (case + '.tar.gz')
        if not archive.exists():
            archive.symlink_to((opt.inputs / archive.name).resolve())
    # The archived driver's "after" mode enables the identical fixed public test command in each trial.
    execute(opt, records, images, plan['public_modules'], case, 'after', team)
