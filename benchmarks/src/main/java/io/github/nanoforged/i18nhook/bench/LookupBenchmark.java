package io.github.nanoforged.i18nhook.bench;

import io.github.nanoforged.i18nhook.I18nHook;
import org.msgpack.core.MessagePack;
import org.openjdk.jmh.annotations.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.TimeUnit;

@BenchmarkMode(Mode.Throughput)
@OutputTimeUnit(TimeUnit.MICROSECONDS)
@Warmup(iterations = 3, time = 1)
@Measurement(iterations = 5, time = 1)
@Fork(2)
@State(Scope.Benchmark)
public class LookupBenchmark {
    volatile Map<String, Map<String, Map<Integer, String>>> baseline;
    byte[] languagePack;
    private String classId, key, absentClass, absentKey;
    @Param({"defaultHit", "overrideHit", "classMiss", "keyMiss", "ordinalMiss"})
    public String scenario;
    private int ordinal;
    @Setup public void setup() throws Exception {
        Map<String, Map<String, Map<Integer, String>>> table = new HashMap<>();
        try (var out = MessagePack.newDefaultBufferPacker()) {
            out.packArrayHeader(4).packString("I18nHook").packInt(1).packString("test").packArrayHeader(2048);
            for (int c = 0; c < 2048; c++) {
                String id = "test:" + String.format("%064x", c);
                var keys = new HashMap<String, Map<Integer, String>>();
                out.packArrayHeader(2).packString(id).packArrayHeader(32);
                for (int k = 0; k < 32; k++) {
                    String text = "Original message " + k;
                    Map<Integer, String> overrides = new HashMap<>();
                    overrides.put(-1, "Translated " + k);
                    int count = k % 2 == 0 ? 0 : 8;
                    out.packArrayHeader(3).packString(text).packString("Translated " + k).packArrayHeader(count);
                    for (int n = 0; n < count; n++) {
                        out.packArrayHeader(2).packInt(n).packString("Override " + n);
                        overrides.put(n, "Override " + n);
                    }
                    keys.put(text, overrides);
                }
                table.put(id, keys);
            }
            languagePack = out.toByteArray();
        }
        baseline = table;
        HashMapTable.current = table;
        I18nHook.load(new ByteArrayInputStream(languagePack));
        classId = new String("test:" + String.format("%064x", 1000));
        key = new String(scenario.equals("defaultHit") ? "Original message 2" : "Original message 3");
        absentClass = "test:missing"; absentKey = "Missing message";
        ordinal = scenario.equals("overrideHit") ? 3 : 99;
        if (scenario.equals("classMiss")) classId = absentClass;
        if (scenario.equals("keyMiss")) key = absentKey;
    }
    @Benchmark public String immutableIndex() { return I18nHook.lookup(classId, key, ordinal); }
    @Benchmark public String hashMaps() { return HashMapTable.lookup(classId, key, ordinal); }
    /** The same static API boundary and one volatile snapshot read as the production runtime. */
    private static final class HashMapTable {
        private static volatile Map<String, Map<String, Map<Integer, String>>> current;
        public static String lookup(String classId, String key, int ordinal) {
            var snapshot = current;
            var clazz = snapshot.get(classId);
            if (clazz == null) return key;
            var entries = clazz.get(key);
            if (entries == null) return key;
            String result = entries.get(ordinal);
            if (result != null) return result;
            result = entries.get(-1);
            return result == null ? key : result;
        }
    }
    @Benchmark public int loadPack() throws IOException {
        I18nHook.load(new ByteArrayInputStream(languagePack));
        return languagePack.length;
    }
}
