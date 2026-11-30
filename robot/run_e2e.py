"""Runs the e2e suites once per UI version and combines the results into one report.

    python run_e2e.py                 # v1 (records baselines), then v2 and v3 (must heal)
    python run_e2e.py --versions 1 2  # a subset
    python run_e2e.py --versions 1 4  # v4: the Results page built to show where healing stops working
    python run_e2e.py -- --include crud --loglevel DEBUG   # extra arguments for robot

v1 always runs first when selected: the page objects are written for it, so its run records the
baseline fingerprints that the v2 and v3 runs heal from. Results go to results/ (report.html,
log.html and self-healing.json per version under results/v<n>/).

v4 is opt-in and only runs the Results suite. Its failures are expected and don't change the exit
code. It runs against a copy of the baseline store (results/v4/healing-store), because a selector
that matches the wrong element overwrites its baseline, and that must not reach the v1-v3 runs.
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

from robot import rebot_cli, run_cli

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
STORE = HERE / ".healing-store"
NAMES = {1: "v1 baseline", 2: "v2 healed", 3: "v3 healed", 4: "v4 limitations"}
DEFAULT_VERSIONS = [1, 2, 3]
LIMITS_VERSION = 4


def run_version(version: int, extra: list[str]) -> int:
    print(f"\n=== UI v{version}: {NAMES[version]} ===", flush=True)
    output_dir = RESULTS / f"v{version}"
    options = []
    if version == LIMITS_VERSION:
        store_copy = output_dir / "healing-store"
        if STORE.exists():
            shutil.copytree(STORE, store_copy, dirs_exist_ok=True)
        else:
            store_copy.mkdir(parents=True)
        options = ["--variable", f"HEALING_STORE_DIR:{store_copy}", "--suite", "Results"]
    return run_cli([
        "--name", NAMES[version],
        "--variable", f"UI_VERSION:{version}",
        "--pythonpath", str(HERE),
        "--outputdir", str(output_dir),
        "--report", "NONE",
        "--log", "log.html",
        "--console", "verbose",
        *options,
        *extra,
        str(HERE / "e2e" / "specs"),
    ], exit=False)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--versions", type=int, nargs="+", choices=sorted(NAMES), default=DEFAULT_VERSIONS)
    parser.add_argument("robot_args", nargs="*", help="passed to robot (put them after --)")
    args = parser.parse_args()

    versions = sorted(set(args.versions))
    shutil.rmtree(RESULTS, ignore_errors=True)
    failures = 0
    for index, version in enumerate(versions):
        if index == 1:
            os.environ["SKIP_BUILD"] = "1"  # the client was built for the first run
        rc = run_version(version, args.robot_args)
        if version != LIMITS_VERSION:
            failures += rc

    outputs = [str(RESULTS / f"v{v}" / "output.xml") for v in versions]
    rebot_cli(["--name", "Self-healing e2e", "--outputdir", str(RESULTS), "--output", "output.xml", *outputs], exit=False)
    print(f"\nCombined report: {RESULTS / 'report.html'}")
    if LIMITS_VERSION in versions:
        print("v4 failures are expected: see docs/healing-walkthrough.md §10")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
