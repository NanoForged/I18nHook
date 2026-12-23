import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import jdk.jfr.consumer.*;

public final class AnalyzeHookJfr {
    private static final String HOOK = "io.github.nanoforged.i18nhook.I18nHook";
    record Compilation(String compiler, int level, String method, boolean succeeded, boolean osr) {}

    static String method(RecordedMethod method) {
        if (method == null) return "";
        return method.getType().getName().replace('/', '.') + "::" + method.getName() + method.getDescriptor();
    }

    static String callee(RecordedObject callee) {
        Object type = callee.getValue("type");
        String owner = type instanceof RecordedClass clazz ? clazz.getName() : String.valueOf(type);
        return owner.replace('/', '.') + "::" + callee.getString("name") + callee.getString("descriptor");
    }

    static void row(Writer writer, Object... values) throws IOException {
        for (int i = 0; i < values.length; i++) {
            if (i > 0) writer.write('\t');
            writer.write(String.valueOf(values[i]).replace('\t', ' ').replace('\r', ' ').replace('\n', ' '));
        }
        writer.write('\n');
    }

    static BufferedWriter output(Path directory, String name) throws IOException {
        return Files.newBufferedWriter(directory.resolve(name), StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws Exception {
        Path recording = Path.of(args[0]), directory = Path.of(args[1]);
        Files.createDirectories(directory);
        Map<Integer, Compilation> compilations = new HashMap<>();
        Map<String, Long> counts = new TreeMap<>();
        Instant first = Instant.MAX, last = Instant.MIN;
        try (RecordingFile file = new RecordingFile(recording)) {
            while (file.hasMoreEvents()) {
                RecordedEvent event = file.readEvent();
                String type = event.getEventType().getName();
                counts.merge(type, 1L, Long::sum);
                if (event.getStartTime().isBefore(first)) first = event.getStartTime();
                if (event.getEndTime().isAfter(last)) last = event.getEndTime();
                if (type.equals("jdk.Compilation")) {
                    compilations.put(event.getInt("compileId"), new Compilation(
                        event.getString("compiler"), event.getShort("compileLevel"),
                        method(event.getValue("method")), event.getBoolean("succeded"),
                        event.getBoolean("isOsr")));
                }
            }
        }
        try (var out = output(directory, "event-counts.tsv")) {
            row(out, "event", "count");
            for (var entry : counts.entrySet()) row(out, entry.getKey(), entry.getValue());
        }
        try (var out = output(directory, "recording.tsv")) {
            row(out, "path", "firstEvent", "lastEvent", "compilationIds");
            row(out, recording, first, last, compilations.size());
        }
        try (var inlines = output(directory, "hook-inlining.tsv");
             var compiled = output(directory, "hook-compilations.tsv");
             var deopts = output(directory, "hook-deoptimizations.tsv");
             var samples = output(directory, "hook-samples.tsv");
             var failures = output(directory, "compilation-failures.tsv");
             RecordingFile file = new RecordingFile(recording)) {
            row(inlines, "time", "compileId", "compiler", "level", "root", "rootSucceeded", "caller",
                "callee", "bci", "succeeded", "reason");
            row(compiled, "time", "compileId", "compiler", "level", "method", "succeeded", "osr",
                "durationNanos", "codeBytes", "inlinedBytes");
            row(deopts, "time", "compileId", "compiler", "method", "bci", "reason", "action", "stack");
            row(samples, "time", "thread", "hookAtTop", "stack");
            row(failures, "time", "compileId", "message");
            while (file.hasMoreEvents()) {
                RecordedEvent event = file.readEvent();
                String type = event.getEventType().getName();
                if (type.equals("jdk.CompilerInlining")) {
                    String caller = method(event.getValue("caller"));
                    String callee = callee(event.getValue("callee"));
                    if (!caller.contains(HOOK) && !callee.contains(HOOK)) continue;
                    int id = event.getInt("compileId");
                    Compilation root = compilations.get(id);
                    row(inlines, event.getStartTime(), id,
                        root == null ? "" : root.compiler(), root == null ? "" : root.level(),
                        root == null ? "" : root.method(), root == null ? "" : root.succeeded(),
                        caller, callee, event.getInt("bci"), event.getBoolean("succeeded"),
                        event.getString("message"));
                } else if (type.equals("jdk.Compilation")) {
                    String target = method(event.getValue("method"));
                    if (!target.contains(HOOK)) continue;
                    row(compiled, event.getStartTime(), event.getInt("compileId"),
                        event.getString("compiler"), event.getShort("compileLevel"), target,
                        event.getBoolean("succeded"), event.getBoolean("isOsr"),
                        event.getDuration().toNanos(), event.getLong("codeSize"),
                        event.getLong("inlinedBytes"));
                } else if (type.equals("jdk.Deoptimization")) {
                    String target = method(event.getValue("method"));
                    String stack = stack(event.getStackTrace());
                    if (target.contains(HOOK) || stack.contains(HOOK)) {
                        row(deopts, event.getStartTime(), event.getInt("compileId"),
                            event.getString("compiler"), target, event.getInt("bci"),
                            event.getString("reason"), event.getString("action"), stack);
                    }
                } else if (type.equals("jdk.ExecutionSample")) {
                    String stack = stack(event.getStackTrace());
                    if (!stack.contains(HOOK)) continue;
                    RecordedThread thread = event.getValue("sampledThread");
                    var frames = event.getStackTrace().getFrames();
                    boolean atTop = !frames.isEmpty() && method(frames.get(0).getMethod()).contains(HOOK);
                    row(samples, event.getStartTime(), thread == null ? "" : thread.getJavaName(),
                        atTop, stack);
                } else if (type.equals("jdk.CompilationFailure")) {
                    row(failures, event.getStartTime(), event.getInt("compileId"),
                        event.getString("failureMessage"));
                }
            }
        }
        System.out.println("Analyzed " + recording + ": " + counts.size() + " event types, "
            + counts.getOrDefault("jdk.CompilerInlining", 0L) + " inline decisions");
    }

    static String stack(RecordedStackTrace stack) {
        if (stack == null) return "";
        List<String> methods = new ArrayList<>();
        for (RecordedFrame frame : stack.getFrames()) {
            methods.add(method(frame.getMethod()) + "@" + frame.getBytecodeIndex());
        }
        return String.join(" <- ", methods);
    }
}
