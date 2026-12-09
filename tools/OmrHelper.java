import com.sun.net.httpserver.HttpServer;
import com.sun.net.httpserver.HttpExchange;

import java.io.*;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;

/**
 * Kleiner lokaler OMR-Helfer (reines JDK, keine Abhängigkeiten).
 *
 *   Start (im Projekt-Stammverzeichnis):
 *     javac -d tools tools/OmrHelper.java
 *     java -cp tools OmrHelper            # lauscht auf 127.0.0.1:8766
 *
 *   Endpunkte:
 *     GET  /ping             -> {"ok":true}  (erreichbarkeits-Check der Web-App)
 *     POST /pdfpages?name=.. rohe PDF-Bytes  -> {"ok":true,"pages":N}  (Seitenanzahl)
 *     POST /omr?name=DATEI[&pages=1,3]
 *                            rohe Dateibytes -> {"ok":true,"pages":[{"name":..,"musicxml":..}]}
 *                            pages = 1-basierte Seitenauswahl (nur für PDF;
 *                            ohne Angabe: alle Seiten)
 *
 *   Ablauf: Bild/PDF temporär speichern -> bei PDF mit pdftoppm rastern
 *   (poppler) -> Audiveris -batch -> .mxl (ZIP mit MusicXML) einsammeln
 *   -> als JSON mit MusicXML-Text zurückgeben.
 *
 *   Umgebungsvariablen:
 *     OMR_PORT       (Standard 8766)
 *     AUDIVERIS_BIN  (Pfad zum Audiveris-Binary; ohne Angabe wird das
 *                    System automatisch erkannt: macOS tools/Audiveris.app
 *                    bzw. /Applications, Windows %ProgramFiles%\Audiveris\
 *                    Audiveris.exe bzw. PATH (scoop), Linux PATH bzw.
 *                    /opt/audiveris/bin/Audiveris (deb) bzw. Flatpak)
 *
 *   Lizenz-Hinweis: Audiveris (AGPL-3.0, github.com/Audiveris/audiveris)
 *   wird hier nur als separates lokales Programm per Kommandozeile aufgerufen
 *   (Kommunikation über Dateien: Bild rein -> MusicXML raus). Kein
 *   Audiveris-Code wird eingebunden; pdftoppm (poppler, GPL) arbeitet
 *   ebenso nur als externes CLI-Tool. Downloads nur von den offiziellen
 *   GitHub-Releases (audiveris.com/.net sind Phishing-Seiten).
 */
public class OmrHelper {

    static final int PORT = Integer.parseInt(System.getenv().getOrDefault("OMR_PORT", "8766"));

    /** Aufgelöster Audiveris-Aufruf (mehrere Token, z. B. Flatpak); in main() gesetzt. */
    static String[] AUDIVERIS;

    public static void main(String[] args) throws Exception {
        AUDIVERIS = detectAudiveris();
        if (AUDIVERIS == null) {
            System.err.println("Audiveris wurde nicht gefunden. Installation (siehe tools/README.md):");
            System.err.println(installHint());
            System.exit(1);
        }
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", PORT), 0);
        server.createContext("/ping", (ex) -> {
            cors(ex);
            if ("OPTIONS".equals(ex.getRequestMethod())) { ex.sendResponseHeaders(204, -1); ex.close(); return; }
            send(ex, 200, "{\"ok\":true}");
        });
        server.createContext("/omr", (ex) -> handleOmr(ex));
        server.createContext("/pdfpages", (ex) -> handlePdfPages(ex));
        server.setExecutor(null);
        server.start();
        System.out.println("OMR-Helfer lauscht auf http://127.0.0.1:" + PORT + "/omr");
        System.out.println("Audiveris: " + String.join(" ", AUDIVERIS));
    }

