package io.github.nanoforged.i18nhook.tools;

import org.objectweb.asm.Type;
import org.objectweb.asm.tree.InvokeDynamicInsnNode;
import java.util.ArrayList;
import java.util.List;

final class Concat {
    sealed interface Part permits Text, Arg, Constant {}
    record Text(String value) implements Part {}
    record Arg(int index) implements Part {}
    record Constant(Object value) implements Part {}
    static boolean matches(InvokeDynamicInsnNode node) {
        return node.bsm.getOwner().equals("java/lang/invoke/StringConcatFactory")
                && node.bsm.getName().equals("makeConcatWithConstants");
    }
    static List<Part> parse(InvokeDynamicInsnNode node) {
        if (node.bsmArgs.length == 0 || !(node.bsmArgs[0] instanceof String recipe))
            throw new IllegalArgumentException("Missing concat recipe");
        List<Part> result = new ArrayList<>();
        StringBuilder text = new StringBuilder();
        int arg = 0, constant = 1;
        for (int i = 0; i < recipe.length(); i++) {
            char ch = recipe.charAt(i);
            if (ch == 1) {
                flush(result, text);
                result.add(new Arg(arg++));
            } else if (ch == 2) {
                if (constant >= node.bsmArgs.length) throw new IllegalArgumentException("Missing concat constant");
                Object value = node.bsmArgs[constant++];
                if (value instanceof String string) text.append(string);
                else {
                    flush(result, text);
                    result.add(new Constant(value));
                }
            } else text.append(ch);
        }
        flush(result, text);
        if (arg != Type.getArgumentTypes(node.desc).length || constant != node.bsmArgs.length)
            throw new IllegalArgumentException("Concat recipe argument count mismatch");
        return result;
    }
    private static void flush(List<Part> parts, StringBuilder text) {
        if (!text.isEmpty()) { parts.add(new Text(text.toString())); text.setLength(0); }
    }
}
