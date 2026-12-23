"""Compare representation changes without modifying the production Runtime."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import time
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
COMMON = HERE.parent / "hot-cold"
SPEC = importlib.util.spec_from_file_location("hot_cold_experiment", COMMON / "run-experiment.py")
shared = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(shared)
OWNER = shared.OWNER
VARIANTS = ("baseline", "plain-classes", "compact-defaults", "flat-table")
# Selected before measuring any table-layout candidate.
WORKLOADS = ("smokeClassMiss", "fullDefaultOnly", "fullMixed", "fullLarge", "fullKeyMiss")

FLAT_TABLE = """    private static final class ClassTable {
        private final String[] keys;
        private final String[] fallbacks;
        private final int[][] ordinals;
        private final String[][] translations;
        ClassTable(int entries) {
            int capacity = 2;
            while ((long) capacity * 65 < (long) entries * 100) capacity <<= 1;
            keys = new String[capacity];
            fallbacks = new String[capacity];
            ordinals = new int[capacity][];
            translations = new String[capacity][];
        }
        String lookup(String key, int ordinal) {
            if (key == null) return null;
            String[] index = keys;
            int mask = index.length - 1;
            int slot = Index.hash(key) & mask;
            while (true) {
                String candidate = index[slot];
                if (candidate == null) return key;
                if (candidate == key || candidate.equals(key)) {
                    int[] ids = ordinals[slot];
                    if (ids != null) {
                        if (ids.length <= 4) {
                            for (int i = 0; i < ids.length; i++) {
                                if (ids[i] == ordinal) return translations[slot][i];
                            }
                        } else if (ordinal >= ids[0] && ordinal <= ids[ids.length - 1]) {
                            int i = Arrays.binarySearch(ids, ordinal);
                            if (i >= 0) return translations[slot][i];
                        }
                    }
                    String fallback = fallbacks[slot];
                    return fallback == null ? key : fallback;
                }
                slot = (slot + 1) & mask;
            }
        }
        void put(String key, String fallback, int[] ids, String[] texts) throws IOException {
            int mask = keys.length - 1;
            int slot = Index.hash(key) & mask;
            while (keys[slot] != null) {
                if (keys[slot].equals(key)) throw new IOException("Duplicate table key: " + key);
                slot = (slot + 1) & mask;
            }
            keys[slot] = key;
            fallbacks[slot] = fallback;
            ordinals[slot] = ids;
            translations[slot] = texts;
        }
    }
"""


def variants(text):
    class_record = "    private record ClassTable(Index<Entry> entries) {}"
    entry_record = "    private record Entry(String fallback, int[] ordinals, String[] translations) {}"
    assert class_record in text and entry_record in text
    plain = text.replace(class_record, """    private static final class ClassTable {
        private final Index<Entry> entries;
        ClassTable(Index<Entry> entries) { this.entries = entries; }
    }""").replace(entry_record, """    private static final class Entry {
        private final String fallback;
        private final int[] ordinals;
        private final String[] translations;
        Entry(String fallback, int[] ordinals, String[] translations) {
            this.fallback = fallback;
            this.ordinals = ordinals;
            this.translations = translations;
        }
    }""")
    compact = text.replace("Entry entry = table.entries.get(key);", """Object value = table.entries.get(key);
        if (value instanceof String translation) return translation;
        Entry entry = (Entry) value;""")
    compact = compact.replace("Index<Entry>", "Index<Object>")
    compact = compact.replace("new int[size]", "size == 0 ? null : new int[size]")
    compact = compact.replace("new String[size]", "size == 0 ? null : new String[size]")
    compact = compact.replace("entries.put(key, new Entry(fallback, ordinals, translations));",
        "entries.put(key, size == 0 ? fallback : new Entry(fallback, ordinals, translations));")
    start = text.index("    public static String lookup(")
    end = text.index("\n    public static void reset()", start)
    flat = text[:start] + """    public static String lookup(String classFingerprint, String key, int ordinal) {
        ClassTable table = current.get(classFingerprint);
        return table == null ? key : table.lookup(key, ordinal);
    }
