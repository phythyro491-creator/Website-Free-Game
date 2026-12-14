require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/* ---------- Config ---------- */
const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || "";
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const DEMO = process.env.DEMO_PAYMENTS !== "false"; // true = top-ups credit instantly (testing only)
if (SECRET.length < 16) {
  console.error("Missing JWT_SECRET (16+ characters). Copy .env.example to .env and set it.");
  process.exit(1);
}

/* ---------- Tiny JSON database (swap for SQLite/Postgres when you grow) ---------- */
const DB_FILE = path.join(__dirname, "data", "db.json");
const games = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "games.json"), "utf8"));
let db = { users: {}, orders: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); } catch {}
function save() {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}

/* ---------- App setup ---------- */
const app = express();
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
}));
app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

/* ---------- Helpers ---------- */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);
const publicUser = (u) => ({ name: u.name, email: u.email, balance: u.balance, lib: u.lib, tx: u.tx.slice(0, 20) });
const setSession = (res, email) =>
  res.cookie("fg", jwt.sign({ e: email }, SECRET, { expiresIn: "7d" }), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 7 * 864e5,
  });
function readUser(req) {
  try {
    const { e } = jwt.verify(req.cookies.fg, SECRET);
    return db.users[e] || null;
  } catch { return null; }
}
const requireAuth = (req, res, next) => {
  req.user = readUser(req);
  return req.user ? next() : res.status(401).json({ error: "Please log in." });
};
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
function requireAdmin(req, res, next) {
  try {
    const token = req.cookies.admin_session;
    const payload = token ? jwt.verify(token, SECRET) : null;
    if (payload && payload.role === "admin") return next();
  } catch {}
  // Keep the original x-admin-key method working for existing scripts.
  if (ADMIN_KEY && safeEqual(req.get("x-admin-key"), ADMIN_KEY)) return next();
  return res.status(401).json({ error: "Admin login required." });
}
function credit(order) {
  const u = db.users[order.email];
  u.balance += order.cents;
  u.tx.unshift({ t: Date.now(), a: order.cents, m: order.method, k: "topup" });
  u.tx.splice(200);
  order.status = "paid";
  order.paidAt = Date.now();
}

/* ---------- Auth ---------- */
app.post("/api/auth/signup", authLimiter, async (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 60);
  const email = String(req.body.email || "").trim().toLowerCase();
  const pw = String(req.body.password || "");
  if (name.length < 2) return res.status(400).json({ error: "Please enter your name." });
  if (!EMAIL.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
  if (pw.length < 6 || pw.length > 72) return res.status(400).json({ error: "Password must be 6-72 characters." });
  if (db.users[email]) return res.status(409).json({ error: "This email is already registered. Please log in." });
  const hash = await bcrypt.hash(pw, 10);
  if (db.users[email]) return res.status(409).json({ error: "This email is already registered. Please log in." });
  db.users[email] = { name, email, hash, balance: 0, lib: [], tx: [], created: Date.now() };
  save();
  setSession(res, email);
  res.json(publicUser(db.users[email]));
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const u = db.users[email];
  const ok = await bcrypt.compare(String(req.body.password || ""), u ? u.hash : DUMMY_HASH);
  if (!u || !ok) return res.status(401).json({ error: "Wrong email or password." });
  setSession(res, email);
  res.json(publicUser(u));
});

app.post("/api/auth/logout", (req, res) => res.clearCookie("fg").json({ ok: true }));
app.get("/api/me", requireAuth, (req, res) => res.json(publicUser(req.user)));

/* ---------- Games ---------- */
// Paid games never expose their download link in the public list.
app.get("/api/games", (req, res) => res.json(games.map((g) => ({ ...g, u: g.p ? undefined : g.u }))));

app.get("/api/download/:id", (req, res) => {
  const g = games.find((x) => x.id === req.params.id);
  if (!g) return res.status(404).send("Game not found");
  if (g.p) {
    const u = readUser(req);
    if (!u || !u.lib.includes(g.id)) return res.status(403).send("Buy this game first.");
  }
  res.redirect(g.u);
});

/* ---------- Wallet ---------- */
const METHODS = ["KHQR", "ABA Pay", "Wing", "Visa / Mastercard"];

app.post("/api/wallet/orders", requireAuth, (req, res) => {
  const cents = Math.round(Number(req.body.amount) * 100);
  const method = String(req.body.method || "");
  if (!Number.isFinite(cents) || cents < 100 || cents > 50000) return res.status(400).json({ error: "Amount must be between $1 and $500." });
  if (!METHODS.includes(method)) return res.status(400).json({ error: "Unknown payment method." });
  const id = crypto.randomUUID();
  db.orders[id] = { id, email: req.user.email, cents, method, status: "pending", created: Date.now() };
  save();
  res.json({ id, cents, method, status: "pending" });
});

