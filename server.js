// API de NubeBanc (nube pública). Node.js 18+.
// - Local: usa CSV en disco (backend/usuarios.csv)
// - Vercel: usa Upstash Redis si UPSTASH_REDIS_REST_URL está definido (si no, /tmp: no persiste)
"use strict";

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);

/* =================== Configuración =================== */
const PORT = Number(process.env.PORT) || 8080;
const INDEX_HTML = path.join(__dirname, "..", "frontend", "index.html");
const LEDGER_URL = (process.env.LEDGER_URL || "http://127.0.0.1:5001").replace(/\/+$/, "");
const LEDGER_TOKEN = process.env.LEDGER_TOKEN || "";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || (process.env.VERCEL ? "" : "*");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const MAX_BODY = 20_000;
const SESSION_MS = 30 * 60 * 1000;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX = 10;
const ON_VERCEL = Boolean(process.env.VERCEL);

if (ON_VERCEL && (!ALLOWED_ORIGIN || ALLOWED_ORIGIN === "*")) {
  throw new Error("Define ALLOWED_ORIGIN en producción (no puede ser '*')");
}
if (ON_VERCEL && !process.env.SESSION_SECRET) {
  throw new Error("Define SESSION_SECRET en producción (sin él las sesiones fallan entre instancias)");
}
if (ADMIN_TOKEN && ADMIN_TOKEN.length < 16) {
  throw new Error("ADMIN_TOKEN debe tener al menos 16 caracteres");
}

const USERS_CSV = process.env.USERS_CSV ||
  path.join(ON_VERCEL ? "/tmp" : __dirname, "usuarios.csv");
const CSV_HEADER = "id,correo,numero,salt,hash,fecha\n";

let USE_KV = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
);

const DEMO = { user: "demo", password: "demo123", nombre: "Demo" };

/* =================== Estado en memoria =================== */
const attempts = new Map();
let registros = Promise.resolve();
let usersCache = null;
let usersMtime = 0;

/* =================== Upstash Redis (opcional) =================== */
let redis = null;
if (USE_KV) {
  try {
    const { Redis } = require("@upstash/redis");
    redis = Redis.fromEnv();
    console.log("[api] Usando Upstash Redis para persistencia");
  } catch (e) {
    USE_KV = false;
    console.warn("[api] @upstash/redis no instalado, usando CSV local");
  }
}
const KV_KEY = "nubebanc:users";

/* =================== Utilidades =================== */
function log(...args) { console.log(new Date().toISOString(), "[api]", ...args); }
function logErr(...args) { console.error(new Date().toISOString(), "[api][err]", ...args); }

function send(res, status, body, extraHeaders) {
  const headers = Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > MAX_BODY) { partes.length = 0; return reject(new Error("grande")); }
      partes.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(partes).toString("utf8");
        const body = raw ? JSON.parse(raw) : {};
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("json");
        resolve(body);
      } catch { reject(new Error("json")); }
    });
    req.on("error", reject);
  });
}