""" + text[end:]
    flat = flat.replace("Index<Entry> entries = new Index<>(keys);", "ClassTable entries = new ClassTable(keys);")
    flat = flat.replace("new int[size]", "size == 0 ? null : new int[size]")
    flat = flat.replace("new String[size]", "size == 0 ? null : new String[size]")
    flat = flat.replace("entries.put(key, new Entry(fallback, ordinals, translations));",
                        "entries.put(key, fallback, ordinals, translations);")
    flat = flat.replace("next.put(id, new ClassTable(entries));", "next.put(id, entries);")
    flat = flat.replace(class_record + "\n" + entry_record, FLAT_TABLE.rstrip())
    assert "private record " not in flat and "Index<Entry>" not in flat
    return {"baseline": text, "plain-classes": plain, "compact-defaults": compact, "flat-table": flat}


def prepare(args):
    out = args.output
    if (out / "manifest.json").exists():
        raise FileExistsError("Use a fresh output directory")
    previous = json.loads((args.reference / "manifest.json").read_text(encoding="utf-8"))
    canonical = Path(previous["canonicalRuntimeSource"])
    assert shared.digest(canonical) == previous["canonicalRuntimeSourceSha256"]
    out.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(args.reference / "corpus.tsv", out / "corpus.tsv")
    libraries = [Path(item["path"]) for item in previous["libraries"]]
    java_home = Path(previous["javaHome"])
    manifest = {
        "date": time.strftime("%Y-%m-%d"), "javaHome": str(java_home),
        "canonicalRuntimeSource": str(canonical),
        "canonicalRuntimeSourceSha256": shared.digest(canonical),
        "referenceExperiment": str(args.reference),
        "corpus": previous["corpus"] | {"path": str(out / "corpus.tsv")},
        "libraries": previous["libraries"], "variants": {},
        "confirm": {"independentRounds": 3, "forksPerRound": 1, "warmupIterations": 3,
                    "measurementIterations": 5, "iterationSeconds": 1, "workloads": WORKLOADS},
    }
    commands = []
    for name, source in variants(canonical.read_text(encoding="utf-8")).items():
        folder = out / name
        src = folder / "src" / OWNER
        src.parent.mkdir(parents=True, exist_ok=True)
        src.write_text(source, encoding="utf-8")
        classes = folder / "classes"
        classes.mkdir(exist_ok=True)
        commands.append(shared.run([java_home / "bin/javac.exe", "--release", "17", "-g",
            "-cp", libraries[0], "-d", classes, src], folder / "compile.log"))
        commands.append(shared.run([java_home / "bin/javap.exe", "-c", "-p", "-classpath", classes,
            "io.github.nanoforged.i18nhook.I18nHook"], folder / "bytecode.txt"))
        manifest["variants"][name] = {"sourceSha256": shared.digest(src), "classes": str(classes),
            "jvmArgs": [], "mainClassSha256": shared.digest(classes / OWNER.with_suffix(".class"))}
    # Use exactly the same corpus and query implementation as the runtime comparison.
    source_dir = out / "fixture-src"
    source_dir.mkdir()
    for file in ("HookWorkload.java", "HotColdLookupBenchmark.java", "HotColdJitProbe.java"):
        shutil.copyfile(COMMON / file, source_dir / file)
    shutil.copyfile(HERE / "TableLayoutProbe.java", source_dir / "TableLayoutProbe.java")
    classes = out / "benchmark-classes"
    generated = out / "generated"
    classes.mkdir()
    generated.mkdir()
    commands.append(shared.run([java_home / "bin/javac.exe", "--release", "17", "-g",
        "-cp", os.pathsep.join(str(x) for x in [out / "baseline/classes", *libraries]),
        "-processorpath", os.pathsep.join(str(x) for x in libraries[1:3]),
        "-s", generated, "-d", classes, *sorted(source_dir.glob("*.java"))],
        out / "compile-benchmarks.log"))
    agent_manifest = out / "agent-manifest.mf"
    agent_manifest.write_text("Manifest-Version: 1.0\n"
        "Premain-Class: io.github.nanoforged.i18nhook.experiment.TableLayoutProbe\n\n", encoding="utf-8")
    commands.append(shared.run([java_home / "bin/jar.exe", "--create", "--file", out / "size-agent.jar",
        "--manifest", agent_manifest, "-C", classes,
        "io/github/nanoforged/i18nhook/experiment/TableLayoutProbe.class"], out / "agent-build.log"))
    manifest["prepareCommands"] = commands
    manifest["harnessSources"] = {p.name: shared.digest(p) for p in source_dir.glob("*.java")}
    shared.save(out / "manifest.json", manifest)
    print("Prepared isolated table-layout variants", flush=True)


def validate(args, manifest):
    java = Path(manifest["javaHome"]) / "bin/java.exe"
    env = os.environ.copy()
    env["JAVA_HOME"] = manifest["javaHome"]
    gradle = REPO / "gradlew.bat"
    commands = []
    for name in VARIANTS:
        folder = args.output / name
        print("Validation: " + name, flush=True)
        test_result = folder / "gradle-runtime/test-results/test/TEST-io.github.nanoforged.i18nhook.RuntimeTest.xml"
        if not test_result.exists():
            commands.append(shared.run([gradle, "-p", REPO,
                "--no-daemon", "--console=plain", "--max-workers=2",
                "-I", COMMON / "variant-validation.init.gradle",
                "-PhookVariantSource=" + str(folder / "src"),
                "-PhookVariantBuild=" + str(folder / "gradle-runtime"), ":runtime:test"],
                folder / "runtime-tests.log", env))
        suite = ET.parse(test_result).getroot()
        assert all(int(suite.attrib[field]) == 0 for field in ("errors", "failures", "skipped"))
        assert int(suite.attrib["tests"]) >= 6
        if not (folder / "layout.json").exists():
            commands.append(shared.run([java, "-Xms512m", "-Xmx512m", "-Xverify:all",
                "-javaagent:" + str(args.output / "size-agent.jar"),
                "--add-opens=java.base/java.lang=ALL-UNNAMED",
                "-cp", shared.classpath(args.output, manifest, name),
                "io.github.nanoforged.i18nhook.experiment.TableLayoutProbe",
                args.output / "corpus.tsv", folder / "layout.json"], folder / "layout.log"))
        print((folder / "layout.json").read_text(encoding="utf-8"), flush=True)
    shared.save(args.output / "validation-commands.json", commands)


def analyze(args, manifest):
    java_home = Path(manifest["javaHome"])
    source = REPO / "tools/analysis/AnalyzeHookJfr.java"
    classes = args.output / "analysis-classes"
    classes.mkdir(exist_ok=True)
    commands = [shared.run([java_home / "bin/javac.exe", "--release", "17", "-d", classes, source],
                          args.output / "compile-analyzer.log")]
    for name in VARIANTS:
        probe = args.output / name / "probe"
        commands.append(shared.run([java_home / "bin/java.exe", "-cp", classes, "AnalyzeHookJfr",
            probe / "probe.jfr", probe / "analysis"], probe / "analyze.log"))
    shared.save(args.output / "analysis-commands.json", {
        "analyzerSource": str(source), "sourceSha256": shared.digest(source), "commands": commands})
    print("Parsed all four diagnostic recordings", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("prepare", "validate", "probe", "analyze", "confirm"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--reference", type=Path,
        default=REPO / "benchmarks/build/hot-cold-2026-11-15-01")
    args = parser.parse_args()
    args.output = args.output.resolve()
    args.reference = args.reference.resolve()
    if args.stage == "prepare":
        prepare(args)
        return
    manifest = json.loads((args.output / "manifest.json").read_text(encoding="utf-8"))
    assert shared.digest(Path(manifest["canonicalRuntimeSource"])) == manifest["canonicalRuntimeSourceSha256"]
    if args.stage == "validate":
        validate(args, manifest)
    elif args.stage == "probe":
        shared.probe(args, manifest)
    elif args.stage == "analyze":
        analyze(args, manifest)
    else:
        shared.benchmark(args, manifest)


if __name__ == "__main__":
    main()
