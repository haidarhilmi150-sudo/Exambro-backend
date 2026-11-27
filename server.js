/**
 * Exambro Server — backend CBT (Computer Based Test) kecil:
 *  - Panel Admin/Operator (web): kelola murid, kelas, guru/mapel, bank
 *    soal, jadwal ujian, dan pengaturan (ambang blokir, waktu, jaringan)
 *  - Monitor ujian real-time + buka-blokir/reset dari jauh
 *  - API untuk APK siswa: mulai ujian, ambil soal, kirim jawaban,
 *    heartbeat, lapor pelanggaran, sinkron saat offline
 *
 * Penyimpanan: file JSON (db.json) lewat db.js — cukup untuk skala
 * satu sekolah. Lihat README.md untuk keterbatasan & cara deploy.
 */

const express = require("express");
const cors = require("cors");
const http = require("http");
const { WebSocketServer } = require("ws");
const crypto = require("crypto");
const path = require("path");
const db = require("./db");

const PORT = process.env.PORT || 3000;
const ENV_OPERATOR_PASSWORD = process.env.OPERATOR_PASSWORD || "ganti-password-ini";
const OFFLINE_AFTER_MS = 30 * 1000;

function operatorPassword() {
  return db.getSettings().operatorPassword || ENV_OPERATOR_PASSWORD;
}

function now() {
  return Date.now();
}

// ---------- Express app ----------
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
app.get("/", (req, res) => res.redirect("/admin.html"));

// ============================================================
// AUTH OPERATOR
// ============================================================
function requireOperator(req, res, next) {
  const pw = req.header("X-Operator-Password");
  if (!pw || pw !== operatorPassword()) {
    return res.status(401).json({ error: "Password operator salah" });
  }
  next();
}

app.post("/api/operator/login", (req, res) => {
  const { password } = req.body;
  res.json({ ok: password === operatorPassword() });
});

// ============================================================
// CRUD GENERIK UNTUK DATA MASTER
// ============================================================
function registerCrud(name, { beforeDelete } = {}) {
  const col = db.collection(name);

  app.get(`/api/admin/${name}`, requireOperator, (req, res) => {
    res.json({ items: col.all() });
  });

  app.post(`/api/admin/${name}`, requireOperator, (req, res) => {
    const item = col.create(req.body);
    res.json({ item });
  });

  app.put(`/api/admin/${name}/:id`, requireOperator, (req, res) => {
    const item = col.update(req.params.id, req.body);
    if (!item) return res.status(404).json({ error: "Tidak ditemukan" });
    res.json({ item });
  });

  app.delete(`/api/admin/${name}/:id`, requireOperator, (req, res) => {
    if (beforeDelete) beforeDelete(req.params.id);
    const ok = col.remove(req.params.id);
    res.json({ ok });
  });
}

registerCrud("classes");
registerCrud("subjects");
registerCrud("teachers");
registerCrud("students");
registerCrud("questions");
registerCrud("exams");

// Pertanyaan bisa difilter per mapel lewat query ?subjectId=
app.get("/api/admin/questions", requireOperator, (req, res) => {
  let items = db.collection("questions").all();
  if (req.query.subjectId) {
    items = items.filter((q) => q.subjectId === req.query.subjectId);
  }
  res.json({ items });
});

// ============================================================
// PENGATURAN GLOBAL
// ============================================================
app.get("/api/admin/settings", requireOperator, (req, res) => {
  const s = { ...db.getSettings() };
  delete s.operatorPassword; // jangan kirim balik password mentah
  res.json({ settings: s });
});

app.put("/api/admin/settings", requireOperator, (req, res) => {
  const patch = { ...req.body };
  // Password operator cuma diganti kalau field ini diisi (tidak kosong)
  if (!patch.newOperatorPassword) {
    delete patch.operatorPassword;
  } else {
    patch.operatorPassword = patch.newOperatorPassword;
  }
  delete patch.newOperatorPassword;
  const s = db.updateSettings(patch);
  res.json({ settings: { ...s, operatorPassword: undefined } });
});

// ============================================================
// MONITOR UJIAN (operator)
// ============================================================
function computeStatus(s) {
  if (s.finishedAt) return "selesai";
  if (s.blocked) return "blocked";
  if (now() - s.lastSeen > OFFLINE_AFTER_MS) return "offline";
  return "online";
}

function sessionPublicView(s) {
  const exam = db.collection("exams").get(s.examId);
  return {
    sessionId: s.id,
    examId: s.examId,
    examTitle: exam ? exam.title : "(ujian dihapus)",
    studentName: s.studentName,
    violationCount: s.violationCount,
    blocked: s.blocked,
    status: computeStatus(s),
    lastSeen: s.lastSeen,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt || null,
    score: s.finishedAt ? s.score : null,
    history: (s.history || []).slice(-20),
  };
}

app.get("/api/admin/sessions", requireOperator, (req, res) => {
  let items = db.collection("sessions").all();
  if (req.query.examId) items = items.filter((s) => s.examId === req.query.examId);
  res.json({ items: items.map(sessionPublicView) });
});