    /** OS-Erkennung: AUDIVERIS_BIN > systemtypische Pfade > PATH (siehe Header). */
    static String[] detectAudiveris() {
        String env = System.getenv("AUDIVERIS_BIN");
        if (env != null && !env.isBlank()) return new String[]{ env.trim() };
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        if (os.contains("mac") || os.contains("darwin")) {
            for (String c : new String[]{
                    "tools/Audiveris.app/Contents/MacOS/Audiveris",
                    "/Applications/Audiveris.app/Contents/MacOS/Audiveris" }) {
                if (Files.isExecutable(Paths.get(c))) return new String[]{ c };
            }
        } else if (os.contains("win")) {
            List<String> cands = new ArrayList<>();
            cands.add("tools/Audiveris/Audiveris.exe"); // portable Entpackung in tools/
            for (String key : new String[]{ "ProgramFiles", "ProgramFiles(x86)" }) {
                String pf = System.getenv(key);
                if (pf != null) cands.add(Paths.get(pf, "Audiveris", "Audiveris.exe").toString());
            }
            for (String c : cands) {
                if (Files.isRegularFile(Paths.get(c))) return new String[]{ c };
            }
            String p = findOnPath("Audiveris.exe"); // z. B. Scoop-Shim
            if (p != null) return new String[]{ p };
        } else {
            String p = findOnPath("audiveris"); // PATH (deb-Launcher o. ä.)
            if (p != null) return new String[]{ p };
            if (Files.isExecutable(Paths.get("/opt/audiveris/bin/Audiveris"))) // deb-Installation
                return new String[]{ "/opt/audiveris/bin/Audiveris" };
            if (findOnPath("flatpak") != null) // Flathub-Paket
                return new String[]{ "flatpak", "run", "org.audiveris.audiveris" };
        }
        return null;
    }

    /** Installations-Hinweis für das erkannte Betriebssystem. */
    static String installHint() {
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        if (os.contains("mac") || os.contains("darwin")) {
            return "  DMG (arm64: Audiveris-5.11.0-macosx-arm64.dmg) von\n"
                 + "  https://github.com/Audiveris/audiveris/releases laden, nach tools/ kopieren,\n"
                 + "  xattr -dr com.apple.quarantine tools/Audiveris.app";
        }
        if (os.contains("win")) {
            return "  MSI-Installer (Audiveris-5.11.0-windows-x86_64.msi) von\n"
                 + "  https://github.com/Audiveris/audiveris/releases laden und ausführen\n"
                 + "  (oder: winget install Audiveris / scoop install audiveris);\n"
                 + "  außerdem poppler (pdftoppm/pdfinfo) in den PATH legen";
        }
        return "  deb (Audiveris-5.11.0-ubuntu24.04-x86_64.deb) von\n"
             + "  https://github.com/Audiveris/audiveris/releases laden:\n"
             + "  sudo apt install ./Audiveris-*.deb   (oder: flatpak install flathub org.audiveris.audiveris)\n"
             + "  außerdem poppler-utils installieren: sudo apt install poppler-utils";
    }

    /** Erstes Vorkommen von name in den PATH-Verzeichnissen. */
    static String findOnPath(String name) {
        String path = System.getenv("PATH");
        if (path == null) return null;
        for (String dir : path.split(File.pathSeparator)) {
            if (dir.isEmpty()) continue;
            Path p = Paths.get(dir, name);
            if (Files.isRegularFile(p)) return p.toString();
        }
        return null;
    }

    static void cors(HttpExchange ex) {
        ex.getResponseHeaders().set("Access-Control-Allow-Origin", "*");
        ex.getResponseHeaders().set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        ex.getResponseHeaders().set("Access-Control-Allow-Headers", "*");
    }

    static void send(HttpExchange ex, int code, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(code, b.length);
        try (OutputStream os = ex.getResponseBody()) { os.write(b); }
    }

    /** Query-Parameterparsen: name + optional pages=1,3 (1-basiert). */
    static String[] parseQuery(String query) {
        String name = "upload.png";
        String pages = null;
        for (String kv : query.split("&")) {
            String[] p = kv.split("=", 2);
            if (p.length != 2) continue;
            if (p[0].equals("name")) name = URLDecoder.decode(p[1], StandardCharsets.UTF_8);
            if (p[0].equals("pages")) pages = URLDecoder.decode(p[1], StandardCharsets.UTF_8);
        }
        return new String[]{ name, pages };
    }

