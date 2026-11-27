/**
 * Penyimpanan data sederhana berbasis file JSON (db.json).
 * Cocok untuk skala satu sekolah. Setiap "collection" adalah array of
 * object dengan field `id` (UUID). Disimpan ulang (debounced) setiap
 * ada perubahan.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DB_FILE = path.join(__dirname, "db.json");

const DEFAULT_DATA = {
  settings: {
    operatorPassword: null, // null = pakai env var OPERATOR_PASSWORD
    defaultViolationThreshold: 3,
    defaultMinLeaveMinutes: 10, // siswa tidak boleh submit/keluar sebelum menit ini
    defaultMaxDurationMinutes: 90,
    defaultNetworkMode: "any", // "any" | "wifi_only" | "not_required"
  },
  classes: [], // {id, name}
  subjects: [], // {id, name}
  teachers: [], // {id, name, subjectId}
  students: [], // {id, name, nis, classId}
  questions: [], // {id, subjectId, text, options:[...], correctIndex}
  exams: [], // {id, title, subjectId, classIds:[...], startTime, durationMinutes,
             //  randomizeQuestions, questionIds:[...], violationThreshold,
             //  minLeaveMinutes, maxDurationMinutes, networkMode}
  sessions: [], // {id(=sessionId), token, examId, studentId, studentName,
                // startedAt, lastSeen, violationCount, blocked, forceUnlock,
                // finishedAt, answers:{questionId:index}, history:[...]}
};

let data = null;

function load() {
  try {
    const raw = fs.readFileSync(DB_FILE, "utf8");
    data = { ...DEFAULT_DATA, ...JSON.parse(raw) };
  } catch (e) {
    data = JSON.parse(JSON.stringify(DEFAULT_DATA));
  }
  return data;
}

let saveTimer = null;
function saveDebounced() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  }, 300);
}

load();

function uuid() {
  return crypto.randomUUID();
}

function collection(name) {
  return {
    all() {
      return data[name];
    },
    get(id) {
      return data[name].find((x) => x.id === id);
    },
    create(obj) {
      const item = { id: uuid(), ...obj };
      data[name].push(item);
      saveDebounced();
      return item;
    },
    update(id, patch) {
      const item = data[name].find((x) => x.id === id);
      if (!item) return null;
      Object.assign(item, patch);
      saveDebounced();
      return item;
    },
    remove(id) {
      const before = data[name].length;
      data[name] = data[name].filter((x) => x.id !== id);
      saveDebounced();
      return data[name].length < before;
    },
  };
}

module.exports = {
  data,
  collection,
  saveDebounced,
  getSettings() {
    return data.settings;
  },
  updateSettings(patch) {
    Object.assign(data.settings, patch);
    saveDebounced();
    return data.settings;
  },
};
