import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { setupVite, serveStatic, log } from "./vite";
import dotenv from "dotenv";

// Load environment variables from .env file
dotenv.config();

// Log the API key status (without revealing the actual keys)
console.log("GEMINI_API_KEY status:", process.env.GEMINI_API_KEY ? "Provided ✓" : "Missing ✗");
console.log("ASSEMBLYAI_API_KEY status:", process.env.ASSEMBLYAI_API_KEY ? "Provided ✓" : "Missing ✗");

const app = express();
app.disable("x-powered-by");
// How many proxies are in front of the server, so that the limits count
// visitors and not the proxy.
app.set("trust proxy", Number(process.env.TRUST_PROXY) || 0);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      // Never the answer itself: chats and transcripts are private.
      log(`${req.method} ${path} ${res.statusCode} in ${duration}ms`);
    }
  });

  next();
});

(async () => {
  const server = await registerRoutes(app);

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.code === "LIMIT_FILE_SIZE" ? 413 : err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    const error =
      status === 413 ? "That is too large." : status < 500 ? "The request could not be read." : "Internal Server Error";
    res.status(status).json({ error });
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (app.get("env") === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT) || 5000;
  // While developing, only this computer can open the app. Vite's development
  // server is not made to be reached by others.
  const host = process.env.HOST || (app.get("env") === "development" && !process.env.REPL_ID ? "127.0.0.1" : "0.0.0.0");
  server.listen({
    port,
    host,
    // Windows and macOS refuse to start with this
    reusePort: process.platform === "linux",
  }, () => {
    log(`serving on http://${host === "0.0.0.0" ? "localhost" : host}:${port}`);
  });
})();
