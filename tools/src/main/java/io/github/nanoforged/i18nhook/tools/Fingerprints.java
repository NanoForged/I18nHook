package io.github.nanoforged.i18nhook.tools;

import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;
import org.objectweb.asm.util.Printer;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Pattern;

final class Fingerprints {
    private static final Pattern REFERENCE = Pattern.compile("L[^;]*;");

    private Fingerprints() {}
    /** Length-framed UTF-16 code units, preserving even unpaired JVM surrogates. */
    static String ordered(List<String> keys) {
        return HexFormat.of().formatHex(orderedDigest(keys));
    }
    private static byte[] orderedDigest(List<String> keys) {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            frame(out, Model.FINGERPRINT);
            out.writeInt(keys.size());
            Map<String, Integer> counts = new HashMap<>();
            for (String key : keys) {
                frame(out, key);
                int ordinal = counts.getOrDefault(key, 0);
                out.writeInt(ordinal);
                counts.put(key, ordinal + 1);
            }
            return IO.sha256().digest(bytes.toByteArray());
        } catch (IOException e) { throw new AssertionError(e); }
    }
    private static void frame(DataOutputStream out, String value) throws IOException {
        out.writeInt(value.length());
        out.writeChars(value);
    }
    static String shape(String descriptor) {
        return descriptor.indexOf('L') < 0 ? descriptor : REFERENCE.matcher(descriptor).replaceAll("L;");
    }
    static String instruction(AbstractInsnNode n, Map<LabelNode, Integer> labels) {
        int op = n.getOpcode();
        String base = op < 0 ? "" : Printer.OPCODES[op];
        if (n instanceof IntInsnNode i) return base + ":" + i.operand;
        if (n instanceof VarInsnNode v) return base + ":" + v.var;
        if (n instanceof TypeInsnNode t) return base + ":" + shape(t.desc.startsWith("[") ? t.desc : "L;");
        if (n instanceof FieldInsnNode f) return base + ":" + shape(f.desc);
        if (n instanceof MethodInsnNode m) return base + ":" + shape(m.desc) + ":" + m.itf;
        if (n instanceof InvokeDynamicInsnNode i) {
            StringBuilder result = new StringBuilder(base).append(':').append(shape(i.desc));
            result.append(':').append(constant(i.bsm));
            for (Object value : i.bsmArgs) result.append(':').append(constant(value));
            return result.toString();
        }
        if (n instanceof JumpInsnNode j) return base + ":" + labels.get(j.label);
        if (n instanceof LdcInsnNode l) return base + ":" + constant(l.cst);
        if (n instanceof IincInsnNode i) return base + ":" + i.var + ":" + i.incr;
        if (n instanceof TableSwitchInsnNode s) return base + ":" + s.min + ":" + s.max + ":" +
                labels.get(s.dflt) + ":" + s.labels.stream().map(labels::get).toList();
        if (n instanceof LookupSwitchInsnNode s) return base + ":" + s.keys + ":" +
                labels.get(s.dflt) + ":" + s.labels.stream().map(labels::get).toList();
        if (n instanceof MultiANewArrayInsnNode m) return base + ":" + shape(m.desc) + ":" + m.dims;
        return base;
    }
    static Map<LabelNode, Integer> labels(MethodNode method) {
        Map<LabelNode, Integer> labels = new IdentityHashMap<>();
        int position = 0;
        for (AbstractInsnNode n : method.instructions) {
            if (n instanceof LabelNode l) labels.put(l, position);
            if (n.getOpcode() >= 0) position++;
        }
        return labels;
    }
    private static String constant(Object value) {
        if (value instanceof String) return "text";
        if (value instanceof Type t) return "type:" + shape(t.getDescriptor());
        if (value instanceof Handle h) return "handle:" + h.getTag() + ":" + shape(h.getDesc()) + ":" + h.isInterface();
        if (value instanceof ConstantDynamic d) {
            StringBuilder s = new StringBuilder("dynamic:").append(shape(d.getDescriptor())).append(':')
                    .append(constant(d.getBootstrapMethod()));
            for (int i = 0; i < d.getBootstrapMethodArgumentCount(); i++) s.append(':').append(constant(d.getBootstrapMethodArgument(i)));
            return s.toString();
        }
        if (value instanceof Double d) return "double:" + Long.toHexString(Double.doubleToRawLongBits(d));
        if (value instanceof Float f) return "float:" + Integer.toHexString(Float.floatToRawIntBits(f));
        return value == null ? "null" : value.getClass().getSimpleName() + ":" + value;
    }
    static String structure(ClassNode node) {
        List<String> features = new ArrayList<>(List.of(Model.STRUCTURE, Integer.toString(node.access & 0xFFFF)));
        for (FieldNode f : node.fields) features.add("field:" + f.access + ":" + shape(f.desc) + ":" + constant(f.value));
        for (MethodNode m : node.methods) {
            features.add("method:" + m.access + ":" + shape(m.desc));
            Map<LabelNode, Integer> labels = labels(m);
            for (AbstractInsnNode n : m.instructions) if (n.getOpcode() >= 0) features.add(instruction(n, labels));
            for (TryCatchBlockNode t : m.tryCatchBlocks)
                features.add("catch:" + labels.get(t.start) + ":" + labels.get(t.end) + ":" + labels.get(t.handler) + ":" + (t.type == null ? "*" : "L;"));
        }
        return ordered(features);
    }
    static List<Long> minHash(Set<String> keys) {
        long[] values = new long[128];
        Arrays.fill(values, 0xFFFF_FFFFL);
        for (String key : keys) {
            var hash = java.nio.ByteBuffer.wrap(orderedDigest(List.of(key)));
            int a = hash.getInt(), b = hash.getInt() | 1;
            for (int i = 0; i < values.length; i++) {
                int x = a + b * (i + 1) + 0x6d2b79f5;
                x ^= x >>> 16; x *= 0x7feb352d; x ^= x >>> 15; x *= 0x846ca68b; x ^= x >>> 16;
                values[i] = Math.min(values[i], Integer.toUnsignedLong(x));
            }
        }
        return Arrays.stream(values).boxed().toList();
    }
}
