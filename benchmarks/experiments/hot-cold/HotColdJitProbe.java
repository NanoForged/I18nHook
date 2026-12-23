package io.github.nanoforged.i18nhook.experiment;

import io.github.nanoforged.i18nhook.I18nHook;
import java.io.ByteArrayInputStream;
import java.lang.management.ManagementFactory;
import java.nio.file.*;
import java.time.Duration;
import jdk.jfr.*;

/** Diagnostics and assertions only; these loops are never used as timing benchmarks. */
public final class HotColdJitProbe {
    @Name("i18nhook.ExperimentPhase")
    @Label("I18nHook Experiment Phase")
    static final class Phase extends Event { String label; }
    private static volatile int sink;
    private static long assertions;

    static String constantDefault() {
        return I18nHook.lookup(HookWorkload.CONSTANT_ID, "constant default", 99);
    }
    static String constantSmall() {
        return I18nHook.lookup(HookWorkload.CONSTANT_ID, "constant small", 2);
    }
    static String constantLarge() {
        return I18nHook.lookup(HookWorkload.CONSTANT_ID, "constant large", 10);
    }
    static String constantMiss() {
        return I18nHook.lookup("absent:constant-class", "original", 0);
    }
    static void run(HookWorkload fixture, String label, boolean constants) {
        Phase phase = new Phase();
        phase.label = label;
        phase.begin();
        long until = System.nanoTime() + 3_000_000_000L;
        int cursor = 0, sum = 0;
        do {
            for (int i = 0; i < 4096; i++) {
                if (constants) {
                    sum += constantDefault().length() + constantSmall().length()
                        + constantLarge().length() + constantMiss().length();
                } else {
                    var q = fixture.queries[cursor++ & (HookWorkload.QUERY_COUNT - 1)];
                    sum += I18nHook.lookup(q.classId(), q.key(), q.ordinal()).length();
                }
            }
            sink = sum;
        } while (System.nanoTime() < until);
        phase.end();
        phase.commit();
        System.out.println("Finished phase: " + label);
    }
    static void check(String actual, String expected) {
        if (!expected.equals(actual)) throw new AssertionError(expected + " != " + actual);
        assertions++;
    }
    public static void main(String[] args) throws Exception {
        Path corpus = Path.of(args[0]), output = Path.of(args[1]);
        Files.createDirectories(output);
        try (Recording recording = new Recording()) {
            recording.enable("jdk.CompilerInlining");
            recording.enable("jdk.Compilation").withThreshold(Duration.ZERO);
            recording.enable("jdk.CompilationFailure");
            recording.enable("jdk.Deoptimization").withStackTrace();
            recording.enable("jdk.ExecutionSample").withPeriod(Duration.ofMillis(10));
            recording.enable("i18nhook.ExperimentPhase");
            recording.start();
            var smoke = new HookWorkload(corpus, "smokeClassMiss");
            run(smoke, "smoke-class-miss", false);
            var full = new HookWorkload(corpus, "fullMixed");
            run(full, "full-mixed-after-first-hits", false);
            run(full, "constant-callers-after-lookup-warmup", true);
            check(constantDefault(), "translated:constant default");
            check(constantSmall(), "translated:override1:constant small");
            check(constantLarge(), "translated:override5:constant large");
            check(constantMiss(), "original");
            for (int round = 0; round < 16; round++) {
                String prefix = "reload" + round + ":";
                I18nHook.load(new ByteArrayInputStream(full.pack(prefix)));
                assertions += full.verify(prefix, false);
                check(constantDefault(), prefix + "constant default");
                check(constantSmall(), prefix + "override1:constant small");
                check(constantLarge(), prefix + "override5:constant large");
                I18nHook.reset();
                assertions += full.verify(prefix, true);
            }
            I18nHook.load(new ByteArrayInputStream(full.pack("translated:")));
            var bean = (com.sun.management.ThreadMXBean) ManagementFactory.getThreadMXBean();
            if (!bean.isThreadAllocatedMemorySupported()) throw new AssertionError("Allocation counter unavailable");
            bean.setThreadAllocatedMemoryEnabled(true);
            for (int r = 0; r < 100; r++) assertions += full.verify("translated:", false);
            long thread = Thread.currentThread().getId();
            bean.getThreadAllocatedBytes(thread);
            long before = bean.getThreadAllocatedBytes(thread);
            int sum = 0;
            for (int i = 0; i < 1_000_000; i++) {
                var q = full.queries[i & (HookWorkload.QUERY_COUNT - 1)];
                sum += I18nHook.lookup(q.classId(), q.key(), q.ordinal()).length();
            }
            long bytes = bean.getThreadAllocatedBytes(thread) - before;
            sink = sum;
            if (bytes != 0) throw new AssertionError("Query allocations: " + bytes);
            recording.stop();
            recording.dump(output.resolve("probe.jfr"));
            Files.writeString(output.resolve("correctness.json"),
                "{\n  \"assertions\": " + assertions + ",\n  \"reloads\": 16,\n"
                    + "  \"resetChecks\": true,\n  \"queryAllocationBytes\": " + bytes
                    + ",\n  \"failures\": 0\n}\n");
        }
    }
}
