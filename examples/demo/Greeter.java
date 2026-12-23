public final class Greeter {
    public static String greet(String name) { return "Hello, " + name + "!"; }
    public static String accept() { return "Accept"; }
    public static String anotherAccept() { return "Accept"; }
    public static void main(String[] args) {
        System.out.println(greet("Ada"));
        System.out.println(accept());
        System.out.println(anotherAccept());
    }
}
