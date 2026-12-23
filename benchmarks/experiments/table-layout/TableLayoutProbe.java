package io.github.nanoforged.i18nhook.experiment;

import io.github.nanoforged.i18nhook.I18nHook;
import java.io.ByteArrayInputStream;
import java.lang.instrument.Instrumentation;
import java.lang.management.ManagementFactory;
import java.lang.reflect.*;
import java.nio.file.*;
import java.util.*;

/** Separate correctness/allocation/retained-graph checks; never timed as a benchmark. */
public final class TableLayoutProbe {
    private static Instrumentation instrumentation;
    private static volatile int sink;
    public static void premain(String arguments, Instrumentation instance) {
        instrumentation = instance;
    }
    private static Map<String, long[]> graph(Object root) throws Exception {
        if (instrumentation == null) throw new IllegalStateException("Run with the size javaagent");
        var pending = new ArrayDeque<Object>();
        var seen = new IdentityHashMap<Object, Boolean>();
        var counts = new TreeMap<String, long[]>();
        pending.add(root);
        while (!pending.isEmpty()) {
            Object value = pending.removeLast();
            if (seen.put(value, Boolean.TRUE) != null) continue;
            Class<?> type = value.getClass();
            long[] count = counts.computeIfAbsent(type.getName(), ignored -> new long[2]);
            count[0]++;
            count[1] += instrumentation.getObjectSize(value);
            if (type.isArray()) {
                if (value instanceof Object[] items) {
                    for (Object item : items) if (item != null) pending.add(item);
                }
                continue;
            }
            if (type != String.class && !type.getName().startsWith(I18nHook.class.getName() + "$")) {
                throw new AssertionError("Unexpected table object: " + type);
            }
            for (Class<?> clazz = type; clazz != null; clazz = clazz.getSuperclass()) {
                for (Field field : clazz.getDeclaredFields()) {
                    if (Modifier.isStatic(field.getModifiers()) || field.getType().isPrimitive()) continue;
                    field.setAccessible(true);
                    Object child = field.get(value);
                    if (child != null) pending.add(child);
                }
            }
        }
        return counts;
    }
    public static void main(String[] args) throws Exception {
        Path corpus = Path.of(args[0]);
        long checks = 0;
        String[] workloads = {"smokeClassMiss", "smokeMixed99", "fullDefault", "fullDefaultOnly",
            "fullMixed", "fullSmall", "fullLarge", "fullOrdinalMiss", "fullKeyMiss",
            "collisionMixed", "emptyReset"};
        for (String workload : workloads) {
            var fixture = new HookWorkload(corpus, workload);
            checks += fixture.verify("translated:", false);
            I18nHook.reset();
            checks += fixture.verify("translated:", true);
        }
        var bean = (com.sun.management.ThreadMXBean) ManagementFactory.getThreadMXBean();
        if (!bean.isThreadAllocatedMemorySupported()) throw new AssertionError("Allocation counter unavailable");
        bean.setThreadAllocatedMemoryEnabled(true);
        long thread = Thread.currentThread().getId();
        Field current = I18nHook.class.getDeclaredField("current");
        current.setAccessible(true);
        var result = new StringBuilder("{\n  \"correctnessChecks\": ").append(checks)
            .append(",\n  \"workloads\": ").append(workloads.length).append(",\n  \"packs\": {");
        for (String workload : new String[]{"fullMixed", "fullDefaultOnly"}) {
            var fixture = new HookWorkload(corpus, workload);
            byte[] pack = fixture.pack("translated:");
            for (int i = 0; i < 20; i++) I18nHook.load(new ByteArrayInputStream(pack));
            bean.getThreadAllocatedBytes(thread);
            long before = bean.getThreadAllocatedBytes(thread);
            for (int i = 0; i < 10; i++) I18nHook.load(new ByteArrayInputStream(pack));
            long loadBytes = bean.getThreadAllocatedBytes(thread) - before;
            Map<String, long[]> counts = graph(current.get(null));
            long objects = 0, retainedBytes = 0;
            for (long[] count : counts.values()) { objects += count[0]; retainedBytes += count[1]; }
            // Warm each workload before measuring the query-only allocation counter.
            for (int i = 0; i < 500_000; i++) {
                var q = fixture.queries[i & (HookWorkload.QUERY_COUNT - 1)];
                sink = I18nHook.lookup(q.classId(), q.key(), q.ordinal()).length();
            }
            bean.getThreadAllocatedBytes(thread);
            before = bean.getThreadAllocatedBytes(thread);
            int sum = 0;
            for (int i = 0; i < 1_000_000; i++) {
                var q = fixture.queries[i & (HookWorkload.QUERY_COUNT - 1)];
                sum += I18nHook.lookup(q.classId(), q.key(), q.ordinal()).length();
            }
            long queryBytes = bean.getThreadAllocatedBytes(thread) - before;
            sink = sum;
            if (queryBytes != 0) throw new AssertionError("Query allocations: " + queryBytes);
            if (workload.equals("fullDefaultOnly")) result.append(",");
            result.append("\n    \"").append(workload).append("\": {")
                .append("\n      \"packBytes\": ").append(pack.length)
                .append(",\n      \"loadAllocationBytesPerLoad\": ").append(loadBytes / 10.0)
                .append(",\n      \"loadAllocationMeasurementCount\": 10")
                .append(",\n      \"reachableObjects\": ").append(objects)
                .append(",\n      \"reachableBytes\": ").append(retainedBytes)
                .append(",\n      \"queryAllocationBytes\": ").append(queryBytes)
                .append(",\n      \"queryAllocationLookups\": 1000000,\n      \"objectCounts\": {");
            boolean first = true;
            for (var entry : counts.entrySet()) {
                if (!first) result.append(",");
                first = false;
                result.append("\n        \"").append(entry.getKey()).append("\": {\"objects\": ")
                    .append(entry.getValue()[0]).append(", \"bytes\": ").append(entry.getValue()[1]).append("}");
            }
            result.append("\n      }\n    }");
        }
        result.append("\n  },\n  \"failures\": 0\n}\n");
        Files.writeString(Path.of(args[1]), result);
    }
}
