package io.github.nanoforged.i18nhook.tools;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;
import java.util.Locale;
import java.util.TreeMap;
import java.util.zip.*;

final class IO {
    static final Gson JSON = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().serializeNulls().create();
    static byte[] json(Object object) {
        String raw = JSON.toJson(object);
        StringBuilder escaped = new StringBuilder(raw.length());
        // Preserve every JVM UTF-16 code unit even when it is not valid Unicode.
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (Character.isSurrogate(c)) escaped.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
            else escaped.append(c);
        }
        return escaped.append('\n').toString().getBytes(StandardCharsets.UTF_8);
    }
    static <T> T read(Path path, Class<T> type) throws IOException {
        try (Reader in = Files.newBufferedReader(path, StandardCharsets.UTF_8)) { return JSON.fromJson(in, type); }
    }
    static MessageDigest sha256() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
    }
    static String sha(byte[] data) {
        return HexFormat.of().formatHex(sha256().digest(data));
    }
    static String sha(Path file) throws IOException {
        MessageDigest digest = sha256();
        try (var input = new DigestInputStream(Files.newInputStream(file), digest)) {
            input.transferTo(OutputStream.nullOutputStream());
        }
        return HexFormat.of().formatHex(digest.digest());
    }
    static void atomic(Path path, byte[] data) throws IOException {
        atomic(path, tmp -> Files.write(tmp, data));
    }
    @FunctionalInterface
    interface TempWriter {
        void write(Path temp) throws IOException;
    }
    static void atomic(Path path, TempWriter writer) throws IOException {
        Files.createDirectories(path.toAbsolutePath().getParent());
        Path tmp = Files.createTempFile(path.toAbsolutePath().getParent(), ".i18nhook-", ".tmp");
        try {
            writer.write(tmp);
            Files.move(tmp, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally { Files.deleteIfExists(tmp); }
    }
    static TreeMap<String, byte[]> jar(Path path) throws IOException {
        TreeMap<String, byte[]> files = new TreeMap<>();
        try (ZipInputStream in = new ZipInputStream(Files.newInputStream(path))) {
            for (ZipEntry entry; (entry = in.getNextEntry()) != null;) {
                if (!entry.isDirectory() && files.put(entry.getName(), in.readAllBytes()) != null)
                    throw new IOException("Duplicate JAR entry: " + entry.getName());
            }
        }
        return files;
    }
    static byte[] jar(Map<String, byte[]> files) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        writeJar(bytes, new TreeMap<>(files));
        return bytes.toByteArray();
    }
    static void writeJar(OutputStream destination, java.util.SortedMap<String, byte[]> files) throws IOException {
        try (ZipOutputStream out = new ZipOutputStream(destination)) {
            for (var file : files.entrySet()) {
                ZipEntry entry = new ZipEntry(file.getKey());
                entry.setTimeLocal(java.time.LocalDateTime.of(1980, 1, 1, 0, 0));
                out.putNextEntry(entry);
                out.write(file.getValue());
                out.closeEntry();
            }
        }
    }
    static Path within(Path root, String relative) throws IOException {
        Path path = root.resolve(relative).normalize();
        if (!path.startsWith(root.normalize()) || Path.of(relative).isAbsolute())
            throw new IOException("Path outside project: " + relative);
        return path;
    }
}