/* =================== Seguridad =================== */
async function hashPassword(password, salt) {
  const useSalt = salt || crypto.randomBytes(16).toString("hex");
  const hash = (await scrypt(password, useSalt, 32)).toString("hex");
  return { salt: useSalt, hash };
}
async function verifyPassword(password, salt, expectedHash) {
  const { hash } = await hashPassword(password, salt);
  const a = Buffer.from(hash, "hex"), b = Buffer.from(String(expectedHash), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function mismoSecreto(a, b) {
  const h = (v) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

/* =================== Sesión stateless (HMAC) =================== */
function nuevoToken(user) {
  const payload = JSON.stringify({ u: user, exp: Date.now() + SESSION_MS });
  const b64 = Buffer.from(payload).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(b64).digest("base64url");
  return b64 + "." + sig;
}

function autenticado(req) {
  const h = req.headers.authorization || "";
  const t = h.startsWith("Bearer ") ? h.slice(7) : "";
  const [b64, sig] = t.split(".");
  if (!b64 || !sig) return null;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(b64).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
    if (p.exp < Date.now()) return null;
    return { user: p.u, exp: p.exp };
  } catch { return null; }
}

/* =================== Almacenamiento de usuarios =================== */
function ensureCsv() {
  if (USE_KV) return;
  if (!fs.existsSync(USERS_CSV)) {
    fs.writeFileSync(USERS_CSV, CSV_HEADER, { encoding: "utf8", mode: 0o600 });
    log("CSV creado:", USERS_CSV);
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c !== "\r") field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function escapeCsv(v) {
  const s = String(v == null ? "" : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function readUsers() {
  if (USE_KV) {
    const raw = await redis.hgetall(KV_KEY);
    if (!raw) return [];
    return Object.values(raw).map((v) => (typeof v === "string" ? JSON.parse(v) : v));
  }
  ensureCsv();
  const stat = fs.statSync(USERS_CSV);
  if (usersCache && stat.mtimeMs === usersMtime) return usersCache;
  const raw = fs.readFileSync(USERS_CSV, "utf8");
  const rows = parseCsv(raw);
  if (!rows.length) { usersCache = []; usersMtime = stat.mtimeMs; return usersCache; }
  const header = rows.shift();
  usersCache = rows.filter((r) => r.length && r[0]).map((r) => {
    const o = {};
    header.forEach((h, i) => { o[h] = r[i] || ""; });
    return o;
  });
  usersMtime = stat.mtimeMs;
  return usersCache;
}

async function appendUser(user) {
  if (USE_KV) {
    // hsetnx no sobrescribe: protege el ID aunque haya varias instancias
    return (await redis.hsetnx(KV_KEY, user.id.toLowerCase(), JSON.stringify(user))) === 1;
  }
  ensureCsv();
  const line = [user.id, user.correo, user.numero, user.salt, user.hash, user.fecha]
    .map(escapeCsv).join(",") + "\n";
  const tmp = USERS_CSV + ".tmp";
  fs.writeFileSync(tmp, Buffer.concat([fs.readFileSync(USERS_CSV), Buffer.from(line)]), { mode: 0o600 });
  fs.renameSync(tmp, USERS_CSV);
  usersCache = null;
  return true;
}

function registrar(v, salt, hash) {
  const turno = registros.then(async () => {
    const users = await readUsers();
    if (users.some((u) => u.id.toLowerCase() === v.id.toLowerCase())) return "ID ya existe";
    if (users.some((u) => u.correo.toLowerCase() === v.correo)) return "correo ya registrado";
    const guardado = await appendUser({
      id: v.id, correo: v.correo, numero: v.numero,
      salt, hash, fecha: new Date().toISOString(),
    });
    return guardado ? null : "ID ya existe";
  });
  registros = turno.catch(() => {});
  return turno;
}

const sinFormula = (v) => /^[=+\-@\t\r]/.test(String(v)) ? "'" + v : v;

async function usersToCsv() {
  const users = await readUsers();
  const header = CSV_HEADER.trim();
  const rows = users.map((u) =>
    [sinFormula(u.id), sinFormula(u.correo), u.numero, u.salt, u.hash, u.fecha]
      .map(escapeCsv).join(",")
  );
  return [header, ...rows].join("\n") + "\n";
}

/* =================== Rate limit =================== */
function rateLimit(ip, key, max = LOGIN_MAX) {
  const k = ip + "|" + key;
  const ahora = Date.now();
  if (attempts.size > 10_000) {
    for (const [c, v] of attempts) if (ahora - v.desde > LOGIN_WINDOW_MS) attempts.delete(c);
  }
  const a = attempts.get(k);
  if (!a || ahora - a.desde > LOGIN_WINDOW_MS) {
    attempts.set(k, { n: 1, desde: ahora });
    return false;
  }
  a.n += 1;
  return a.n > max;
}

function clientIp(req) {
  return (ON_VERCEL && req.headers["x-real-ip"]) || req.socket.remoteAddress || "x";
}

/* =================== Ledger =================== */
async function ledger(path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const headers = LEDGER_TOKEN ? { "X-Ledger-Token": LEDGER_TOKEN } : {};
    const r = await fetch(LEDGER_URL + path, { signal: ctl.signal, headers });
    if (!r.ok) throw new Error("ledger " + r.status);
    return { data: await r.json(), origen: "privada" };
  } catch {
    return { data: null, origen: "respaldo" };
  } finally { clearTimeout(timer); }
}

async function ledgerPost(path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2000);
  try {
    const headers = { "Content-Type": "application/json" };
    if (LEDGER_TOKEN) headers["X-Ledger-Token"] = LEDGER_TOKEN;
    const r = await fetch(LEDGER_URL + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error("ledger " + r.status);
    return { data: await r.json(), origen: "privada" };
  } catch (e) {
    return { data: null, origen: "respaldo", error: e.message };
  } finally { clearTimeout(timer); }
}

/* =================== Fallback =================== */
const FALLBACK = {
  accounts: [
    { id: "NOM-0427", nombre: "Cuenta Nómina", saldo: 30350.25 },
    { id: "AHO-1190", nombre: "Ahorro con meta", saldo: 62300.0 },
    { id: "TDC-8812", nombre: "Tarjeta de crédito (deuda)", saldo: -4210.9 },
  ],
  transactions: [
    { fecha: "2026-11-16", concepto: "Café y desayuno", monto: -185.0 },
    { fecha: "2026-11-15", concepto: "Pago de nómina", monto: 14500.0 },
    { fecha: "2026-11-13", concepto: "Servicio de luz", monto: -642.3 },
    { fecha: "2026-11-11", concepto: "Transferencia SPEI recibida", monto: 1200.0 },
    { fecha: "2026-11-09", concepto: "Supermercado", monto: -1893.45 },
    { fecha: "2026-11-06", concepto: "Suscripción de música", monto: -129.0 },
    { fecha: "2026-11-03", concepto: "Pago de nómina", monto: 14500.0 },
  ],
};

/* =================== Validación =================== */
function validarRegistro(b) {
  const id = String(b.id || "").trim();
  const correo = String(b.correo || "").trim().toLowerCase();
  const numero = String(b.numero || "").trim();
  const password = String(b.password || "");
  if (!/^[a-zA-Z0-9_.][a-zA-Z0-9_.-]{2,31}$/.test(id)) return { error: "ID inválido (3-32, alfanumérico, _ . -; no inicia con -)" };
  if (id.toLowerCase() === DEMO.user) return { error: "ID reservado" };
  if (correo.length > 254 || !/^[^\s@=+\-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(correo)) return { error: "correo inválido" };
  const digitos = numero.replace(/[\s-]/g, "");
  if (!/^\+?\d{10,15}$/.test(digitos)) return { error: "número inválido (10-15 dígitos)" };
  if (password.length > 128) return { error: "contraseña demasiado larga (máx. 128)" };
  if (password.length < 8) return { error: "contraseña debe tener al menos 8 caracteres" };
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return { error: "contraseña debe tener letra y número" };
  return { id, correo, numero: digitos, password };
}

function fechaValida(f) {
  const t = Date.parse(f + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(t) && new Date(t).toISOString().startsWith(f);
}
const hoyMexico = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());

function mensualidad(monto, meses, tasaAnual) {
  const i = tasaAnual / 12 / 100;
  if (i === 0) return monto / meses;
  return (monto * i) / (1 - Math.pow(1 + i, -meses));
}

/* =================== Servidor =================== */
async function handler(req, res) {
  if (req.method === "OPTIONS") return send(res, 204, {});

  try {
    let p;
    try { p = new URL(req.url, "http://localhost").pathname; }
    catch { return send(res, 400, { error: "URL inválida" }); }
    const ip = clientIp(req);

    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      const html = fs.readFileSync(INDEX_HTML);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-cache",
      });
      return res.end(html);
    }

    if (req.method === "GET" && p === "/api/health") {
      const l = await ledger("/health");
      const ledgerOk = l.origen === "privada";
      return send(res, 200, {
        status: "ok",
        api: "nube-publica",
        ledger: ledgerOk ? "conectado" : "sin conexion",
        escritura: ledgerOk ? "habilitada" : "solo-lectura",
        ia: OPENAI_API_KEY ? "configurada" : "sin configurar",
        almacenamiento: USE_KV ? "upstash-redis" : "csv-local",
        hora: new Date().toISOString(),
      });
    }

    if (req.method === "POST" && p === "/api/users") {
      if (rateLimit(ip, "register")) return send(res, 429, { error: "demasiados intentos" });
      const b = await readJson(req);
      const v = validarRegistro(b);
      if (v.error) return send(res, 400, { error: v.error });

      const { salt, hash } = await hashPassword(v.password);
      const duplicado = await registrar(v, salt, hash);
      if (duplicado) return send(res, 409, { error: duplicado });
      log("Usuario registrado:", v.id);
      return send(res, 201, { ok: true, id: v.id });
    }

    if (req.method === "GET" && p === "/api/users/csv") {
      if (rateLimit(ip, "csv", 5)) return send(res, 429, { error: "demasiados intentos" });
      if (!ADMIN_TOKEN) return send(res, 503, { error: "descarga no configurada" });
      const t = (req.headers.authorization || "").replace(/^Bearer /, "");
      if (!mismoSecreto(t, ADMIN_TOKEN)) return send(res, 401, { error: "no autorizado" });
      const csv = await usersToCsv();
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="usuarios_nubebanc.csv"',
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      return res.end(csv);
    }

    if (req.method === "POST" && p === "/api/login") {
      if (rateLimit(ip, "login")) return send(res, 429, { error: "demasiados intentos" });
      const b = await readJson(req);
      const user = String(b.user || "");
      const password = String(b.password || "");

      if (user === DEMO.user && password === DEMO.password) {
        const token = nuevoToken(DEMO.user);
        return send(res, 200, { token, nombre: DEMO.nombre, expiraEnMin: 30 });
      }

      if (password.length > 1024) return send(res, 401, { error: "credenciales incorrectas" });
      const nombre = user.toLowerCase().slice(0, 32);
      if (rateLimit("cuenta", nombre, 20)) return send(res, 429, { error: "demasiados intentos" });

      const users = await readUsers();
      const found = users.find((u) => u.id.toLowerCase() === nombre && user.length <= 32);
      const ok = await verifyPassword(password, found ? found.salt : "sin-usuario", found ? found.hash : "");
      if (!found || !ok) return send(res, 401, { error: "credenciales incorrectas" });
      const token = nuevoToken(found.id);
      return send(res, 200, { token, nombre: found.id, expiraEnMin: 30 });
    }

    if (req.method === "POST" && p === "/api/loan/simulate") {
      const b = await readJson(req);
      const monto = Number(b.monto), meses = Number(b.meses);
      const tasa = b.tasaAnual === undefined ? 24 : Number(b.tasaAnual);
      if (!(monto >= 1000 && monto <= 1_000_000) || !Number.isInteger(meses) ||
          meses < 1 || meses > 60 || !(tasa >= 0 && tasa <= 100)) {
        return send(res, 400, { error: "datos fuera de rango" });
      }
      const pago = mensualidad(monto, meses, tasa);
      return send(res, 200, {
        pagoMensual: Math.round(pago * 100) / 100,
        total: Math.round(pago * meses * 100) / 100,
        intereses: Math.round((pago * meses - monto) * 100) / 100,
      });
    }

    if (req.method === "GET" && (p === "/api/accounts" || p === "/api/transactions")) {
      if (!autenticado(req)) return send(res, 401, { error: "no autenticado" });
      const clave = p === "/api/accounts" ? "accounts" : "transactions";
      const l = await ledger("/" + clave);
      if (!l.data && ON_VERCEL) {
        return send(res, 503, { error: "libro mayor no disponible", origen: "respaldo" });
      }
      return send(res, 200, {
        [clave]: l.data ? l.data[clave] : FALLBACK[clave],
        origen: l.origen,
      });
    }

    if (req.method === "POST" && p === "/api/transactions") {
      const sesion = autenticado(req);
      if (!sesion) return send(res, 401, { error: "no autenticado" });
      if (rateLimit(ip, "tx", 20)) return send(res, 429, { error: "demasiadas operaciones" });
      const b = await readJson(req);

      const concepto = String(b.concepto || "").trim();
      const monto = Math.round(Number(b.monto) * 100) / 100;
      const fecha = b.fecha ? String(b.fecha) : hoyMexico();

      if (!concepto || concepto.length > 120) return send(res, 400, { error: "concepto obligatorio (máx. 120)" });
      if (!fechaValida(fecha)) return send(res, 400, { error: "fecha inválida" });
      if (!Number.isFinite(monto) || monto === 0) return send(res, 400, { error: "monto inválido" });
      if (Math.abs(monto) > 1_000_000) return send(res, 400, { error: "monto fuera de rango" });

      const l = await ledgerPost("/transactions", { concepto, monto, fecha });
      if (l.origen === "privada") {
        return send(res, 201, { ok: true, origen: "privada" });
      }
      return send(res, 503, { error: "libro mayor no disponible", origen: "respaldo" });
    }

    if (req.method === "POST" && p === "/api/chat") {
      const sesion = autenticado(req);
      if (!sesion) return send(res, 401, { error: "no autenticado" });
      if (rateLimit(ip, "chat")) return send(res, 429, { error: "demasiados mensajes" });
      if (!OPENAI_API_KEY) return send(res, 503, { error: "asistente no configurado" });
      const b = await readJson(req);
      const mensaje = String(b.mensaje || "").slice(0, 2000);
      if (!mensaje) return send(res, 400, { error: "mensaje vacío" });

      const historial = Array.isArray(b.historial)
        ? b.historial.slice(-6).filter((m) => m && typeof m === "object")
        : [];
      const sys = [
        "Eres Nube, asistente de NubeBanc (banco ficticio, proyecto escolar).",
        "Responde en español, claro y breve (máx. 80 palabras).",
        "Funciones: simulador de crédito; acceso demo (demo/demo123);",
        "crear cuenta (correo, número, ID, contraseña ≥8 con letra y número);",
        "panel con cuentas y movimientos; transferencias y operaciones;",
        "arquitectura híbrida (nube pública + privada).",
        "No inventes funciones. No des consejos financieros reales.",
      ].join(" ");

      const messages = [{ role: "system", content: sys }]
        .concat(historial.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: String(m.content || "").slice(0, 800),
        })))
        .concat([{ role: "user", content: mensaje }]);

      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(25_000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + OPENAI_API_KEY,
        },
        body: JSON.stringify({
          model: OPENAI_MODEL,
          messages,
          max_tokens: 300,
          temperature: 0.4,
        }),
      });
      if (!r.ok) {
        logErr("openai", r.status, await r.text());
        return send(res, 502, { error: "fallo del asistente" });
      }
      const data = await r.json();
      const respuesta = data.choices?.[0]?.message?.content || "(sin respuesta)";
      return send(res, 200, { respuesta });
    }

    return send(res, 404, { error: "no encontrado" });
  } catch (e) {
    if (e.message === "json") return send(res, 400, { error: "JSON inválido" });
    if (e.message === "grande") return send(res, 413, { error: "cuerpo demasiado grande" });
    logErr(e);
    return send(res, 500, { error: "error interno" });
  }
}

/* =================== Arranque =================== */
if (require.main === module) {
  ensureCsv();
  if (ALLOWED_ORIGIN === "*") log("Aviso: define ALLOWED_ORIGIN en producción");
  const server = http.createServer(handler);
  setInterval(() => {
    const ahora = Date.now();
    for (const [k, a] of attempts) if (ahora - a.desde > 5 * 60_000) attempts.delete(k);
  }, 60_000).unref();

  server.listen(PORT, () => {
    log(`API escuchando en :${PORT}`);
    log(`Ledger: ${LEDGER_URL}`);
    log(`Almacenamiento: ${USE_KV ? "Upstash Redis" : "CSV local (" + USERS_CSV + ")"}`);
    log(`IA: ${OPENAI_API_KEY ? "configurada" : "sin configurar"}`);
  });

  function shutdown(sig) {
    log("Recibido", sig, "- cerrando…");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

module.exports = handler;