// User taps "I've paid". In DEMO mode the wallet is credited at once;
// otherwise the order waits for admin approval (or your payment gateway webhook).
app.post("/api/wallet/orders/:id/confirm", requireAuth, (req, res) => {
  const o = db.orders[req.params.id];
  if (!o || o.email !== req.user.email) return res.status(404).json({ error: "Order not found." });
  if (o.status === "pending") {
    o.claimed = o.claimed || Date.now();
    if (DEMO) credit(o);
    save();
  }
  res.json({ status: o.status, user: publicUser(req.user) });
});

/* ---------- Purchases ---------- */
app.post("/api/buy", requireAuth, (req, res) => {
  const g = games.find((x) => x.id === req.body.gameId);
  const u = req.user;
  if (!g || !g.p) return res.status(400).json({ error: "This game is not for sale." });
  if (u.lib.includes(g.id)) return res.status(409).json({ error: "You already own this game." });
  if (u.balance < g.p) return res.status(402).json({ error: "Not enough balance. Please top up." });
  u.balance -= g.p;
  u.lib.push(g.id);
  u.tx.unshift({ t: Date.now(), a: -g.p, m: g.n, k: "buy" });
  u.tx.splice(200);
  save();
  res.json(publicUser(u));
});

/* ---------- Admin dashboard ---------- */
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));

app.post("/api/admin/login", authLimiter, (req, res) => {
  if (!ADMIN_KEY) return res.status(503).json({ error: "Set ADMIN_KEY in your .env file first." });
  if (!safeEqual(req.body.key, ADMIN_KEY)) return res.status(401).json({ error: "Incorrect admin key." });
  const token = jwt.sign({ role: "admin" }, SECRET, { expiresIn: "8h" });
  res.cookie("admin_session", token, {
    httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production",
    maxAge: 8 * 60 * 60 * 1000, path: "/"
  });
  res.json({ ok: true });
});
app.post("/api/admin/logout", (req, res) => res.clearCookie("admin_session", { path: "/" }).json({ ok: true }));
app.get("/api/admin/me", requireAdmin, (req, res) => res.json({ ok: true, role: "admin" }));

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  const users = Object.values(db.users);
  const orders = Object.values(db.orders);
  const transactions = users.flatMap((u) => (u.tx || []).map((t) => ({ ...t, email: u.email, name: u.name })));
  res.json({
    users: users.length,
    balance: users.reduce((sum, u) => sum + (Number(u.balance) || 0), 0),
    gamesSold: users.reduce((sum, u) => sum + (Array.isArray(u.lib) ? u.lib.length : 0), 0),
    pendingOrders: orders.filter((o) => o.status === "pending").length,
    paidOrders: orders.filter((o) => o.status === "paid").length,
    topups: orders.filter((o) => o.status === "paid").reduce((sum, o) => sum + (Number(o.cents) || 0), 0),
    transactions: transactions.length
  });
});
app.get("/api/admin/users", requireAdmin, (req, res) => {
  const users = Object.values(db.users).map((u) => ({
    name: u.name, email: u.email, balance: u.balance, lib: u.lib || [],
    created: u.created, txCount: (u.tx || []).length
  }));
  res.json(users);
});
app.get("/api/admin/orders/all", requireAdmin, (req, res) =>
  res.json(Object.values(db.orders).sort((a, b) => b.created - a.created)));
app.get("/api/admin/transactions", requireAdmin, (req, res) => {
  const rows = Object.values(db.users).flatMap((u) => (u.tx || []).map((t) => ({
    ...t, email: u.email, name: u.name
  }))).sort((a, b) => b.t - a.t);
  res.json(rows);
});

/* ---------- Admin (legacy x-admin-key API remains supported) ---------- */
app.get("/api/admin/orders", requireAdmin, (req, res) =>
  res.json(Object.values(db.orders).filter((o) => o.status === "pending" && o.claimed)));

app.post("/api/admin/orders/:id/approve", requireAdmin, (req, res) => {
  const o = db.orders[req.params.id];
  if (!o || o.status !== "pending") return res.status(404).json({ error: "No pending order." });
  credit(o);
  save();
  res.json({ ok: true, order: o });
});

app.post("/api/admin/orders/:id/reject", requireAdmin, (req, res) => {
  const o = db.orders[req.params.id];
  if (!o || o.status !== "pending") return res.status(404).json({ error: "No pending order." });
  o.status = "rejected";
  save();
  res.json({ ok: true });
});

/* ---------- Fallbacks ---------- */
app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use((err, req, res, next) => res.status(400).json({ error: "Bad request" }));

app.listen(PORT, () => {
  console.log(`FreeGames running at http://localhost:${PORT}`);
  if (DEMO) console.log("DEMO_PAYMENTS is ON: top-ups are credited instantly. Turn it off before going live.");
});
