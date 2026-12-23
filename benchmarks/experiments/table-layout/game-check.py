"""Run baseline/candidate copies with the existing game's exported launch configuration."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import time
import zipfile

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("table_layout_runner", HERE / "run-experiment.py")
shared = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(shared)
OWNER = "io/github/nanoforged/i18nhook/I18nHook"
RUNTIME = re.compile(re.escape(OWNER) + r"(?:\$[^/]*)?\.class$")


def properties(path):
    return dict(line.split("=", 1) for line in path.read_text(encoding="utf-8").splitlines()
                if line and not line.startswith("#"))


def result(folder, name, seconds, original_sha, overlay, host_entries, relocated):
    checks = properties(folder / "runtime-result.properties")
    assert checks["checks"] == "3" and checks["failures"] == "0"
    assert checks["expectedRuntimeBytes"] == "true"
    recording = folder / "game.jfr"
    saved_launch = json.loads((folder / "launch.json").read_text(encoding="utf-8"))
    assert recording.stat().st_mtime - saved_launch["startedEpochSeconds"] >= seconds - 3
    assert 'Stopped recording "layoutGame"' in (folder / "jfr-stop.txt").read_text(encoding="utf-8")
    game_log = (folder / "logs/starsector.log").read_text(encoding="utf-8", errors="replace")
    assert "Playing music with id [miscallenous_main_menu.ogg]" in game_log
    messages = [re.sub(r"^\d+ \[[^]]+\] ", "", line) for line in game_log.splitlines()
                if "ERROR" in line or "FATAL" in line]
    assert all("FATAL" not in line for line in messages)
    return {"variant": name, "aliveForSeconds": seconds, "agentChecks": checks,
        "mainMenuMusicObserved": True, "gameLogHasNoErrorOrFatal": not messages,
        "errorMessages": messages,
        "originalGameJarSha256": original_sha, "overlayGameJarSha256": shared.shared.digest(overlay),
        "allOtherJarEntriesUnchanged": True, "otherJarEntriesCompared": host_entries,
        "recordingSha256": shared.shared.digest(recording), "recordingBytes": recording.stat().st_size,
        "messagePackRelocated": relocated, "diagnosticRunOnly": True, "fpsMeasured": False}


def compare_host(original, overlay):
    def hashes(path):
        with zipfile.ZipFile(path) as jar:
            return {item.filename: hashlib.sha256(jar.read(item)).hexdigest()
                    for item in jar.infolist() if not RUNTIME.fullmatch(item.filename)}
    expected = hashes(original)
    assert hashes(overlay) == expected
    return len(expected)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--experiment", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=90)
    args = parser.parse_args()
    experiment = args.experiment.resolve()
    out = experiment / "game-check"
    launch = json.loads((out / "launch.json").read_text(encoding="utf-8-sig"))
    manifest = json.loads((experiment / "manifest.json").read_text(encoding="utf-8"))
    assert shared.shared.digest(Path(manifest["canonicalRuntimeSource"])) == manifest["canonicalRuntimeSourceSha256"]
    java = Path(launch["javaExecutable"])
    assert java.parent.parent == Path(manifest["javaHome"])
    working = Path(launch["runDirectory"]) / "game"
    original = working / "starsector-game.jar"
    original_sha = shared.shared.digest(original)
    with zipfile.ZipFile(original) as base:
        runtime_bytes = base.read(OWNER + ".class")
        relocated = b"io/github/nanoforged/i18nhook/internal/msgpack/" in runtime_bytes
        assert relocated or b"org/msgpack/" in runtime_bytes
    commands = []
    agent_classes = out / "agent-classes"
    agent_classes.mkdir(exist_ok=True)
    commands.append(shared.shared.run([java.with_name("javac.exe"), "--release", "17", "-g",
        "-d", agent_classes, HERE / "GameRuntimeCheck.java"], out / "agent-compile.log"))
    agent_manifest = out / "agent-manifest.mf"
    agent_manifest.write_text("Manifest-Version: 1.0\nPremain-Class: GameRuntimeCheck\n\n", encoding="utf-8")
    agent = out / "runtime-check-agent.jar"
    commands.append(shared.shared.run([java.with_name("jar.exe"), "--create", "--file", agent,
        "--manifest", agent_manifest, "-C", agent_classes, "."], out / "agent-build.log"))
    game_root = working.parent.parent
    smoke = json.loads((game_root / "hook-smoke-translations-47e9ba5ce3a0.json").read_text(encoding="utf-8-sig"))
    rows = []
    for name in ("baseline", "flat-table"):
        folder = out / name
        if (folder / "result.json").exists():
            previous = json.loads((folder / "result.json").read_text(encoding="utf-8"))
            assert previous["originalGameJarSha256"] == original_sha, "Original game changed since recording"
            assert previous["overlayGameJarSha256"] == shared.shared.digest(folder / "starsector-game.jar")
            assert compare_host(original, folder / "starsector-game.jar") == previous["otherJarEntriesCompared"]
            rows.append(previous)
            print("Preserved game result: " + name, flush=True)
            continue
        folder.mkdir(exist_ok=True)
        overlay = folder / "starsector-game.jar"
        if (folder / "game.jfr").exists() and (folder / "jfr-stop.txt").exists():
            # Preserve the actual archive/class files used for the completed recording.
            expected = shared.shared.digest(folder / "classes" / (OWNER + ".class"))
            assert properties(folder / "runtime-result.properties")["runtimeSha256"] == expected
            host_entries = compare_host(original, overlay)
            row = result(folder, name, args.seconds, original_sha, overlay, host_entries, relocated)
            rows.append(row)
            shared.shared.save(folder / "result.json", row)
            print("Preserved completed recording: " + name, flush=True)
            continue
        src = folder / "src" / shared.OWNER
        src.parent.mkdir(parents=True, exist_ok=True)
        source = (experiment / name / "src" / shared.OWNER).read_text(encoding="utf-8")
        if relocated:
            source = source.replace("org.msgpack", "io.github.nanoforged.i18nhook.internal.msgpack")
        src.write_text(source, encoding="utf-8")
        classes = folder / "classes"
        classes.mkdir(exist_ok=True)
        commands.append(shared.shared.run([java.with_name("javac.exe"), "--release", "17", "-g",
            "-cp", os.pathsep.join(launch["classpath"]), "-d", classes, src], folder / "compile.log"))
        with zipfile.ZipFile(original) as base, zipfile.ZipFile(overlay, "w") as target:
            if relocated:
                assert "io/github/nanoforged/i18nhook/internal/msgpack/core/MessagePack.class" in base.namelist()
            original_host = {}
            for item in base.infolist():
                if not RUNTIME.fullmatch(item.filename):
                    content = base.read(item)
                    target.writestr(item, content)
                    original_host[item.filename] = hashlib.sha256(content).hexdigest()
            for file in classes.rglob("*.class"):
                target.write(file, file.relative_to(classes).as_posix(), compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(overlay) as copy:
            observed_host = {item.filename: hashlib.sha256(copy.read(item)).hexdigest()
                for item in copy.infolist() if not RUNTIME.fullmatch(item.filename)}
        assert observed_host == original_host
        expected = shared.shared.digest(classes / (OWNER + ".class"))
        agent_config = folder / "runtime-check.properties"
        agent_config.write_text("classId=" + smoke["classId"] + "\nexpectedSha256=" + expected
            + "\nresult=" + (folder / "runtime-result.properties").as_posix() + "\n", encoding="utf-8")
        for directory in ("logs", "saves", "screenshots", "mods"):
            (folder / directory).mkdir(exist_ok=True)
        (folder / "mods/enabled_mods.json").write_text('{"enabledMods":[]}\n', encoding="utf-8")
        cp = [str(overlay) if Path(path) == original else path for path in launch["classpath"]]
        assert str(overlay) in cp
        assert all(Path(path).exists() for path in cp)
        props = dict(launch["systemProperties"])
        props.update({"java.library.path": str(working / "native/windows"),
            "java.system.class.loader": "com.gtnewhorizons.retrofuturabootstrap.RfbSystemClassLoader",
            "flux.remapping": "false", "nanoforge.runtimeNamespace": "named",
            "nanoforge.i18n.languagePack": launch["languagePack"]})
        props.update({"com.fs.starfarer.settings.paths." + directory: str(folder / directory)
                      for directory in ("logs", "saves", "screenshots", "mods")})
        recording = folder / "game.jfr"
        settings = game_root / "jfr-192453/hook-inlining.jfc"
        command = [str(java), *["-D" + key + "=" + value for key, value in props.items()],
            *launch["jvmArgs"], "-Xverify:all", "-XX:+UnlockDiagnosticVMOptions", "-XX:+LogCompilation",
            "-XX:LogFile=" + (folder / "hotspot.xml").as_posix(),
            "-XX:StartFlightRecording=name=layoutGame,settings=" + settings.as_posix()
                + ",filename=" + recording.as_posix() + ",dumponexit=true",
            "-javaagent:" + str(agent) + "=" + str(agent_config),
            "-cp", os.pathsep.join(cp), launch["mainClass"], *launch["gameArgs"]]
        process = None
        try:
            with (folder / "stdout.log").open("w", encoding="utf-8") as log:
                process = subprocess.Popen(command, cwd=working, stdout=log, stderr=subprocess.STDOUT,
                    env=os.environ | launch["environment"], creationflags=subprocess.CREATE_NO_WINDOW)
                print(f"Game check {name}: PID {process.pid}; {args.seconds}s", flush=True)
                shared.shared.save(folder / "launch.json", {"pid": process.pid, "command": command,
                    "workingDirectory": str(working), "startedEpochSeconds": time.time()})
                for elapsed in range(args.seconds):
                    if process.poll() is not None:
                        raise RuntimeError(f"Game exited early ({process.returncode}): {folder}")
                    time.sleep(1)
                    if (elapsed + 1) % 30 == 0:
                        print(f"{name}: alive at {elapsed + 1}s", flush=True)
                for action, filename in ((["VM.command_line"], "vm-command-line.txt"),
                        (["Compiler.codelist"], "compiler-codelist.txt"),
                        (["JFR.stop", "name=layoutGame", "filename=" + recording.as_posix()], "jfr-stop.txt")):
                    commands.append(shared.shared.run([java.with_name("jcmd.exe"), str(process.pid), *action],
                        folder / filename))
                row = result(folder, name, args.seconds, original_sha, overlay, len(original_host), relocated)
                rows.append(row)
                shared.shared.save(folder / "result.json", row)
                print("Passed game check: " + name, flush=True)
        finally:
            if process is not None and process.poll() is None:
                process.terminate()
                process.wait(timeout=10)
            assert shared.shared.digest(original) == original_sha
    assert rows[0]["errorMessages"] == rows[1]["errorMessages"], "Candidate introduced different errors"
    shared.shared.save(out / "summary.json", {"variants": rows, "commands": commands,
        "candidateHasNoAdditionalErrors": True,
        "originalGameJarUnchanged": True, "canonicalRuntimeUnchanged":
            shared.shared.digest(Path(manifest["canonicalRuntimeSource"])) == manifest["canonicalRuntimeSourceSha256"]})


if __name__ == "__main__":
    main()
