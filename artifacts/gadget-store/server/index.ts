// Production web server: serves the built storefront and forwards /api to the
// Express API over Railway's private network, so the browser sees one origin.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createProxyMiddleware } from "http-proxy-middleware";

const apiOrigin = process.env.API_ORIGIN;
if (!apiOrigin) throw new Error("API_ORIGIN is required, for example http://api.railway.internal:8080");

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const indexFile = path.join(publicDir, "index.html");
if (!existsSync(indexFile)) throw new Error("Build the storefront first: dist/public/index.html is missing");

const app = express();
app.disable("x-powered-by");

app.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

app.use(createProxyMiddleware({
  target: apiOrigin,
  pathFilter: (pathname) => pathname === "/api" || pathname.startsWith("/api/"),
  // Keep the public Host so the API (and the Clerk proxy) see the real domain.
  changeOrigin: false,
  on: {
    error: (error, _req, res) => {
      console.error("API request failed:", error.message);
      if ("writeHead" in res && !res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ error: "The store API is unavailable right now" }));
    },
  },
}));

app.use("/assets", express.static(path.join(publicDir, "assets"), {
  immutable: true,
  maxAge: "1y",
  fallthrough: false,
}));
app.use(express.static(publicDir, { index: false }));

// Client-side routes such as /admin/orders load the app.
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(indexFile);
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, (error) => {
  if (error) throw error;
  console.log(`Storefront listening on port ${port}, API at ${apiOrigin}`);
});
