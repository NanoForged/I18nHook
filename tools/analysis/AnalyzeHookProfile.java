import java.io.BufferedWriter;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import jdk.jfr.consumer.RecordedClass;
import jdk.jfr.consumer.RecordedEvent;
import jdk.jfr.consumer.RecordedFrame;
import jdk.jfr.consumer.RecordedMethod;
import jdk.jfr.consumer.RecordedStackTrace;
import jdk.jfr.consumer.RecordedThread;
import jdk.jfr.consumer.RecordingFile;

/**
 * Standalone, read-only JDK 17 JFR analysis. Counts samples, never estimates
 * invocation rates or converts samples into elapsed CPU time.
 *
 * java AnalyzeHookProfile.java recording.jfr output-directory
 */
public final class AnalyzeHookProfile {
    private static final String HOOK = "io.github.nanoforged.i18nhook.I18nHook";

    private static String method(RecordedMethod method) {
        return method == null ? "" : method.getType().getName().replace('/', '.')
            + "::" + method.getName() + method.getDescriptor();
    }

    private static boolean isHook(String method) {
        return method.startsWith(HOOK + "::") || method.startsWith(HOOK + "$");
    }

    private static String category(List<RecordedFrame> frames) {
        boolean anyHook = false;
        for (var frame : frames) {
            String method = method(frame.getMethod());
            if (method.startsWith(HOOK + "::lookup(")) return "lookup";
            if (method.startsWith(HOOK + "::load(")) return "load";
            anyHook |= isHook(method);
        }
        return anyHook ? "otherHook" : "none";
    }

    private static String stack(List<RecordedFrame> frames) {
        var result = new ArrayList<String>();
        for (var frame : frames) {
            result.add(method(frame.getMethod()) + "@" + frame.getBytecodeIndex());
        }
        return String.join(" <- ", result);
    }

    private static String caller(List<RecordedFrame> frames) {
        for (int i = 0; i + 1 < frames.size(); i++) {
            if (method(frames.get(i).getMethod()).startsWith(HOOK + "::lookup(")) {
                var frame = frames.get(i + 1);
                return method(frame.getMethod()) + "@" + frame.getBytecodeIndex();
            }
        }
        return "";
    }

    private static long[] add(Map<String, long[]> counts, String key, long... amounts) {
        long[] values = counts.computeIfAbsent(key, ignored -> new long[amounts.length]);
        for (int i = 0; i < amounts.length; i++) values[i] += amounts[i];
        return values;
    }

    private static void row(BufferedWriter out, Object... values) throws IOException {
        for (int i = 0; i < values.length; i++) {
            if (i > 0) out.write('\t');
            out.write(String.valueOf(values[i]).replace('\t', ' ')
                .replace('\n', ' ').replace('\r', ' '));
        }
        out.newLine();
    }

    private static BufferedWriter output(Path directory, String name) throws IOException {
        return Files.newBufferedWriter(directory.resolve(name), StandardCharsets.UTF_8);
    }

    private static void counts(Path directory, String name, String[] headers,
                               Map<String, long[]> values) throws IOException {
        try (var out = output(directory, name)) {
            row(out, (Object[]) headers);
            for (var entry : new TreeMap<>(values).entrySet()) {
                var fields = new ArrayList<Object>(List.of(entry.getKey().split("\t", -1)));
                for (long value : entry.getValue()) fields.add(value);
                row(out, fields.toArray());
            }
        }
    }