    static void handleOmr(HttpExchange ex) throws IOException {
        cors(ex);
        if ("OPTIONS".equals(ex.getRequestMethod())) { ex.sendResponseHeaders(204, -1); ex.close(); return; }
        if (!"POST".equals(ex.getRequestMethod())) { send(ex, 405, "{\"ok\":false,\"error\":\"POST erwartet\"}"); return; }
        try {
            String query = ex.getRequestURI().getQuery() == null ? "" : ex.getRequestURI().getQuery();
            String[] qp = parseQuery(query);
            String name = qp[0];
            Set<Integer> pageSel = new LinkedHashSet<>();
            if (qp[1] != null && !qp[1].isBlank()) {
                for (String part : qp[1].split(",")) {
                    part = part.trim();
                    if (part.matches("\\d+")) pageSel.add(Integer.parseInt(part));
                }
            }
            byte[] data = ex.getRequestBody().readAllBytes();
            if (data.length == 0) { send(ex, 400, "{\"ok\":false,\"error\":\"leerer Request\"}"); return; }

            Path dir = Files.createTempDirectory("omr-");
            Path src = dir.resolve(sanitize(name));
            Files.write(src, data);

            List<Path> musicXmls = new ArrayList<>();
            String ext = name.toLowerCase();
            if (ext.endsWith(".pdf")) {
                // PDF pro Seite rastern (pdftoppm via poppler), dann je Seite OMR.
                // Eigener Ausgabe-Ordner pro Seite, sonst listet jeder Lauf auch
                // die Ergebnisse der vorherigen Seiten mit.
                List<Path> pages = rasterizePdf(src, dir);
                if (pages.isEmpty()) { send(ex, 500, "{\"ok\":false,\"error\":\"pdftoppm erzeugte keine Seiten\"}"); return; }
                // Seitenauswahl anwenden (1-basiert); ungültige Auswahl -> Fehler
                if (!pageSel.isEmpty()) {
                    List<Path> filtered = new ArrayList<>();
                    for (int i = 0; i < pages.size(); i++) {
                        if (pageSel.contains(i + 1)) filtered.add(pages.get(i));
                    }
                    if (filtered.isEmpty()) {
                        send(ex, 400, "{\"ok\":false,\"error\":\"Seitenauswahl außerhalb des PDF (1–"
                                + pages.size() + ")\"}");
                        return;
                    }
                    pages = filtered;
                }
                int pg = 0;
                for (Path page : pages) {
                    Path pageDir = Files.createTempDirectory(dir, "page-");
                    musicXmls.addAll(runAudiveris(page, pageDir));
                    pg++;
                }
            } else if (ext.endsWith(".png") || ext.endsWith(".jpg") || ext.endsWith(".jpeg")
                    || ext.endsWith(".gif") || ext.endsWith(".webp")) {
                musicXmls.addAll(runAudiveris(src, dir));
            } else {
                send(ex, 400, "{\"ok\":false,\"error\":\"Nur Bild oder PDF: " + escape(name) + "\"}");
                return;
            }

            if (musicXmls.isEmpty()) {
                send(ex, 500, "{\"ok\":false,\"error\":\"Audiveris lieferte kein MusicXML\"}");
                return;
            }
            StringBuilder sb = new StringBuilder("{\"ok\":true,\"pages\":[");
            int k = 0;
            for (Path mxl : musicXmls) {
                if (k++ > 0) sb.append(',');
                String xml = unzipMusicXml(mxl); // .mxl = ZIP mit .xml/.musicxml
                sb.append("{\"name\":\"").append(escape(mxl.getFileName().toString())).append("\",");
                sb.append("\"musicxml\":\"").append(escape(xml)).append("\"}");
            }
            sb.append("]}");
            send(ex, 200, sb.toString());
        } catch (Exception e) {
            send(ex, 500, "{\"ok\":false,\"error\":\"" + escape(String.valueOf(e.getMessage())) + "\"}");
        } finally {
            ex.close();
        }
    }

    /** PDF-Seitenanzahl via pdfinfo (poppler); Body = rohe PDF-Bytes. */
    static void handlePdfPages(HttpExchange ex) throws IOException {
        cors(ex);
        if ("OPTIONS".equals(ex.getRequestMethod())) { ex.sendResponseHeaders(204, -1); ex.close(); return; }
        if (!"POST".equals(ex.getRequestMethod())) { send(ex, 405, "{\"ok\":false,\"error\":\"POST erwartet\"}"); return; }
        try {
            String query = ex.getRequestURI().getQuery() == null ? "" : ex.getRequestURI().getQuery();
            String name = parseQuery(query)[0];
            byte[] data = ex.getRequestBody().readAllBytes();
            if (data.length == 0) { send(ex, 400, "{\"ok\":false,\"error\":\"leerer Request\"}"); return; }
            Path dir = Files.createTempDirectory("omr-info-");
            Path src = dir.resolve(sanitize(name));
            Files.write(src, data);
            ProcessBuilder pb = new ProcessBuilder("pdfinfo", src.toString());
            pb.redirectErrorStream(true);
            Process p = pb.start();
            String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            if (!p.waitFor(30, TimeUnit.SECONDS)) { p.destroyForcibly(); }
            int pages = -1;
            for (String line : out.split("\n")) {
                if (line.startsWith("Pages:")) {
                    pages = Integer.parseInt(line.substring(6).trim());
                    break;
                }
            }
            if (pages < 1) { send(ex, 500, "{\"ok\":false,\"error\":\"pdfinfo: keine Seitenzahl\"}"); return; }
            send(ex, 200, "{\"ok\":true,\"pages\":" + pages + "}");
        } catch (Exception e) {
            send(ex, 500, "{\"ok\":false,\"error\":\"" + escape(String.valueOf(e.getMessage())) + "\"}");
        } finally {
            ex.close();
        }
    }

