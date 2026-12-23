package io.github.nanoforged.i18nhook.tools;

import com.google.gson.JsonObject;
import io.github.nanoforged.i18nhook.tools.Extractor.Site;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;
import org.objectweb.asm.util.CheckClassAdapter;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.DigestOutputStream;
import java.util.*;
import java.util.jar.Manifest;
import static org.objectweb.asm.Opcodes.*;

/** Deterministic rewrite API, with byte-for-byte input verification and an idempotency marker. */
public final class Instrumenter {
    public static final String MARKER = "META-INF/i18nhook/instrumentation.json";
    public static final String VERSION = "2";
    private static final String RUNTIME = "io/github/nanoforged/i18nhook/I18nHook";
    private static final String LOOKUP = "(Ljava/lang/String;Ljava/lang/String;I)Ljava/lang/String;";
    private static final String LOOKUP_SITE = "(JLjava/lang/String;)Ljava/lang/String;";

    public void instrument(Path input, Path project, Path output) throws IOException {
        instrument(input, project, output, false);
    }
    public void instrument(Path input, Path project, Path output, boolean stripSignatures) throws IOException {
        project = project.toAbsolutePath().normalize();
        Model.Manifest manifest = IO.read(project.resolve("project.json"), Model.Manifest.class);
        if (manifest.schemaVersion() != 1 || !Model.FINGERPRINT.equals(manifest.fingerprintAlgorithm()) ||
                !Model.STRUCTURE.equals(manifest.structureAlgorithm())) throw new IOException("Unsupported project algorithms/version");
        var files = IO.jar(input);
        if (files.containsKey(MARKER)) {
            JsonObject marker = IO.JSON.fromJson(new String(files.remove(MARKER), StandardCharsets.UTF_8), JsonObject.class);
            String lookupMode = marker.has("lookupMode") ? marker.get("lookupMode").getAsString() : "legacy";
            boolean legacyMarker = !marker.has("lookupMode");
            boolean versionMatches = legacyMarker
                    ? "1".equals(marker.get("version").getAsString())
                    : VERSION.equals(marker.get("version").getAsString());
            SiteIds.Layout siteLayout = "site-v2".equals(lookupMode) ? SiteIds.read(manifest, project) : null;
            boolean layoutMatches = "legacy".equals(lookupMode) ||
                    "site-v2".equals(lookupMode) &&
                            marker.get("siteCount").getAsInt() == siteLayout.siteCount() &&
                            marker.get("layoutTag").getAsString().equals(Integer.toUnsignedString(siteLayout.layoutTag()));
            if (!versionMatches ||
                    !manifest.projectId().equals(marker.get("projectId").getAsString()) ||
                    stripSignatures != marker.get("stripSignatures").getAsBoolean() ||
                    !layoutMatches ||
                    !contentHash(files).equals(marker.get("contentSha256").getAsString()))
                throw new IOException("Already instrumented with different parameters, project, version or modified payload");
            IO.atomic(output, tmp -> Files.copy(input, tmp, StandardCopyOption.REPLACE_EXISTING));
            return;
        }
        if (!IO.sha(input).equals(manifest.inputSha256()))
            throw new IOException("Input SHA-256 differs from extraction project; extract this original input first");
        List<String> signatures = files.keySet().stream().filter(Instrumenter::signature).toList();
        if (!signatures.isEmpty() && !stripSignatures)
            throw new IOException("Signed JAR: use --strip-signatures to explicitly remove invalidated signatures");
        if (stripSignatures) {
            signatures.forEach(files::remove);
            if (files.containsKey("META-INF/MANIFEST.MF")) {
                Manifest jarManifest = new Manifest(new ByteArrayInputStream(files.get("META-INF/MANIFEST.MF")));
                jarManifest.getEntries().values().forEach(a ->
                        a.keySet().removeIf(k -> k.toString().toLowerCase(Locale.ROOT).endsWith("-digest")));
                jarManifest.getEntries().entrySet().removeIf(e -> e.getValue().isEmpty());
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                jarManifest.write(bytes);
                files.put("META-INF/MANIFEST.MF", bytes.toByteArray());
            }
        }
        SiteIds.Layout siteLayout = SiteIds.read(manifest, project);
        Set<String> seen = new HashSet<>();
        for (var ref : manifest.classes()) {
            Model.SourceClass source = IO.read(IO.within(project, ref.source()), Model.SourceClass.class);
            byte[] original = files.get(source.entryName());
            if (original == null || !IO.sha(original).equals(source.classSha256()) ||
                    !ref.id().equals(source.id()) || !seen.add(source.entryName()))
                throw new IOException("Catalog/class identity mismatch: " + source.entryName());
            ClassNode node = new ClassNode();
            new ClassReader(original).accept(node, 0);
            List<Site> sites = new ArrayList<>();
            var scan = Extractor.scanSites(node, sites);
            if (!source.primaryFingerprint().equals(scan.primary) || !scan.entries.equals(source.entries()))
                throw new IOException("Catalog string sites were edited: " + source.entryName());
            try {
                node.accept(new CheckClassAdapter(null, false));
            } catch (RuntimeException e) {
                throw new IOException("Input bytecode fails ASM validation before rewriting: " + source.entryName() +
                        ": " + e.getMessage(), e);
            }
            files.put(source.entryName(), rewrite(node, source, sites, siteLayout));
        }
        Map<String, Object> marker = new TreeMap<>();
        marker.put("version", VERSION);
        marker.put("projectId", manifest.projectId());
        marker.put("inputSha256", manifest.inputSha256());
        marker.put("stripSignatures", stripSignatures);
        marker.put("lookupMode", "site-v2");
        marker.put("siteCount", siteLayout.siteCount());
        marker.put("layoutTag", Integer.toUnsignedString(siteLayout.layoutTag()));
        marker.put("contentSha256", contentHash(files));
        files.put(MARKER, IO.json(marker));
        IO.atomic(output, tmp -> IO.writeJar(new BufferedOutputStream(Files.newOutputStream(tmp)), files));
    }
    private static boolean signature(String path) {
        String p = path.toUpperCase(Locale.ROOT);
        return p.startsWith("META-INF/") && (p.endsWith(".SF") || p.endsWith(".RSA") || p.endsWith(".DSA") || p.endsWith(".EC"));
    }
    private static String contentHash(SortedMap<String, byte[]> files) {
        try {
            var digest = IO.sha256();
            var out = new DataOutputStream(new DigestOutputStream(OutputStream.nullOutputStream(), digest));
            for (var e : files.entrySet()) {
                byte[] name = e.getKey().getBytes(StandardCharsets.UTF_8);
                out.writeInt(name.length); out.write(name);
                out.writeInt(e.getValue().length); out.write(e.getValue());
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch (IOException e) { throw new AssertionError(e); }
    }

    private byte[] rewrite(ClassNode node, Model.SourceClass source, List<Site> sites,
                           SiteIds.Layout siteLayout) throws IOException {
        // Each straight-line replacement consumes its temporaries before the next site.
        Map<MethodNode, Integer> scratchBases = new IdentityHashMap<>();
        for (Site site : sites) {
            try {
                InsnList replacement = new InsnList();
                if (site.instruction() instanceof LdcInsnNode ldc) {
                    lookupSite(replacement, siteLayout.packedSite(source.id(), (String) ldc.cst, site.ordinals()[0]),
                            (String) ldc.cst);
                } else {
                    InvokeDynamicInsnNode indy = (InvokeDynamicInsnNode) site.instruction();
                    Type[] args = Type.getArgumentTypes(indy.desc);
                    int[] locals = new int[args.length];
                    int next = scratchBases.computeIfAbsent(site.method(), method -> method.maxLocals);
                    for (int i = 0; i < args.length; i++) { locals[i] = next; next += args[i].getSize(); }
                    if (next > 65535) throw new IllegalArgumentException("Local variable slot limit exceeded");
                    site.method().maxLocals = Math.max(site.method().maxLocals, next);
                    for (int i = args.length - 1; i >= 0; i--)
                        replacement.add(new VarInsnNode(args[i].getOpcode(ISTORE), locals[i]));
                    List<Type> newArgs = new ArrayList<>();
                    List<Object> constants = new ArrayList<>();
                    StringBuilder recipe = new StringBuilder();
                    int fragment = 0, slots = 0;
                    for (Concat.Part part : site.parts()) {
                        if (part instanceof Concat.Arg arg) {
                            Type type = args[arg.index()];
                            replacement.add(new VarInsnNode(type.getOpcode(ILOAD), locals[arg.index()]));
                            newArgs.add(type); slots += type.getSize(); recipe.append('\1');
                        } else if (part instanceof Concat.Text text) {
                            lookupSite(replacement, siteLayout.packedSite(source.id(), text.value(), site.ordinals()[fragment++]),
                                    text.value());
                            newArgs.add(Type.getType(String.class)); slots++; recipe.append('\1');
                        } else if (part instanceof Concat.Constant constant) {
                            recipe.append('\2'); constants.add(constant.value());
                        }
                    }
                    if (slots > 200) throw new IllegalArgumentException("StringConcatFactory argument slots " + slots + " exceed 200");
                    constants.add(0, recipe.toString());
                    replacement.add(new InvokeDynamicInsnNode(indy.name,
                            Type.getMethodDescriptor(Type.getReturnType(indy.desc), newArgs.toArray(Type[]::new)),
                            indy.bsm, constants.toArray()));
                }
                site.method().instructions.insertBefore(site.instruction(), replacement);
                site.method().instructions.remove(site.instruction());
            } catch (RuntimeException e) {
                throw new IOException("Rewrite failed at " + source.entryName() + " " + site.method().name +
                        site.method().desc + " instruction " + site.position() + ": " + e.getMessage(), e);
            }
        }
        try {
            // Existing branch targets and stack states are unchanged. Keeping frames avoids loading game dependencies.
            ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_MAXS);
            node.accept(new CheckClassAdapter(writer, true));
            return writer.toByteArray();
        } catch (MethodTooLargeException e) {
            throw new IOException("Method body exceeds 65535 bytes after rewrite: " + node.name + "." +
                    e.getMethodName() + e.getDescriptor() + "; sites " + sites.stream()
                    .filter(s -> s.method().name.equals(e.getMethodName()) && s.method().desc.equals(e.getDescriptor()))
                    .map(s -> Integer.toString(s.position())).toList(), e);
        } catch (RuntimeException e) { throw new IOException("Invalid rewritten bytecode in " + node.name + ": " + e.getMessage(), e); }
    }
    private static void lookup(InsnList out, String id, String key, int ordinal) {
        out.add(new LdcInsnNode(id));
        out.add(new LdcInsnNode(key));
        if (ordinal <= 5) out.add(new InsnNode(ICONST_0 + ordinal));
        else if (ordinal <= Byte.MAX_VALUE) out.add(new IntInsnNode(BIPUSH, ordinal));
        else out.add(new LdcInsnNode(ordinal));
        out.add(new MethodInsnNode(INVOKESTATIC, RUNTIME, "lookup", LOOKUP, false));
    }

    private static void lookupSite(InsnList out, long packedSite, String key) {
        out.add(new LdcInsnNode(packedSite));
        out.add(new LdcInsnNode(key));
        out.add(new MethodInsnNode(INVOKESTATIC, RUNTIME, "lookupSite", LOOKUP_SITE, false));
    }
}
