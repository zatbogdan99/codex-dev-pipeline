// dev-pipeline — registrul de rulari (sursa de adevar a starii unei rulari).
//
// Traieste la nivel de USER, nu in proiect:
//     ~/.codex/dev-pipeline/runs/<runId>.json
//
// Motivul: un marker in proiect (`PIPELINE_ACTIVE`) e creat relativ la cwd-ul
// orchestratorului, dar cautat de altcineva (git hook, subagent `codex exec` cu
// alt cwd) intr-un director care poate sa difere. Cand cele doua difera, guard-ul
// devine COMPLET INERT si nimeni nu observa. Un registru la nivel de user, potrivit
// pe "cwd e sub root sau sub unul din repo-uri", rezolva asta indiferent de unde
// se ruleaza — inclusiv dintr-un proces `codex exec` pornit cu alt cwd.
//
// Acelasi registru rezolva simultan:
//   - marker stale (TTL pe heartbeat, in loc de un fisier care ramane pe veci);
//   - rulari concurente (o inregistrare per runId, nu un fisier global);
//   - contoare care supravietuiesc compactarii de context si restartului de sesiune.
//
// Modulul e importat SI de git hook-uri, deci: fara dependinte externe,
// fara efecte la import, si citirile trebuie sa fie ieftine.

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';

// ---------------------------------------------------------------- constante

/** Limite DURE pe contoare. Impuse in cod, nu in prompt — un model nu poate
 *  "mai incerca o data" pentru ca helper-ul refuza si numarul e pe disc. */
export const LIMITS = {
  reviewCycles: 3,      // cicluri review<->fix per pasa
  implementRerun: 1,    // reluari catre implement, pe tot taskul
  gapPlans: 1,          // planuri de goluri, pe tot taskul
  adjudications: 2,     // runde de arbitraj al planului, per pasa
  writerRestarts: 1,    // reporniri de writer, per runda de arbitraj
  // Doua, nu una: sursele sunt independente si legitime deodata. Un `specProblem`
  // la plan, urmat de un standoff real la review, trimitea rularea direct in 6b
  // fara sa mai poata intreba — desi a doua intrebare era la fel de indreptatita
  // ca prima. Doua acopera cazul realist; a treia inseamna ca specificatia are o
  // problema mai adanca decat poate rezolva o rulare.
  escalations: 2,
};

/** Contoare care se pot reseta, si conditia sub care resetul e permis.
 *  `after` = contorul care trebuie sa fi avansat de la ultimul reset. */
const RESETTABLE = {
  reviewCycles: 'implementRerun',
  adjudications: 'implementRerun',
  writerRestarts: 'adjudications',
};

export const STALE_ACTIVE_MS = 8 * 60 * 60 * 1000;   // 8h — o rulare activa fara heartbeat
export const STALE_PAUSED_MS = 72 * 60 * 60 * 1000;  // 72h — o rulare care asteapta un om
export const GATE_TTL_MS = 10 * 60 * 1000;           // 10 min — poarta de Done

export const ROLES = ['planner', 'implementer', 'reviewer', 'security', 'fixer', 'verifier'];

// ---------------------------------------------------------------- cai

export function registryDir() {
  return join(homedir(), '.codex', 'dev-pipeline', 'runs');
}

function ensureDir(d) {
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
  return d;
}

