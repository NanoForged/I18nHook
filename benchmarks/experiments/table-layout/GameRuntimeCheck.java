import java.lang.instrument.*;
import java.lang.reflect.Method;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;

/** Passive class-byte witness, plus three checks against NanoForge's configured smoke pack. */
public final class GameRuntimeCheck {
    public static void premain(String arguments, Instrumentation instrumentation) throws Exception {
        Properties config = new Properties();
        try (var input = Files.newBufferedReader(Path.of(arguments))) { config.load(input); }
        AtomicReference<String> runtimeSha = new AtomicReference<>();
        instrumentation.addTransformer(new ClassFileTransformer() {
            @Override public byte[] transform(ClassLoader loader, String name, Class<?> redefining,
                    ProtectionDomain domain, byte[] bytes) {
                if ("io/github/nanoforged/i18nhook/I18nHook".equals(name)) {
                    try {
                        runtimeSha.set(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)));
                        System.out.println("[hook-layout-check] Runtime SHA-256=" + runtimeSha.get());
                    } catch (GeneralSecurityException e) { throw new AssertionError(e); }
                }
                return null;
            }
        });
        Thread checker = new Thread(() -> {
            Properties result = new Properties();
            try {
                long deadline = System.nanoTime() + 85_000_000_000L;
                while (System.nanoTime() < deadline) {
                    for (Class<?> type : instrumentation.getAllLoadedClasses()) {
                        if (!type.getName().equals("io.github.nanoforged.i18nhook.I18nHook")) continue;
                        Method lookup = type.getMethod("lookup", String.class, String.class, int.class);
                        int passed = 0;
                        for (String key : List.of("New Game", "Settings", "Quit")) {
                            if ((key + " [HOOK]").equals(lookup.invoke(null, config.getProperty("classId"), key, 0))) {
                                passed++;
                            }
                        }
                        if (passed == 3) {
                            result.setProperty("checks", "3");
                            result.setProperty("runtimeSha256", runtimeSha.get());
                            result.setProperty("expectedRuntimeBytes", Boolean.toString(
                                config.getProperty("expectedSha256").equals(runtimeSha.get())));
                            result.setProperty("loader", String.valueOf(type.getClassLoader()));
                            result.setProperty("failures", "0");
                            try (var writer = Files.newBufferedWriter(Path.of(config.getProperty("result")))) {
                                result.store(writer, "Observed game-loader Runtime and smoke translations");
                            }
                            System.out.println("[hook-layout-check] All three configured translations passed");
                            return;
                        }
                    }
                    Thread.sleep(250);
                }
                throw new AssertionError("Configured smoke translations did not become visible");
            } catch (Throwable failure) {
                failure.printStackTrace();
                result.setProperty("failures", "1");
                result.setProperty("message", failure.toString());
                try (var writer = Files.newBufferedWriter(Path.of(config.getProperty("result")))) {
                    result.store(writer, "Game Runtime check failed");
                } catch (Exception writeFailure) { writeFailure.printStackTrace(); }
            }
        }, "hook-layout-correctness");
        checker.setDaemon(true);
        checker.start();
    }
}
