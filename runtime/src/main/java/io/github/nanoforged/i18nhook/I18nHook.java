package io.github.nanoforged.i18nhook;

import org.msgpack.core.MessagePack;
import org.msgpack.core.MessagePackException;
import org.msgpack.core.MessageUnpacker;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Objects;

/**
 * Immutable language-table snapshots. The caller owns the supplied stream.
 * Wire format v1 is ["I18nHook", 1, locale, classes]. Version 2 appends a dense site array
 * and a layout tag as ["I18nHook", 2, locale, classes, sites, layoutTag].
 */
public final class I18nHook {
    private static final int MAX_RECORDS = 4_000_000;
    private static final ClassTable[] EMPTY = new ClassTable[0];
    private static final String[] EMPTY_SITES = new String[0];
    private static final Snapshot EMPTY_SNAPSHOT = new Snapshot(EMPTY, EMPTY_SITES, 0);
    private static volatile Snapshot current = EMPTY_SNAPSHOT;

    private I18nHook() {}

    public static String lookup(String classFingerprint, String key, int ordinal) {
        Snapshot snapshot = current;
        ClassTable table = find(snapshot.tables, classFingerprint);
        return table == null ? key : table.lookup(key, ordinal);
    }

    /** Looks up a v2 call-site binding. The high 32 bits are the layout tag and the low 32 bits are the site index. */
    public static String lookupSite(long packedSite, String original) {
        Snapshot snapshot = current;
        if ((int) (packedSite >>> 32) != snapshot.layoutTag) return original;
        int site = (int) packedSite;
        if (site < 0 || site >= snapshot.sites.length) return original;
        String translation = snapshot.sites[site];
        return translation == null ? original : translation;
    }

    private static ClassTable find(ClassTable[] tables, String id) {
        if (tables.length == 0 || id == null) return null;
        int hash = id.hashCode();
        ClassTable table = tables[bucket(hash, tables.length)];
        while (table != null && (table.hash != hash || !table.id.equals(id))) {
            table = table.next;
        }
        return table;
    }

    public static void reset() { current = EMPTY_SNAPSHOT; }

    public static void load(InputStream languagePack) throws IOException {
        Objects.requireNonNull(languagePack, "languagePack");
        Snapshot next;
        // Closing the decoder releases its buffers, while leaving the caller's stream open.
        try (MessageUnpacker in = MessagePack.DEFAULT_UNPACKER_CONFIG
                .withAllowReadingBinaryAsString(false)
                .newUnpacker(new FilterInputStream(languagePack) {
            @Override public void close() {}
        })) {
            next = new PackReader(in).readSnapshot();
            if (in.hasNext()) throw new IOException("Trailing language pack data");
        } catch (IllegalArgumentException | MessagePackException e) {
            throw new IOException("Invalid language pack: " + e.getMessage(), e);
        }
        current = next;
    }

    private static final class PackReader {
        private static final int MAX_STRING_BYTES = 16 * 1024 * 1024;
        private final MessageUnpacker in;
        private final CharsetDecoder utf8 = StandardCharsets.UTF_8.newDecoder();
        private ByteBuffer bytes = ByteBuffer.allocate(256);
        private CharBuffer chars = CharBuffer.allocate(256);
        // Most override lists are short. Only the final representation escapes the reader.
        private final int[] smallOrdinals = new int[16];
        private final String[] smallTexts = new String[16];
        private int remaining = MAX_RECORDS;

        PackReader(MessageUnpacker in) {
            this.in = in;
        }

        Snapshot readSnapshot() throws IOException {
            int header = in.unpackArrayHeader();
            if (header != 4 && header != 6) throw new IOException("Invalid header record length");
            if (!"I18nHook".equals(string())) throw new IOException("Invalid language pack magic");
            int version = in.unpackInt();
            if (version != 1 && version != 2) throw new IOException("Unsupported language pack version");
            if (header != (version == 1 ? 4 : 6)) throw new IOException("Header length does not match language pack version");
            if (string().isBlank()) throw new IOException("Missing language");
            ClassTable[] tables = readTables();
            if (version == 1) return new Snapshot(tables, EMPTY_SITES, 0);
            String[] sites = readSites();
            return new Snapshot(tables, sites, in.unpackInt());
        }

        private ClassTable[] readTables() throws IOException {
            int classes = count();
            if (classes == 0) return EMPTY;
            ClassTable[] tables = new ClassTable[classes == 1 ? 1 : capacity(classes)];
            for (int c = 0; c < classes; c++) {
                array(2, "class");
                String id = string();
                if (id.isEmpty()) throw new IOException("Empty class identity");
                if (find(tables, id) != null) throw new IOException("Duplicate table key: " + id);
                int hash = id.hashCode();
                int bucket = bucket(hash, tables.length);
                int keys = count();
                int slots = capacity(keys);
                ClassTable table = new ClassTable(id, hash, tables[bucket], new String[slots], new Object[slots]);
                for (int k = 0; k < keys; k++) {
                    array(3, "entry");
                    String key = string();
                    String fallback = in.tryUnpackNil() ? null : string();
                    int size = count();
                    table.put(key, size == 0 ? fallback : overrides(fallback, size));
                }
                tables[bucket] = table;
            }
            return tables;
        }

