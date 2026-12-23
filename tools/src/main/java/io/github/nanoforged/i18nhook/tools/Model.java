package io.github.nanoforged.i18nhook.tools;

import java.util.List;

/** Version 1 on-disk contract. Fingerprint algorithm versions are independent of the JSON version. */
public final class Model {
    private Model() {}
    public static final String FINGERPRINT = "ordered-text-v1";
    public static final String STRUCTURE = "shape-v1";
    public record Manifest(int schemaVersion, String fingerprintAlgorithm, String structureAlgorithm,
                           String projectId, String namespace, String inputSha256, List<ClassRef> classes,
                           Capabilities capabilities) {}
    public record ClassRef(String id, String primaryFingerprint, String structuralDigest, String nameDigest,
                           String className, String source, String summary, String translationFile, int keyCount, int siteCount) {}
    public record Summary(String id, List<KeySummary> entries) {}
    public record KeySummary(String key, int count) {}
    public record Capabilities(List<String> supported, List<String> readOnly, int readOnlyCount) {}
    public record SourceClass(int schemaVersion, String id, String namespace, String primaryFingerprint,
                              String structuralDigest, String nameDigest, String className, String entryName,
                              String classSha256, List<Long> minHash, List<SourceEntry> entries,
                              List<Auxiliary> auxiliary) {}
    public record SourceEntry(String key, List<Occurrence> occurrences) {}
    public record Occurrence(int ordinal, String kind, String method, String descriptor, String methodShape,
                             int instruction, Integer line, int fragment, List<String> context) {}
    public record Auxiliary(String kind, String owner, String text) {}
}
