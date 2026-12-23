package io.github.nanoforged.i18nhook.experiment;

import io.github.nanoforged.i18nhook.I18nHook;
import org.msgpack.core.MessagePack;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/** Identical input and expected results for separately compiled runtime variants. */
public final class HookWorkload {
    public static final String CONSTANT_ID =
        "starsector:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    public static final int QUERY_COUNT = 4096;
    public record Text(String classId, String key, int overrides) {}
    public record Query(String classId, String key, int ordinal, String expected, String kind) {}
    public final List<Text> texts;
    public final Query[] queries = new Query[QUERY_COUNT];
    public final String workload;

    public HookWorkload(Path corpus, String workload) throws Exception {
        this.workload = workload;
        List<String> lines = Files.readAllLines(corpus, StandardCharsets.UTF_8);
        String smokeId = decode(lines.get(0).substring("#smokeId=".length()));
        List<Text> all = new ArrayList<>();
        for (String line : lines.subList(1, lines.size())) {
            String[] columns = line.split("\t", -1);
            all.add(new Text(decode(columns[0]), decode(columns[1]), Integer.parseInt(columns[2])));
        }
        all.add(new Text(CONSTANT_ID, "constant default", 0));
        all.add(new Text(CONSTANT_ID, "constant small", 2));
        all.add(new Text(CONSTANT_ID, "constant large", 8));
        if (workload.equals("fullDefaultOnly")) {
            all.replaceAll(t -> new Text(t.classId, t.key, 0));
        }
        List<Text> smoke = all.stream().filter(t -> t.classId.equals(smokeId)).limit(3)
            .map(t -> new Text(t.classId, t.key, 0)).toList();
        if (smoke.size() != 3) throw new IllegalArgumentException("Need three smoke keys");
        List<Text> misses = all.stream().filter(t -> !t.classId.equals(smokeId)).toList();
        List<Text> defaults = all.stream().filter(t -> t.overrides == 0).toList();
        List<Text> small = all.stream().filter(t -> t.overrides == 2).toList();
        List<Text> large = all.stream().filter(t -> t.overrides == 8).toList();
        List<Text> collisions = new ArrayList<>();
        for (int i = 0; i < 32; i++) {
            var key = new StringBuilder();
            for (int b = 0; b < 5; b++) key.append((i & (1 << b)) == 0 ? "Aa" : "BB");
            collisions.add(new Text(CONSTANT_ID, key.toString(), 0));
        }
        texts = workload.startsWith("smoke") ? smoke
            : workload.equals("collisionMixed") ? collisions.subList(0, 16) : all;
        Random random = new Random(0x18_20261115L);
        for (int i = 0; i < queries.length; i++) {
            Text t;
            Query q;
            switch (workload) {
                case "smokeClassMiss" -> q = query(pick(misses, random), 0, "classMiss");
                case "smokeMixed99" -> q = i % 100 == 0
                    ? query(pick(smoke, random), 99, "default")
                    : query(pick(misses, random), 0, "classMiss");
                case "fullDefault", "fullDefaultOnly" -> q = query(pick(defaults, random), 99, "default");
                case "fullSmall" -> q = query(pick(small, random), 2, "small");
                case "fullLarge" -> q = query(pick(large, random), 10, "large");
                case "fullOrdinalMiss" -> q = query(pick(large, random), 99, "default");
                case "fullKeyMiss" -> {
                    t = pick(all, random);
                    q = new Query(t.classId, "\u0000absent-key-" + i, 0, "\u0000absent-key-" + i, "keyMiss");
                }
                case "fullMixed" -> {
                    int kind = i % 100;
                    if (kind < 70) q = query(pick(defaults, random), 99, "default");
                    else if (kind < 80) q = query(pick(small, random), 2, "small");
                    else if (kind < 90) q = query(pick(large, random), 10, "large");
                    else if (kind < 95) {
                        t = pick(all, random);
                        q = new Query(t.classId, "\u0000absent-key-" + i, 0, "\u0000absent-key-" + i, "keyMiss");
                    } else {
                        t = pick(all, random);
                        q = new Query("absent:" + t.classId, t.key, 0, t.key, "classMiss");
                    }
                }
                case "collisionMixed" -> {
                    int index = i % 32;
                    t = collisions.get(index);
                    q = query(t, 99, index < 16 ? "default" : "keyMiss");
                }
                case "emptyReset" -> q = query(pick(all, random), 0, "classMiss");
                default -> throw new IllegalArgumentException(workload);
            }
            // Production LDCs and decoded language-pack strings are distinct objects.
            queries[i] = new Query(new String(q.classId), new String(q.key), q.ordinal, q.expected, q.kind);
            queries[i].classId.hashCode();
            queries[i].key.hashCode();
        }
        Collections.shuffle(Arrays.asList(queries), random);
        if (workload.equals("emptyReset")) I18nHook.reset();
        else I18nHook.load(new ByteArrayInputStream(pack("translated:")));
        verify("translated:", false);
    }

    private static String decode(String value) {
        return new String(Base64.getDecoder().decode(value), StandardCharsets.UTF_8);
    }
    private static Text pick(List<Text> list, Random random) {
        return list.get(random.nextInt(list.size()));
    }
    private static Query query(Text t, int ordinal, String kind) {
        String expected = switch (kind) {
            case "classMiss", "keyMiss" -> t.key;
            case "small", "large" -> "translated:override" + ordinal / 2 + ":" + t.key;
            default -> "translated:" + t.key;
        };
        return new Query(t.classId, t.key, ordinal, expected, kind);
    }

    public byte[] pack(String prefix) throws Exception {
        Map<String, List<Text>> classes = new LinkedHashMap<>();
        for (Text text : texts) classes.computeIfAbsent(text.classId, ignored -> new ArrayList<>()).add(text);
        try (var out = MessagePack.newDefaultBufferPacker()) {
            out.packArrayHeader(4).packString("I18nHook").packInt(1).packString("experiment")
                .packArrayHeader(classes.size());
            for (var entry : classes.entrySet()) {
                out.packArrayHeader(2).packString(entry.getKey()).packArrayHeader(entry.getValue().size());
                for (Text text : entry.getValue()) {
                    out.packArrayHeader(3).packString(text.key).packString(prefix + text.key)
                        .packArrayHeader(text.overrides);
                    for (int i = 0; i < text.overrides; i++) {
                        out.packArrayHeader(2).packInt(i * 2)
                            .packString(i == 0 ? "" : prefix + "override" + i + ":" + text.key);
                    }
                }
            }
            return out.toByteArray();
        }
    }

    public long verify(String prefix, boolean reset) {
        for (Query q : queries) {
            String expected = reset || q.kind.equals("classMiss") || q.kind.equals("keyMiss")
                ? q.key : prefix + q.expected.substring("translated:".length());
            if (workload.equals("emptyReset")) expected = q.key;
            String actual = I18nHook.lookup(q.classId, q.key, q.ordinal);
            if (!expected.equals(actual)) throw new AssertionError(
                workload + "/" + q.kind + ": expected " + expected + ", got " + actual);
        }
        return queries.length;
    }
}
