"""Compile isolated variants and rotate their order between independent JMH forks."""
import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
WORKSPACE = REPO.parent
NOINLINE = "-XX:CompileCommand=dontinline,io.github.nanoforged.i18nhook.I18nHook::lookupTranslated"
CONFIRM = ("smokeClassMiss", "smokeMixed99", "fullDefault", "fullMixed", "fullSmall", "fullLarge")
RUNTIME_WORKLOADS = ("smokeClassMiss", "smokeMixed99", "fullDefaultOnly", "fullMixed",
                     "fullLarge", "fullKeyMiss", "emptyReset", "collisionMixed")
OWNER = Path("io/github/nanoforged/i18nhook/I18nHook.java")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def run(command, log, env=None):
    start = time.time()
    with log.open("w", encoding="utf-8") as stream:
        result = subprocess.run([str(x) for x in command], stdout=stream,
                                stderr=subprocess.STDOUT, env=env,
                                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    if result.returncode:
        raise RuntimeError(f"Command failed ({result.returncode}); see {log}")
    return {"command": [str(x) for x in command], "log": str(log), "elapsedSeconds": time.time() - start}


def cached(group, artifact, version):
    for root in (REPO / ".gradle-user-home", Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle"))):
        paths = sorted((root / "caches/modules-2/files-2.1" / group / artifact / version)
                       .glob(f"*/{artifact}-{version}.jar"))
        if paths:
            return paths[0]
    raise FileNotFoundError(f"Build :benchmarks:installDist first: {group}:{artifact}:{version}")


def legacy_variants(text):
    """Reproduce the original November experiment from its Entry-based source."""
    method_start = text.index("    public static String lookup(")
    method_end = text.index("\n    public static void reset()", method_start)
    old = text[method_start:method_end]
    hit_start = old.index("        Entry entry =")
    override_start = old.index("        int[] ordinals =")
    hit = old[hit_start:]
    overrides = old[override_start:]
    wrapper = """    public static String lookup(String classFingerprint, String key, int ordinal) {
        ClassTable table = current.get(classFingerprint);
        if (table == null) return key;
        return lookupTranslated(table, key, ordinal);
    }

"""
    translated = """    private static String lookupTranslated(ClassTable table, String key, int ordinal) {
"""
    entry = """        Entry entry = table.entries.get(key);
        if (entry == null) return key;
        if (entry.ordinals.length == 0) return entry.fallback == null ? key : entry.fallback;
        return lookupOverride(entry, key, ordinal);
    }

    private static String lookupOverride(Entry entry, String key, int ordinal) {
"""
    return {
        "baseline": text,
        "split-hit": text[:method_start] + wrapper + translated + hit + text[method_end:],
        "split-hit-overrides": text[:method_start] + wrapper + translated + entry + overrides + text[method_end:],
        "split-hit-noinline": text[:method_start] + wrapper + translated + hit + text[method_end:],
    }


def prepare(args):
    out = args.output
    if (out / "manifest.json").exists():
        raise FileExistsError("Use a new output directory; preserve previous experiments")
    out.mkdir(parents=True, exist_ok=True)
    source = args.legacy_source.resolve() if args.legacy_source else REPO / "runtime/src/main/java" / OWNER
    text = source.read_text(encoding="utf-8")
    if args.legacy_source:
        variants = legacy_variants(text)
    elif args.baseline:
        variants = {"baseline": args.baseline.read_text(encoding="utf-8"), "current": text}
    else:
        variants = {"baseline": text}
    libraries = [
        cached("org.msgpack", "msgpack-core", "0.9.12"),
        cached("org.openjdk.jmh", "jmh-core", "1.37"),
        cached("org.openjdk.jmh", "jmh-generator-annprocess", "1.37"),
        cached("net.sf.jopt-simple", "jopt-simple", "5.0.4"),
        cached("org.apache.commons", "commons-math3", "3.6.1"),
    ]
    java_home = args.java_home.resolve()
    javac = java_home / "bin/javac.exe"
    commands = []
    manifest = {
        "date": time.strftime("%Y-%m-%d"), "javaHome": str(java_home),
        "canonicalRuntimeSource": str(source), "canonicalRuntimeSourceSha256": digest(source),
        "project": str(args.project), "projectManifestSha256": digest(args.project / "project.json"),
        "libraries": [{"path": str(p), "sha256": digest(p)} for p in libraries],
        "variants": {}, "queryCount": 4096,
        "screen": {"forks": 1, "warmupIterations": 2, "measurementIterations": 3, "iterationSeconds": 1},
        "confirm": {"independentRounds": 3, "forksPerRound": 1, "warmupIterations": 3,
                    "measurementIterations": 5, "iterationSeconds": 1 if args.legacy_source else 0.7,
                    "workloads": CONFIRM if args.legacy_source else RUNTIME_WORKLOADS},
    }
    for name, content in variants.items():
        folder = out / name
        src = folder / "src" / OWNER
        src.parent.mkdir(parents=True, exist_ok=True)
        src.write_text(content, encoding="utf-8")
        classes = folder / "classes"
        classes.mkdir(exist_ok=True)
        commands.append(run([javac, "--release", "17", "-g", "-cp", libraries[0],
                             "-d", classes, src], folder / "compile.log"))
        commands.append(run([java_home / "bin/javap.exe", "-c", "-p", "-classpath", classes,
                             "io.github.nanoforged.i18nhook.I18nHook"], folder / "bytecode.txt"))
        manifest["variants"][name] = {"sourceSha256": digest(src), "classes": str(classes),
                                      "jvmArgs": [NOINLINE] if name == "split-hit-noinline" else [],
                                      "mainClassSha256": digest(classes / OWNER.with_suffix(".class"))}
    project = json.loads((args.project / "project.json").read_text(encoding="utf-8"))
    smoke = next(c for c in project["classes"] if c["className"] == "com/fs/starfarer/title/MainMenuWidget")
    b64 = lambda s: base64.b64encode(s.encode("utf-8")).decode("ascii")
    corpus = out / "corpus.tsv"
    with corpus.open("w", encoding="utf-8", newline="") as stream:
        stream.write("#smokeId=" + b64(smoke["id"]) + "\n")
        count = 0
        for clazz in project["classes"]:
            data = json.loads((args.project / clazz["source"]).read_text(encoding="utf-8"))
            for entry_row in data["entries"]:
                stream.write("\t".join([b64(clazz["id"]), b64(entry_row["key"]),
                                        str((0, 2, 8)[count % 3])]) + "\n")
                count += 1
    manifest["corpus"] = {"path": str(corpus), "sha256": digest(corpus),
                          "perClassKeys": count, "gameProjectId": project["projectId"],
                          "overrides": "Synthetic counts 0,2,8 assigned cyclically; not a real translated pack"}
    classes = out / "benchmark-classes"
    generated = out / "generated"
    classes.mkdir(exist_ok=True)
    generated.mkdir(exist_ok=True)
    cp = os.pathsep.join(str(p) for p in [out / "baseline/classes", *libraries])
    commands.append(run([javac, "--release", "17", "-g", "-cp", cp,
                         "-processorpath", os.pathsep.join(str(x) for x in libraries[1:3]),
                         "-s", generated, "-d", classes, *sorted(HERE.glob("*.java"))],
                        out / "compile-benchmarks.log"))
    manifest["prepareCommands"] = commands
    save(out / "manifest.json", manifest)
    print(f"Prepared {count} class-local keys; variants: {', '.join(variants)}", flush=True)


def add_barrier(args, manifest):
    """Add a causal control before any performance results have been collected."""
    out = args.output
    if (out / "screen").exists() or (out / "confirm").exists():
        raise RuntimeError("Add controls before performance measurement")
    target = out / "split-hit-noinline"
    shutil.copytree(out / "split-hit/src", target / "src")
    shutil.copytree(out / "split-hit/classes", target / "classes")
    shutil.copyfile(out / "split-hit/bytecode.txt", target / "bytecode.txt")
    manifest["variants"]["split-hit-noinline"] = {
        **manifest["variants"]["split-hit"], "classes": str(target / "classes"),
        "jvmArgs": [NOINLINE], "purpose": "Diagnostic control; identical bytecode to split-hit",
    }
    save(out / "manifest.json", manifest)
    print("Added identical-bytecode noinline control before measurement", flush=True)


def classpath(out, manifest, name):
    return os.pathsep.join([str(out / name / "classes"), str(out / "benchmark-classes"),
                           *(x["path"] for x in manifest["libraries"])])


def benchmark(args, manifest):
    stage = args.stage
    out = args.output
    results = out / stage
    results.mkdir(exist_ok=True)
    java = Path(manifest["javaHome"]) / "bin/java.exe"
    rounds = range(3) if stage == "confirm" else range(1)
    variants = list(manifest["variants"])
    workloads = manifest["confirm"]["workloads"]
    duration = str(int(manifest["confirm"]["iterationSeconds"] * 1000)) + "ms" if stage == "confirm" else "1s"
    commands_file = results / "commands.json"
    commands = json.loads(commands_file.read_text(encoding="utf-8")) if commands_file.exists() else []
    for round_index in rounds:
        offset = round_index % len(variants)
        order = variants[offset:] + variants[:offset]
        if stage == "control":
            order = ("baseline",)
        for name in order:
            target = results / f"round{round_index}-{name}.json"
            if target.exists():
                existing = json.loads(target.read_text(encoding="utf-8"))
                expected = len(workloads) if stage == "confirm" else 1 if stage == "control" else 10
                if len(existing) != expected or any(
                        not math.isfinite(item["primaryMetric"]["score"]) for item in existing):
                    raise RuntimeError(f"Incomplete previous result; preserve and inspect {target}")
                print(f"Preserved completed result: {target.name}", flush=True)
                continue
            print(f"Running {stage}: round {round_index + 1}, {name}", flush=True)
            benchmark_name = "querySelectionControl" if stage == "control" else "lookup"
            command = [java, "-cp", classpath(out, manifest, name), "org.openjdk.jmh.Main",
                       "HotColdLookupBenchmark." + benchmark_name + "$",
                       "-f", "1" if stage != "control" else "3", "-t", "1",
                       "-wi", "2" if stage == "screen" else "3",
                       "-i", "3" if stage == "screen" else "5", "-w", duration, "-r", duration,
                       "-prof", "gc", "-foe", "true", "-rf", "json", "-rff", target,
                       "-jvmArgsAppend", " ".join(["-Xms512m", "-Xmx512m", "-Xverify:all",
                           "-Dhook.corpus=" + str(out / "corpus.tsv"),
                           *manifest["variants"][name].get("jvmArgs", [])])]
            if stage == "confirm":
                command += ["-p", "workload=" + ",".join(workloads)]
            elif stage == "control":
                command += ["-p", "workload=fullMixed"]
            info = run(command, target.with_suffix(".log"))
            info.update({"variant": name, "round": round_index})
            commands.append(info)
            save(commands_file, commands)
            print(f"Finished {name}: {info['elapsedSeconds']:.1f}s", flush=True)


def probe(args, manifest):
    out = args.output
    java = Path(manifest["javaHome"]) / "bin/java.exe"
    for name in manifest["variants"]:
        folder = out / name / "probe"
        if (folder / "correctness.json").exists():
            print(f"Preserved completed probe: {name}", flush=True)
            continue
        folder.mkdir(exist_ok=True)
        print(f"JIT/correctness probe: {name}", flush=True)
        run([java, "-Xms512m", "-Xmx512m", "-Xverify:all", "-XX:+UnlockDiagnosticVMOptions",
             "-XX:+LogCompilation", "-XX:LogFile=" + str(folder / "hotspot.xml"),
             *manifest["variants"][name].get("jvmArgs", []),
             "-cp", classpath(out, manifest, name),
             "io.github.nanoforged.i18nhook.experiment.HotColdJitProbe",
             out / "corpus.tsv", folder], folder / "probe.log")
        print((folder / "correctness.json").read_text(encoding="utf-8"), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("prepare", "add-barrier", "screen", "confirm", "control", "probe"))
    parser.add_argument("--output", type=Path, required=True)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--baseline", type=Path, help="Compare another I18nHook.java with the current runtime")
    inputs.add_argument("--legacy-source", type=Path, help="Run the original four variants from the old I18nHook.java")
    parser.add_argument("--java-home", type=Path,
                        default=Path("C:/Program Files/Eclipse Adoptium/jdk-17.0.20.101-hotspot"))
    parser.add_argument("--project", type=Path, default=WORKSPACE /
                        "SectorDevGradle/build/hook-game-2026-11-15/i18n-project-47e9ba5ce3a0")
    args = parser.parse_args()
    args.output = args.output.resolve()
    args.project = args.project.resolve()
    if args.stage == "prepare":
        prepare(args)
    else:
        manifest = json.loads((args.output / "manifest.json").read_text(encoding="utf-8"))
        if digest(Path(manifest["canonicalRuntimeSource"])) != manifest["canonicalRuntimeSourceSha256"]:
            raise RuntimeError("Canonical Runtime changed since preparation")
        if args.stage == "add-barrier":
            add_barrier(args, manifest)
        elif args.stage == "probe":
            probe(args, manifest)
        else:
            benchmark(args, manifest)


if __name__ == "__main__":
    main()
