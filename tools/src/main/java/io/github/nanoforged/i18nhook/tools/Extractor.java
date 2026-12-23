package io.github.nanoforged.i18nhook.tools;

import org.objectweb.asm.ClassReader;
import org.objectweb.asm.tree.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import static io.github.nanoforged.i18nhook.tools.Model.*;

/** Standalone extraction API. Never mutates the input JAR or an existing project. */
public final class Extractor {
    public Manifest extract(Path jar, Path project, String namespace) throws IOException {
        if (namespace == null || !namespace.matches("[A-Za-z0-9._-]+"))
            throw new IOException("Provide a stable namespace containing letters, numbers, '.', '_' or '-'");
        if (Files.exists(project.resolve("project.json"))) throw new IOException("Project already exists: " + project);
        var files = IO.jar(jar);
        if (files.containsKey(Instrumenter.MARKER)) throw new IOException("Extract the original JAR, not an instrumented JAR");
        List<Scanned> scans = new ArrayList<>();
        for (var file : files.entrySet()) if (file.getKey().endsWith(".class")) {
            try { scans.add(scan(file.getKey(), file.getValue())); }
            catch (RuntimeException e) { throw new IOException("Cannot extract " + file.getKey() + ": " + e.getMessage(), e); }
        }
        scans.removeIf(s -> s.entries.isEmpty() && s.auxiliary.isEmpty());
        Map<String, Integer> primaryCounts = new HashMap<>();
        Map<String, Map<String, Integer>> structureCounts = new HashMap<>();
        for (Scanned scan : scans) {
            primaryCounts.merge(scan.primary, 1, Integer::sum);
            structureCounts.computeIfAbsent(scan.primary, ignored -> new HashMap<>())
                    .merge(scan.structure, 1, Integer::sum);
        }
        List<ClassRef> refs = new ArrayList<>();
        int auxiliaryCount = 0;
        for (Scanned scan : scans) {
            String id = namespace + ":" + scan.primary;
            if (primaryCounts.get(scan.primary) > 1) {
                id += ":" + scan.structure;
                if (structureCounts.get(scan.primary).get(scan.structure) > 1) id += ":" + scan.name;
            }
            String filename = IO.sha(id.getBytes(StandardCharsets.UTF_8)) + ".json";
            SourceClass source = new SourceClass(1, id, namespace, scan.primary, scan.structure, scan.name,
                    scan.className, scan.entryName, scan.checksum, scan.minHash, scan.entries, scan.auxiliary);
            IO.atomic(project.resolve("sources").resolve(filename), IO.json(source));
            IO.atomic(project.resolve("summaries").resolve(filename), IO.json(new Summary(id,
                    scan.entries.stream().map(e -> new KeySummary(e.key(), e.occurrences().size())).toList())));
            refs.add(new ClassRef(id, scan.primary, scan.structure, scan.name, scan.className,
                    "sources/" + filename, "summaries/" + filename, filename, scan.entries.size(), scan.ordered.size()));
            auxiliaryCount += scan.auxiliary.size();
        }
        refs.sort(Comparator.comparing(ClassRef::id));
        String inputHash = IO.sha(jar);
        String projectId = IO.sha((namespace + "\n" + FINGERPRINT + "\n" + inputHash).getBytes(StandardCharsets.UTF_8));
        Manifest manifest = new Manifest(1, FINGERPRINT, STRUCTURE, projectId, namespace, inputHash, refs,
                new Capabilities(List.of("ldc", "concat"), List.of("field", "annotation"), auxiliaryCount));
        IO.atomic(project.resolve("project.json"), IO.json(manifest));
        return manifest;
    }

    static final class Scanned {
        String className;
        String entryName, checksum, primary, structure, name;
        List<String> ordered = new ArrayList<>();
        List<SourceEntry> entries;
        List<Auxiliary> auxiliary = new ArrayList<>();
        List<Long> minHash;
    }

    // Only the rewriter keeps references to ASM nodes, and only for the class being rewritten.
    record Site(MethodNode method, AbstractInsnNode instruction, int position, List<Concat.Part> parts, int[] ordinals) {}

    static Scanned scan(String entryName, byte[] bytes) {
        ClassNode node = new ClassNode();
        new ClassReader(bytes).accept(node, 0);
        Scanned s = scanSites(node, null);
        s.entryName = entryName;
        s.className = node.name;
        s.checksum = IO.sha(bytes);
        s.structure = Fingerprints.structure(node);
        s.name = IO.sha(entryName.getBytes(StandardCharsets.UTF_8));
        return s;
    }