/** Cale absoluta, cu slash-uri forward. Forma canonica pentru STOCARE. */
export function normPath(p) {
  return resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

/** Forma pentru COMPARARE: pe Windows, case-insensitive. */
function cmpPath(p) {
  const n = normPath(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

/** `child` e acelasi cu `parent` sau se afla sub el? */
export function isUnder(child, parent) {
  const c = cmpPath(child);
  const p = cmpPath(parent);
  return c === p || c.startsWith(p.endsWith('/') ? p : p + '/');
}

export function runFile(runId) {
  return join(registryDir(), runId + '.json');
}

/** Directorul temporar al unei rulari — mereu ABSOLUT.
 *  Caile relative catre tmp/ erau analogul <TMP>-ului neexpandat: un subagent
 *  care intra in repo-ul lui citea un fisier inexistent (sau il inventa). */
export function tmpDir(state) {
  return normPath(join(state.root, '.dev-pipeline', 'tmp'));
}

// ---------------------------------------------------------------- io

export function readRun(runId) {
  const f = runFile(runId);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

export function writeRun(state) {
  ensureDir(registryDir());
  state.updatedAt = new Date().toISOString();
  writeFileSync(runFile(state.runId), JSON.stringify(state, null, 2) + '\n', 'utf8');
  return state;
}

export function deleteRun(runId) {
  const f = runFile(runId);
  if (existsSync(f)) unlinkSync(f);
}

// ---------------------------------------------------------------- ciclu de viata

export function newRunId() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `r-${stamp}-${randomBytes(2).toString('hex')}`;
}

export function createRun({ root, repos, taskId, branch, models }) {
  const now = new Date().toISOString();
  const state = {
    runId: newRunId(),
    root: normPath(root),
    repos: (repos || []).map(r => ({ name: r.name, path: normPath(r.path) })),
    taskId: taskId || null,
    branch: branch || null,
    stage: 'start',
    status: 'active',              // active | paused | finished | expired
    startedAt: now,
    heartbeatAt: now,
    finishedAt: null,
    finishStatus: null,
    pauseReason: null,
    counters: Object.fromEntries(Object.keys(LIMITS).map(k => [k, 0])),
    resets: {},                    // contor -> valoarea contorului-declansator la ultimul reset
    agentState: {},                // rol -> { clean, lastDiffHash, lastRunAt }
    gate: { open: false, branch: null, repos: [], openedAt: null },
    buildChurn: [],                // artefacte de build masurate la preflight
    preflight: null,               // { ok, summary, ranAt }
    models: models || {},          // rol -> model, override per rulare
    escalationLog: [],
    history: [{ at: now, stage: 'start' }],
  };
  return writeRun(state);
}

/** Rularile care CONTEAZA pentru guard: nefinalizate si cu heartbeat proaspat.
 *  Cele expirate sunt marcate pe disc, ca sa nu fie re-evaluate la infinit. */
export function activeRuns({ markExpired = true } = {}) {
  const dir = registryDir();
  if (!existsSync(dir)) return [];
  let names;
  try {
    names = readdirSync(dir).filter(n => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  const now = Date.now();
  for (const n of names) {
    let s;
    try {
      s = JSON.parse(readFileSync(join(dir, n), 'utf8'));
    } catch {
      continue;
    }
    if (!s || !s.runId) continue;
    if (s.status === 'finished' || s.status === 'expired') continue;
    const ttl = s.status === 'paused' ? STALE_PAUSED_MS : STALE_ACTIVE_MS;
    const beat = Date.parse(s.heartbeatAt || s.startedAt || 0) || 0;
    if (now - beat > ttl) {
      if (markExpired) {
        s.status = 'expired';
        s.expiredAt = new Date().toISOString();
        try { writeRun(s); } catch { /* registru read-only: ignora */ }
      }
      continue;
    }
    out.push(s);
  }
  return out;
}

/** Rularile active care acopera unul dintre directoarele date.
 *  Testam MAI MULTE candidate (cwd-ul apelantului si variabila de proiect), fiindca
 *  cele doua pot diferi — exact cazul in care un marker din proiect devine inert.
 *  Pe codex, apelantul poate fi si un git hook, si un `codex exec` cu alt cwd. */
export function runsCovering(dirs) {
  const cands = (Array.isArray(dirs) ? dirs : [dirs]).filter(Boolean);
  if (!cands.length) return [];
  return activeRuns().filter(s => {
    const roots = [s.root, ...(s.repos || []).map(r => r.path)];
    return cands.some(c => roots.some(r => isUnder(c, r)));
  });
}

export function heartbeat(state) {
  state.heartbeatAt = new Date().toISOString();
  return state;
}

export function setStage(state, stage) {
  state.stage = stage;
  heartbeat(state);
  state.history = state.history || [];
  state.history.push({ at: state.heartbeatAt, stage });
  if (state.history.length > 200) state.history = state.history.slice(-200);
  return state;
}

// ---------------------------------------------------------------- contoare

export function bumpCounter(state, name) {
  if (!(name in LIMITS)) throw new Error(`contor necunoscut: ${name}`);
  const limit = LIMITS[name];
  const cur = state.counters[name] || 0;
  if (cur >= limit) {
    return { name, value: cur, limit, exhausted: true, bumped: false };
  }
  state.counters[name] = cur + 1;
  heartbeat(state);
  return { name, value: state.counters[name], limit, exhausted: state.counters[name] >= limit, bumped: true };
}

export function checkCounter(state, name) {
  if (!(name in LIMITS)) throw new Error(`contor necunoscut: ${name}`);
  const value = state.counters[name] || 0;
  const limit = LIMITS[name];
  return { name, value, limit, exhausted: value >= limit, remaining: Math.max(0, limit - value) };
}

/** Reset permis DOAR daca declansatorul a avansat de la ultimul reset.
 *  Asta face imposibil "resetez bugetul ca sa mai incerc" fara sa fi consumat
 *  intai o reluare reala. */
export function resetCounter(state, name) {
  const trigger = RESETTABLE[name];
  if (!trigger) return { ok: false, reason: `contorul ${name} nu e resetabil` };
  const triggerVal = state.counters[trigger] || 0;
  // `?? 0` si nu `undefined`: altfel PRIMUL reset ar fi gratuit, adica bugetul
  // s-ar putea reseta fara sa fi existat vreo reluare reala.
  const lastReset = state.resets[name] ?? 0;
  if (lastReset >= triggerVal) {
    return {
      ok: false,
      reason: `reset refuzat: ${trigger} nu a mai avansat de la ultimul reset al lui ${name} ` +
              `(${trigger}=${triggerVal}, ultimul reset la ${lastReset})`,
    };
  }
  state.counters[name] = 0;
  state.resets[name] = triggerVal;
  heartbeat(state);
  return { ok: true, name, value: 0, limit: LIMITS[name], trigger, triggerValue: triggerVal };
}

// ---------------------------------------------------------------- poarta de Done

/** Poarta nu mai e un fisier gol care deschide TOT. Poarta este:
 *      { open, branch, repos, openedAt }
 *  iar guard-ul verifica in plus ca esti pe branch-ul rularii si intr-un repo
 *  al ei. Fara asta, cat era deschisa, `git push origin main --force` trecea. */
export function openGate(state) {
  if (!state.branch) return { ok: false, reason: 'rularea nu are branch — poarta nu poate fi deschisa' };
  state.gate = {
    open: true,
    branch: state.branch,
    repos: (state.repos || []).map(r => r.path),
    openedAt: new Date().toISOString(),
  };
  heartbeat(state);
  return { ok: true, gate: state.gate, ttlMs: GATE_TTL_MS };
}

export function closeGate(state) {
  state.gate = { open: false, branch: null, repos: [], openedAt: null };
  heartbeat(state);
  return { ok: true };
}

export function gateUsable(state) {
  const g = state.gate;
  if (!g || !g.open) return { open: false, reason: 'poarta de Done nu e deschisa' };
  const age = Date.now() - (Date.parse(g.openedAt || 0) || 0);
  if (age > GATE_TTL_MS) return { open: false, reason: 'poarta de Done a expirat' };
  return { open: true, gate: g };
}

// ---------------------------------------------------------------- stare per agent

export function hashContent(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

export function hashFileSafe(p) {
  try {
    return hashContent(readFileSync(p));
  } catch {
    return null;
  }
}

export function setAgentState(state, role, { clean, diffHash }) {
  state.agentState = state.agentState || {};
  state.agentState[role] = {
    clean: !!clean,
    lastDiffHash: diffHash || null,
    lastRunAt: new Date().toISOString(),
  };
  heartbeat(state);
  return state.agentState[role];
}

/** Cine trebuie re-rulat inainte de iesirea din bucla.
 *  Un verdict "curat" e valabil doar pentru codul pe care agentul chiar l-a vazut:
 *  daca s-a mai facut un fix dupa ce el a tacut, verdictul lui e in urma.
 *  Comparatie de HASH-uri, nu judecata semantica. */
export function needsRecheck(state, roles, currentHash) {
  const out = [];
  for (const role of roles) {
    const a = (state.agentState || {})[role];
    if (!a) { out.push({ role, reason: 'nu a rulat niciodata' }); continue; }
    if (!a.clean) { out.push({ role, reason: 'nu a raportat inca "curat"' }); continue; }
    if (a.lastDiffHash !== currentHash) {
      out.push({ role, reason: 'verdictul "curat" e pe un diff mai vechi decat cel curent' });
    }
  }
  return out;
}

// ---------------------------------------------------------------- escaladare

/** A intreba NU e a abandona: rularea trece in `paused`, dar ramane in registru,
 *  deci guard-urile raman active. Daca ar fi stearsa, pipeline-ul s-ar debloca
 *  singur exact in momentul in care e cel mai fragil. */
export function pauseRun(state, reason, payload) {
  state.status = 'paused';
  state.pauseReason = reason || null;
  state.escalationLog = state.escalationLog || [];
  state.escalationLog.push({ at: new Date().toISOString(), reason: reason || null, payload: payload || null });
  heartbeat(state);
  return state;
}

export function resumeRun(state, decision) {
  state.status = 'active';
  state.pauseReason = null;
  if (decision) {
    const last = (state.escalationLog || [])[state.escalationLog.length - 1];
    if (last) last.decision = decision;
  }
  heartbeat(state);
  return state;
}

export function finishRun(state, status) {
  state.status = 'finished';
  state.finishStatus = status;
  state.finishedAt = new Date().toISOString();
  state.gate = { open: false, branch: null, repos: [], openedAt: null };
  return writeRun(state);
}

// ---------------------------------------------------------------- pointer in proiect

/** Goleste `tmp/` de fisierele de lucru ale unei rulari anterioare.
 *
 *  Nu e curatenie cosmetica: un `missing.md` ramas face implementer-ul sa creada
 *  ca e intr-o RELUARE care nu exista; un `issues.json` vechi ajunge la verifier
 *  ca probleme nerezolvate; un `plan-disputes.json` vechi declanseaza o
 *  adjudecare fantoma si consuma din buget.
 *
 *  Versiunea 0.2 avea pasul asta ca instructiune in SKILL si s-a pierdut la
 *  rescriere — de aceea traieste acum in cod, unde nu poate fi uitat. */
export function clearTmp(dir, keep = ['RUN']) {
  if (!existsSync(dir)) return [];
  const removed = [];
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  for (const n of names) {
    if (keep.includes(n)) continue;
    try {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) continue;      // nu atingem subdirectoare
      unlinkSync(p);
      removed.push(n);
    } catch { /* fisier tinut de alt proces: il lasam */ }
  }
  return removed;
}

/** `.dev-pipeline/tmp/RUN` contine DOAR runId — e o comoditate, nu o sursa de
 *  adevar. Guard-ul nu depinde de el (ar reintroduce exact bug-ul de cwd). */
export function writeRunPointer(state) {
  const t = tmpDir(state);
  ensureDir(t);
  writeFileSync(join(t, 'RUN'), state.runId + '\n', 'utf8');
  return join(t, 'RUN');
}

export function readRunPointer(root) {
  const f = join(normPath(root), '.dev-pipeline', 'tmp', 'RUN');
  if (!existsSync(f)) return null;
  try {
    return readFileSync(f, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** Rezolva runId-ul: explicit, din pointer, sau din unica rulare activa care
 *  acopera cwd-ul. Daca sunt mai multe, refuza — nu ghicim. */
export function resolveRunId(explicit, cwd) {
  if (explicit) return { runId: explicit };
  const here = cwd || process.cwd();
  const ptr = readRunPointer(here);
  if (ptr && readRun(ptr)) return { runId: ptr };
  const covering = runsCovering([here, process.env.CODEX_PROJECT_DIR, process.env.CLAUDE_PROJECT_DIR]);
  if (covering.length === 1) return { runId: covering[0].runId };
  if (covering.length > 1) {
    return { error: `mai multe rulari active acopera ${here}: ${covering.map(r => r.runId).join(', ')} — indica --run explicit` };
  }
  return { error: `nicio rulare activa pentru ${here}` };
}

export { ensureDir, dirname };
