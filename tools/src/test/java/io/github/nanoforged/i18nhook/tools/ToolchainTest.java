package io.github.nanoforged.i18nhook.tools;

import io.github.nanoforged.i18nhook.I18nHook;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.msgpack.core.MessagePack;
import org.objectweb.asm.*;
import java.io.*;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.tools.ToolProvider;
import static org.junit.jupiter.api.Assertions.*;
import static org.objectweb.asm.Opcodes.*;

class ToolchainTest {
    @TempDir Path temp;
    @AfterEach void reset() { I18nHook.reset(); }
    static byte[] textClass(String name, String[] strings, boolean extraCode) {
        ClassWriter w = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        w.visit(V17, ACC_PUBLIC, name, null, "java/lang/Object", null);
        var method = w.visitMethod(ACC_PUBLIC | ACC_STATIC, "text", "()Ljava/lang/String;", null, null);
        method.visitCode();
        if (extraCode) { method.visitInsn(ICONST_1); method.visitInsn(POP); }
        for (int i = 0; i < strings.length; i++) {
            method.visitLdcInsn(strings[i]);
            if (i < strings.length - 1) method.visitInsn(POP);
        }
        method.visitInsn(ARETURN); method.visitMaxs(0, 0); method.visitEnd(); w.visitEnd();
        return w.toByteArray();
    }
    private Path jar(String filename, Map<String, byte[]> classes) throws IOException {
        Path result = temp.resolve(filename);
        Files.write(result, IO.jar(classes));
        return result;
    }
    @Test void stablePrimaryAndIndependentOrdinals() throws Exception {
        String[] texts = {"a", "b", "a", "", "  \n中文🙂\t", "\uD800", "\uD801"};
        var a = Extractor.scan("a.class", textClass("a", texts, false));
        var renamed = Extractor.scan("renamed.class", textClass("renamed", texts, false));
        var codeChanged = Extractor.scan("changed.class", textClass("changed", texts, true));
        assertEquals(a.primary, renamed.primary);
        assertEquals(a.structure, renamed.structure);
        assertEquals(a.primary, codeChanged.primary);
        assertNotEquals(a.structure, codeChanged.structure);
        assertEquals(List.of(0, 1), a.entries.get(0).occurrences().stream().map(Model.Occurrence::ordinal).toList());
        var inserted = Extractor.scan("a.class", textClass("a", new String[]{"a", "other", "b", "a"}, false));
        assertEquals(List.of(0, 1), inserted.entries.get(0).occurrences().stream().map(Model.Occurrence::ordinal).toList());
        assertEquals(a.minHash, renamed.minHash);
        assertNotEquals(Fingerprints.ordered(List.of("\uD800")), Fingerprints.ordered(List.of("\uD801")));
        assertNotEquals(Fingerprints.ordered(List.of("a", "bc")), Fingerprints.ordered(List.of("ab", "c")));
        assertEquals("bd94975e4114dd32764080f603300834204e10d1241968dd06caf70b8bc6e8b2",
                Fingerprints.ordered(List.of("Hello", "", "Hello", "中文🙂")));
        Path input = jar("unicode.jar", Map.of("a.class", textClass("a", texts, false)));
        var manifest = new Extractor().extract(input, temp.resolve("unicode"), "unicode");
        var source = IO.read(temp.resolve("unicode").resolve(manifest.classes().get(0).source()), Model.SourceClass.class);
        assertEquals(a.entries, source.entries());
        assertThrows(IOException.class, () ->
                new Instrumenter().instrument(input, temp.resolve("unicode"), temp.resolve("unicode-hooked.jar")))
                .getMessage();
    }
    @Test void deterministicCatalogAndCollisionDisambiguation() throws Exception {
        Path input = jar("in.jar", Map.of(
                "a.class", textClass("a", new String[]{"hello"}, false),
                "b.class", textClass("b", new String[]{"hello"}, false),
                "c.class", textClass("c", new String[]{"hello"}, true)));
        var manifest = new Extractor().extract(input, temp.resolve("p1"), "product");
        new Extractor().extract(input, temp.resolve("p2"), "product");
        assertArrayEquals(Files.readAllBytes(temp.resolve("p1/project.json")), Files.readAllBytes(temp.resolve("p2/project.json")));
        assertEquals(3, manifest.classes().stream().map(Model.ClassRef::id).distinct().count());
        assertEquals(1, manifest.classes().stream().map(Model.ClassRef::primaryFingerprint).distinct().count());
        var a = manifest.classes().stream().filter(c -> c.className().equals("a")).findFirst().orElseThrow();
        assertEquals(4, a.id().split(":").length); // namespace, primary, structure, name
        var c = manifest.classes().stream().filter(x -> x.className().equals("c")).findFirst().orElseThrow();
        assertEquals(3, c.id().split(":").length);
        for (var ref : manifest.classes())
            assertArrayEquals(Files.readAllBytes(temp.resolve("p1").resolve(ref.source())), Files.readAllBytes(temp.resolve("p2").resolve(ref.source())));
    }
    private Path compiledSample() throws IOException {
        Path source = temp.resolve("Sample.java"), classes = temp.resolve("compiled");
        Files.createDirectories(classes);
        Files.writeString(source, """
            import java.lang.annotation.*;
            @Retention(RetentionPolicy.RUNTIME) @interface Note { String value(); }
            @Note("read-only annotation")
            public class Sample {
                public static final String FIELD = "read-only field";
                public static int effects;
                static String arg(int n) { effects = effects * 10 + Math.abs(n); if(n < 0) throw new IllegalStateException("failure"); return "v" + n; }
                public static String run() { effects = 0; return "begin " + arg(1) + " / " + arg(2) + " end"; }
                public static String fail() { effects = 0; return "begin " + arg(1) + " / " + arg(-2) + " end"; }
                public static String plain() { return "same"; }
                public static String repeat() { return "same"; }
                public static String types(long x, double y, Object o, char c, boolean b) { return "types " + x + ":" + y + ":" + o + ":" + c + ":" + b; }
                public static String chained(long x, double y) {
                    String first = "long=" + x;
                    String second = "double=" + y;
                    return first + " / " + second;
                }
                public static String branch(int x) { try { if(x < 0) return "negative"; return "positive:" + (10/x); } catch(ArithmeticException e) { return "zero"; } }
            }
            """, StandardCharsets.UTF_8);
        assertEquals(0, ToolProvider.getSystemJavaCompiler().run(null, null, null, "-g", "--release", "17", "-d", classes.toString(), source.toString()));
        return jar("sample.jar", Map.of("Sample.class", Files.readAllBytes(classes.resolve("Sample.class")),
                "Note.class", Files.readAllBytes(classes.resolve("Note.class"))));
    }
    private URLClassLoader loader(Path jar) throws Exception {
        return new URLClassLoader(new java.net.URL[]{jar.toUri().toURL()}, getClass().getClassLoader());
    }
    @Test void rewriteExecutesAndPreservesSideEffectsAndExceptions() throws Exception {
        Path input = compiledSample(), project = temp.resolve("catalog"), output = temp.resolve("hooked.jar");
        var manifest = new Extractor().extract(input, project, "sample");
        var ref = manifest.classes().stream().filter(c -> c.className().equals("Sample")).findFirst().orElseThrow();
        var source = IO.read(project.resolve(ref.source()), Model.SourceClass.class);
        assertTrue(source.auxiliary().stream().anyMatch(a -> a.kind().equals("field") && a.text().equals("read-only field")));
        assertTrue(source.auxiliary().stream().anyMatch(a -> a.kind().equals("annotation") && a.text().equals("read-only annotation")));
        new Instrumenter().instrument(input, project, output);
        try (var original = loader(input); var rewritten = loader(output)) {
            Class<?> before = original.loadClass("Sample"), after = rewritten.loadClass("Sample");
            assertEquals(before.getMethod("run").invoke(null), after.getMethod("run").invoke(null));
            assertEquals(12, after.getField("effects").get(null));
            assertThrows(java.lang.reflect.InvocationTargetException.class, () -> after.getMethod("fail").invoke(null));
            assertEquals(12, after.getField("effects").get(null));
            var types = new Class<?>[]{long.class, double.class, Object.class, char.class, boolean.class};
            var values = new Object[]{Long.MAX_VALUE, -0.0d, null, '\u0001', true};
            assertEquals(before.getMethod("types", types).invoke(null, values), after.getMethod("types", types).invoke(null, values));
            assertEquals("long=123 / double=-0.0", after.getMethod("chained", long.class, double.class).invoke(null, 123L, -0.0));
            for (int i : new int[]{-1, 0, 2}) assertEquals(before.getMethod("branch", int.class).invoke(null, i), after.getMethod("branch", int.class).invoke(null, i));
            loadTranslations(project, ref.id(), Map.of("begin ", "开始 ", " / ", " 与 ", " end", " 结束", "same", "相同"));
            assertEquals("开始 v1 与 v2 结束", after.getMethod("run").invoke(null));
            assertEquals("long=123 与 double=-0.0", after.getMethod("chained", long.class, double.class).invoke(null, 123L, -0.0));
            assertEquals(12, after.getField("effects").get(null));
            assertEquals("相同", after.getMethod("plain").invoke(null));
            assertEquals("", after.getMethod("repeat").invoke(null));
            assertEquals("read-only field", after.getField("FIELD").get(null));
        }
        Path again = temp.resolve("again.jar"), second = temp.resolve("second.jar");
        new Instrumenter().instrument(output, project, again);
        new Instrumenter().instrument(input, project, second);
        assertArrayEquals(Files.readAllBytes(output), Files.readAllBytes(again));
        assertArrayEquals(Files.readAllBytes(output), Files.readAllBytes(second));
        assertThrows(IOException.class, () -> new Instrumenter().instrument(output, project, second, true));
    }
    private void loadTranslations(Path project, String id, Map<String, String> values) throws Exception {
        Model.Manifest manifest = IO.read(project.resolve("project.json"), Model.Manifest.class);
        SiteIds.Layout layout = SiteIds.read(manifest, project);
        String[] sites = new String[layout.siteCount()];
        for (Model.ClassRef ref : manifest.classes()) {
            Model.SourceClass source = IO.read(project.resolve(ref.source()), Model.SourceClass.class);
            for (Model.SourceEntry entry : source.entries()) {
                String translation = values.get(entry.key());
                if (translation == null) continue;
                for (Model.Occurrence occurrence : entry.occurrences()) {
                    String text = entry.key().equals("same") && occurrence.ordinal() == 1 ? "" : translation;
                    sites[layout.site(source.id(), entry.key(), occurrence.ordinal())] = text;
                }
            }
        }
        try (var p = MessagePack.newDefaultBufferPacker()) {
            p.packArrayHeader(6).packString("I18nHook").packInt(2).packString("zh-CN").packArrayHeader(1);
            p.packArrayHeader(2).packString(id).packArrayHeader(values.size());
            for (var e : values.entrySet()) {
                p.packArrayHeader(3).packString(e.getKey()).packString(e.getValue());
                if (e.getKey().equals("same")) p.packArrayHeader(1).packArrayHeader(2).packInt(1).packString("");
                else p.packArrayHeader(0);
            }
            p.packArrayHeader(sites.length);
            for (String site : sites) if (site == null) p.packNil(); else p.packString(site);
            p.packInt(layout.layoutTag());
            I18nHook.load(new ByteArrayInputStream(p.toByteArray()));
        }
    }
    @Test void literalRecipeControlCharactersArePreserved() throws Exception {
        ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        writer.visit(V17, ACC_PUBLIC, "Controls", null, "java/lang/Object", null);
        var m = writer.visitMethod(ACC_STATIC | ACC_PUBLIC, "run", "(Ljava/lang/String;)Ljava/lang/String;", null, null);
        m.visitCode(); m.visitVarInsn(ALOAD, 0);
        m.visitInvokeDynamicInsn("makeConcatWithConstants", "(Ljava/lang/String;)Ljava/lang/String;",
                new Handle(H_INVOKESTATIC, "java/lang/invoke/StringConcatFactory", "makeConcatWithConstants",
                        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/invoke/CallSite;", false),
                "pre\2\1\2post", "\1\2", 42);
        m.visitInsn(ARETURN); m.visitMaxs(0, 0); m.visitEnd(); writer.visitEnd();
        Path input = jar("controls.jar", Map.of("Controls.class", writer.toByteArray()));
        Path project = temp.resolve("controls"), output = temp.resolve("controls-out.jar");
        new Extractor().extract(input, project, "controls");
        new Instrumenter().instrument(input, project, output);
        try (var loader = loader(output)) {
            assertEquals("pre\1\2value42post", loader.loadClass("Controls").getMethod("run", String.class).invoke(null, "value"));
        }
    }
    @Test void cliHelpAndRequiredOptionsUsePicocli() {
        var cli = Main.commandLine();
        var out = new StringWriter();
        cli.setOut(new PrintWriter(out)); cli.setErr(new PrintWriter(out));
        assertEquals(0, cli.execute("extract", "--help"));
        assertTrue(out.toString().contains("--namespace"));
        assertEquals(2, cli.execute("extract", "--input", "missing.jar"));
        assertEquals(2, cli.execute("instrument", "--unknown"));
    }
    @Test void rejectsChangedInputsAndTamperedInstrumentation() throws Exception {
        Path input = jar("input.jar", Map.of("A.class", textClass("A", new String[]{"hello"}, false)));
        Path project = temp.resolve("catalog"), output = temp.resolve("output.jar");
        new Extractor().extract(input, project, "test");
        Path changed = jar("changed.jar", Map.of("A.class", textClass("A", new String[]{"changed"}, false)));
        assertTrue(assertThrows(IOException.class, () -> new Instrumenter().instrument(changed, project, output))
                .getMessage().contains("Input SHA-256"));
        new Instrumenter().instrument(input, project, output);
        var contents = IO.jar(output);
        contents.put("new-resource.txt", new byte[]{1, 2, 3});
        Path tampered = jar("tampered.jar", contents);
        assertTrue(assertThrows(IOException.class, () -> new Instrumenter().instrument(tampered, project, temp.resolve("again.jar")))
                .getMessage().contains("modified payload"));
        ClassWriter invalid = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        invalid.visit(V17, ACC_PUBLIC, "Invalid", null, "java/lang/Object", null);
        invalid.visitField(ACC_PUBLIC, "invalid.name", "Ljava/lang/String;", null, "original").visitEnd();
        invalid.visitEnd();
        Path brokenInput = jar("invalid.jar", Map.of("Invalid.class", invalid.toByteArray()));
        Path brokenProject = temp.resolve("invalid");
        new Extractor().extract(brokenInput, brokenProject, "test");
        assertTrue(assertThrows(IOException.class, () -> new Instrumenter().instrument(brokenInput, brokenProject, output))
                .getMessage().contains("Input bytecode fails ASM validation before rewriting"));
    }
    @Test void reportsConcatSlotAndLocalLimitsAtTheUsageSite() throws Exception {
        for (boolean localLimit : new boolean[]{false, true}) {
            String name = localLimit ? "LocalLimit" : "SlotLimit";
            ClassWriter writer = new ClassWriter(0);
            writer.visit(V17, ACC_PUBLIC, name, null, "java/lang/Object", null);
            var method = writer.visitMethod(ACC_PUBLIC | ACC_STATIC, "run", "()Ljava/lang/String;", null, null);
            method.visitCode();
            int arguments = localLimit ? 1 : 100;
            for (int i = 0; i < arguments; i++) method.visitLdcInsn("argument");
            method.visitInvokeDynamicInsn("makeConcatWithConstants",
                    "(" + "Ljava/lang/String;".repeat(arguments) + ")Ljava/lang/String;",
                    new Handle(H_INVOKESTATIC, "java/lang/invoke/StringConcatFactory", "makeConcatWithConstants",
                            "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/invoke/CallSite;", false),
                    "prefix\1".repeat(arguments) + "tail");
            method.visitInsn(ARETURN);
            method.visitMaxs(arguments, localLimit ? 65535 : 0);
            method.visitEnd(); writer.visitEnd();
            Path input = jar(name + ".jar", Map.of(name + ".class", writer.toByteArray()));
            Path project = temp.resolve(name);
            new Extractor().extract(input, project, "limits");
            String message = assertThrows(IOException.class, () -> new Instrumenter().instrument(input, project, temp.resolve(name + "-hooked.jar"))).getMessage();
            assertTrue(message.contains(name + ".class run()Ljava/lang/String; instruction"), message);
            assertTrue(message.contains(localLimit ? "Local variable slot limit" : "argument slots 201 exceed 200"), message);
        }
    }
    @Test void reportsOversizedMethodWithSourceLocations() throws Exception {
        String[] texts = new String[10_000];
        Arrays.fill(texts, "text");
        Path input = jar("large.jar", Map.of("Large.class", textClass("Large", texts, false)));
        Path project = temp.resolve("large");
        new Extractor().extract(input, project, "limits");
        String message = assertThrows(IOException.class, () -> new Instrumenter().instrument(input, project, temp.resolve("large-hooked.jar"))).getMessage();
        assertTrue(message.contains("exceeds 65535 bytes") && message.contains("Large.text") && message.contains("sites"), message);
    }
}
