package io.github.nanoforged.i18nhook.tools;

import picocli.CommandLine;
import picocli.CommandLine.*;
import java.nio.file.Path;
import java.util.concurrent.Callable;

@Command(name = "i18nhook", mixinStandardHelpOptions = true, version = "I18nHook 0.1.0",
        description = "Extract stable string catalogs and instrument JVM JARs.",
        subcommands = {Main.Extract.class, Main.Instrument.class, HelpCommand.class})
public final class Main implements Runnable {
    @Spec CommandLine.Model.CommandSpec spec;
    @Override public void run() { spec.commandLine().usage(System.out); }

    public static CommandLine commandLine() {
        return new CommandLine(new Main()).setExecutionExceptionHandler((error, command, parsed) -> {
            command.getErr().println("i18nhook: " + error.getMessage());
            return 1;
        });
    }
    public static void main(String[] args) { System.exit(commandLine().execute(args)); }

    static class InputOptions {
        @Option(names = {"-i", "--input"}, required = true, description = "Original input JAR.")
        Path input;
        @Option(names = {"-p", "--project"}, required = true, description = "JSON project directory.")
        Path project;
    }
    @Command(name = "extract", mixinStandardHelpOptions = true,
            description = "Extract source strings, fingerprints and migration metadata.")
    static final class Extract implements Callable<Integer> {
        @Mixin InputOptions files;
        @Option(names = {"-n", "--namespace"}, required = true,
                description = "Stable product namespace; keep unchanged across versions.")
        String namespace;
        @Override public Integer call() throws Exception {
            var manifest = new Extractor().extract(files.input, files.project, namespace);
            System.out.println("Extracted " + manifest.classes().size() + " classes; project " + manifest.projectId());
            return 0;
        }
    }
    @Command(name = "instrument", mixinStandardHelpOptions = true,
            description = "Verify an extraction project and inject I18nHook.lookup calls.")
    static final class Instrument implements Callable<Integer> {
        @Mixin InputOptions files;
        @Option(names = {"-o", "--output"}, required = true, description = "Output instrumented JAR.")
        Path output;
        @Option(names = "--strip-signatures", description = "Explicitly remove signatures invalidated by rewriting.")
        boolean stripSignatures;
        @Override public Integer call() throws Exception {
            new Instrumenter().instrument(files.input, files.project, output, stripSignatures);
            System.out.println("Instrumented JAR: " + output);
            return 0;
        }
    }
}
