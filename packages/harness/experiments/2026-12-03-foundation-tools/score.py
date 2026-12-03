"""Grade saved predictions in the two fixed SWE-bench Verified instance images."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

def main():
    parser = argparse.ArgumentParser()
    for name in ('state', 'inputs'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--label', choices=('before', 'pilot', 'after', 'integrated', 'delivery'), required=True)
    parser.add_argument('--docker-host', required=True)
    opt = parser.parse_args()
    bench = Path(__file__).resolve().parents[2] / 'bench'
    images = json.loads((opt.inputs / 'images.json').read_text())
    env = {**os.environ, 'DOCKER_HOST': opt.docker_host, 'HF_HUB_OFFLINE': '1', 'HF_DATASETS_OFFLINE': '1'}
    for case in ('pallets__flask-5014', 'pytest-dev__pytest-10081'):
        original = json.loads((opt.state / 'submissions' / case / 'after/prediction.json').read_text())
        target = opt.state / 'grader-input' / case / opt.label
        target.mkdir(parents=True, exist_ok=True)
        (target / 'prediction.json').write_text(json.dumps({**original, 'model_name_or_path': opt.label}))
        subprocess.run([sys.executable, '-B', str(bench / 'score_swe.py'), '--instance', str(opt.inputs / 'instances.json'),
                        '--submissions', str(opt.state / 'grader-input'), '--output', str(opt.state / 'scores' / case),
                        '--instance-id', case, '--image-digest', images[case]['digest'].split('@')[1]], env=env, check=True)

if __name__ == '__main__':
    main()