        private String[] readSites() throws IOException {
            int count = count();
            if (count == 0) return EMPTY_SITES;
            String[] sites = new String[count];
            for (int i = 0; i < count; i++) sites[i] = in.tryUnpackNil() ? null : string();
            return sites;
        }

        private Object overrides(String fallback, int size) throws IOException {
            boolean small = size <= smallOrdinals.length;
            int[] ordinals = small ? smallOrdinals : new int[size];
            String[] texts = small ? smallTexts : new String[size];
            int last = -1;
            for (int i = 0; i < size; i++) {
                array(2, "override");
                int ordinal = in.unpackInt();
                if (ordinal <= last) throw new IOException("Unsorted/duplicate ordinal");
                last = ordinal;
                ordinals[i] = ordinal;
                texts[i] = string();
            }
            // Keep sparse ordinals bounded by the record count, even at Integer.MAX_VALUE.
            if (last >= 2 * size) {
                if (small) return new SparseOverrides(fallback, Arrays.copyOf(ordinals, size), Arrays.copyOf(texts, size));
                return new SparseOverrides(fallback, ordinals, texts);
            }
            // Fill gaps and use the last slot for every out-of-range query.
            String[] dense = new String[last + 2];
            Arrays.fill(dense, fallback);
            for (int i = 0; i < size; i++) dense[ordinals[i]] = texts[i];
            return dense;
        }

        private int count() throws IOException {
            int count = in.unpackArrayHeader();
            if (count < 0 || count > remaining) throw new IOException("Language pack record limit exceeded");
            remaining -= count;
            return count;
        }

        private void array(int size, String kind) throws IOException {
            if (in.unpackArrayHeader() != size) throw new IOException("Invalid " + kind + " record length");
        }

        // Reuse strict UTF-8 buffers for this load only. A byte can yield at most one UTF-16 code unit.
        private String string() throws IOException {
            int length = in.unpackRawStringHeader();
            if (length == 0) return "";
            if (length < 0 || length > MAX_STRING_BYTES) throw new IOException("Language pack string limit exceeded");
            if (length > bytes.capacity()) {
                int capacity = Math.min(MAX_STRING_BYTES, Math.max(length, bytes.capacity() * 2));
                bytes = ByteBuffer.allocate(capacity);
                chars = CharBuffer.allocate(capacity);
            }
            in.readPayload(bytes.array(), 0, length);
            bytes.clear().limit(length);
            chars.clear();
            utf8.reset();
            var result = utf8.decode(bytes, chars, true);
            if (!result.isUnderflow()) result.throwException();
            result = utf8.flush(chars);
            if (!result.isUnderflow()) result.throwException();
            return new String(chars.array(), 0, chars.position());
        }
    }

    private static int bucket(int hash, int length) {
        return (hash ^ (hash >>> 16)) & (length - 1);
    }

    // Keep an empty terminator in each key table and limit the load factor to one half.
    private static int capacity(int entries) {
        int capacity = 2;
        while (capacity < 2 * entries) capacity <<= 1;
        return capacity;
    }

    // One node per class. Hash mismatches skip long fingerprint comparisons, even in a single-class pack.
    private record ClassTable(String id, int hash, ClassTable next, String[] keys, Object[] values) {
        String lookup(String key, int ordinal) {
            if (key == null) return null;
            int mask = keys.length - 1;
            int slot = key.hashCode() & mask;
            while (true) {
                String candidate = keys[slot];
                if (candidate == null) return key;
                if (candidate.equals(key)) break;
                slot = (slot + 1) & mask;
            }
            // A miss or a nil fallback must return the caller's exact string instance.
            Object value = values[slot];
            if (value instanceof String translation) return translation;
            if (value instanceof String[] texts) {
                int last = texts.length - 1;
                String translation = texts[ordinal >= 0 && ordinal < last ? ordinal : last];
                return translation == null ? key : translation;
            }
            if (value instanceof SparseOverrides overrides) return overrides.lookup(key, ordinal);
            return key;
        }

        void put(String key, Object value) throws IOException {
            int mask = keys.length - 1;
            int slot = key.hashCode() & mask;
            while (keys[slot] != null) {
                if (key.equals(keys[slot])) throw new IOException("Duplicate table key: " + key);
                slot = (slot + 1) & mask;
            }
            keys[slot] = key;
            values[slot] = value;
        }
    }

    private record SparseOverrides(String fallback, int[] ordinals, String[] texts) {
        String lookup(String key, int ordinal) {
            int index = Arrays.binarySearch(ordinals, ordinal);
            if (index >= 0) return texts[index];
            return fallback == null ? key : fallback;
        }
    }

    private record Snapshot(ClassTable[] tables, String[] sites, int layoutTag) {}
}