    public static void main(String[] args) throws IOException {
        if (args.length != 2) throw new IllegalArgumentException(
            "Usage: java AnalyzeHookProfile.java recording.jfr output-directory");
        Path recording = Path.of(args[0]), directory = Path.of(args[1]);
        Files.createDirectories(directory);
        Instant first = Instant.MAX, last = Instant.MIN;
        var eventCounts = new TreeMap<String, Long>();
        var typeNames = new HashMap<Long, String>();
        try (var file = new RecordingFile(recording)) {
            for (var type : file.readEventTypes()) typeNames.put(type.getId(), type.getName());
            while (file.hasMoreEvents()) {
                RecordedEvent event = file.readEvent();
                eventCounts.merge(event.getEventType().getName(), 1L, Long::sum);
                if (event.getStartTime().isBefore(first)) first = event.getStartTime();
                if (event.getEndTime().isAfter(last)) last = event.getEndTime();
            }
        }
        var sampleCounts = new TreeMap<String, long[]>();
        var leafCounts = new TreeMap<String, long[]>();
        var inclusiveCounts = new TreeMap<String, long[]>();
        var allocationCounts = new TreeMap<String, long[]>();
        var compilationCounts = new TreeMap<String, long[]>();
        var timeline = new TreeMap<Integer, long[]>();
        var settings = new TreeMap<String, String>();
        long pauses = 0, maxPause = 0;
        var gcCauses = new TreeMap<String, long[]>();
        try (var samples = output(directory, "hook-samples.tsv");
             var allocations = output(directory, "hook-allocations.tsv");
             var file = new RecordingFile(recording)) {
            row(samples, "event", "time", "offsetSeconds", "thread", "category",
                "hookAtLeaf", "leaf", "caller", "truncated", "stack");
            row(allocations, "time", "offsetSeconds", "thread", "category",
                "objectClass", "sampleWeightBytes", "truncated", "stack");
            while (file.hasMoreEvents()) {
                var event = file.readEvent();
                String type = event.getEventType().getName();
                double seconds = Duration.between(first, event.getStartTime()).toNanos() / 1e9;
                int bin = (int) (seconds / 30);
                // Java samples, native samples, lookup samples, load samples,
                // allocation samples, allocation weights, GC count, GC pause ns.
                long[] window = timeline.computeIfAbsent(bin, ignored -> new long[8]);
                RecordedStackTrace trace = event.getStackTrace();
                List<RecordedFrame> frames = trace == null ? List.of() : trace.getFrames();
                if (type.equals("jdk.ExecutionSample") || type.equals("jdk.NativeMethodSample")) {
                    boolean java = type.equals("jdk.ExecutionSample");
                    String scope = category(frames);
                    String leaf = frames.isEmpty() ? "<no stack>" : method(frames.get(0).getMethod());
                    RecordedThread thread = event.getValue("sampledThread");
                    String threadName = thread == null ? "<unknown>" : thread.getJavaName();
                    boolean truncated = trace != null && trace.isTruncated();
                    add(sampleCounts, type + "\t" + threadName + "\t" + scope,
                        1, truncated ? 1 : 0, frames.isEmpty() ? 1 : 0);
                    add(leafCounts, type + "\t" + leaf, 1);
                    var methods = new HashSet<String>();
                    for (var frame : frames) methods.add(method(frame.getMethod()));
                    for (String method : methods) add(inclusiveCounts, type + "\t" + method, 1);
                    window[java ? 0 : 1]++;
                    if (java && scope.equals("lookup")) window[2]++;
                    if (java && scope.equals("load")) window[3]++;
                    if (!scope.equals("none")) {
                        row(samples, type, event.getStartTime(), seconds, threadName, scope,
                            isHook(leaf), leaf, caller(frames), truncated, stack(frames));
                    }
                } else if (type.equals("jdk.ObjectAllocationSample")) {
                    String scope = category(frames);
                    RecordedClass clazz = event.getValue("objectClass");
                    String className = clazz == null ? "<unknown>" : clazz.getName();
                    long weight = event.getLong("weight");
                    add(allocationCounts, "all\t" + className, 1, weight);
                    if (!scope.equals("none")) {
                        add(allocationCounts, scope + "\t" + className, 1, weight);
                        RecordedThread thread = event.getThread();
                        row(allocations, event.getStartTime(), seconds,
                            thread == null ? "" : thread.getJavaName(), scope, className,
                            weight, trace != null && trace.isTruncated(), stack(frames));
                    }
                    window[4]++;
                    window[5] += weight;
                } else if (type.equals("jdk.Compilation")) {
                    String target = method(event.getValue("method"));
                    String key = event.getString("compiler") + "\t" + event.getShort("compileLevel");
                    long[] amounts = {1, event.getDuration().toNanos(),
                        event.getLong("codeSize"), event.getBoolean("succeded") ? 1 : 0};
                    add(compilationCounts, "all\t" + key, amounts);
                    if (isHook(target)) add(compilationCounts, "hook\t" + key, amounts);
                } else if (type.equals("jdk.GarbageCollection")) {
                    long pause = event.getDuration("sumOfPauses").toNanos();
                    pauses += pause;
                    maxPause = Math.max(maxPause, event.getDuration("longestPause").toNanos());
                    add(gcCauses, event.getString("name") + "\t" + event.getString("cause"), 1, pause);
                    window[6]++;
                    window[7] += pause;
                } else if (type.equals("jdk.ActiveSetting")) {
                    String target = typeNames.getOrDefault(event.getLong("id"), "");
                    if (target.equals("jdk.ExecutionSample") || target.equals("jdk.NativeMethodSample")
                        || target.equals("jdk.ObjectAllocationSample")
                        || target.equals("jdk.CompilerInlining")) {
                        String name = event.getString("name");
                        String value = event.getString("value");
                        settings.put(target + "\t" + name + "\t" + value, "");
                    }
                }
            }
        }
        counts(directory, "samples-by-thread.tsv",
            new String[]{"event", "thread", "category", "samples", "truncatedStacks", "emptyStacks"},
            sampleCounts);
        counts(directory, "leaf-methods.tsv", new String[]{"event", "method", "samples"}, leafCounts);
        counts(directory, "inclusive-methods.tsv",
            new String[]{"event", "method", "samples"}, inclusiveCounts);
        counts(directory, "allocation-classes.tsv",
            new String[]{"scope", "class", "sampleEvents", "sampleWeightBytes"}, allocationCounts);
        counts(directory, "compilation-totals.tsv",
            new String[]{"scope", "compiler", "level", "events", "durationNanos",
                "codeBytes", "succeeded"}, compilationCounts);
        counts(directory, "gc-causes.tsv",
            new String[]{"collector", "cause", "events", "sumOfPausesNanos"}, gcCauses);
        try (var out = output(directory, "timeline.tsv")) {
            row(out, "offsetFromSeconds", "offsetToSeconds", "executionSamples",
                "nativeSamples", "lookupExecutionSamples", "loadExecutionSamples",
                "allocationSamples", "allocationSampleWeightBytes", "gcEvents", "gcPausesNanos");
            double duration = Duration.between(first, last).toNanos() / 1e9;
            for (var entry : timeline.entrySet()) {
                var fields = new ArrayList<Object>();
                fields.add(entry.getKey() * 30);
                fields.add(Math.min((entry.getKey() + 1) * 30, duration));
                for (long value : entry.getValue()) fields.add(value);
                row(out, fields.toArray());
            }
        }
        try (var out = output(directory, "settings.tsv")) {
            row(out, "event", "name", "value");
            for (String key : settings.keySet()) row(out, (Object[]) key.split("\t", -1));
        }
        try (var out = output(directory, "recording.tsv")) {
            row(out, "firstEvent", "lastEvent", "durationSeconds", "gcSumOfPausesNanos", "gcMaxPauseNanos");
            row(out, first, last, Duration.between(first, last).toNanos() / 1e9, pauses, maxPause);
        }
        try (var out = output(directory, "event-counts.tsv")) {
            row(out, "event", "count");
            for (var entry : eventCounts.entrySet()) row(out, entry.getKey(), entry.getValue());
        }
        System.out.println("Read " + recording + "; output: " + directory);
        System.out.println("Execution samples: " + eventCounts.getOrDefault("jdk.ExecutionSample", 0L)
            + "; allocation samples: " + eventCounts.getOrDefault("jdk.ObjectAllocationSample", 0L));
    }
}