app.post("/api/admin/sessions/:id/unblock", requireOperator, (req, res) => {
  const s = db.collection("sessions").get(req.params.id);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  s.blocked = false;
  s.forceUnlock = true;
  s.history = s.history || [];
  s.history.push({ reason: "Dibuka kunci oleh operator", time: now() });
  db.saveDebounced();
  broadcastSessions();
  res.json({ ok: true });
});

app.post("/api/admin/sessions/:id/reset-violations", requireOperator, (req, res) => {
  const s = db.collection("sessions").get(req.params.id);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  s.violationCount = 0;
  s.blocked = false;
  s.history = s.history || [];
  s.history.push({ reason: "Pelanggaran direset oleh operator", time: now() });
  db.saveDebounced();
  broadcastSessions();
  res.json({ ok: true });
});

// ============================================================
// API UNTUK APK SISWA (pakai token, bukan password operator)
// ============================================================

function examEffective(exam) {
  const settings = db.getSettings();
  return {
    violationThreshold: exam.violationThreshold ?? settings.defaultViolationThreshold,
    minLeaveMinutes: exam.minLeaveMinutes ?? settings.defaultMinLeaveMinutes,
    maxDurationMinutes: exam.maxDurationMinutes ?? settings.defaultMaxDurationMinutes,
    networkMode: exam.networkMode ?? settings.defaultNetworkMode,
  };
}

// Info ujian (publik, tanpa password) — dipakai APK untuk cek jadwal sebelum mulai
app.get("/api/exam/:examId/info", (req, res) => {
  const exam = db.collection("exams").get(req.params.examId);
  if (!exam) return res.status(404).json({ error: "Ujian tidak ditemukan" });
  const eff = examEffective(exam);
  const windowEnd = exam.startTime + exam.durationMinutes * 60000;
  res.json({
    id: exam.id,
    title: exam.title,
    startTime: exam.startTime,
    durationMinutes: exam.durationMinutes,
    windowEnd,
    isOpen: now() >= exam.startTime && now() <= windowEnd,
    ...eff,
  });
});

app.post("/api/exam/:examId/start", (req, res) => {
  const exam = db.collection("exams").get(req.params.examId);
  if (!exam) return res.status(404).json({ error: "Ujian tidak ditemukan" });

  const windowEnd = exam.startTime + exam.durationMinutes * 60000;
  if (now() < exam.startTime) return res.status(403).json({ error: "Ujian belum dimulai" });
  if (now() > windowEnd) return res.status(403).json({ error: "Waktu ujian sudah berakhir" });

  const { studentId, studentName } = req.body;
  let resolvedName = studentName;
  if (studentId) {
    const student = db.collection("students").get(studentId);
    if (student) resolvedName = student.name;
  }
  if (!resolvedName) return res.status(400).json({ error: "Nama siswa wajib diisi" });

  const eff = examEffective(exam);
  const startedAt = now();
  const expiresAt = Math.min(startedAt + exam.durationMinutes * 60000, windowEnd, startedAt + eff.maxDurationMinutes * 60000);

  let questionIds = [...(exam.questionIds || [])];
  if (exam.randomizeQuestions) {
    for (let i = questionIds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [questionIds[i], questionIds[j]] = [questionIds[j], questionIds[i]];
    }
  }

  const token = crypto.randomBytes(16).toString("hex");
  const session = db.collection("sessions").create({
    token,
    examId: exam.id,
    studentId: studentId || null,
    studentName: resolvedName,
    startedAt,
    expiresAt,
    lastSeen: startedAt,
    violationCount: 0,
    blocked: false,
    forceUnlock: false,
    finishedAt: null,
    score: null,
    answers: {},
    questionOrder: questionIds,
    history: [{ reason: "Ujian dimulai", time: startedAt }],
  });

  const questions = questionIds
    .map((qid) => db.collection("questions").get(qid))
    .filter(Boolean)
    .map((q) => ({ id: q.id, text: q.text, options: q.options }));

  broadcastSessions();

  res.json({
    token,
    sessionId: session.id,
    exam: {
      title: exam.title,
      expiresAt,
      ...eff,
    },
    questions,
  });
});

function findSessionByToken(token) {
  return db.collection("sessions").all().find((s) => s.token === token);
}

// Dipakai halaman ujian (WebView) untuk ambil ulang soal + jawaban yang
// sudah tersimpan, tanpa membuat sesi baru (beda dari /start yang
// selalu membuat sesi baru). Aman dipanggil berkali-kali (idempotent).
app.get("/api/exam/session/:token", (req, res) => {
  const s = findSessionByToken(req.params.token);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  const exam = db.collection("exams").get(s.examId);
  if (!exam) return res.status(404).json({ error: "Ujian tidak ditemukan" });
  const eff = examEffective(exam);

  const questions = (s.questionOrder || [])
    .map((qid) => db.collection("questions").get(qid))
    .filter(Boolean)
    .map((q) => ({ id: q.id, text: q.text, options: q.options }));

  res.json({
    studentName: s.studentName,
    finished: !!s.finishedAt,
    score: s.finishedAt ? s.score : null,
    answers: s.answers,
    exam: { title: exam.title, expiresAt: s.expiresAt, ...eff },
    questions,
  });
});

