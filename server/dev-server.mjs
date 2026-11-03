import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDirectory = path.join(projectRoot, "public");
const environmentFile = path.join(projectRoot, ".env");
const port = Number(process.env.PORT) || 3000;

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function parseEnvironmentFile(contents) {
  const variables = {};

  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || line.trim().startsWith("#")) continue;

    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    variables[match[1]] = value;
  }

  return variables;
}

async function readEnvironment() {
  try {
    return parseEnvironmentFile(await readFile(environmentFile, "utf8"));
  } catch {
    return {};
  }
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(data));
}

function normaliseSupabaseProjectUrl(url) {
  return url.trim().replace(/\/rest\/v1\/?$/i, "").replace(/\/$/, "");
}

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);

  if (requestUrl.pathname === "/api/supabase-config") {
    const environment = await readEnvironment();
    const key = environment.SUPABASE_PUBLISHABLE_KEY || environment.SUPABASE_ANON_KEY;
    const projectUrl = environment.SUPABASE_URL && normaliseSupabaseProjectUrl(environment.SUPABASE_URL);
    const allowedAdminEmail = environment.SUPABASE_ALLOWED_ADMIN_EMAIL?.trim().toLowerCase();

    if (!projectUrl || !key || !allowedAdminEmail) {
      sendJson(response, 503, { error: "Supabase URL, browser key, or allowed admin email is not configured." });
      return;
    }

    sendJson(response, 200, { url: projectUrl, key, allowedAdminEmail });
    return;
  }

  const requestedPath = decodeURIComponent(requestUrl.pathname === "/" ? "/Login.html" : requestUrl.pathname);
  const relativePath = requestedPath.replace(/^[/\\]+/, "");
  const filePath = path.resolve(publicDirectory, relativePath);
  const pathFromPublicDirectory = path.relative(publicDirectory, filePath);

  if (pathFromPublicDirectory.startsWith("..") || path.isAbsolute(pathFromPublicDirectory)) {
    response.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const fileStats = await stat(filePath);
    if (!fileStats.isFile()) throw new Error("Not a file");

    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
    });
    response.end(await readFile(filePath));
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Project available at http://127.0.0.1:${port}`);
});
