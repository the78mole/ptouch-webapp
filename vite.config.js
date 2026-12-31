import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

/**
 * Put the script and stylesheet into the HTML file itself. Browsers refuse to
 * load modules from file://, but run them when they are part of the page.
 */
const inlineAssets = {
  name: "inline-assets",
  generateBundle: {
    order: "post", // after Vite has finished the script
    handler(_options, bundle) {
      const html = bundle["index.html"];
      for (const [file, output] of Object.entries(bundle)) {
        if (output === html) continue;
        const isScript = output.type === "chunk";
        const tag = isScript
          ? /<script type="module"[^>]*><\/script>/
          : /<link rel="stylesheet"[^>]*>/;
        if (!tag.test(html.source) || !(isScript || file.endsWith(".css")))
          this.error(`Cannot put ${file} into the HTML file`);
        const content = isScript
          ? `<script type="module">${output.code
              .replaceAll("</script", "<\\/script")
              .replaceAll("<!--", "\\x3C!--")}</script>`
          : `<style>${output.source}</style>`;
        // A function, so that "$&" and the like in the code stay as they are.
        html.source = html.source.replace(tag, () => content);
        delete bundle[file];
      }
      html.fileName = "ptouch-webapp.html";
    },
  },
};

// "vite build --mode single" builds the whole app as one HTML file that is
// opened directly in the browser, without a server.
export default defineConfig(({ mode }) => ({
  // Restrict Vite's file watching to src/ only — avoids inotify exhaustion
  // from watching node_modules/ and other large directories at the project root.
  root: "src",

  // Use '/ptouch-webapp/' as the base path when deployed to GitHub Pages
  // (https://the78mole.github.io/ptouch-webapp/).
  // In development (npm run dev) Vite serves from '/' automatically.
  base: "/ptouch-webapp/",
  plugins: [tailwindcss(), mode === "single" && inlineAssets],
  build: {
    target: "es2022",
    // Output relative to project root, not src/
    outDir: mode === "single" ? "../dist-single" : "../dist",
    emptyOutDir: true,
    ...(mode === "single" && {
      rolldownOptions: { output: { codeSplitting: false } },
    }),
  },

  // Inject app version and build date at compile time.
  // Values come from env vars set by CI; local dev falls back to sensible defaults.
  define: {
    __APP_VERSION__: JSON.stringify(process.env.VITE_APP_VERSION ?? "vX.DEV"),
    __APP_BUILD_DATE__: JSON.stringify(
      process.env.VITE_APP_BUILD_DATE ??
        new Date().toISOString().slice(0, 16).replace("T", " "),
    ),
  },
}));
