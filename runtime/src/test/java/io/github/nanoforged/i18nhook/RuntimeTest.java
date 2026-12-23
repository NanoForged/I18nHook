package io.github.nanoforged.i18nhook;

import org.junit.jupiter.api.*;
import org.msgpack.core.*;
import java.io.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;

class RuntimeTest {
    private static volatile String sink;
    @AfterEach void reset() { I18nHook.reset(); }
    private static byte[] pack(String defaultText, int overrides) throws IOException {
        return pack(defaultText, overrides, null, 1);
    }
    private static byte[] packV2(String defaultText, int overrides, int layoutTag, String... sites) throws IOException {
        return pack(defaultText, overrides, new V2(layoutTag, sites), 2);
    }
    private record V2(int layoutTag, String[] sites) {}
    private static byte[] pack(String defaultText, int overrides, V2 v2, int version) throws IOException {
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(version == 2 ? 6 : 4).packString("I18nHook").packInt(version).packString("zh-CN");
            p.packArrayHeader(1).packArrayHeader(2).packString("class");
            p.packArrayHeader(3);
            p.packArrayHeader(3).packString("key");
            if (defaultText == null) p.packNil(); else p.packString(defaultText);
            p.packArrayHeader(overrides);
            for (int i = 0; i < overrides; i++) p.packArrayHeader(2).packInt(i * 2).packString(i == 0 ? "" : "override" + i);
            p.packArrayHeader(3).packString("Aa").packString("collision").packArrayHeader(0);
            p.packArrayHeader(3).packString("sparse").packNil().packArrayHeader(1);
            p.packArrayHeader(2).packInt(Integer.MAX_VALUE).packString("last");
            if (version == 2) {
                p.packArrayHeader(v2.sites.length);
                for (String site : v2.sites) {
                    if (site == null) p.packNil(); else p.packString(site);
                }
                p.packInt(v2.layoutTag);
            }
            return p.toByteArray();
        }
    }
    @Test void fallbackEmptyAndBothOverrideStrategies() throws Exception {
        for (int count : new int[]{0, 1, 4, 5, 30}) {
            I18nHook.load(new ByteArrayInputStream(pack("译文", count)));
            assertEquals("key", I18nHook.lookup("absent", "key", 0));
            assertEquals("absent", I18nHook.lookup("class", "absent", 0));
            assertEquals("BB", I18nHook.lookup("class", "BB", 0)); // same String hash as Aa
            assertEquals("collision", I18nHook.lookup("class", new String("Aa"), 0));
            assertEquals("译文", I18nHook.lookup("class", "key", -1));
            if (count > 0) assertEquals("", I18nHook.lookup("class", "key", 0));
            for (int i = 1; i < count; i++) assertEquals("override" + i, I18nHook.lookup("class", "key", i * 2));
        }
        I18nHook.load(new ByteArrayInputStream(pack(null, 1)));
        assertEquals("key", I18nHook.lookup("class", "key", 1));
        I18nHook.load(new ByteArrayInputStream(pack("", 0)));
        assertEquals("", I18nHook.lookup("class", "key", 999));
    }

    @Test void v2DenseSitesRespectLayoutTagAndOriginalIdentity() throws Exception {
        I18nHook.load(new ByteArrayInputStream(packV2("译文", 2, 0x12345678, null, "菜单", "", null)));
        String original = new String("原文");
        assertSame(original, I18nHook.lookupSite(0x12345678_00000000L, original));
        assertEquals("菜单", I18nHook.lookupSite(0x12345678_00000001L, "New Game"));
        assertEquals("", I18nHook.lookupSite(0x12345678_00000002L, "empty"));
        assertSame(original, I18nHook.lookupSite(0x12345678_00000003L, original));
        assertSame(original, I18nHook.lookupSite(0x12345679_00000001L, original));
        assertSame(original, I18nHook.lookupSite(0x12345678_ffffffffL, original));
    }

    @Test void v2SnapshotPublishesTablesAndSitesTogether() throws Exception {
        I18nHook.load(new ByteArrayInputStream(packV2("old", 0, 7, "old-site")));
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<?> reader = executor.submit(() -> {
                for (int i = 0; i < 100_000; i++) {
                    String table = I18nHook.lookup("class", "key", 99);
                    String site = I18nHook.lookupSite(7L << 32, "original");
                    assertTrue(table.equals("old") || table.equals("new"));
                    assertTrue(site.equals("old-site") || site.equals("new-site"));
                }
            });
            for (int i = 0; i < 30; i++) {
                String value = i % 2 == 0 ? "new" : "old";
                I18nHook.load(new ByteArrayInputStream(packV2(value, 0, 7, value + "-site")));
            }
            reader.get(10, TimeUnit.SECONDS);
        } finally {
            executor.shutdownNow();
        }
    }

    @Test void rejectsV2HeaderMismatchAndPreservesPreviousSnapshot() throws Exception {
        I18nHook.load(new ByteArrayInputStream(packV2("old", 0, 7, "old-site")));
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(6).packString("I18nHook").packInt(1).packString("en")
                    .packArrayHeader(0).packArrayHeader(0).packInt(7);
            assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(p.toByteArray())));
        }
        assertEquals("old", I18nHook.lookup("class", "key", 0));
        assertEquals("old-site", I18nHook.lookupSite(7L << 32, "original"));
    }
    @Test void failedLoadPreservesSnapshotAndDoesNotCloseStream() throws Exception {
        I18nHook.load(new ByteArrayInputStream(pack("old", 0)));
        byte[] valid = pack("new", 0);
        assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(java.util.Arrays.copyOf(valid, valid.length - 2))));
        assertEquals("old", I18nHook.lookup("class", "key", 0));
        byte[] trailing = java.util.Arrays.copyOf(valid, valid.length + 1);
        assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(trailing)));
        class Owned extends ByteArrayInputStream {
            boolean closed;
            Owned() { super(valid); }
            @Override public void close() { closed = true; }
        }
        Owned stream = new Owned();
        I18nHook.load(stream);
        assertFalse(stream.closed);
        I18nHook.reset();
        assertEquals("key", I18nHook.lookup("class", "key", 0));
    }
    @Test void rejectsDuplicateClassAndOrdinals() throws Exception {
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("test").packArrayHeader(2);
            for (int i = 0; i < 2; i++) p.packArrayHeader(2).packString("same").packArrayHeader(0);
            assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(p.toByteArray())));
        }
        // Build a separate duplicate-ordinal record to ensure sorted-array invariants are enforced.
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("test").packArrayHeader(1);
            p.packArrayHeader(2).packString("c").packArrayHeader(1).packArrayHeader(3).packString("k").packNil().packArrayHeader(2);
            for (int i = 0; i < 2; i++) p.packArrayHeader(2).packInt(0).packString("x");
            assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(p.toByteArray())));
        }
    }
    @Test void collidingClassesKeysAndSparseOverridesSurviveBufferReuse() throws Exception {
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("zh-CN").packArrayHeader(2);
            for (String id : new String[]{"Aa", "BB"}) {
                p.packArrayHeader(2).packString(id).packArrayHeader(3);
                p.packArrayHeader(3).packString("Aa").packNil().packArrayHeader(2);
                p.packArrayHeader(2).packInt(10).packString(id + " sparse");
                p.packArrayHeader(2).packInt(Integer.MAX_VALUE).packString("");
                p.packArrayHeader(3).packString("BB").packString(id).packArrayHeader(2);
                p.packArrayHeader(2).packInt(0).packString(id + " dense");
                p.packArrayHeader(2).packInt(2).packString("");
                p.packArrayHeader(3).packString("").packNil().packArrayHeader(17);
                for (int i = 0; i < 17; i++) p.packArrayHeader(2).packInt(i * 100).packString(id + i);
            }
            I18nHook.load(new ByteArrayInputStream(p.toByteArray()));
        }
        for (String id : new String[]{"Aa", "BB"}) {
            String key = new String("Aa");
            assertSame(key, I18nHook.lookup(new String(id), key, 0));
            assertEquals(id + " sparse", I18nHook.lookup(id, key, 10));
            assertEquals("", I18nHook.lookup(id, key, Integer.MAX_VALUE));
            assertEquals(id + " dense", I18nHook.lookup(id, "BB", 0));
            assertEquals("", I18nHook.lookup(id, "BB", 2));
            for (int miss : new int[]{-1, 1, 3, Integer.MAX_VALUE}) assertEquals(id, I18nHook.lookup(id, "BB", miss));
            assertEquals(id + "16", I18nHook.lookup(id, "", 1600));
            assertNull(I18nHook.lookup(id, null, 0));
            assertSame(key, I18nHook.lookup(null, key, 0));
        }
    }

    @Test void rejectsDuplicateKeyWithNilFallbackAndNoOverrides() throws Exception {
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("en").packArrayHeader(1);
            p.packArrayHeader(2).packString("class").packArrayHeader(2);
            for (int i = 0; i < 2; i++) p.packArrayHeader(3).packString("").packNil().packArrayHeader(0);
            assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(p.toByteArray())));
        }
    }

    @Test void validatesTotalBudgetBeforeAllocatingAndCanPublishEmptyPack() throws Exception {
        I18nHook.load(new ByteArrayInputStream(pack("old", 0)));
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("en").packArrayHeader(1);
            p.packArrayHeader(2).packString("class").packArrayHeader(1);
            p.packArrayHeader(3).packString("key").packNil().packArrayHeader(3_999_999);
            var failure = assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(p.toByteArray())));
            assertTrue(failure.getMessage().contains("record limit"));
            assertEquals("old", I18nHook.lookup("class", "key", 0));
        }
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("en").packArrayHeader(0);
            I18nHook.load(new ByteArrayInputStream(p.toByteArray()));
            assertEquals("key", I18nHook.lookup("class", "key", 0));
        }
    }

    @Test void strictUtf8AcrossChunksAndFailedLoads() throws Exception {
        String text = "中🙂\uFFFD".repeat(2048);
        I18nHook.load(new ByteArrayInputStream(pack(text, 8)) {
            @Override public int read(byte[] buffer, int offset, int length) {
                return super.read(buffer, offset, Math.min(length, 3));
            }
        });
        assertEquals(text, I18nHook.lookup("class", "key", 3));
        assertEquals("override7", I18nHook.lookup("class", "key", 14));
        for (byte[] bad : new byte[][]{
                {(byte) 0xa1, (byte) 0xc2}, // truncated UTF-8
                {(byte) 0xc4, 1, 'a'}, // binary instead of a string
                {(byte) 0xdb, 1, 0, 0, 1} // 16 MiB + 1
        }) {
            try (var p = MessagePack.newDefaultBufferPacker()) {
                p.packArrayHeader(4).packString("I18nHook").packInt(1).packString("en").packArrayHeader(1);
                p.packArrayHeader(2).packString("class").packArrayHeader(1);
                p.packArrayHeader(3).packString("key").writePayload(bad).packArrayHeader(0);
                assertThrows(IOException.class, () -> I18nHook.load(new ByteArrayInputStream(p.toByteArray())));
                assertEquals(text, I18nHook.lookup("class", "key", 3));
            }
        }
    }

    @Test void concurrentLoadPublishesOnlyCompleteTables() throws Exception {
        I18nHook.load(new ByteArrayInputStream(pack("old", 0)));
        try (var ignored = new AutoCloseable() { public void close() {} }) {
            ExecutorService executor = Executors.newFixedThreadPool(2);
            try {
                Future<?> reader = executor.submit(() -> {
                    for (int i = 0; i < 300_000; i++) {
                        String value = I18nHook.lookup("class", "key", 1);
                        assertTrue(value.equals("old") || value.equals("new"));
                    }
                });
                for (int i = 0; i < 50; i++) I18nHook.load(new ByteArrayInputStream(pack(i % 2 == 0 ? "new" : "old", 0)));
                reader.get(10, TimeUnit.SECONDS);
            } finally { executor.shutdownNow(); }
        }
    }
    @Test void readsTypescriptPack() throws Exception {
        String path = System.getProperty("crossLanguagePack");
        try (InputStream stream = path == null ? getClass().getResourceAsStream("/cross-language.msgpack")
                : new FileInputStream(path)) {
            assertNotNull(stream, "TypeScript cross-language test vector is missing");
            I18nHook.load(stream);
        }
        assertEquals("你好", I18nHook.lookup("cross:class", "hello", 7));
        assertEquals("", I18nHook.lookup("cross:class", "hello", 0));
        assertEquals("原文", I18nHook.lookup("cross:class", "原文", 3));
    }
    @Test void warmedLookupsAllocateNoBytes() throws Exception {
        var bean = (com.sun.management.ThreadMXBean) java.lang.management.ManagementFactory.getThreadMXBean();
        Assumptions.assumeTrue(bean.isThreadAllocatedMemorySupported());
        bean.setThreadAllocatedMemoryEnabled(true);
        I18nHook.load(new ByteArrayInputStream(pack("译文", 8)));
        for (int i = 0; i < 300_000; i++) queries();
        long thread = Thread.currentThread().getId();
        bean.getThreadAllocatedBytes(thread);
        long before = bean.getThreadAllocatedBytes(thread);
        for (int i = 0; i < 1_000_000; i++) queries();
        long allocated = bean.getThreadAllocatedBytes(thread) - before;
        assertEquals(0, allocated, "Hot lookup paths must not allocate");
    }
    private static void queries() {
        sink = I18nHook.lookup("absent", "key", 0);
        sink = I18nHook.lookup("class", "absent", 0);
        sink = I18nHook.lookup("class", "Aa", 0);
        sink = I18nHook.lookup("class", "key", 6);
        sink = I18nHook.lookup("class", "key", 99);
        sink = I18nHook.lookup("class", "sparse", Integer.MAX_VALUE);
        sink = I18nHook.lookup("class", "sparse", 0);
    }
}
