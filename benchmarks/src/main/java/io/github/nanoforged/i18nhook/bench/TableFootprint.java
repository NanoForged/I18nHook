package io.github.nanoforged.i18nhook.bench;

import io.github.nanoforged.i18nhook.I18nHook;
import org.openjdk.jol.info.GraphLayout;
import java.lang.reflect.Field;

/** Run in a fresh JVM; reports the complete reachable table graphs, excluding the wire buffer. */
public final class TableFootprint {
    public static void main(String[] args) throws Exception {
        LookupBenchmark fixture = new LookupBenchmark();
        fixture.scenario = "defaultHit";
        fixture.setup();
        Field field = I18nHook.class.getDeclaredField("current");
        field.setAccessible(true);
        long immutable = GraphLayout.parseInstance(field.get(null)).totalSize();
        long baseline = GraphLayout.parseInstance(fixture.baseline).totalSize();
        System.out.println("metric,bytes");
        System.out.println("languagePack," + fixture.languagePack.length);
        System.out.println("immutableTable," + immutable);
        System.out.println("hashMapTable," + baseline);
        System.out.println("classes,2048");
        System.out.println("keys,65536");
        System.out.println("overrides,262144");
    }
}
