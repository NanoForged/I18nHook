"""Preserve small raw evidence and summarize independent forks, without pooling iterations."""
import argparse
import collections
import csv
import difflib
import importlib.util
import json
from pathlib import Path
import re
import shutil
import statistics
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("hot_cold_summary",
    HERE.parent / "hot-cold/summarize-experiment.py")
shared = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(shared)
VARIANTS = ("baseline", "plain-classes", "compact-defaults", "flat-table")


def own_methods(probe):
    latest = {}
    with (probe / "hotspot.xml").open(encoding="utf-8") as stream:
        for line in stream:
            if not line.startswith("<nmethod ") or \
                    "method='io.github.nanoforged.i18nhook.I18nHook" not in line:
                continue
            a = dict(re.findall(r"([a-z_]+)='([^']*)'", line))
            if a["compiler"] != "c2":
                continue
            owner, method, descriptor = a["method"].split(" ")
            if method in ("lookup", "get", "hash"):
                latest[owner + "::" + method + descriptor] = {
                    "compileId": int(a["compile_id"]), "bytecodeBytes": int(a["bytes"]),
                    "instructionSectionBytes": int(a["stub_offset"]) - int(a["insts_offset"]),
                    "nmethodTotalBytes": int(a["size"]), "vmUptimeSeconds": float(a["stamp"])}
    return latest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args()
    source, destination = args.source.resolve(), args.destination.resolve()
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    assert shared.sha(Path(manifest["canonicalRuntimeSource"])) == manifest["canonicalRuntimeSourceSha256"]
    assert manifest["variants"]["baseline"]["mainClassSha256"] == \
        manifest["variants"]["plain-classes"]["mainClassSha256"]
    destination.mkdir(parents=True, exist_ok=True)
    (destination / "confirm").mkdir(exist_ok=True)
    cells = collections.defaultdict(list)
    allocation = collections.defaultdict(list)
    raw_files = []
    files = sorted((source / "confirm").glob("round*.json"))
    assert len(files) == 12, len(files)
    for path in files:
        name = path.stem.split("-", 1)[1]
        data = json.loads(path.read_text(encoding="utf-8"))
        assert len(data) == 5
        for item in data:
            assert item["primaryMetric"]["scoreUnit"] == "ns/op"
            assert len(item["primaryMetric"]["rawData"]) == 1
            workload = item["params"]["workload"]
            cells[workload, name].append(item["primaryMetric"]["score"])
            allocation[workload, name].append(item["secondaryMetrics"]["gc.alloc.rate.norm"]["score"])
        shutil.copyfile(path, destination / "confirm" / path.name)
        raw_files.append({"path": str(path), "sha256": shared.sha(path)})
    result = {"date": manifest["date"], "unit": "ns/op", "experimentManifest": manifest,
        "confirmation": {}, "layouts": {}, "jitProbes": {}, "runtimeTests": {}, "rawFiles": raw_files,
        "evidenceNormalizations": [], "recordingsAreSeparateFromTimingRuns": True}
    for workload in sorted({w for w, _ in cells}):
        baseline = statistics.mean(cells[workload, "baseline"])
        result["confirmation"][workload] = {}
        for name in VARIANTS:
            assert len(cells[workload, name]) == 3
            cell = shared.stats(cells[workload, name])
            cell["meanTimeReductionPercent"] = 100 * (1 - cell["meanNsPerOp"] / baseline)
            cell["allocationProfilerBytesPerOp"] = allocation[workload, name]
            result["confirmation"][workload][name] = cell
    baseline_source = (source / "baseline/src/io/github/nanoforged/i18nhook/I18nHook.java").read_text(
        encoding="utf-8").splitlines(keepends=True)
    for name in VARIANTS:
        folder = destination / "probes" / name
        folder.mkdir(parents=True, exist_ok=True)
        layout_path = source / name / "layout.json"
        layout_text = layout_path.read_text(encoding="utf-8")
        # The first probe emitted Java numeric separators in this constant only.
        # Preserve its raw output, correcting JSON syntax without rerunning measurements.
        invalid_number = '"queryAllocationLookups": 1_000_000,'
        if invalid_number in layout_text:
            assert layout_text.count(invalid_number) == 2
            layout_text = layout_text.replace(invalid_number, '"queryAllocationLookups": 1000000,')
            result["evidenceNormalizations"].append({"path": str(layout_path),
                "rawSha256": shared.sha(layout_path),
                "change": "Remove Java digit separators from the two constant query counts; measurements unchanged"})
        result["layouts"][name] = json.loads(layout_text)
        result["jitProbes"][name] = shared.jit(source, name)
        result["jitProbes"][name]["latestC2OwnLookupMethods"] = own_methods(source / name / "probe")
        test = source / name / "gradle-runtime/test-results/test/TEST-io.github.nanoforged.i18nhook.RuntimeTest.xml"
        suite = ET.parse(test).getroot()
        result["runtimeTests"][name] = {field: int(suite.attrib[field])
            for field in ("tests", "errors", "failures", "skipped")}
        tests = result["runtimeTests"][name]
        assert tests["tests"] >= 6 and all(tests[k] == 0 for k in ("failures", "errors", "skipped"))
        shutil.copyfile(test, folder / "runtime-tests.xml")
        shutil.copyfile(layout_path, folder / "layout-output.txt")
        shared.save(folder / "layout.json", result["layouts"][name])
        shutil.copyfile(source / name / "probe/correctness.json", folder / "correctness.json")
        for filename in ("hook-inlining.tsv", "hook-compilations.tsv", "hook-deoptimizations.tsv", "event-counts.tsv"):
            shutil.copyfile(source / name / "probe/analysis" / filename, folder / filename)
        for filename in ("probe.jfr", "hotspot.xml"):
            raw = source / name / "probe" / filename
            raw_files.append({"path": str(raw), "sha256": shared.sha(raw), "bytes": raw.stat().st_size})
        if name != "baseline":
            candidate = (source / name / "src/io/github/nanoforged/i18nhook/I18nHook.java").read_text(
                encoding="utf-8").splitlines(keepends=True)
            (destination / (name + ".patch")).write_text("".join(difflib.unified_diff(
                baseline_source, candidate, fromfile="baseline/I18nHook.java",
                tofile=name + "/I18nHook.java")), encoding="utf-8")
    for filename in ("manifest.json", "validation-commands.json", "analysis-commands.json"):
        shutil.copyfile(source / filename, destination / filename)
    shutil.copyfile(source / "confirm/commands.json", destination / "confirm/commands.json")
    shared.save(destination / "summary.json", result)
    with (destination / "confirmation.tsv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(["workload", "variant", "meanNsPerOp", "ci95AcrossForks", "timeReductionPercent",
                         "forkMeansNsPerOp"])
        for workload, variants in result["confirmation"].items():
            for name, cell in variants.items():
                writer.writerow([workload, name, cell["meanNsPerOp"],
                    cell["confidence95HalfWidthAcrossForkMeans"], cell["meanTimeReductionPercent"],
                    ",".join(str(v) for v in cell["forkMeansNsPerOp"])])
    print("workload | baseline | plain-classes | compact-defaults | flat-table (ns/op)")
    for workload, variants in result["confirmation"].items():
        print(workload, *[f"{variants[name]['meanNsPerOp']:.2f} +/- "
            f"{variants[name]['confidence95HalfWidthAcrossForkMeans']:.2f}" for name in VARIANTS])
    print("Evidence:", destination)


if __name__ == "__main__":
    main()
