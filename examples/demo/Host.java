import io.github.nanoforged.i18nhook.I18nHook;
import java.nio.file.Files;
import java.nio.file.Path;

public final class Host {
    public static void main(String[] args) throws Exception {
        try (var input = Files.newInputStream(Path.of(args[0]))) { I18nHook.load(input); }
        Greeter.main(new String[0]);
        I18nHook.reset();
    }
}