    static Scanned scanSites(ClassNode node, List<Site> sites) {
        Scanned s = new Scanned();
        LinkedHashMap<String, List<Occurrence>> entries = new LinkedHashMap<>();
        for (MethodNode method : node.methods) {
            Map<LabelNode, Integer> labels = Fingerprints.labels(method);
            List<AbstractInsnNode> real = new ArrayList<>();
            for (var n : method.instructions) if (n.getOpcode() >= 0) real.add(n);
            Integer line = null;
            int position = 0;
            for (AbstractInsnNode n : method.instructions) {
                if (n instanceof LineNumberNode l) line = l.line;
                if (n.getOpcode() < 0) continue;
                int index = position++;
                if (n instanceof LdcInsnNode ldc && ldc.cst instanceof String key) {
                    int ordinal = add(s, entries, key, "ldc", method, index, line, 0, context(real, labels, index));
                    if (sites != null) sites.add(new Site(method, n, index, List.of(), new int[]{ordinal}));
                } else if (n instanceof InvokeDynamicInsnNode indy && Concat.matches(indy)) {
                    var parts = Concat.parse(indy);
                    List<String> context = context(real, labels, index);
                    int[] ordinals = sites == null ? null : new int[parts.size()];
                    int fragment = 0;
                    for (var part : parts) if (part instanceof Concat.Text text) {
                        int ordinal = add(s, entries, text.value(), "concat", method, index, line, fragment, context);
                        if (sites != null) ordinals[fragment] = ordinal;
                        fragment++;
                    }
                    if (sites != null && fragment > 0) sites.add(new Site(method, n, index, parts, ordinals));
                }
            }
        }
        s.entries = entries.entrySet().stream().map(e -> new SourceEntry(e.getKey(), e.getValue())).toList();
        s.primary = Fingerprints.ordered(s.ordered);
        if (sites == null) {
            s.minHash = Fingerprints.minHash(entries.keySet());
            collectAuxiliary(s, node);
        }
        return s;
    }

    private static List<String> context(List<AbstractInsnNode> instructions, Map<LabelNode, Integer> labels, int position) {
        List<String> result = new ArrayList<>(5);
        int end = Math.min(instructions.size(), position + 3);
        for (int i = Math.max(0, position - 2); i < end; i++)
            result.add(Fingerprints.instruction(instructions.get(i), labels));
        return result;
    }

    private static void collectAuxiliary(Scanned s, ClassNode node) {
        for (MethodNode method : node.methods) {
            String owner = method.name + method.desc;
            annotations(s, method.visibleAnnotations, owner);
            annotations(s, method.invisibleAnnotations, owner);
            annotations(s, method.visibleTypeAnnotations, owner);
            annotations(s, method.invisibleTypeAnnotations, owner);
            annotations(s, method.visibleLocalVariableAnnotations, owner);
            annotations(s, method.invisibleLocalVariableAnnotations, owner);
            if (method.visibleParameterAnnotations != null)
                for (var list : method.visibleParameterAnnotations) annotations(s, list, owner);
            if (method.invisibleParameterAnnotations != null)
                for (var list : method.invisibleParameterAnnotations) annotations(s, list, owner);
            annotationValue(s, method.annotationDefault, owner);
            for (var insn : method.instructions) {
                annotations(s, insn.visibleTypeAnnotations, owner);
                annotations(s, insn.invisibleTypeAnnotations, owner);
            }
            for (var t : method.tryCatchBlocks) {
                annotations(s, t.visibleTypeAnnotations, owner);
                annotations(s, t.invisibleTypeAnnotations, owner);
            }
        }
        for (FieldNode field : node.fields) {
            if (field.value instanceof String text) s.auxiliary.add(new Auxiliary("field", field.name + ":" + field.desc, text));
            annotations(s, field.visibleAnnotations, field.name);
            annotations(s, field.invisibleAnnotations, field.name);
            annotations(s, field.visibleTypeAnnotations, field.name);
            annotations(s, field.invisibleTypeAnnotations, field.name);
        }
        annotations(s, node.visibleAnnotations, node.name);
        annotations(s, node.invisibleAnnotations, node.name);
        annotations(s, node.visibleTypeAnnotations, node.name);
        annotations(s, node.invisibleTypeAnnotations, node.name);
        if (node.recordComponents != null) for (var component : node.recordComponents) {
            annotations(s, component.visibleAnnotations, component.name);
            annotations(s, component.invisibleAnnotations, component.name);
            annotations(s, component.visibleTypeAnnotations, component.name);
            annotations(s, component.invisibleTypeAnnotations, component.name);
        }
    }

    private static int add(Scanned s, Map<String, List<Occurrence>> entries, String key, String kind,
                            MethodNode method, int position, Integer line, int fragment, List<String> context) {
        List<Occurrence> occurrences = entries.computeIfAbsent(key, ignored -> new ArrayList<>());
        occurrences.add(new Occurrence(occurrences.size(), kind, method.name, method.desc,
                Fingerprints.shape(method.desc), position, line, fragment, context));
        s.ordered.add(key);
        return occurrences.size() - 1;
    }
    private static void annotations(Scanned s, List<? extends AnnotationNode> nodes, String owner) {
        if (nodes != null) for (var n : nodes) {
            if (n.values != null) for (int i = 1; i < n.values.size(); i += 2) annotationValue(s, n.values.get(i), owner);
        }
    }
    private static void annotationValue(Scanned s, Object value, String owner) {
        if (value instanceof String text) s.auxiliary.add(new Auxiliary("annotation", owner, text));
        else if (value instanceof AnnotationNode n) annotations(s, List.of(n), owner);
        else if (value instanceof List<?> list) for (Object v : list) annotationValue(s, v, owner);
    }
}
