#!/usr/bin/env node
// dev-pipeline — CLI peste registrul de rulari.
//
// Orchestratorul e un MODEL. Tot ce trebuie sa fie garantat (contoare, limite,
// poarta de Done, extragerea criteriilor, plafoanele de context) nu poate sta
// intr-o instructiune markdown — sta aici, in cod, si helper-ul REFUZA cand
// limita e atinsa.
//
// Toate subcomenzile scriu JSON pe stdout (usor de citit de orchestrator),
// exceptie `prompt-header` si `report`, care scriu text. `job` scrie JSON pe stdout
// SI fisa de job pe disc.
//
// Varianta Codex: registrul sta in ~/.codex/dev-pipeline/runs/, iar `job` compune fisa
// de job (`job-<call_id>.md`) din care porneste orice agent — inclusiv linia `codex exec`
// gata formata, cu sandbox-ul derivat MECANIC din rol.
//
// Coduri de iesire:
//   0  ok
//   1  eroare de utilizare / interna
//   2  operatie refuzata de o limita dura (contor epuizat, reset nepermis)
//   5  input lipsa sau neconform (ex. taskul nu are Acceptance Criteria)

import { readFileSync, writeFileSync, existsSync, statSync, unlinkSync, readdirSync, chmodSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import {
  LIMITS, ROLES, GATE_TTL_MS,
  createRun, readRun, writeRun, deleteRun, activeRuns, runsCovering,
  setStage, bumpCounter, checkCounter, resetCounter,
  openGate, closeGate, gateUsable,
  setAgentState, needsRecheck, hashFileSafe, hashContent,
  pauseRun, resumeRun, finishRun,
  writeRunPointer, resolveRunId, tmpDir, normPath, ensureDir, clearTmp, isUnder,
} from './lib/runs.mjs';

// ---------------------------------------------------------------- utilitare

function fail(msg, code = 1) {
  console.error('[pipeline-state] ' + msg);
  process.exit(code);
}
function out(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const put = (k, v) => {
    // Flagurile repetate se ACUMULEAZA. E forma sigura pentru cai: vezi `multi()`.
    if (k in flags) flags[k] = Array.isArray(flags[k]) ? [...flags[k], v] : [flags[k], v];
    else flags[k] = v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { put(a.slice(2, eq), a.slice(eq + 1)); continue; }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { put(a.slice(2), true); }
      else { put(a.slice(2), next); i++; }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

/** Valoarea unui flag dat fie REPETAT (`--in a --in b`), fie ca lista intr-un
 *  singur argument (`--in "a,b"`).
 *
 *  Forma repetata e singura sigura pentru CAI. Motiv, descoperit la un test
 *  cap-coada: Git Bash (MSYS) traduce caile POSIX in cai Windows argument cu
 *  argument. Intr-o lista lipita el converteste doar prima cale — sau, cu
 *  separatorul `;`, niciuna — iar restul ajung la Node ca `/tmp/...`, care pe
 *  Windows se rezolva la `C:\tmp\...` si nu exista. Un singur repo mergea, doua
 *  se stricau tacut. Acceptam ambele forme, dar documentam repetarea. */
function multi(v, sep) {
  if (v === undefined || v === true || v === null) return [];
  const parts = Array.isArray(v) ? v : [v];
  return parts.flatMap(p => String(p).split(sep)).map(s => s.trim()).filter(Boolean);
}

/** `--repos name=path` (repetabil) sau `name=path;name2=path2`. */
function parseRepos(spec) {
  return multi(spec, ';').map(s => {
    const i = s.indexOf('=');
    if (i === -1) return { name: basename(normPath(s)), path: s };
    return { name: s.slice(0, i).trim(), path: s.slice(i + 1).trim() };
  });
}

/** `--set rol=model` (repetabil) sau `rol=model,rol2=model2`. */
function parseKV(spec) {
  const o = {};
  for (const part of multi(spec, ',')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    o[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return o;
}

function mustRun(flags) {
  const r = resolveRunId(flags.run, flags.cwd || process.cwd());
  if (r.error) fail(r.error, 1);
  const s = readRun(r.runId);
  if (!s) fail(`rularea ${r.runId} nu exista in registru`, 1);
  return s;
}

// ---------------------------------------------------------------- modele

// Pe Codex, spre deosebire de Claude Code, modelul NU vine dintr-un enum inchis al
// unui tool: `codex exec --model <nume>` accepta orice nume pe care il cunoaste CLI-ul,
// iar lista se schimba independent de pluginul asta. Un enum hardcodat aici ar respinge
// maine un model valabil. Deci: numele de model e liber (validam doar forma), iar ce
// validam strict e EFORTUL, care chiar e un enum al lui Codex.
//
// `inherit` = "nu pasa --model, foloseste ce e configurat in Codex".
const EFFORT_ENUM = ['max', 'xhigh', 'high', 'medium', 'low', 'inherit'];
const DEFAULT_MODELS = {
  planner: 'inherit', implementer: 'inherit', reviewer: 'inherit',
  security: 'inherit', fixer: 'inherit', verifier: 'inherit',
};
// Efortul implicit e `max` peste tot: pipeline-ul cumpara calitate cu timp, nu invers.
const DEFAULT_EFFORTS = {
  planner: 'max', implementer: 'max', reviewer: 'max',
  security: 'max', fixer: 'max', verifier: 'max',
};
const WRITE_ROLES = ['implementer', 'fixer'];
const JUDGE_ROLES = ['reviewer', 'security', 'verifier'];

/** Un nume de model e acceptat daca e un token plauzibil de CLI. Nu verificam ca
 *  exista — asta o face `codex exec`, care stie lista adevarata. Verificam doar ca
 *  nu ne-a ajuns un spatiu, o ghilimea sau o bucata de shell. */
function validModelName(m) {
  return typeof m === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(m);
}

/** Precedenta: cererea rularii > project.md > default-ul rolului.
 *  Un override pe un rol NU atinge celelalte roluri — fara "reechilibrare". */
function resolveModels(state, projectModels, projectEfforts) {
  const resolved = {}, sources = {}, efforts = {}, effortSources = {};
  for (const role of ROLES) {
    if (state.models && state.models[role]) { resolved[role] = state.models[role]; sources[role] = 'rulare'; }
    else if (projectModels && projectModels[role]) { resolved[role] = projectModels[role]; sources[role] = 'project.md'; }
    else { resolved[role] = DEFAULT_MODELS[role]; sources[role] = 'default'; }

    if (state.efforts && state.efforts[role]) { efforts[role] = state.efforts[role]; effortSources[role] = 'rulare'; }
    else if (projectEfforts && projectEfforts[role]) { efforts[role] = projectEfforts[role]; effortSources[role] = 'project.md'; }
    else { efforts[role] = DEFAULT_EFFORTS[role]; effortSources[role] = 'default'; }
  }

  // Avertismentul are sens doar cand cineva a ALES modelele. Cand totul e `inherit`,
  // scrierea si judecata sunt pe acelasi model prin constructie — nu e o scapare a
  // utilizatorului, e cum arata Codex fara configurare, si merita spus o data ca nota,
  // nu strigat ca avertisment la fiecare rulare.
  const writeSet = new Set(WRITE_ROLES.map(r => resolved[r]));
  const shared = JUDGE_ROLES.filter(r => writeSet.has(resolved[r]));
  const allInherit = ROLES.every(r => resolved[r] === 'inherit');
  let warning = null, note = null;
  if (shared.length && !allInherit) {
    warning = `Scrierea si judecata ajung pe acelasi model: ${shared.map(r => `${r}=${resolved[r]}`).join(', ')}. ` +
      `A doua opinie e mai slaba cand judecatorul e acelasi model ca autorul. ` +
      `Continui cu ce ai cerut — asta e un avertisment, o singura data, nu un refuz.`;
  } else if (allInherit) {
    note = `Toate rolurile ruleaza pe modelul configurat in Codex, deci scrierea si judecata sunt ` +
      `pe acelasi model. Izolarea de CONTEXT ramane (fiecare rol e un agent separat, care nu vede ` +
      `rationamentul celuilalt), dar nu ai o a doua opinie de la un alt model. Daca vrei una: ` +
      `PS models --run <id> --set reviewer=<alt-model>.`;
  }

  // Efortul se aplica DOAR mecanismului `exec` (`--config model_reasoning_effort`).
  // Un agent nativ mosteneste runtime-ul sesiunii: nu exista parghie per copil.
  return { resolved, sources, efforts, effortSources, warning, note,
    effortNote: 'Efortul se aplica DOAR mecanismului `exec`. Agentii nativi mostenesc efortul sesiunii din ~/.codex/config.toml.' };
}

// ---------------------------------------------------------------- comenzi

const commands = {};

// ---- start ------------------------------------------------------------

commands.start = (pos, flags) => {
  if (!flags.root) fail('--root e obligatoriu (radacina proiectului, absoluta)', 1);
  const root = normPath(flags.root);
  if (!existsSync(root)) fail(`--root nu exista: ${root}`, 1);

  const repos = parseRepos(flags.repos);
  if (!repos.length) fail('--repos e obligatoriu (ex. "backend=C:/proj/api;frontend=C:/proj/web")', 1);
  for (const r of repos) {
    const raw = r.path;
    r.path = normPath(r.path);
    if (!existsSync(r.path)) {
      const hint = /^\//.test(raw)
        ? ` Calea a ajuns aici in forma POSIX ("${raw}"). Daca rulezi din Git Bash, o lista de cai ` +
          `intr-un singur argument nu e tradusa in intregime: da fiecare repo cu propriul flag ` +
          `(--repos a=cale --repos b=cale), nu "a=cale;b=cale".`
        : '';
      fail(`repo inexistent: ${r.name} -> ${r.path}.${hint}`, 1);
    }
  }

  // O singura rulare per repo. Doua pipeline-uri pe acelasi cod s-ar calca.
  // Egalitatea de cai nu ajungea: o rulare pe `C:/proj` si alta pe `C:/proj/app`
  // coexistau linistite, desi ambele acopera acelasi cwd — iar guard-ul, gasind doua
  // potriviri, alegea arbitrar `runs[0]`, adica poarta uneia cu branch-ul alteia.
  // Suprapunerea in ORICE sens e conflict.
  const overlaps = (a, b) => isUnder(a, b) || isUnder(b, a);
  const conflicting = activeRuns().filter(s =>
    (s.repos || []).some(a => repos.some(b => overlaps(a.path, b.path))));
  if (conflicting.length && !flags.force) {
    fail(`exista deja o rulare activa pe aceste repo-uri: ${conflicting.map(c => `${c.runId} (${c.stage})`).join(', ')}. ` +
         `Termin-o (finish) sau foloseste --force daca stii ca e abandonata.`, 2);
  }

  const models = parseKV(flags.models);
  for (const [role, m] of Object.entries(models)) {
    if (!ROLES.includes(role)) fail(`rol necunoscut in --models: ${role} (valide: ${ROLES.join(', ')})`, 1);
    if (!validModelName(m)) fail(`nume de model invalid pentru ${role}: "${m}"`, 1);
  }
  const efforts = parseKV(flags.efforts);
  for (const [role, e] of Object.entries(efforts)) {
    if (!ROLES.includes(role)) fail(`rol necunoscut in --efforts: ${role} (valide: ${ROLES.join(', ')})`, 1);
    if (!EFFORT_ENUM.includes(e)) fail(`efort necunoscut pentru ${role}: "${e}" (acceptate: ${EFFORT_ENUM.join(', ')})`, 1);
  }

  const state = createRun({ root, repos, taskId: flags.task || null, branch: flags.branch || null, models });
  state.efforts = efforts;
  const tmp = tmpDir(state);
  ensureDir(tmp);
  // Starea reziduala a unei rulari anterioare otraveste rularea noua: un
  // `missing.md` ramas face implementer-ul sa creada ca e intr-o reluare, un
  // `issues.json` vechi ajunge la verifier, un `plan-disputes.json` vechi arde
  // o adjudecare. Curatam AICI, in cod, ca sa nu depinda de memoria nimanui.
  const cleared = clearTmp(tmp, []);
  writeRunPointer(state);

  const mr = resolveModels(state, parseKV(flags['project-models']), parseKV(flags['project-efforts']));
  out({
    ok: true, runId: state.runId, tmp, root: state.root,
    repos: state.repos, branch: state.branch, limits: LIMITS,
    models: mr.resolved, modelSources: mr.sources, modelWarning: mr.warning, modelNote: mr.note,
    efforts: mr.efforts, effortSources: mr.effortSources,
    clearedFromTmp: cleared,
  });
};

// ---- status / list ----------------------------------------------------

commands.status = (pos, flags) => {
  const s = mustRun(flags);
  out({
    ok: true, runId: s.runId, stage: s.stage, status: s.status, branch: s.branch,
    taskId: s.taskId, tmp: tmpDir(s), root: s.root, repos: s.repos,
    counters: s.counters, limits: LIMITS, resets: s.resets,
    agentState: s.agentState, gate: s.gate, preflight: s.preflight,
    buildChurn: s.buildChurn, pauseReason: s.pauseReason,
    startedAt: s.startedAt, heartbeatAt: s.heartbeatAt,
  });
};

commands.list = () => {
  out({ ok: true, runs: activeRuns().map(s => ({
    runId: s.runId, root: s.root, branch: s.branch, taskId: s.taskId,
    stage: s.stage, status: s.status, startedAt: s.startedAt, heartbeatAt: s.heartbeatAt,
  })) });
};

commands.find = (pos, flags) => {
  const dirs = [flags.cwd || process.cwd(), process.env.CLAUDE_PROJECT_DIR].filter(Boolean);
  out({ ok: true, runs: runsCovering(dirs).map(s => ({ runId: s.runId, root: s.root, stage: s.stage, status: s.status })) });
};

// ---- stage / heartbeat ------------------------------------------------

commands.stage = (pos, flags) => {
  const s = mustRun(flags);
  const name = flags.name || pos[0];
  if (!name) fail('--name e obligatoriu', 1);
  setStage(s, String(name));
  writeRun(s);

  // Inainte de FIECARE invocare de writer, o disputa veche trebuie sa dispara.
  // Altfel o repornire de implementer (dupa adjudecare sau dupa o reluare) ar
  // reciti disputa deja transata si ar declansa o adjudecare fantoma, care
  // consuma din buget. `rulings.json` NU se sterge: writer-ul repornit trebuie
  // sa-l citeasca.
  const cleared = [];
  if (String(name) === 'implement') {
    const f = join(tmpDir(s), 'plan-disputes.json');
    if (existsSync(f)) { try { unlinkSync(f); cleared.push('plan-disputes.json'); } catch { /* ignora */ } }
  }

  const line = flags.label ? String(flags.label) : `=== ${String(name).toUpperCase()} ===`;
  out({ ok: true, runId: s.runId, stage: s.stage, progressLine: line, cleared });
};

// ---- contoare ---------------------------------------------------------

commands.bump = (pos, flags) => {
  const s = mustRun(flags);
  const name = flags.counter || pos[0];
  if (!name) fail('--counter e obligatoriu', 1);
  let r;
  try { r = bumpCounter(s, String(name)); } catch (e) { fail(e.message, 1); }
  writeRun(s);
  if (!r.bumped) {
    console.error(`[pipeline-state] REFUZAT: ${name} e la limita (${r.value}/${r.limit}). ` +
      `Nu mai incerca — treci la pasul urmator prevazut de pipeline.`);
    out({ ok: false, ...r });
    process.exit(2);
  }
  out({ ok: true, ...r });
};

commands.check = (pos, flags) => {
  const s = mustRun(flags);
  const name = flags.counter || pos[0];
  if (name) {
    let r; try { r = checkCounter(s, String(name)); } catch (e) { fail(e.message, 1); }
    return out({ ok: true, ...r });
  }
  out({ ok: true, counters: s.counters, limits: LIMITS, resets: s.resets });
};

commands.reset = (pos, flags) => {
  const s = mustRun(flags);
  const name = flags.counter || pos[0];
  if (!name) fail('--counter e obligatoriu', 1);
  const r = resetCounter(s, String(name));

  // Numerotarea ciclurilor reporneste de la 1 dupa reset, dar artefactele pasei vechi
  // raman pe disc. Doua consecinte, amandoua rele: reviewer-ul pasei noi primeste
  // rezolutii despre ID-uri care nu mai exista, iar un `R1-1` NOU intersectat cu
  // respingerea vechiului `R1-1` produce un standoff FALS care arde o escaladare.
  const wiped = [];
  if (r.ok && String(name) === 'reviewCycles') {
    const t = tmpDir(s);
    for (const f of readdirSync(existsSync(t) ? t : '.').filter(n =>
      /^(resolutions|issues|security)([-.].*)?\.json$/.test(n) || /^last-.*\.txt$/.test(n) ||
      /^subagent-.*\.txt$/.test(n) ||
      // Numele proprii lui Codex: mesajul brut al fiecarui call, jobul care l-a produs,
      // si verdictele normalizate. Toate apartin pasei vechi si ar otravi-o pe cea noua.
      /^raw-.*\.md$/.test(n) || /^job-.*\.md$/.test(n) ||
      /^(review|security|verify)-verdict\.md$/.test(n) ||
      /^(implement|fix)-summary-.*\.md$/.test(n))) {
      try { unlinkSync(join(t, f)); wiped.push(f); } catch { /* ignora */ }
    }
  }
  writeRun(s);
  if (!r.ok) { console.error('[pipeline-state] ' + r.reason); out({ ok: false, ...r }); process.exit(2); }
  out({ ok: true, ...r, wiped });
};

// ---- prompt-header ----------------------------------------------------

/** Cele TREI lucruri obligatorii in fiecare prompt de subagent:
 *    1. calea ABSOLUTA a lui tmp/  (caile relative se rup cand agentul intra in repo)
 *    2. directorul din care se ruleaza build/test  ("nu exista Node in mediu" era, de fapt, cwd gresit)
 *    3. comenzile VERBATIM
 *  Generat mecanic, ca sa nu poata fi uitat. */
commands['prompt-header'] = (pos, flags) => {
  const s = mustRun(flags);
  const tmp = tmpDir(s);
  const repoName = flags.repo;
  const repo = repoName ? (s.repos || []).find(r => r.name === repoName) : null;
  if (repoName && !repo) fail(`repo necunoscut: ${repoName} (definite: ${(s.repos || []).map(r => r.name).join(', ')})`, 1);
  const workdir = repo ? repo.path : s.root;
  const build = flags.build ? String(flags.build) : '(niciuna configurata)';
  const test = flags.test ? String(flags.test) : '(niciuna configurata)';

  const lines = [
    `RUN: ${s.runId}`,
    `TMP (absolut, foloseste EXACT aceste cai): ${tmp}`,
    `DIRECTOR DE LUCRU pentru build/test: ${workdir}`,
    `COMANDA DE BUILD (verbatim): ${build}`,
    `COMANDA DE TEST (verbatim): ${test}`,
    ``,
    `Ruleaza build/test DOAR din directorul de mai sus. Daca o comanda pare sa lipseasca`,
    `din mediu, verifica intai ca esti in acel director — cel mai frecvent "lipseste X"`,
    `inseamna cwd gresit, nu mediu incomplet.`,
    ``,
    `Directorul tau de lucru curent poate fi ALT proiect, pe alt branch. E normal si`,
    `asteptat: orchestratorul ruleaza dintr-o sesiune care nu e neaparat in repo-ul`,
    `taskului. Ignora-l complet si foloseste doar caile absolute de mai sus. Nu e nevoie`,
    `sa raportezi discrepanta.`,
    ``,
    `Daca vreo VALOARE de mai sus arata ca un placeholder neexpandat (contine "<" sau ">"),`,
    `RAPORTEAZA asta in mesajul final si continua cu munca. NU refuza sa lucrezi.`,
  ];
  console.log(lines.join('\n'));
};

// ---- poarta de Done ---------------------------------------------------

commands.gate = (pos, flags) => {
  const s = mustRun(flags);
  const action = pos[0] || flags.action;
  if (action === 'open') {
    if (flags.branch) s.branch = String(flags.branch);
    const r = openGate(s);
    writeRun(s);
    if (!r.ok) { console.error('[pipeline-state] ' + r.reason); out({ ok: false, ...r }); process.exit(2); }
    return out({ ok: true, gate: s.gate, ttlSeconds: GATE_TTL_MS / 1000,
      note: 'Poarta e legata de branch si de repo-urile rularii, si expira singura. Inchide-o imediat dupa push.' });
  }
  if (action === 'close') { closeGate(s); writeRun(s); return out({ ok: true, gate: s.gate }); }
  if (action === 'status' || !action) return out({ ok: true, gate: s.gate, usable: gateUsable(s) });
  fail(`actiune necunoscuta pentru gate: ${action} (open|close|status)`, 1);
};

// ---- stare per agent --------------------------------------------------

commands.agent = (pos, flags) => {
  const s = mustRun(flags);
  const role = flags.role || pos[0];
  if (!role) fail('--role e obligatoriu', 1);
  if (!ROLES.includes(role)) fail(`rol necunoscut: ${role}`, 1);
  const hash = flags.diff ? hashFileSafe(String(flags.diff)) : (flags.hash || null);
  const clean = flags.clean === true || flags.clean === 'true';
  const st = setAgentState(s, role, { clean, diffHash: hash });
  writeRun(s);
  out({ ok: true, role, state: st });
};

commands['needs-recheck'] = (pos, flags) => {
  const s = mustRun(flags);
  const asked = multi(flags.roles, ',');
  const roles = asked.length ? asked : ['reviewer', 'security'];
  const hash = flags.diff ? hashFileSafe(String(flags.diff)) : (flags.hash || null);
  if (!hash) fail('--diff <cale> (sau --hash) e obligatoriu', 1);
  const pending = needsRecheck(s, roles, hash);
  out({
    ok: true, currentDiffHash: hash, recheck: pending,
    allClean: pending.length === 0,
    note: pending.length
      ? 'Ruleaza inca o data DOAR agentii listati. Un "curat" e valabil doar pentru codul pe care agentul chiar l-a vazut.'
      : 'Toti agentii au dat "curat" pe exact diff-ul curent. Poti iesi din bucla.',
  });
};

// ---- standoff ---------------------------------------------------------

/** Standoff = fixer-ul a RESPINS ID-ul X, iar reviewer-ul a raportat acelasi ID X
 *  din nou. Intersectie de multimi. Zero comparatie semantica — exact judecata pe
 *  care orchestratorul n-are voie sa o faca. */
commands.standoff = (pos, flags) => {
  const s = mustRun(flags);
  const readJson = (p, what) => {
    if (!p || !existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, 'utf8')); }
    catch (e) { fail(`${what} nu e JSON valid (${p}): ${e.message}`, 1); }
  };
  const issues = readJson(flags.issues, 'fisierul de issues') || { issues: [] };
  const resolutions = readJson(flags.resolutions, 'fisierul de resolutions') || { resolutions: [] };

  const rejected = new Map();
  for (const r of resolutions.resolutions || []) {
    if (r && r.status === 'rejected' && r.id) rejected.set(String(r.id), r.reason || '');
  }
  const found = [];
  for (const i of issues.issues || []) {
    if (!i || !i.id) continue;
    const id = String(i.id);
    if (rejected.has(id)) {
      found.push({ id, severity: i.severity || null, detail: i.detail || null, rejectionReason: rejected.get(id) });
    }
  }
  if (found.length) {
    s.standoffs = found;
    writeRun(s);
  }
  out({
    ok: true, standoff: found, count: found.length,
    note: found.length
      ? 'Fixer-ul a respins aceste ID-uri, iar reviewer-ul le-a raportat din nou. Escaladeaza — nu decide tu cine are dreptate.'
      : 'Niciun standoff.',
  });
};

// ---- escaladare -------------------------------------------------------

commands.pause = (pos, flags) => {
  const s = mustRun(flags);
  const budget = checkCounter(s, 'escalations');
  if (budget.exhausted && !flags['no-budget']) {
    console.error(`[pipeline-state] REFUZAT: bugetul de escaladare e consumat (${budget.value}/${budget.limit}).`);
    out({ ok: false, ...budget });
    process.exit(2);
  }
  if (!flags['no-budget']) bumpCounter(s, 'escalations');
  pauseRun(s, flags.reason ? String(flags.reason) : null, flags.payload ? String(flags.payload) : null);
  writeRun(s);
  out({
    ok: true, runId: s.runId, status: s.status,
    escalations: checkCounter(s, 'escalations'),
    note: 'Rularea e in PAUZA, nu abandonata: registrul ramane, deci guard-urile raman active. ' +
          'Relateaza intrebarea agentului VERBATIM si asteapta decizia utilizatorului.',
  });
};

commands.resume = (pos, flags) => {
  const s = mustRun(flags);
  resumeRun(s, flags.decision ? String(flags.decision) : null);
  writeRun(s);
  out({ ok: true, runId: s.runId, status: s.status,
    note: 'Decizia utilizatorului supersedeaza verdictul agentului si primeste propria invocare, fara sa consume contorul.' });
};

commands.finish = (pos, flags) => {
  const s = mustRun(flags);
  const status = flags.status || pos[0];
  if (!['done', 'failed', 'unresolved'].includes(status)) {
    fail('--status trebuie sa fie done | failed | unresolved', 1);
  }
  finishRun(s, status);

  // Raportul se scrie DUPA ce statusul terminal e setat. Reteta il genera inainte
  // de `finish`, deci antetul spunea mereu "rulare active" — inclusiv pe ramura de
  // esec, unde prima linie ar trebui sa fie tocmai verdictul. Ordinea nu mai depinde
  // de disciplina orchestratorului.
  let report = null;
  if (flags.report) {
    report = String(flags.report);
    writeFileSync(report, buildReport(s), 'utf8');
  }

  out({ ok: true, runId: s.runId, finishStatus: status, report: report ? normPath(report) : null,
    note: 'Rularea e inchisa; guard-urile devin inerte pentru aceste repo-uri.' +
      (report ? ' Raportul a fost scris cu starea terminala corecta.' : '') });
};

commands.abandon = (pos, flags) => {
  const s = mustRun(flags);
  deleteRun(s.runId);
  out({ ok: true, runId: s.runId, note: 'Inregistrare stearsa din registru.' });
};

// ---- preflight / buildChurn -------------------------------------------

commands.preflight = (pos, flags) => {
  const s = mustRun(flags);
  s.preflight = {
    ok: flags.ok === true || flags.ok === 'true',
    summary: flags.summary ? String(flags.summary) : null,
    failing: multi(flags.failing, ','),
    ranAt: new Date().toISOString(),
  };
  const churn = multi(flags.churn, ';');
  if (churn.length) s.buildChurn = churn;
  writeRun(s);
  out({ ok: true, preflight: s.preflight, buildChurn: s.buildChurn,
    note: s.preflight.ok
      ? 'Proiectul era sanatos inainte de pipeline — orice esec ulterior apartine acestei rulari.'
      : 'Proiectul era DEJA stricat inainte de pipeline. Esecurile de mai jos sunt CONTEXT, nu blocker-e ale taskului.' });
};

// ---- sonda pentru CLI-ul Backlog.md -----------------------------------

/** Raspunde la intrebarea care conteaza: **pot crea un task AICI cu CLI-ul?**
 *
 *  Reteta verifica inainte doar `backlog --version`. Sonda aia raspunde la alta
 *  intrebare — "exista binarul?" — si a trecut cu 1.47.0 intr-un proiect unde
 *  `backlog task create` esua imediat cu "No Backlog.md project found".
 *  Orchestratorul ramanea intre o varianta (a) care esueaza si o varianta (c)
 *  conditionata de un refuz al utilizatorului care nu avusese loc.
 *
 *  Doua capcane descoperite masurand, nu citind documentatia:
 *    - `backlog task list` iese cu cod 0 SI cand proiectul nu e initializat,
 *      deci codul de iesire nu spune nimic; semnalul e in text.
 *    - `backlog init` e INTERACTIV implicit (deschide un TUI si atarna).
 *      Non-interactiv doar cu `--defaults`. */
commands['backlog-probe'] = (pos, flags) => {
  const root = normPath(flags.root || flags.cwd || process.cwd());
  const NOT_INIT = /No Backlog\.md project found/i;

  const tryForm = (cmd, args) => {
    try {
      const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true, shell: true });
      return { ran: r.status !== null && !r.error, out: String(r.stdout || '') + String(r.stderr || '') };
    } catch {
      return { ran: false, out: '' };
    }
  };

  const forms = [
    { name: 'backlog', cmd: 'backlog', args: ['--version'], list: ['task', 'list'] },
    // `--no-install` e OBLIGATORIU: un `npx backlog` simplu ar descarca si
    // executa un pachet npm strain, care NU e Backlog.md.
    { name: 'npx --no-install backlog', cmd: 'npx', args: ['--no-install', 'backlog', '--version'],
      list: ['--no-install', 'backlog', 'task', 'list'] },
  ];

  let available = null;
  for (const f of forms) {
    const v = tryForm(f.cmd, f.args);
    if (v.ran && /\d+\.\d+\.\d+/.test(v.out)) { available = { ...f, version: (v.out.match(/\d+\.\d+\.\d+/) || [])[0] }; break; }
  }

  // Marcajul unui proiect initializat e fisierul de config.
  const configCandidates = ['backlog/config.yml', '.backlog/config.yml', 'backlog.config.yml', 'config.yml'];
  const configPath = configCandidates.map(c => join(root, c)).find(p => existsSync(p)) || null;

  let initialized = !!configPath;
  let listOutput = null;
  if (available) {
    const l = tryForm(available.cmd, available.list);
    listOutput = l.out.trim().slice(0, 300);
    if (NOT_INIT.test(l.out)) initialized = false;
    else if (l.ran) initialized = true;
  }

  let recommendation, note;
  if (!available) {
    recommendation = 'propose-install';
    note = 'CLI-ul Backlog.md nu e disponibil. PROPUNE utilizatorului `npm i -g backlog.md` ' +
           '(NU `npm i -g backlog` — acela e alt pachet). Daca refuza, creeaza fisierul manual.';
  } else if (initialized) {
    recommendation = 'use-cli';
    note = 'CLI-ul poate crea taskuri aici. Foloseste `task create` cu --ac repetat pentru fiecare criteriu.';
  } else {
    recommendation = 'ask-before-init';
    note = 'CLI-ul EXISTA dar proiectul nu e initializat pentru Backlog.md, deci `task create` va esua. ' +
           'NU rula `backlog init` din proprie initiativa: scrie config si poate restructura backlogul ' +
           'utilizatorului. INTREABA-L. Daca accepta, foloseste forma non-interactiva ' +
           '(`backlog init --defaults`; fara `--defaults` comanda deschide un TUI si atarna). ' +
           'Daca refuza, creeaza fisierul manual — asta NU e o degradare, backlogul ramane lizibil.';
  }

  out({
    ok: true, root,
    cliAvailable: !!available,
    form: available ? available.name : null,
    version: available ? available.version : null,
    projectInitialized: initialized,
    configPath: configPath ? normPath(configPath) : null,
    canCreateTasks: !!available && initialized,
    recommendation,
    initCommand: 'backlog init --defaults',
    listOutput,
    note,
  });
};

// ---- criterii de acceptare (extragere MECANICA) -----------------------

/** Interpretarea criteriilor e exact pasul de rationament pe care REGULA DE AUR
 *  il interzice orchestratorului. Aici e o extragere pur textuala: gaseste
 *  sectiunea, copiaza-o verbatim, numeroteaza bifele. Fara sectiune -> exit 5,
 *  ca orchestratorul sa escaladeze in loc sa inventeze criterii. */
commands.criteria = (pos, flags) => {
  const src = flags.task || pos[0];
  if (!src) fail('--task <cale> e obligatoriu', 1);
  if (!existsSync(src)) fail(`fisierul taskului nu exista: ${src}`, 1);
  const text = readFileSync(src, 'utf8');
  const lines = text.split(/\r?\n/);

  let startIdx = -1, level = 2;
  const headRe = /^(#{1,6})\s*(.+?)\s*$/;
  for (let i = 0; i < lines.length; i++) {
    const m = headRe.exec(lines[i]);
    if (!m) continue;
    if (/^acceptance\s+criteria\b/i.test(m[2]) || /^criterii\s+de\s+acceptare\b/i.test(m[2])) {
      startIdx = i; level = m[1].length; break;
    }
  }
  if (startIdx === -1) {
    console.error('[pipeline-state] Taskul nu are o sectiune "## Acceptance Criteria". ' +
      'NU inventa criterii: escaladeaza catre utilizator si cere-i sa o adauge.');
    out({ ok: false, reason: 'no-acceptance-criteria-section', task: normPath(src) });
    process.exit(5);
  }

  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const m = headRe.exec(lines[i]);
    if (m && m[1].length <= level) break;
    body.push(lines[i]);
  }

  const boxRe = /^\s*[-*+]\s*\[([ xX])\]\s*(.+?)\s*$/;
  const bulletRe = /^\s*[-*+]\s+(?!\[)(.+?)\s*$/;
  let items = [];
  let mode = 'checkbox';
  for (const l of body) {
    const m = boxRe.exec(l);
    if (m) items.push({ done: m[1].toLowerCase() === 'x', text: m[2] });
  }
  if (!items.length) {
    mode = 'bullet';
    for (const l of body) {
      const m = bulletRe.exec(l);
      if (m) items.push({ done: false, text: m[1] });
    }
  }
  if (!items.length) {
    console.error('[pipeline-state] Sectiunea de Acceptance Criteria exista dar nu contine niciun criteriu ' +
      '(nicio bifa "- [ ]" si niciun bullet). Escaladeaza — nu deduce criterii din descriere.');
    out({ ok: false, reason: 'no-criteria-items', task: normPath(src) });
    process.exit(5);
  }

  const taskId = flags.id || basename(src).replace(/\.md$/i, '');
  const numbered = items.map((it, i) => `AC${i + 1}. ${it.text}`);
  const doc = [
    `# Acceptance Criteria — ${taskId}`,
    ``,
    `Fiecare criteriu are un ID STABIL. Foloseste EXACT aceste ID-uri (AC1, AC2, ...) cand`,
    `raportezi ceva legat de un criteriu. Criteriile de aici bat planul de implementare:`,
    `daca planul si un criteriu se contrazic, criteriul castiga.`,
    ``,
    ...numbered,
    ``,
    `---`,
    ``,
    `## Sursa verbatim (${basename(src)})`,
    ``,
    ...body,
    ``,
  ].join('\n');

  const dest = flags.out || null;
  if (dest) writeFileSync(dest, doc, 'utf8');
  out({ ok: true, task: normPath(src), taskId, count: items.length, mode, out: dest ? normPath(dest) : null, ids: items.map((_, i) => `AC${i + 1}`) });
};

// ---- plafon pe fisiere mari (test-results) ----------------------------

/** Un `npm test` verbose sau un build Gradle produce zeci de mii de linii, citite
 *  integral de reviewer si verifier. Un singur fisier poate manca tot contextul
 *  unui agent. Pastram capetele si semnalam unde e integralul. */
commands.truncate = (pos, flags) => {
  const src = flags.in || pos[0];
  if (!src) fail('--in <cale> e obligatoriu', 1);
  if (!existsSync(src)) fail(`fisierul nu exista: ${src}`, 1);
  const head = Number(flags.head || 60);
  const tail = Number(flags.tail || 190);
  const dest = flags.out || src;
  const full = flags.full || (String(dest).replace(/(\.[^.\\/]+)?$/, '') + '.full.txt');

  const text = readFileSync(src, 'utf8');
  const lines = text.split(/\r?\n/);
  if (lines.length <= head + tail + 5) {
    if (dest !== src) writeFileSync(dest, text, 'utf8');
    return out({ ok: true, truncated: false, lines: lines.length, out: normPath(dest) });
  }
  writeFileSync(full, text, 'utf8');
  const omitted = lines.length - head - tail;
  const body = [
    `[trunchiat de dev-pipeline: ${lines.length} linii in total. Integralul: ${normPath(full)}`,
    ` Citeste integralul DOAR daca fragmentele de mai jos nu-ti ajung.]`,
    ``,
    ...lines.slice(0, head),
    ``,
    `[... ${omitted} linii omise din mijloc ...]`,
    ``,
    ...lines.slice(-tail),
  ].join('\n');
  writeFileSync(dest, body, 'utf8');
  out({ ok: true, truncated: true, originalLines: lines.length, omitted, out: normPath(dest), full: normPath(full) });
};

// ---- modele -----------------------------------------------------------

commands.models = (pos, flags) => {
  const s = mustRun(flags);
  if (flags.set) {
    const set = parseKV(flags.set);
    for (const [role, m] of Object.entries(set)) {
      if (!ROLES.includes(role)) fail(`rol necunoscut: ${role}`, 1);
      if (!validModelName(m)) {
        fail(`nume de model invalid pentru ${role}: "${m}". Astept un token de CLI ` +
             `(litere, cifre, . _ : @ / -), nu o fraza. Numele valabile le stie \`codex exec\`.`, 1);
      }
      s.models[role] = m;   // rolurile nementionate raman NEATINSE
    }
    writeRun(s);
  }
  if (flags.effort) {
    const set = parseKV(flags.effort);
    if (!s.efforts) s.efforts = {};
    for (const [role, e] of Object.entries(set)) {
      if (!ROLES.includes(role)) fail(`rol necunoscut: ${role}`, 1);
      if (!EFFORT_ENUM.includes(e)) {
        fail(`efort necunoscut pentru ${role}: "${e}" (acceptate: ${EFFORT_ENUM.join(', ')}).`, 1);
      }
      s.efforts[role] = e;
    }
    writeRun(s);
  }
  const mr = resolveModels(s, parseKV(flags['project-models']), parseKV(flags['project-efforts']));
  out({ ok: true, models: mr.resolved, sources: mr.sources,
    efforts: mr.efforts, effortSources: mr.effortSources,
    warning: mr.warning, modelNote: mr.note, effortNote: mr.effortNote,
    note: 'Precedenta: cererea rularii > project.md > default-ul rolului. Nu se scrie NICIODATA in project.md sau in fisierele pluginului.' });
};

// ---- capturi de subagenti ---------------------------------------------

/** Mesajele brute ale agentilor, cel mai recent primul.
 *
 *  Aici Codex e mai bine servit decat Claude Code. Acolo, hook-ul `SubagentStop` scrie
 *  intr-un alias comun (`last-subagent.txt`) pe care al doilea agent il suprascrie, deci
 *  reviewer-ul si security-ul TREBUIE pornite secvential ca sa nu se amestece verdictele.
 *  Aici fiecare call isi are propriul `raw-<call_id>.md` — in `exec` il scrie chiar
 *  `--output-last-message`, in `native` il scrie orchestratorul dupa wait. Nu exista
 *  alias partajat, deci nu exista coliziune, deci reviewer si security POT rula in
 *  paralel in modul `exec`. (In `native` raman secventiali, dar din alt motiv: mutation
 *  guard-ul nu poate atribui o modificare unuia dintre doi agenti care ruleaza deodata.)
 *
 *  Rolul il citim din `call_id`, care prin conventie il contine. */
const ROLE_HINTS = [
  ['planner', /(^|_)plan(ner)?(_|$)/], ['implementer', /(^|_)impl(ement(er)?)?(_|$)/],
  ['reviewer', /(^|_)review(er)?(_|$)/], ['security', /(^|_)sec(urity)?(_|$)/],
  ['fixer', /(^|_)fix(er)?(_|$)/], ['verifier', /(^|_)verif(y|ier)(_|$)/],
];
function roleFromCallId(callId) {
  for (const [role, re] of ROLE_HINTS) if (re.test(callId)) return role;
  return null;
}

commands.captures = (pos, flags) => {
  const s = mustRun(flags);
  const t = tmpDir(s);
  if (!existsSync(t)) return out({ ok: true, captures: [], roleTagged: false });
  const files = readdirSync(t).filter(n => /^raw-.+\.md$/.test(n));
  const rows = files.map(n => {
    let mtime = null, size = 0;
    try { const st = statSync(join(t, n)); mtime = st.mtime.toISOString(); size = st.size; } catch { /* ignora */ }
    const callId = (/^raw-(.+)\.md$/.exec(n) || [])[1] || null;
    return { file: n, path: normPath(join(t, n)), mtime, size, callId, role: callId ? roleFromCallId(callId) : null };
  }).sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
  const untagged = rows.filter(r => !r.role).map(r => r.file);
  const roleTagged = rows.length > 0 && untagged.length === 0;
  out({
    ok: true, captures: rows, roleTagged, untagged,
    note: roleTagged
      ? 'Fiecare captura isi poarta rolul in call_id. Poti lega verdictul de agent fara sa te bazezi pe ordine.'
      : (rows.length
        ? 'Unele call_id-uri nu contin rolul, deci capturile lor se disting doar prin ordine. ' +
          'Pune rolul in call_id (ex. dp_034_a1_review_c2) ca sa nu depinzi de ordine.'
        : 'Nicio captura inca.'),
  });
};

// ---- fisa de job (echivalentul codex al antetului de prompt) ----------

/** Sandbox-ul NU e o alegere a orchestratorului: e o functie de rol. Read-only pentru
 *  cine judeca, workspace-write pentru cine scrie. Calculat aici ca sa nu poata fi
 *  gresit intr-un prompt scris de mana. */
const ROLE_SANDBOX = {
  planner: 'read-only', reviewer: 'read-only', security: 'read-only', verifier: 'read-only',
  implementer: 'workspace-write', fixer: 'workspace-write',
};
const WRITES_TO_REPO = new Set(['implementer', 'fixer']);

// Radacina pluginului, din propria locatie: scripts/ -> dev-pipeline/
const PLUGIN_ROOT = normPath(dirname(dirname(fileURLToPath(import.meta.url))));

/** `codex exec --output-schema` impune STRUCTURAL forma ultimului mesaj. Asta e o
 *  parghie pe care Claude Code nu o are: acolo, un verdict prost formatat se prinde
 *  abia la `PJ parse` si costa o repornire. Aici nu mai apare deloc.
 *
 *  `PJ parse` ramane obligatoriu si dupa: schema garanteaza FORMA (chei, tipuri,
 *  enum-uri), nu semantica — prefixele de ID pe ciclu, coerenta lui `unachievable`
 *  cu `missing`, completitudinea fata de `--expect-ids`. Alea sunt reguli ale
 *  pipeline-ului, nu ale JSON-ului.
 *
 *  Modul `plan` NU primeste schema: raspunsul lui legitim e ori planul in proza, ori
 *  blocul `specProblem`. O schema ar forta unul din ele si ar sterge exact optiunea
 *  care face planner-ul capabil sa refuze o specificatie defecta. */
function schemaFor(role, mode) {
  const f = n => normPath(join(PLUGIN_ROOT, 'scripts', 'schemas', n));
  if (role === 'reviewer' || role === 'security') return f('issues.schema.json');
  if (role === 'verifier') return f('verify.schema.json');
  if (role === 'planner' && mode === 'gap') return f('gap.schema.json');
  if (role === 'planner' && mode === 'adjudication') return f('rulings.schema.json');
  return null;
}

/** Iesirea normalizata a fiecarui rol. Cele per-repo poarta numele repo-ului in ele:
 *  la multi-repo, doi writeri in acelasi TMP si-ar suprascrie fisierul, iar un ID
 *  disparut din `resolutions.json` se citeste ca "fixer-ul n-a vazut constatarea". */
function roleOutputs(role, callId, repoName) {
  const sfx = repoName ? `-${repoName}` : '';
  switch (role) {
    case 'planner': return { last: 'plan.md', writes: [] };
    case 'implementer': return { last: `implement-summary-${callId}.md`, writes: [`plan-disputes${sfx}.json`] };
    case 'reviewer': return { last: 'review-verdict.md', writes: [] };
    case 'security': return { last: 'security-verdict.md', writes: [] };
    case 'fixer': return { last: `fix-summary-${callId}.md`, writes: [`resolutions${sfx}.json`] };
    case 'verifier': return { last: 'verify-verdict.md', writes: [] };
    default: return { last: `raw-${callId}.md`, writes: [] };
  }
}

commands.job = (pos, flags) => {
  const s = mustRun(flags);
  const tmp = tmpDir(s);
  const role = flags.role;
  if (!ROLES.includes(role)) fail(`--role trebuie sa fie unul din: ${ROLES.join(', ')}`, 1);
  const callId = flags['call-id'];
  if (!callId) fail('--call-id e obligatoriu (unic per agent SI per retry)', 1);
  if (!/^[a-z0-9_]+$/.test(callId)) {
    fail(`--call-id invalid: "${callId}". Doar litere mici, cifre si underscore — separatorii ` +
         'altfel ajung in nume de fisiere si in argumente de CLI.', 1);
  }
  const backend = flags.backend || 'exec';
  if (!['native', 'exec'].includes(backend)) fail('--backend trebuie sa fie native sau exec', 1);

  const repos = s.repos || [];
  const repoName = flags.repo || null;
  const repo = repoName ? repos.find(r => r.name === repoName) : null;
  if (repoName && !repo) fail(`repo necunoscut: ${repoName} (definite: ${repos.map(r => r.name).join(', ')})`, 1);

  // Un writer fara repo tinta, cand exista mai multe, e exact clasa de eroare pe care
  // fisa de job exista ca sa o previna: ar primi directorul altcuiva.
  if (WRITES_TO_REPO.has(role) && !repo && repos.length > 1) {
    fail(`rolul ${role} scrie in cod, iar proiectul are ${repos.length} repo-uri: ` +
         '--repo e obligatoriu, ca sa nu primeasca directorul altui repo.', 1);
  }
  const cwd = WRITES_TO_REPO.has(role)
    ? (repo ? repo.path : (repos[0] ? repos[0].path : s.root))
    : s.root;
  const sandbox = ROLE_SANDBOX[role];
  const outs = roleOutputs(role, callId, WRITES_TO_REPO.has(role) && repos.length > 1 ? (repo && repo.name) : null);

  // Fisierul de rol traieste in PLUGIN, nu in TMP. Varianta 0.8 cerea orchestratorului
  // sa copieze cele cinci sabloane in TMP inlocuind `<TMP>` peste tot — un pas manual,
  // repetat la fiecare rulare, in care o singura substitutie ratata dadea un agent care
  // citeste cai inexistente. Acum fisa de job poarta toate caile absolute, deci rolul
  // poate ramane static si partajat.
  const roleFile = normPath(join(PLUGIN_ROOT, 'agents', `${role}.md`));
  const rawFile = normPath(join(tmp, `raw-${callId}.md`));
  const jobFile = normPath(join(tmp, `job-${callId}.md`));
  const reads = multi(flags.reads, ',').map(f => normPath(join(tmp, f)));
  const build = flags.build ? String(flags.build) : '(niciuna configurata)';
  const test = flags.test ? String(flags.test) : '(niciuna configurata)';

  const mr = resolveModels(s, parseKV(flags['project-models']), parseKV(flags['project-efforts']));
  const model = mr.resolved[role], effort = mr.efforts[role];

  const L = [];
  L.push(`# Job ${callId}`);
  L.push('');
  L.push('Citeste acest fisier si executa EXCLUSIV jobul descris aici.');
  L.push('');
  L.push('## Identitate');
  L.push('');
  L.push(`- **Rol:** ${role} — instructiunile complete sunt in fisierul de rol de mai jos.`);
  L.push(`- **Fisier de rol (citeste-l INTAI):** ${roleFile}`);
  L.push(`- **RUN:** ${s.runId}`);
  L.push(`- **Etapa:** ${flags.stage || s.stage || '(nespecificata)'}` +
    (flags.cycle ? ` · ciclul ${flags.cycle}` : '') + (flags.attempt ? ` · incercarea ${flags.attempt}` : ''));
  L.push(`- **Mecanism:** ${backend}${backend === 'exec' ? ` (sandbox \`${sandbox}\`)` : ' (sandbox impus prin regula de rol + mutation guard)'}`);
  if (flags.mode) L.push(`- **Mod:** ${flags.mode}`);
  L.push('');
  L.push('## Cai absolute (foloseste EXACT aceste cai)');
  L.push('');
  L.push(`- **TMP:** ${tmp}`);
  L.push(`- **Workspace:** ${normPath(s.root)}`);
  L.push(`- **Repo tinta / workdir:** ${normPath(cwd)}`);
  L.push(`- **DIRECTOR DE LUCRU pentru build/test:** ${normPath(cwd)}`);
  L.push(`- **COMANDA DE BUILD (verbatim):** ${build}`);
  L.push(`- **COMANDA DE TEST (verbatim):** ${test}`);
  L.push('');
  L.push('Ruleaza build/test DOAR din directorul de mai sus. Daca o comanda pare sa lipseasca din');
  L.push('mediu, verifica intai ca esti in acel director — cel mai frecvent "lipseste X" inseamna');
  L.push('cwd gresit, nu mediu incomplet.');
  L.push('');
  L.push('Directorul tau de lucru curent poate fi ALT proiect, pe alt branch. E normal si asteptat:');
  L.push('orchestratorul ruleaza dintr-o sesiune care nu e neaparat in repo-ul taskului. Ignora-l');
  L.push('complet si foloseste doar caile absolute de mai sus. Nu e nevoie sa raportezi discrepanta.');
  L.push('');
  L.push('Daca vreo VALOARE de mai sus arata ca un placeholder neexpandat (contine "<" sau ">"),');
  L.push('RAPORTEAZA asta in mesajul final si continua cu munca. NU refuza sa lucrezi.');
  L.push('');
  if (reads.length) {
    L.push('## Fisiere de citit');
    L.push('');
    for (const f of reads) L.push(`- ${f}`);
    L.push('');
  }
  if (outs.writes.length) {
    L.push('## Fisiere pe care le SCRII in TMP');
    L.push('');
    for (const f of outs.writes) L.push(`- ${normPath(join(tmp, f))}`);
    L.push('');
    L.push('Scrie EXACT aceste nume. Sunt calculate pentru repo-ul tau: la multi-repo, un nume');
    L.push('generic ar fi suprascris de writerul celuilalt repo, iar constatarile lui ar disparea.');
    L.push('');
  }
  L.push('## Interdictii (valabile indiferent de sandbox)');
  L.push('');
  L.push('- NU face `git commit`, `git push`, `git merge`, `git tag` si nicio operatie git distructiva.');
  L.push('- NU face `git add`, `git mv`, `git rm`: scriu in indexul REAL, iar diff-ul pipeline-ului se');
  L.push('  bazeaza pe un index aruncabil. Redenumesti cu `mv`, stergi cu `rm` — diff-ul le prinde corect.');
  L.push('- NU instala dependinte si NU folosi reteaua. Le instaleaza orchestratorul.');
  L.push('- NU porni alti subagenti. Esti agent leaf.');
  if (sandbox === 'read-only') {
    L.push('- Esti READ-ONLY: nu modifica niciun fisier, nici in repo, nici in TMP.');
  }
  L.push('');
  L.push('## Iesire');
  L.push('');
  L.push(`ULTIMUL tau mesaj = ce cere fisierul de rol. Orchestratorul il normalizeaza in \`${outs.last}\`.`);
  if (schemaFor(role, flags.mode)) {
    L.push('');
    L.push('Ultimul mesaj e validat STRUCTURAL fata de o schema JSON (`--output-schema`): raspunde');
    L.push('numai cu obiectul JSON cerut de rol, fara text in jurul lui si fara fence.');
  }
  if (flags.note) { L.push(''); L.push(String(flags.note)); }
  L.push('');

  writeFileSync(jobFile, L.join('\n'), 'utf8');

  const schema = schemaFor(role, flags.mode);

  const q = v => `"${String(v).replace(/"/g, '\\"')}"`;
  const execCmd = [
    'codex exec',
    `--sandbox ${sandbox}`,
    '--skip-git-repo-check',
    model && model !== 'inherit' ? `--model ${model}` : null,
    effort && effort !== 'inherit' ? `--config model_reasoning_effort=${q(effort)}` : null,
    `--cd ${q(cwd)}`,
    // Writerii au de scris fisiere in TMP (`plan-disputes-*.json`, `resolutions-*.json`),
    // iar TMP e in AFARA repo-ului lor. Cu `workspace-write` si `--cd <repo>`, scrierea
    // acolo e refuzata de sandbox — deci disputele si rezolutiile ar disparea tacut,
    // iar orchestratorul ar citi absenta lor ca "writerul n-a avut nimic de spus".
    WRITES_TO_REPO.has(role) ? `--add-dir ${q(tmp)}` : null,
    schema ? `--output-schema ${q(schema)}` : null,
    `--output-last-message ${q(rawFile)}`,
    q(`Citeste fisierul ${jobFile} si executa exclusiv jobul descris acolo.`),
  ].filter(Boolean).join(' ');

  out({
    ok: true, job: jobFile, callId, role, backend, sandbox, cwd: normPath(cwd),
    roleFile, raw: rawFile, normalizedOutput: normPath(join(tmp, outs.last)),
    writes: outs.writes.map(f => normPath(join(tmp, f))),
    model, effort, schema,
    addDir: WRITES_TO_REPO.has(role) ? tmp : null,
    execCommand: backend === 'exec' ? execCmd : null,
    nativeMessage: backend === 'native' ? `Citeste fisierul ${jobFile} si executa exclusiv jobul descris acolo.` : null,
    note: backend === 'native'
      ? 'In modul nativ: task_name = call_id, fork_turns = "none", si aplica mutation guard pentru rolurile read-only.'
      : 'Ruleaza execCommand ca atare. Sandbox-ul e derivat din rol, nu ales de tine.',
  });
};

// ---- mutation guard pentru joburile native read-only ------------------

/** In modul `exec`, `--sandbox read-only` chiar opreste scrierile: nu e nevoie de nimic.
 *  In modul `native`, API-ul de spawn nu ofera sandbox per copil, deci read-only ramane
 *  o REGULA DE ROL. Guard-ul asta o verifica dupa fapt: snapshot inainte, snapshot dupa,
 *  comparatie. Detecteaza, nu previne — si nu atribuie autorul.
 *
 *  Varianta 0.8 descria in prompt un manifest cu excluderi (`node_modules`, `.angular`,
 *  `dist`, `.venv`, cache-uri, artefacte de build...) si un buget de 60 de secunde, pentru
 *  ca enumera recursiv workspace-ul. Aici nu mai enumeram nimic recursiv in afara de
 *  folderul de backlog: starea repo-urilor o da GIT, care stie deja ce e ignorat, iar din
 *  TMP ne uitam la o LISTA FIXA de fisiere semantice. Consecinta: lista de excluderi
 *  dispare, si odata cu ea si bugetul, si cazul MAX_PATH pe Windows, si falsele pozitive
 *  din cache-uri care se modifica singure. */

const GUARDED_TMP = [
  'task.md', 'plan.md', 'criteria.md', 'diff.patch', 'missing.md', 'nits.md',
  'issues.json', 'security.json', 'ramase.json', 'verify.json',
  'baseline-tests.txt', 'test-results.txt',
];
const GUARDED_TMP_RE = /^(resolutions|plan-disputes)(-.*)?\.json$/;

function guardDir(runId) {
  return join(tmpdir(), 'dev-pipeline-guard', runId);
}

function gitOut(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout).trim() : null;
}

/** Fisiere obisnuite dintr-un director, recursiv. Folosit DOAR pe folderul de backlog,
 *  care e mic prin natura lui. Fara symlink-uri: inregistram legatura, nu tinta. */
function walkFiles(dir, base = dir, acc = [], depth = 0) {
  if (depth > 12) return acc;
  let names;
  try { names = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of names) {
    if (e.name === '.git') continue;
    const full = join(dir, e.name);
    if (e.isSymbolicLink()) { acc.push({ path: normPath(full), kind: 'symlink' }); continue; }
    if (e.isDirectory()) { walkFiles(full, base, acc, depth + 1); continue; }
    if (e.isFile()) acc.push({ path: normPath(full), kind: 'file' });
  }
  return acc;
}

function takeSnapshot(state, backlogDir) {
  const tmp = tmpDir(state);
  const snap = { repos: {}, files: {} };

  // Starea repo-urilor: git vede deja tot ce e tracked SI untracked, si respecta
  // .gitignore. E o singura comanda per repo, indiferent cate fisiere are proiectul.
  for (const repo of state.repos || []) {
    snap.repos[repo.name] = {
      head: gitOut(repo.path, ['rev-parse', 'HEAD']),
      ref: gitOut(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD']),
      status: hashContent(Buffer.from(
        gitOut(repo.path, ['status', '--porcelain=v2', '--untracked-files=all']) || '', 'utf8')),
    };
  }

  const add = f => {
    try {
      const st = statSync(f);
      snap.files[normPath(f)] = { size: st.size, hash: hashFileSafe(f) };
    } catch { /* absent: absenta insasi e o stare, si o comparam ca atare */ }
  };

  // Backlogul: un rol read-only nu are ce cauta acolo.
  if (backlogDir && existsSync(backlogDir)) for (const e of walkFiles(backlogDir)) add(e.path);

  // Inputurile semantice din TMP. Lista fixa, nu tot directorul: restul TMP-ului e
  // spatiul de lucru al ORCHESTRATORULUI si se schimba legitim intre snapshot-uri.
  if (existsSync(tmp)) {
    for (const n of readdirSync(tmp)) {
      if (GUARDED_TMP.includes(n) || GUARDED_TMP_RE.test(n)) add(join(tmp, n));
    }
  }
  return snap;
}

function diffSnapshots(before, after) {
  const changes = [];
  for (const [name, b] of Object.entries(before.repos)) {
    const a = after.repos[name];
    if (!a) { changes.push({ what: `repo ${name}`, detail: 'disparut din snapshot' }); continue; }
    if (b.head !== a.head) changes.push({ what: `repo ${name}`, detail: `HEAD ${b.head} -> ${a.head}` });
    if (b.ref !== a.ref) changes.push({ what: `repo ${name}`, detail: `branch ${b.ref} -> ${a.ref}` });
    if (b.status !== a.status) changes.push({ what: `repo ${name}`, detail: 'working tree modificat (git status difera)' });
  }
  const keys = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  for (const k of keys) {
    const b = before.files[k], a = after.files[k];
    if (b && !a) changes.push({ what: k, detail: 'sters' });
    else if (!b && a) changes.push({ what: k, detail: 'creat' });
    else if (b && a && b.hash !== a.hash) changes.push({ what: k, detail: 'continut modificat' });
  }
  return changes;
}

commands.guard = (pos, flags) => {
  const action = pos[0] || flags.action;
  if (!['snapshot', 'compare', 'clear'].includes(action)) {
    fail('guard snapshot --phase before|after | guard compare | guard clear', 1);
  }
  const s = mustRun(flags);
  const callId = flags['call-id'];
  if (action !== 'clear' && !callId) fail('--call-id e obligatoriu', 1);
  const gdir = guardDir(s.runId);
  ensureDir(gdir);

  if (action === 'clear') {
    let n = 0;
    try { for (const f of readdirSync(gdir)) { unlinkSync(join(gdir, f)); n++; } } catch { /* ignora */ }
    return out({ ok: true, cleared: n, dir: normPath(gdir) });
  }

  if (action === 'snapshot') {
    const phase = flags.phase;
    if (!['before', 'after'].includes(phase)) fail('--phase trebuie sa fie before sau after', 1);
    const t0 = Date.now();
    const snap = takeSnapshot(s, flags.backlog ? normPath(flags.backlog) : null);
    const f = join(gdir, `${phase}-${callId}.json`);
    writeFileSync(f, JSON.stringify(snap), 'utf8');
    return out({
      ok: true, phase, callId, file: normPath(f),
      repos: Object.keys(snap.repos).length, files: Object.keys(snap.files).length,
      ms: Date.now() - t0,
      note: 'Snapshot-ul e in afara workspace-ului, deci nu se auto-detecteaza.',
    });
  }

  // compare
  const fb = join(gdir, `before-${callId}.json`), fa = join(gdir, `after-${callId}.json`);
  if (!existsSync(fb)) fail(`lipseste snapshot-ul "before" pentru ${callId} — nu poti valida un job nativ read-only fara el`, 1);
  if (!existsSync(fa)) fail(`lipseste snapshot-ul "after" pentru ${callId}`, 1);
  const before = JSON.parse(readFileSync(fb, 'utf8'));
  const after = JSON.parse(readFileSync(fa, 'utf8'));
  const changes = diffSnapshots(before, after);
  if (changes.length) {
    const report = join(gdir, `mutation-${callId}.md`);
    writeFileSync(report, [
      `# Mutatie detectata — ${callId}`, '',
      'Un rol read-only a modificat starea. Verdictul lui NU se accepta.', '',
      ...changes.map(c => `- **${c.what}** — ${c.detail}`), '',
      'Nu face revert automat: pastreaza modificarile pentru inspectie si cere directie.',
    ].join('\n'), 'utf8');
    console.error('[pipeline-state] mutatie detectata la ' + callId);
    out({ ok: false, clean: false, callId, changes, report: normPath(report) });
    process.exit(2);
  }
  out({ ok: true, clean: true, callId, changes: [] });
};

// ---- git hooks (singurul enforcement real pe Codex) -------------------

const HOOK_KINDS = ['pre-commit', 'pre-push', 'pre-merge-commit'];
const HOOK_MARK = '# dev-pipeline guard';

/** Hook-ul e un shim de doua linii care deleaga in Node. Deliberat: logica lui e
 *  aceeasi pe toate cele trei hook-uri si se schimba odata cu pluginul, nu odata cu
 *  fiecare repo in care a fost copiata. Un hook cu logica inauntru ramane la versiunea
 *  de la instalare si diverge tacut. */
function hookBody(kind) {
  const guard = normPath(join(PLUGIN_ROOT, 'hooks', 'git-guard.mjs'));
  return [
    '#!/bin/sh',
    `${HOOK_MARK} — generat automat; sterge acest fisier ca sa dezinstalezi guard-ul`,
    `exec node "${guard}" ${kind} "$@"`,
    '',
  ].join('\n');
}

commands.hooks = (pos, flags) => {
  const action = pos[0] || flags.action || 'status';
  if (!['install', 'uninstall', 'status'].includes(action)) {
    fail('hooks install | uninstall | status', 1);
  }
  const s = mustRun(flags);
  const results = [];

  for (const repo of s.repos || []) {
    const dir = join(repo.path, '.git', 'hooks');
    const entry = { repo: repo.name, path: normPath(dir), hooks: {} };
    if (!existsSync(join(repo.path, '.git'))) {
      entry.error = 'nu e repo git (sau .git e fisier de worktree)';
      results.push(entry);
      continue;
    }
    for (const kind of HOOK_KINDS) {
      const f = join(dir, kind);
      const exists = existsSync(f);
      let mine = false, other = false;
      if (exists) {
        try { mine = readFileSync(f, 'utf8').includes(HOOK_MARK); } catch { /* ignora */ }
        other = !mine;
      }
      if (action === 'status') { entry.hooks[kind] = exists ? (mine ? 'instalat' : 'strain') : 'absent'; continue; }
      if (action === 'install') {
        // Un hook strain (husky, pre-commit, lefthook) NU se suprascrie. Pipeline-ul
        // ruleaza in proiectul altcuiva; a-i sterge automatizarea ca sa-si puna a lui
        // e exact genul de gest pe care nu il repari cu un mesaj de log.
        if (other) { entry.hooks[kind] = 'sarit (exista un hook strain)'; continue; }
        try {
          ensureDir(dir);
          writeFileSync(f, hookBody(kind), 'utf8');
          try { chmodSync(f, 0o755); } catch { /* pe Windows nu conteaza */ }
          entry.hooks[kind] = 'instalat';
        } catch (e) { entry.hooks[kind] = `esuat: ${e.message}`; }
        continue;
      }
      if (action === 'uninstall') {
        if (!exists) { entry.hooks[kind] = 'absent'; continue; }
        if (other) { entry.hooks[kind] = 'sarit (hook strain, nu e al nostru)'; continue; }
        try { unlinkSync(f); entry.hooks[kind] = 'sters'; }
        catch (e) { entry.hooks[kind] = `esuat: ${e.message}`; }
      }
    }
    results.push(entry);
  }

  const skipped = results.flatMap(r => Object.entries(r.hooks)
    .filter(([, v]) => String(v).startsWith('sarit'))
    .map(([k]) => `${r.repo}/${k}`));

  out({
    ok: true, action, repos: results,
    warning: skipped.length
      ? `Hook-uri sarite fiindca exista deja unul strain: ${skipped.join(', ')}. ` +
        'Probabil husky sau alt tool de hooks. Spune-i utilizatorului — in acele repo-uri ' +
        'guard-ul NU e activ, iar regula "fara commit inainte de Done" ramane doar o instructiune.'
      : null,
    note: 'Guard-ul e inert cat timp nu exista o rulare activa pe repo. `--no-verify` il ocoleste: ' +
      'e anti-greseala, nu anti-sabotaj.',
  });
};

// ---- istoric de constatari --------------------------------------------

/** Acumuleaza in starea rularii ce au gasit agentii si ce a facut fixer-ul.
 *  Fisierele din tmp/ sunt de lucru si se suprascriu la fiecare ciclu; raportul
 *  are nevoie de tot ce s-a intamplat, nu doar de ultima fotografie. */
commands.record = (pos, flags) => {
  const s = mustRun(flags);
  const what = flags.what || pos[0];
  const file = flags.in || pos[1];
  if (!['findings', 'resolutions'].includes(what)) fail('--what trebuie sa fie findings | resolutions', 1);
  if (!file || !existsSync(file)) fail(`fisierul nu exista: ${file}`, 1);
  let d;
  try { d = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { fail(`${file} nu e JSON valid: ${e.message}`, 1); }

  const cycle = flags.cycle !== undefined ? Number(flags.cycle) : (s.counters.reviewCycles || 0);
  s.findings = s.findings || [];
  s.resolutions = s.resolutions || [];
  let added = 0;

  if (what === 'findings') {
    for (const it of d.issues || []) {
      if (!it || !it.id) continue;
      const at = s.findings.findIndex(f => f.id === it.id);
      const rec = { ...it, cycle };
      if (at === -1) { s.findings.push(rec); added++; } else { s.findings[at] = rec; }
    }
  } else {
    for (const it of d.resolutions || []) {
      if (!it || !it.id) continue;
      const at = s.resolutions.findIndex(f => f.id === it.id);
      const rec = { ...it, cycle };
      if (at === -1) { s.resolutions.push(rec); added++; } else { s.resolutions[at] = rec; }
    }
  }
  writeRun(s);
  out({ ok: true, what, cycle, added, total: what === 'findings' ? s.findings.length : s.resolutions.length });
};

// ---- raport final -----------------------------------------------------

/** Construieste raportul din starea rularii. Extras din `commands.report` ca sa
 *  poata fi apelat SI de `finish`, dupa setarea starii terminale — altfel antetul
 *  spunea mereu "rulare active", inclusiv pe ramura de esec. */
function buildReport(s) {
  const L = [];
  const terminal = s.finishStatus || (s.status === 'paused' ? 'paused' : s.status);
  if (terminal === 'unresolved') {
    L.push(`# UNRESOLVED — pipeline oprit fara verdict`, ``,
      `Rularea a avut nevoie de o decizie umana intr-un context neinteractiv.`, ``);
  } else if (terminal === 'failed') {
    L.push(`# ESUAT — verificarea nu a trecut`, ``);
  } else if (terminal === 'done') {
    L.push(`# Raport dev-pipeline`, ``);
  } else {
    L.push(`# Raport dev-pipeline (rulare ${terminal})`, ``);
  }
  L.push(`- **Run:** \`${s.runId}\``);
  if (s.taskId) L.push(`- **Task:** ${s.taskId}`);
  if (s.branch) L.push(`- **Branch:** \`${s.branch}\``);
  L.push(`- **Repo-uri:** ${(s.repos || []).map(r => r.name).join(', ') || '—'}`);
  L.push(`- **Pornit:** ${s.startedAt}`);
  if (s.finishedAt) L.push(`- **Terminat:** ${s.finishedAt}`);
  L.push(``, `## Bugete consumate`, ``, `| Contor | Consumat | Limita |`, `| --- | --- | --- |`);
  for (const k of Object.keys(LIMITS)) L.push(`| ${k} | ${s.counters[k] || 0} | ${LIMITS[k]} |`);

  if (s.preflight) {
    L.push(``, `## Starea proiectului INAINTE de pipeline`, ``);
    L.push(s.preflight.ok
      ? `Build si teste treceau. Orice esec de mai tarziu apartine acestei rulari.`
      : `Proiectul era **deja stricat** inainte sa fie atins: ${(s.preflight.failing || []).join(', ') || s.preflight.summary || 'vezi baseline-tests.txt'}.`);
  }
  if ((s.buildChurn || []).length) {
    L.push(``, `## Artefacte de build excluse din diff`, ``, ...s.buildChurn.map(c => `- \`${c}\``));
  }
  if (Object.keys(s.agentState || {}).length) {
    L.push(``, `## Verdicte finale per agent`, ``);
    for (const [role, a] of Object.entries(s.agentState)) {
      L.push(`- **${role}:** ${a.clean ? 'curat' : 'inca semnala probleme'} (ultima rulare ${a.lastRunAt})`);
    }
  }
  // Constatarile vin din ISTORICUL rularii, nu din fisierele curente din tmp/.
  // `PJ parse --out` suprascrie issues.json la fiecare ciclu (ultimul e de regula gol),
  // iar orchestratorul sterge fisierul la iesirea curata — deci tabelul ramanea gol exact
  // pe calea fericita, adica fix cazul in care PR-ul trebuie sa spuna ce s-a gasit.
  const findings = s.findings || [];
  const resolutions = s.resolutions || [];
  if (findings.length) {
    const resById = new Map(resolutions.map(r => [r.id, r]));
    L.push(``, `## Constatari`, ``, `| ID | Ciclu | Sev. | Repo | Criteriu | Ce | Rezolutie |`,
      `| --- | --- | --- | --- | --- | --- | --- |`);
    for (const i of findings) {
      const r = resById.get(i.id);
      const det = String(i.detail || '').replace(/\|/g, '\\|').slice(0, 160);
      L.push(`| \`${i.id}\` | ${i.cycle ?? '—'} | ${i.severity} | ${i.repo || '—'} | ${i.criterion || '—'} | ${det} | ` +
             `${r ? `${r.status}: ${String(r.reason || '').replace(/\|/g, '\\|').slice(0, 80)}` : '—'} |`);
    }
  }
  if (resolutions.some(r => r.status === 'rejected')) {
    L.push(``, `> **Constatari respinse de fixer.** Daca reviewer-ul nu le-a reraportat in ciclul`,
      `> urmator, respingerea a fost acceptata. Motivele sunt in tabelul de mai sus.`);
  }
  if ((s.standoffs || []).length) {
    L.push(``, `## Standoff-uri (fixer a respins, reviewer a reraportat)`, ``);
    for (const t of s.standoffs) L.push(`- \`${t.id}\` — ${t.detail || ''} · motivul respingerii: ${t.rejectionReason || '—'}`);
  }
  if ((s.escalationLog || []).length) {
    L.push(``, `## Escaladari catre utilizator`, ``);
    for (const e of s.escalationLog) {
      L.push(`- ${e.at} — ${e.reason || 'fara motiv notat'}${e.decision ? ` · decizie: ${e.decision}` : ' · **fara decizie**'}`);
    }
  }
  L.push(``, `## Parcurs`, ``, ...(s.history || []).map(h => `- ${h.at} — ${h.stage}`));
  return L.join('\n') + '\n';
}

commands.report = (pos, flags) => {
  const s = mustRun(flags);
  const terminal = s.finishStatus || (s.status === 'paused' ? 'paused' : s.status);
  const doc = buildReport(s);
  if (flags.out) { writeFileSync(flags.out, doc, 'utf8'); out({ ok: true, out: normPath(flags.out), terminal }); }
  else console.log(doc);
};

// ---------------------------------------------------------------- dispatch

const argv = process.argv.slice(2);
const cmd = argv[0];
if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(`pipeline-state — starea unei rulari dev-pipeline

  start          --root <dir> --repos n=cale [--repos n2=cale] [--task id] [--branch b] [--models rol=model] [--force]
  status         [--run id]
  list
  find           [--cwd dir]
  stage          --run id --name <stagiu> [--label "text"]
  bump           --run id --counter <${Object.keys(LIMITS).join('|')}>
  check          --run id [--counter <nume>]
  reset          --run id --counter <reviewCycles|adjudications|writerRestarts>
  prompt-header  --run id [--repo nume] [--build "cmd"] [--test "cmd"]
  job            --run id --role <rol> --call-id <id> [--repo nume] [--backend native|exec]
                 [--stage n] [--cycle N] [--attempt N] [--mode ...] [--reads f1 --reads f2]
                 [--build "cmd"] [--test "cmd"] [--note "..."]
  gate           open|close|status --run id
  agent          --run id --role <rol> --clean true|false --diff <cale>
  needs-recheck  --run id --diff <cale> [--roles reviewer,security]
  standoff       --run id --issues <cale> --resolutions <cale>
  preflight      --run id --ok true|false [--failing "a,b"] [--churn "dist/**;**/__pycache__/**"] [--summary "..."]
  criteria       --task <cale> --out <cale> [--id task-50]
  truncate       --in <cale> [--out <cale>] [--head 60] [--tail 190]
  models         --run id [--set rol=model ...] [--effort rol=max ...]
                 [--project-models rol=model ...] [--project-efforts rol=nivel ...]
  pause          --run id --reason "..." [--no-budget]
  resume         --run id [--decision "..."]
  finish         --run id --status done|failed|unresolved [--report <cale>]
  abandon        --run id
  captures       --run id
  hooks          install|uninstall|status --run id
  guard          snapshot --run id --call-id <id> --phase before|after [--backlog <cale>]
  guard          compare  --run id --call-id <id>          (exit 2 = mutatie detectata)
  guard          clear    --run id
  record         --what findings|resolutions --in <cale> --run id [--cycle N]
  report         --run id [--out <cale>]

  Flagurile care primesc mai multe valori (--repos, --models, --set, --effort, --reads, --roles,
  --failing, --churn)
  se pot da REPETAT: --repos a=cale --repos b=cale. Aceea e forma sigura pentru cai — o lista
  lipita intr-un singur argument nu e tradusa corect de Git Bash pe Windows.
`);
  process.exit(0);
}
const fn = commands[cmd];
if (!fn) fail(`subcomanda necunoscuta: ${cmd} (ruleaza fara argumente pentru ajutor)`, 1);
const { positional, flags } = parseArgs(argv.slice(1));
try {
  fn(positional, flags);
} catch (e) {
  fail(e && e.stack ? e.stack : String(e), 1);
}
