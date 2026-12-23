package io.github.nanoforged.i18nhook.tools;

import java.io.IOException;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Stable dense IDs for rewritten string use sites. */
final class SiteIds {
    private SiteIds() {}

    static Layout read(Model.Manifest manifest, Path project) throws IOException {
        List<Model.SourceClass> sources = new ArrayList<>(manifest.classes().size());
        for (Model.ClassRef ref : manifest.classes()) {
            sources.add(IO.read(IO.within(project, ref.source()), Model.SourceClass.class));
        }
        try {
            return create(sources);
        } catch (IllegalArgumentException e) {
            throw new IOException(e.getMessage(), e);
        }
    }

    static Layout create(List<Model.SourceClass> sourceClasses) {
        List<Model.SourceClass> sorted = new ArrayList<>(sourceClasses);
        sorted.sort(Comparator.comparing(Model.SourceClass::id));
        Map<Key, Integer> starts = new HashMap<>();
        ByteArrayOutputStream layoutBytes = new ByteArrayOutputStream();
        try {
            DataOutputStream layout = new DataOutputStream(layoutBytes);
            frame(layout, "site-layout-v1");
            for (Model.SourceClass source : sorted) {
                frame(layout, source.id());
                List<Model.SourceEntry> entries = new ArrayList<>(source.entries());
                entries.sort(Comparator.comparing(Model.SourceEntry::key));
                for (Model.SourceEntry entry : entries) {
                    frame(layout, entry.key());
                    layout.writeInt(entry.occurrences().size());
                }
            }
            layout.flush();
        } catch (IOException e) {
            throw new AssertionError(e);
        }
        int next = 0;
        for (Model.SourceClass source : sorted) {
            List<Model.SourceEntry> entries = new ArrayList<>(source.entries());
            entries.sort(Comparator.comparing(Model.SourceEntry::key));
            for (Model.SourceEntry entry : entries) {
                starts.put(new Key(source.id(), entry.key()), next);
                next += entry.occurrences().size();
            }
        }
        return new Layout(Map.copyOf(starts), next, tag(layoutBytes.toByteArray()));
    }

    private static void frame(DataOutputStream out, String value) throws IOException {
        for (int i = 0; i < value.length(); i++) {
            char current = value.charAt(i);
            if (Character.isHighSurrogate(current)) {
                if (++i >= value.length() || !Character.isLowSurrogate(value.charAt(i)))
                    throw new IllegalArgumentException("Site-v2 layout does not support unpaired UTF-16 surrogate characters");
            } else if (Character.isLowSurrogate(current)) {
                throw new IllegalArgumentException("Site-v2 layout does not support unpaired UTF-16 surrogate characters");
            }
        }
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        out.writeInt(bytes.length);
        out.write(bytes);
    }

    private static int tag(byte[] bytes) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
            return ((digest[0] & 0xff) << 24) | ((digest[1] & 0xff) << 16) |
                    ((digest[2] & 0xff) << 8) | (digest[3] & 0xff);
        } catch (NoSuchAlgorithmException e) {
            throw new AssertionError(e);
        }
    }

    record Layout(Map<Key, Integer> starts, int siteCount, int layoutTag) {
        int site(String classId, String key, int ordinal) throws IOException {
            Integer start = starts.get(new Key(classId, key));
            if (start == null || ordinal < 0) {
                throw new IOException("Missing stable site identity: " + classId + " / " + key + " #" + ordinal);
            }
            return Math.addExact(start, ordinal);
        }

        long packedSite(String classId, String key, int ordinal) throws IOException {
            return ((long) layoutTag << 32) | Integer.toUnsignedLong(site(classId, key, ordinal));
        }
    }

    record Key(String classId, String key) {}
}