app.post("/api/exam/answer", (req, res) => {
  const { token, questionId, selectedIndex } = req.body;
  const s = findSessionByToken(token);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  if (s.finishedAt) return res.status(400).json({ error: "Ujian sudah disubmit" });

  s.answers[questionId] = selectedIndex;
  s.lastSeen = now();
  db.saveDebounced();
  res.json({ ok: true });
});

function scoreSession(s) {
  const qIds = s.questionOrder || [];
  let correct = 0;
  qIds.forEach((qid) => {
    const q = db.collection("questions").get(qid);
    if (q && s.answers[qid] === q.correctIndex) correct++;
  });
  const total = qIds.length || 1;
  return { correct, total, score: Math.round((correct / total) * 100) };
}

app.post("/api/exam/submit", (req, res) => {
  const { token } = req.body;
  const s = findSessionByToken(token);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  if (s.finishedAt) return res.json({ alreadyFinished: true, score: s.score });

  const exam = db.collection("exams").get(s.examId);
  const eff = examEffective(exam);
  const elapsedMin = (now() - s.startedAt) / 60000;
  if (elapsedMin < eff.minLeaveMinutes) {
    return res.status(403).json({
      error: `Belum boleh menyelesaikan ujian sebelum ${eff.minLeaveMinutes} menit berjalan`,
    });
  }

  const result = scoreSession(s);
  s.finishedAt = now();
  s.score = result.score;
  s.history.push({ reason: `Ujian disubmit (skor ${result.score})`, time: now() });
  db.saveDebounced();
  broadcastSessions();
  res.json({ ok: true, ...result });
});

app.post("/api/exam/ping", (req, res) => {
  const { token } = req.body;
  const s = findSessionByToken(token);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });

  s.lastSeen = now();

  // Auto-submit kalau waktu habis dan siswa belum submit manual
  let autoSubmitted = false;
  if (!s.finishedAt && now() >= s.expiresAt) {
    const result = scoreSession(s);
    s.finishedAt = now();
    s.score = result.score;
    s.history.push({ reason: `Waktu habis, otomatis disubmit (skor ${result.score})`, time: now() });
    autoSubmitted = true;
  }

  const response = {
    blocked: s.blocked,
    violationCount: s.violationCount,
    forceUnlock: s.forceUnlock,
    finished: !!s.finishedAt,
    autoSubmitted,
    timeRemainingMs: Math.max(0, s.expiresAt - now()),
  };

  if (s.forceUnlock) {
    s.forceUnlock = false;
    s.blocked = false;
  }

  db.saveDebounced();
  broadcastSessions();
  res.json(response);
});

app.post("/api/exam/violation", (req, res) => {
  const { token, reason } = req.body;
  const s = findSessionByToken(token);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });

  const exam = db.collection("exams").get(s.examId);
  const eff = examEffective(exam);

  s.violationCount += 1;
  s.lastSeen = now();
  s.history.push({ reason: (reason || "tidak diketahui").toString().slice(0, 200), time: now() });

  if (s.violationCount >= eff.violationThreshold) s.blocked = true;

  db.saveDebounced();
  broadcastSessions();
  res.json({ blocked: s.blocked, violationCount: s.violationCount });
});

app.post("/api/exam/sync-offline", (req, res) => {
  const { token, events } = req.body;
  const s = findSessionByToken(token);
  if (!s) return res.status(404).json({ error: "Sesi tidak ditemukan" });

  const exam = db.collection("exams").get(s.examId);
  const eff = examEffective(exam);

  (events || []).forEach((ev) => {
    s.violationCount += 1;
    s.history.push({ reason: `[offline] ${(ev.reason || "").toString().slice(0, 180)}`, time: ev.time || now() });
  });
  if (s.violationCount >= eff.violationThreshold) s.blocked = true;
  s.lastSeen = now();

  db.saveDebounced();
  broadcastSessions();
  res.json({ blocked: s.blocked, violationCount: s.violationCount });
});

// ============================================================
// HTTP + WebSocket (update live untuk panel monitor)
// ============================================================
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function broadcastSessions() {
  const payload = JSON.stringify({
    type: "sessions",
    sessions: db.collection("sessions").all().map(sessionPublicView),
  });
  wss.clients.forEach((client) => {
    if (client.isOperator && client.readyState === 1) client.send(payload);
  });
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://localhost");
  const password = url.searchParams.get("password");
  ws.isOperator = password === operatorPassword();

  if (!ws.isOperator) {
    ws.send(JSON.stringify({ type: "error", message: "Password salah" }));
    ws.close();
    return;
  }
  ws.send(JSON.stringify({ type: "sessions", sessions: db.collection("sessions").all().map(sessionPublicView) }));
});

setInterval(broadcastSessions, 5000);

server.listen(PORT, () => {
  console.log(`Exambro server jalan di port ${PORT}`);
  console.log(`Panel admin: buka /admin.html`);
});