    static String sanitize(String name) {
        String s = name.replaceAll("[^A-Za-z0-9._-]", "_");
        return s.isEmpty() ? "upload.png" : s;
    }

    static List<Path> rasterizePdf(Path pdf, Path dir) throws Exception {
        List<Path> out = new ArrayList<>();
        ProcessBuilder pb = new ProcessBuilder("pdftoppm", "-png", "-r", "200",
                pdf.toString(), dir.resolve("page").toString());
        pb.redirectErrorStream(false);
        Process p = pb.start();
        p.getInputStream().close();
        p.getErrorStream().close();
        if (!p.waitFor(120, TimeUnit.SECONDS)) { p.destroyForcibly(); return out; }
        if (p.exitValue() != 0) return out;
        try (var s = Files.list(dir)) {
            // numerisch sortieren (lexikalisch würde page-10 vor page-2 kommen)
            s.filter(f -> f.getFileName().toString().matches("page-?\\d+\\.png"))
                    .sorted(Comparator.comparingInt(f -> {
                        var m = f.getFileName().toString().replaceAll("\\D+", "");
                        return m.isEmpty() ? 0 : Integer.parseInt(m);
                    }))
                    .forEach(out::add);
        }
        return out;
    }

    static List<Path> runAudiveris(Path input, Path outDir) throws Exception {
        List<Path> result = new ArrayList<>();
        // AUDIVERIS ist ein Token-Array (z. B. Flatpak: flatpak run org.audiveris.audiveris)
        List<String> cmd = new ArrayList<>(Arrays.asList(AUDIVERIS));
        cmd.add("-batch"); cmd.add(input.toString());
        cmd.add("-export"); cmd.add("musicxml"); cmd.add("-output"); cmd.add(outDir.toString());
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.redirectErrorStream(true);
        Process p = pb.start();
        // Ausgabe konsumieren (sonst kann der Prozess blockieren); Exit-Code ist
        // unzuverlässig (CLI meldet Fail auch bei erfolgreichem Export) -> Dateien zählen
        byte[] buf = new byte[8192];
        try (InputStream is = p.getInputStream()) { while (is.read(buf) > 0) { /* drain */ } }
        if (!p.waitFor(600, TimeUnit.SECONDS)) { p.destroyForcibly(); return result; }
        try (var s = Files.list(outDir)) {
            s.filter(f -> f.getFileName().toString().endsWith(".mxl")
                    || f.getFileName().toString().endsWith(".musicxml"))
                    .sorted(Comparator.comparing(f -> f.getFileName().toString()))
                    .forEach(result::add);
        }
        return result;
    }

    /** .mxl (ZIP) → MusicXML-Text; reiner Text goes through unchanged. */
    static String unzipMusicXml(Path file) throws IOException {
        String fn = file.getFileName().toString().toLowerCase();
        if (!fn.endsWith(".mxl") && !fn.endsWith(".zip")) {
            try { return Files.readString(file, StandardCharsets.UTF_8); }
            catch (Exception e) { return ""; }
        }
        try (java.util.zip.ZipFile zip = new java.util.zip.ZipFile(file.toFile())) {
            Enumeration<? extends java.util.zip.ZipEntry> en = zip.entries();
            while (en.hasMoreElements()) {
                java.util.zip.ZipEntry e = en.nextElement();
                String n = e.getName().toLowerCase();
                if (n.endsWith(".musicxml") || n.endsWith(".xml")) {
                    try (InputStream is = zip.getInputStream(e)) {
                        return new String(is.readAllBytes(), StandardCharsets.UTF_8);
                    }
                }
            }
        }
        return "";
    }

    static String escape(String s) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        return sb.toString();
    }
}
