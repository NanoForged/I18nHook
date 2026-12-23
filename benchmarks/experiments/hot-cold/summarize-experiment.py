"""Archive small evidence files; keep JFR, VM XML, and the game corpus in build/."""
import argparse
import collections
import csv
import difflib
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import statistics
import xml.etree.ElementTree as ET

VARIANTS = ("baseline", "split-hit", "split-hit-overrides", "split-hit-noinline")


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_tsv(path):
    with path.open(encoding="utf-8") as stream:
        return list(csv.DictReader(stream, delimiter="\t"))


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def stats(values):
    mean = statistics.mean(values)
    # Confirmation uses three independent processes, not fifteen independent iterations.
    ci = 4.302652729911275 * statistics.stdev(values) / math.sqrt(3) if len(values) == 3 else None
    return {"meanNsPerOp": mean, "forkMeansNsPerOp": values, "independentForks": len(values),
            "confidence95HalfWidthAcrossForkMeans": ci,
            "confidenceMethod": "Student t, df=2, on three independent fork means" if ci is not None else None}


def jit(source, name):
    probe = source / name / "probe"
    inlines = read_tsv(probe / "analysis/hook-inlining.tsv")
    lookup = [r for r in inlines if r["callee"].startswith(
        "io.github.nanoforged.i18nhook.I18nHook::lookup(")]
    decisions = collections.Counter((r["compiler"], r["succeeded"], r["reason"]) for r in lookup)
    constants = [r for r in lookup if "::constant" in r["root"] and r["compiler"] == "c2"]
    nmethods = []
    with (probe / "hotspot.xml").open(encoding="utf-8") as stream:
        for line in stream:
            if line.startswith("<nmethod ") and "method='io.github.nanoforged.i18nhook.I18nHook " in line:
                a = dict(re.findall(r"([a-z_]+)='([^']*)'", line))
                nmethods.append({"method": a["method"].split(" ")[1], "compileId": int(a["compile_id"]),
                    "compiler": a["compiler"], "level": int(a["level"]), "bytecodeBytes": int(a["bytes"]),
                    "nmethodTotalBytes": int(a["size"]),
                    "instructionSectionBytes": int(a["stub_offset"]) - int(a["insts_offset"]),
                    "vmUptimeSeconds": float(a["stamp"])})
    latest = {}
    for item in nmethods:
        if item["compiler"] == "c2" and item["method"].startswith("lookup"):
            latest[item["method"]] = item
    return {"latestC2LookupMethods": latest, "allOwnNmethods": nmethods,
            "lookupInlining": [{"compiler": k[0], "succeeded": k[1] == "true", "reason": k[2], "count": v}
                               for k, v in decisions.items()],
            "constantCallerC2LookupDecisions": [{
                "root": r["root"], "succeeded": r["succeeded"] == "true", "reason": r["reason"]
            } for r in constants],
            "interpretation": "Separate diagnostic probe; decision counts are not invocation rates",
            "correctness": json.loads((probe / "correctness.json").read_text(encoding="utf-8"))}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args()
    source, destination = args.source.resolve(), args.destination.resolve()
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    assert sha(Path(manifest["canonicalRuntimeSource"])) == manifest["canonicalRuntimeSourceSha256"]
    assert manifest["variants"]["split-hit"]["mainClassSha256"] == \
        manifest["variants"]["split-hit-noinline"]["mainClassSha256"]
    destination.mkdir(parents=True, exist_ok=True)
    cells = collections.defaultdict(list)
    screen = {}
    allocations = {}
    raw_files = []
    for stage in ("screen", "confirm", "control"):
        target = destination / stage
        target.mkdir(exist_ok=True)
        files = sorted((source / stage).glob("round*.json"))
        assert len(files) == {"screen": 4, "confirm": 12, "control": 1}[stage], (stage, files)
        for path in files:
            variant = path.stem.split("-", 1)[1]
            data = json.loads(path.read_text(encoding="utf-8"))
            assert len(data) == {"screen": 10, "confirm": 6, "control": 1}[stage]
            for item in data:
                assert item["primaryMetric"]["scoreUnit"] == "ns/op"
                workload = item["params"]["workload"]
                value = item["primaryMetric"]["score"]
                assert math.isfinite(value) and value > 0
                if stage == "confirm":
                    assert len(item["primaryMetric"]["rawData"]) == 1
                    cells[workload, variant].append(value)
                    allocations.setdefault(workload, {}).setdefault(variant, []).append(
                        item["secondaryMetrics"]["gc.alloc.rate.norm"]["score"])
                elif stage == "screen":
                    screen.setdefault(workload, {})[variant] = value
            shutil.copyfile(path, target / path.name)
            raw_files.append({"path": str(path), "sha256": sha(path)})
        shutil.copyfile(source / stage / "commands.json", target / "commands.json")
    result = {"date": manifest["date"], "unit": "ns/op", "lowerIsBetter": True,
              "experimentManifest": manifest, "rawFiles": raw_files, "screen": screen,
              "confirmation": {}, "jitProbes": {}, "runtimeTests": {},
              "recordingsAreSeparateFromTimingRuns": True}
    for workload in sorted({w for w, _ in cells}):
        result["confirmation"][workload] = {}
        baseline = statistics.mean(cells[workload, "baseline"])
        for name in VARIANTS:
            values = cells[workload, name]
            assert len(values) == 3, (workload, name, values)
            cell = stats(values)
            cell["relativeMeanNsToBaseline"] = cell["meanNsPerOp"] / baseline
            cell["meanTimeReductionPercent"] = (1 - cell["relativeMeanNsToBaseline"]) * 100
            cell["allocationProfilerBytesPerOp"] = allocations[workload][name]
            result["confirmation"][workload][name] = cell
    for name in VARIANTS:
        result["jitProbes"][name] = jit(source, name)
        test_path = source / name / "gradle-runtime/test-results/test/TEST-io.github.nanoforged.i18nhook.RuntimeTest.xml"
        suite = ET.parse(test_path).getroot()
        tests = {k: int(suite.attrib[k]) for k in ("tests", "failures", "errors", "skipped")}
        assert tests["tests"] >= 6 and all(tests[k] == 0 for k in ("failures", "errors", "skipped"))
        result["runtimeTests"][name] = tests
        folder = destination / "probes" / name
        folder.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(test_path, folder / "runtime-tests.xml")
        shutil.copyfile(source / name / "probe/correctness.json", folder / "correctness.json")
        for file in ("hook-inlining.tsv", "hook-compilations.tsv", "hook-deoptimizations.tsv", "event-counts.tsv"):
            shutil.copyfile(source / name / "probe/analysis" / file, folder / file)
        for file in ("probe.jfr", "hotspot.xml"):
            path = source / name / "probe" / file
            raw_files.append({"path": str(path), "bytes": path.stat().st_size, "sha256": sha(path)})
    controls = json.loads((source / "control/round0-baseline.json").read_text(encoding="utf-8"))[0]
    result["querySelectionControl"] = stats([
        statistics.mean(fork) for fork in controls["primaryMetric"]["rawData"]])
    baseline_source = (source / "baseline/src/io/github/nanoforged/i18nhook/I18nHook.java").read_text(
        encoding="utf-8").splitlines(keepends=True)
    for name in ("split-hit", "split-hit-overrides"):
        candidate = (source / name / "src/io/github/nanoforged/i18nhook/I18nHook.java").read_text(
            encoding="utf-8").splitlines(keepends=True)
        (destination / (name + ".patch")).write_text("".join(difflib.unified_diff(
            baseline_source, candidate, fromfile="baseline/I18nHook.java",
            tofile=name + "/I18nHook.java")), encoding="utf-8")
    save(destination / "summary.json", result)
    shutil.copyfile(source / "manifest.json", destination / "manifest.json")
    shutil.copyfile(source / "vm-flags.txt", destination / "vm-flags.txt")
    with (destination / "confirmation.tsv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(["workload", "variant", "meanNsPerOp", "ci95AcrossForks",
                         "timeReductionPercent", "forkMeansNsPerOp"])
        for workload, variants in result["confirmation"].items():
            for name, cell in variants.items():
                writer.writerow([workload, name, cell["meanNsPerOp"],
                    cell["confidence95HalfWidthAcrossForkMeans"], cell["meanTimeReductionPercent"],
                    ",".join(str(x) for x in cell["forkMeansNsPerOp"])])
    print("workload | baseline | split-hit | split-hit-overrides | split-hit-noinline (ns/op)")
    for workload, variants in result["confirmation"].items():
        print(workload, *[f"{variants[v]['meanNsPerOp']:.2f}±"
              f"{variants[v]['confidence95HalfWidthAcrossForkMeans']:.2f}" for v in VARIANTS])
    print("Evidence:", destination)


if __name__ == "__main__":
    main()
