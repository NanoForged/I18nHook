package io.github.nanoforged.i18nhook.experiment;

import io.github.nanoforged.i18nhook.I18nHook;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.openjdk.jmh.annotations.*;

@BenchmarkMode(Mode.AverageTime)
@OutputTimeUnit(TimeUnit.NANOSECONDS)
@State(Scope.Thread)
@Threads(1)
public class HotColdLookupBenchmark {
    @Param({"smokeClassMiss", "smokeMixed99", "fullDefault", "fullMixed",
        "fullSmall", "fullLarge", "fullOrdinalMiss", "fullKeyMiss", "collisionMixed", "emptyReset"})
    public String workload;
    private HookWorkload.Query[] queries;
    private int cursor;

    @Setup(Level.Trial) public void setup() throws Exception {
        queries = new HookWorkload(Path.of(System.getProperty("hook.corpus")), workload).queries;
    }

    // One lookup per JMH operation: no hand-written batch loop or throughput subtraction.
    @Benchmark public String lookup() {
        HookWorkload.Query q = queries[cursor++ & (HookWorkload.QUERY_COUNT - 1)];
        return I18nHook.lookup(q.classId(), q.key(), q.ordinal());
    }

    @Benchmark public String querySelectionControl() {
        HookWorkload.Query q = queries[cursor++ & (HookWorkload.QUERY_COUNT - 1)];
        return q.key();
    }
}
