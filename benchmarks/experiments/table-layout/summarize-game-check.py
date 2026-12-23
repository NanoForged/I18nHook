"""Parse separately recorded game diagnostics and archive small evidence files."""
import argparse
import collections
from datetime import datetime
import importlib.util
import json
from pathlib import Path
import re
import shutil

HERE = Path(__file__).resolve().parent
RUN_SPEC = importlib.util.spec_from_file_location("table_runner", HERE / "run-experiment.py")
runner = importlib.util.module_from_spec(RUN_SPEC)
RUN_SPEC.loader.exec_module(runner)
SUM_SPEC = importlib.util.spec_from_file_location("table_summary", HERE / "summarize-experiment.py")
summary = importlib.util.module_from_spec(SUM_SPEC)
SUM_SPEC.loader.exec_module(summary)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--experiment", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args()
    experiment, destination = args.experiment.resolve(), args.destination.resolve()
    source = experiment / "game-check"
    check = json.loads((source / "summary.json").read_text(encoding="utf-8"))
    manifest = json.loads((experiment / "manifest.json").read_text(encoding="utf-8"))
    java = Path(manifest["javaHome"]) / "bin/java.exe"
    commands = []
    result = {"runChecks": check, "jit": {}, "rawRecordings": [], "fpsMeasured": False,
        "scope": "Startup and main menu/background activity; three-entry language pack; one process per variant"}
    for name in ("baseline", "flat-table"):
        folder = source / name
        commands.append(runner.shared.run([java, "-cp", experiment / "analysis-classes", "AnalyzeHookJfr",
            folder / "game.jfr", folder / "analysis"], folder / "analyze.log"))
        rows = summary.shared.read_tsv(folder / "analysis/hook-inlining.tsv")
        decisions = [row for row in rows if row["callee"].startswith(
            "io.github.nanoforged.i18nhook.I18nHook::lookup(")]
        counts = collections.Counter((row["compiler"], row["succeeded"], row["reason"]) for row in decisions)
        successes = [row for row in decisions if row["compiler"] == "c2" and row["succeeded"] == "true"]
        codelist = (folder / "compiler-codelist.txt").read_text(encoding="utf-8")
        alive_ids = {int(match.group(1)) for match in re.finditer(r"^(\d+) \d+ 0 ", codelist, re.MULTILINE)}
        methods = summary.own_methods(folder)
        for method in methods.values():
            method["listedAliveAtEnd"] = method["compileId"] in alive_ids
        window = summary.shared.read_tsv(folder / "analysis/recording.tsv")[0]
        duration = (datetime.fromisoformat(window["lastEvent"]) -
                    datetime.fromisoformat(window["firstEvent"])).total_seconds()
        assert duration >= 85, duration
        result["jit"][name] = {
            "eventSpanSeconds": duration,
            "latestC2OwnLookupMethods": methods,
            "lookupInlining": [{"compiler": key[0], "succeeded": key[1] == "true",
                "reason": key[2], "count": count} for key, count in counts.items()],
            "c2LookupSuccessDecisions": len(successes),
            "c2SuccessDistinctCallerBci": len({(row["caller"], row["bci"]) for row in successes}),
            "c2SuccessDistinctRoots": len({row["root"] for row in successes}),
            "c2SuccessCompileIdsListedAliveAtEnd": sorted({int(row["compileId"]) for row in successes} & alive_ids),
            "hookExecutionSamples": len(summary.shared.read_tsv(folder / "analysis/hook-samples.tsv")),
            "interpretation": "Diagnostic decisions/samples; not invocation rates or CPU/FPS overhead"}
        archive = destination / "game" / name
        archive.mkdir(parents=True, exist_ok=True)
        for filename in ("runtime-result.properties", "result.json", "vm-command-line.txt", "jfr-stop.txt", "launch.json"):
            shutil.copyfile(folder / filename, archive / filename)
        for filename in ("hook-inlining.tsv", "hook-compilations.tsv", "hook-deoptimizations.tsv", "hook-samples.tsv",
                         "event-counts.tsv", "recording.tsv", "compilation-failures.tsv"):
            shutil.copyfile(folder / "analysis" / filename, archive / filename)
        for filename in ("game.jfr", "hotspot.xml"):
            raw = folder / filename
            result["rawRecordings"].append({"path": str(raw), "bytes": raw.stat().st_size,
                                           "sha256": runner.shared.digest(raw)})
        result["rawRecordings"].append({"path": str(folder / "compiler-codelist.txt"),
            "sha256": runner.shared.digest(folder / "compiler-codelist.txt")})
    launch = json.loads((source / "launch.json").read_text(encoding="utf-8"))
    result["gameLaunchConfiguration"] = launch
    result["argumentFiles"] = []
    for value in launch["jvmArgs"]:
        if value.startswith("@"):
            file = Path(value[1:])
            result["argumentFiles"].append({"path": str(file), "sha256": runner.shared.digest(file)})
            shutil.copyfile(file, destination / "game" / file.name)
    result["analysisCommands"] = commands
    runner.shared.save(destination / "game-check.json", result)
    print(json.dumps(result["jit"], ensure_ascii=False, indent=2))
    print("Archived game diagnostics:", destination / "game-check.json")


if __name__ == "__main__":
    main()
