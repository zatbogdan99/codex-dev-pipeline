#!/usr/bin/env node
// dev-pipeline — extragere si validare a verdictelor JSON emise de subagenti.
//
// Doua reguli stau la baza acestui fisier:
//
//   1. PARSARE DEFENSIVA. Un model poate impacheta verdictul intr-un fence
//      ```json, poate pune proza in jur, poate da un exemplu gresit inainte de
//      verdictul real. Nimic din astea nu e un esec de rationament.
//
//   2. O PROBLEMA DE FORMATARE NU E NICIODATA UN ESEC DE PIPELINE. Orchestratorul
//      reia O SINGURA DATA cu eroarea exacta atasata; daca nici atunci nu iese,
//      ESCALADEAZA catre utilizator. Nu raporteaza "failed" pentru un fence.
//
// Coerenta pe care un prompt n-o poate garanta e impusa aici, in cod:
// `unachievable` cere `allCriteriaMet:false` SI prezenta criteriului in `missing`
// — altfel o rulare reusita ar putea declansa o rescriere de contract.
//
// Coduri de iesire:
//   0  ok, JSON normalizat pe stdout
//   1  eroare de utilizare
//   3  nu s-a gasit niciun JSON (reia subagentul o data, cerandu-i DOAR JSON-ul)
//   4  JSON gasit dar neconform (reia o data, atasand eroarea de mai jos)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

function fail(msg, code = 1) {
  console.error('[pipeline-json] ' + msg);
  process.exit(code);
}
function bad(code, reason, extra) {
  console.error('[pipeline-json] ' + reason);
  console.log(JSON.stringify({ ok: false, code, reason, ...(extra || {}) }, null, 2));
  process.exit(code);
}

function parseArgs(argv) {
  const positional = [], flags = {};
  const put = (k, v) => {
    if (k in flags) flags[k] = Array.isArray(flags[k]) ? [...flags[k], v] : [flags[k], v];
    else flags[k] = v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { put(a.slice(2, eq), a.slice(eq + 1)); continue; }
      const n = argv[i + 1];
      if (n === undefined || n.startsWith('--')) put(a.slice(2), true);
      else { put(a.slice(2), n); i++; }
    } else positional.push(a);
  }
  return { positional, flags };
}

/** Flag dat repetat (`--in a --in b`) sau ca lista (`--in "a,b"`).
 *  Pentru CAI, forma repetata e singura sigura: Git Bash traduce caile POSIX
 *  argument cu argument si lasa netradus tot ce e lipit dupa un separator. */
function multi(v, sep) {
  if (v === undefined || v === true || v === null) return [];
  const parts = Array.isArray(v) ? v : [v];
  return parts.flatMap(p => String(p).split(sep)).map(s => s.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- extragere

/** Toate obiectele JSON echilibrate din text, in ordinea aparitiei.
 *  Respecta sirurile si escape-urile, ca o acolada dintr-un string sa nu
 *  dezechilibreze numaratoarea. */
function balancedObjects(text) {
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { found.push(text.slice(i, j + 1)); i = j; break; }
      }
    }
  }
  return found;
}

/** Prefera blocurile din fence-uri ```json, apoi orice obiect echilibrat.
 *  Alege ULTIMUL candidat care are cheia asteptata de rol — asa un exemplu
 *  gresit citat inainte de verdict nu il suprascrie pe cel real. */
function extract(text, requiredKeys) {
  const fenced = [];
  const fenceRe = /```(?:json|JSON)?\s*\n([\s\S]*?)```/g;
  let m;
  while ((m = fenceRe.exec(text))) fenced.push(m[1]);

  const candidates = [];
  for (const src of [...fenced, text]) {
    for (const raw of balancedObjects(src)) {
      try { candidates.push({ raw, data: JSON.parse(raw) }); } catch { /* nu e JSON */ }
    }
  }
  if (!candidates.length) return { error: 'nu' };

  const withKey = candidates.filter(c =>
    c.data && typeof c.data === 'object' && requiredKeys.some(k => k in c.data));
  if (withKey.length) return { data: withKey[withKey.length - 1].data, matched: true };
  return { data: candidates[candidates.length - 1].data, matched: false };
}

// ---------------------------------------------------------------- scheme

const SEVERITIES = ['blocker', 'major', 'nit'];
const RESOLUTION_STATUS = ['fixed', 'rejected', 'deferred'];
const ROUTE_CHANGES = ['newRoute', 'restatement', 'noAlternative'];
const VERDICTS = ['overturned', 'upheld'];

const isStr = v => typeof v === 'string' && v.trim() !== '';
const isArr = v => Array.isArray(v);

function validateIssues(data, flags) {
  const errs = [];
  if (!isArr(data.issues)) return { errs: ['`issues` lipseste sau nu e o lista'] };
  const prefix = String(flags.prefix || 'R');
  const cycle = String(flags.cycle || '1');
  const seen = new Set();
  data.issues.forEach((it, i) => {
    if (!it || typeof it !== 'object') { errs.push(`issues[${i}] nu e un obiect`); return; }
    if (!isStr(it.id)) it.id = `${prefix}${cycle}-${i + 1}`;      // completare DETERMINISTA
    if (seen.has(it.id)) errs.push(`id duplicat: ${it.id}`);
    seen.add(it.id);
    if (!isStr(it.severity) || !SEVERITIES.includes(String(it.severity).toLowerCase())) {
      errs.push(`issues[${i}].severity trebuie sa fie unul din ${SEVERITIES.join('|')} (primit: ${JSON.stringify(it.severity)})`);
    } else it.severity = String(it.severity).toLowerCase();
    if (!isStr(it.detail)) errs.push(`issues[${i}].detail lipseste (spune CE si UNDE, concret)`);
    if (!isStr(it.repo)) it.repo = flags.repo ? String(flags.repo) : null;
    if (it.criterion !== undefined && it.criterion !== null && !isStr(it.criterion)) {
      errs.push(`issues[${i}].criterion trebuie sa fie un ID de criteriu (ex. "AC3") sau null`);
    }
  });
  return { errs };
}

function validateVerifier(data) {
  const errs = [];
  if (typeof data.allCriteriaMet !== 'boolean') errs.push('`allCriteriaMet` lipseste sau nu e boolean');
  if (!isArr(data.missing)) { data.missing = []; }
  if (data.notes !== undefined && data.notes !== null && !isStr(data.notes)) data.notes = String(data.notes);

  const un = data.unachievable;
  if (un !== undefined && un !== null) {
    if (!isArr(un)) errs.push('`unachievable` trebuie sa fie o lista');
    else if (un.length) {
      // Coerenta pe care un prompt nu o poate garanta:
      if (data.allCriteriaMet !== false) {
        errs.push('`unachievable` nevid cere `allCriteriaMet: false` — altfel o rulare reusita ar declansa ' +
                  'o rescriere de contract.');
      }
      un.forEach((u, i) => {
        if (!u || typeof u !== 'object') { errs.push(`unachievable[${i}] nu e un obiect`); return; }
        if (!isStr(u.criterion)) { errs.push(`unachievable[${i}].criterion lipseste (foloseste ID-ul, ex. "AC2")`); return; }
        if (!isStr(u.why)) errs.push(`unachievable[${i}].why lipseste`);
        const inMissing = (data.missing || []).some(mm => String(mm).includes(u.criterion));
        if (!inMissing) {
          errs.push(`criteriul ${u.criterion} e declarat imposibil dar nu apare in \`missing\` — ` +
                    `un criteriu imposibil este, prin definitie, si neindeplinit.`);
        }
      });
    }
  }
  return { errs };
}

function validateAdjudication(data, flags) {
  const errs = [];
  if (!isArr(data.rulings)) return { errs: ['`rulings` lipseste sau nu e o lista'] };
  const expectIds = multi(flags['expect-ids'], ',');
  const expected = expectIds.length ? expectIds : null;
  const seen = new Set();
  data.rulings.forEach((r, i) => {
    if (!r || typeof r !== 'object') { errs.push(`rulings[${i}] nu e un obiect`); return; }
    if (!isStr(r.stepId)) { errs.push(`rulings[${i}].stepId lipseste`); return; }
    if (seen.has(r.stepId)) errs.push(`ruling duplicat pentru ${r.stepId}`);
    seen.add(r.stepId);
    if (!VERDICTS.includes(r.verdict)) {
      errs.push(`rulings[${i}].verdict trebuie sa fie ${VERDICTS.join('|')} (primit: ${JSON.stringify(r.verdict)})`);
    }
    if (!isStr(r.reason)) errs.push(`rulings[${i}].reason lipseste`);
    if (r.verdict === 'overturned' && !isStr(r.amendedStep)) {
      errs.push(`rulings[${i}] e "overturned" dar nu are \`amendedStep\` — un pas rasturnat trebuie inlocuit ` +
                `cu textul nou al pasului, altfel writer-ul nu are ce implementa.`);
    }
  });
  if (expected) {
    // Validare 1:1: fara ID-uri necerute, fara ID-uri lipsa.
    for (const id of seen) if (!expected.includes(id)) errs.push(`ruling pe un stepId necerut: ${id}`);
    for (const id of expected) if (!seen.has(id)) errs.push(`lipseste ruling-ul pentru ${id}`);
  }
  return { errs };
}

function validateResolutions(data, flags) {
  const errs = [];
  if (!isArr(data.resolutions)) return { errs: ['`resolutions` lipseste sau nu e o lista'] };
  const seen = new Set();
  // Completitudinea nu mai e lasata pe seama reviewer-ului din ciclul urmator: un ID
  // fara rezolutie arata acolo ca "fixer-ul n-a vazut constatarea", ceea ce poate fi
  // fals. Cerem setul asteptat aici, in cod.
  const expectIds = multi(flags && flags['expect-ids'], ',');
  data.resolutions.forEach((r, i) => {
    if (!r || typeof r !== 'object') { errs.push(`resolutions[${i}] nu e un obiect`); return; }
    if (!isStr(r.id)) { errs.push(`resolutions[${i}].id lipseste — cheia trebuie sa fie ID-ul constatarii`); return; }
    if (seen.has(r.id)) errs.push(`resolutions[${i}] duplica ID-ul ${r.id}`);
    seen.add(r.id);
    if (!RESOLUTION_STATUS.includes(r.status)) {
      errs.push(`resolutions[${i}].status trebuie sa fie ${RESOLUTION_STATUS.join('|')}`);
    }
    if ((r.status === 'rejected' || r.status === 'deferred') && !isStr(r.reason)) {
      errs.push(`resolutions[${i}] e "${r.status}" fara motiv — respingerea unei constatari cere justificare.`);
    }
  });
  if (expectIds.length) {
    for (const id of expectIds) {
      if (!seen.has(id)) {
        errs.push(`lipseste rezolutia pentru ${id}. Fiecare constatare blocanta primita trebuie sa aiba o ` +
                  `intrare — fixed, rejected sau deferred. Un ID omis nu se distinge de unul nevazut.`);
      }
    }
    for (const id of seen) {
      if (!expectIds.includes(id)) errs.push(`rezolutie pentru un ID care nu a fost raportat: ${id}`);
    }
  }
  return { errs };
}

function validateDisputes(data) {
  const errs = [];
  if (!isArr(data.disputes)) return { errs: ['`disputes` lipseste sau nu e o lista'] };
  data.disputes.forEach((d, i) => {
    if (!d || typeof d !== 'object') { errs.push(`disputes[${i}] nu e un obiect`); return; }
    if (!isStr(d.stepId)) errs.push(`disputes[${i}].stepId lipseste (ex. "S4")`);
    if (!isStr(d.why)) errs.push(`disputes[${i}].why lipseste`);
    if (!isStr(d.evidence)) {
      errs.push(`disputes[${i}].evidence lipseste — o disputa fara evidenta (fisier:linie sau citat) ` +
                `e un redesign tacut, nu o obiectie.`);
    }
  });
  return { errs };
}

function validateSpecProblem(data) {
  const errs = [];
  const sp = data.specProblem;
  if (!sp || typeof sp !== 'object') return { errs: ['`specProblem` lipseste sau nu e un obiect'] };
  if (!isStr(sp.why)) errs.push('specProblem.why lipseste');
  if (!isStr(sp.question)) errs.push('specProblem.question lipseste — orchestratorul o relateaza VERBATIM, nu o compune el');
  if (!isArr(sp.options) || sp.options.length < 1) {
    errs.push('specProblem.options trebuie sa contina cel putin o optiune concreta');
  } else {
    sp.options.forEach((o, i) => {
      if (!o || typeof o !== 'object') { errs.push(`options[${i}] nu e un obiect`); return; }
      if (!isStr(o.label)) errs.push(`options[${i}].label lipseste`);
      if (!isStr(o.amendedCriteria) && !isStr(o.amendedStep) && !o.acceptAsIs) {
        errs.push(`options[${i}] nu poarta textul exact al schimbarii (\`amendedCriteria\` sau \`amendedStep\`)`);
      }
    });
  }
  return { errs };
}

function validateGap(data) {
  const errs = [];
  if (!ROUTE_CHANGES.includes(data.routeChange)) {
    errs.push(`\`routeChange\` trebuie sa fie ${ROUTE_CHANGES.join('|')} (primit: ${JSON.stringify(data.routeChange)}). ` +
              `Orchestratorul NU judeca singur daca doua planuri iau aceeasi ruta — tu ii spui.`);
  }
  if (data.routeChange === 'newRoute' && !isStr(data.plan)) {
    errs.push('`routeChange: newRoute` cere si `plan` — planul nou, pe pasi.');
  }
  return { errs };
}

const SCHEMAS = {
  reviewer: { keys: ['issues'], validate: validateIssues },
  security: { keys: ['issues'], validate: (d, f) => validateIssues(d, { ...f, prefix: f.prefix || 'S' }) },
  verifier: { keys: ['allCriteriaMet'], validate: validateVerifier },
  'planner-adjudication': { keys: ['rulings'], validate: validateAdjudication },
  'planner-spec': { keys: ['specProblem'], validate: validateSpecProblem },
  'planner-gap': { keys: ['routeChange'], validate: validateGap },
  'fixer-resolutions': { keys: ['resolutions'], validate: (d, f) => validateResolutions(d, f) },
  'implementer-disputes': { keys: ['disputes'], validate: validateDisputes },
};

// ---------------------------------------------------------------- comenzi

const commands = {};

commands.parse = (pos, flags) => {
  const role = flags.role || pos[0];
  if (!role) fail('--role e obligatoriu (' + Object.keys(SCHEMAS).join(', ') + ')', 1);
  const schema = SCHEMAS[role];
  if (!schema) fail(`rol necunoscut: ${role} (valide: ${Object.keys(SCHEMAS).join(', ')})`, 1);

  const src = flags.in || pos[1];
  let text;
  if (src) {
    if (!existsSync(src)) fail(`fisierul nu exista: ${src}`, 1);
    text = readFileSync(src, 'utf8');
  } else {
    text = readFileSync(0, 'utf8');
  }

  const ex = extract(text, schema.keys);
  if (ex.error) {
    bad(3, `Nu am gasit niciun obiect JSON in raspunsul agentului "${role}". ` +
           `Reia subagentul O SINGURA DATA, cerandu-i explicit sa raspunda DOAR cu blocul JSON cerut. ` +
           `Daca nici a doua oara nu iese: ESCALADEAZA catre utilizator. O problema de formatare nu e un esec de pipeline.`,
        { role, preview: text.slice(0, 300) });
  }

  const data = ex.data;
  const { errs } = schema.validate(data, flags);
  if (!ex.matched && !errs.length) {
    errs.push(`obiectul gasit nu contine niciuna din cheile asteptate (${schema.keys.join(', ')})`);
  }
  if (errs.length) {
    bad(4, `Verdictul agentului "${role}" nu respecta schema. Reia subagentul O SINGURA DATA, atasandu-i ` +
           `lista de mai jos ca sa corecteze exact aceste puncte. Daca nici a doua oara nu iese: ESCALADEAZA.`,
        { role, errors: errs, received: data });
  }

  const result = { ok: true, role, data };
  if (flags.out) {
    writeFileSync(flags.out, JSON.stringify(data, null, 2) + '\n', 'utf8');
    result.out = String(flags.out);
  }
  out(result);
};

/** Rezumat mecanic al unui set de issues: cate blocker/major raman, ce ID-uri.
 *  Orchestratorul decide iesirea din bucla pe cifre, nu pe impresie. */
commands.triage = (pos, flags) => {
  const named = multi(flags.in, ',');
  const files = named.length ? named : pos.map(s => s.trim()).filter(Boolean);
  if (!files.length) fail('--in <cale> e obligatoriu (repetabil: --in a.json --in b.json)', 1);
  const all = [];
  const perFile = {};                      // cine a raportat ce — decizia `--clean` devine mecanica
  for (const f of files) {
    // Un fisier lipsa NU e "zero probleme". Daca l-am trata asa, triage-ul ar
    // raporta `loopShouldContinue: false` fara sa fi citit niciun verdict, iar
    // orchestratorul ar iesi din bucla convins ca e totul curat. Esec zgomotos.
    if (!existsSync(f)) {
      fail(`fisierul de verdicte nu exista: ${f}\n` +
           `  Un fisier lipsa nu inseamna "zero probleme" — ar face triage-ul sa spuna "curat" fara sa fi\n` +
           `  citit nimic. Verifica intai ca \`pipeline-json.mjs parse --out\` chiar l-a scris.` +
           (/^\//.test(f)
             ? `\n  Calea a ajuns aici in forma POSIX. Din Git Bash, da fiecare fisier cu propriul flag\n` +
               `  (--in a.json --in b.json), nu "a.json,b.json": doar prima cale dintr-o lista lipita e tradusa.`
             : ''), 1);
    }
    let d;
    try { d = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { fail(`${f} nu e JSON valid: ${e.message}`, 1); }
    const issues = d.issues || [];
    for (const it of issues) all.push(it);
    const cnt = { blocker: 0, major: 0, nit: 0 };
    for (const it of issues) if (cnt[it.severity] !== undefined) cnt[it.severity]++;
    perFile[String(f).replace(/\\/g, '/').split('/').pop()] = {
      ...cnt,
      total: issues.length,
      ids: issues.map(i => i.id),
      // Verdictul `clean` al unui agent nu mai e o judecata a orchestratorului:
      // "curat" inseamna exact zero blocker si zero major in ce a raportat EL.
      clean: cnt.blocker + cnt.major === 0,
    };
  }
  const by = s => all.filter(i => i.severity === s);
  const blocking = [...by('blocker'), ...by('major')];

  // La multi-repo, "1 nit" fara sa spui UNDE nu ajuta pe nimeni: orchestratorul
  // trebuie sa stie carui repo ii trimite fixer-ul.
  const byRepo = {};
  for (const i of all) {
    const r = i.repo || '(nespecificat)';
    byRepo[r] = byRepo[r] || { blocker: 0, major: 0, nit: 0, ids: [] };
    if (byRepo[r][i.severity] !== undefined) byRepo[r][i.severity]++;
    byRepo[r].ids.push(i.id);
  }

  out({
    ok: true,
    total: all.length,
    blocker: by('blocker').length,
    major: by('major').length,
    nit: by('nit').length,
    perFile,
    byRepo,
    reposToFix: Object.entries(byRepo)
      .filter(([, v]) => v.blocker + v.major > 0)
      .map(([k]) => k),
    blockingIds: blocking.map(i => i.id),
    nitIds: by('nit').map(i => i.id),
    loopShouldContinue: blocking.length > 0,
    note: blocking.length
      ? 'Mai exista blocker/major: continua bucla review<->fix (daca mai ai buget de cicluri).'
      : 'Zero blocker si zero major: agentul poate iesi din bucla.',
  });
};

/** Pastreaza dintr-un set de constatari doar ce ceri, si le uneste din mai multe
 *  fisiere. Reteta ii cerea orchestratorului sa "rescrie issues.json doar cu cele
 *  ramase" — o editare manuala a unui artefact pe care se bazeaza ID-urile stabile,
 *  facuta de un model. Acum e o operatie. */
commands.filter = (pos, flags) => {
  const files = multi(flags.in, ',');
  if (!files.length) fail('--in <cale> e obligatoriu (repetabil)', 1);
  const keepIds = multi(flags.ids, ',');
  const keepSev = multi(flags.severity, ',');
  if (!keepIds.length && !keepSev.length) {
    fail('da cel putin un criteriu: --ids R1-1 --ids R2-3, sau --severity blocker --severity major', 1);
  }
  const kept = [];
  const dropped = [];
  for (const f of files) {
    if (!existsSync(f)) fail(`fisierul nu exista: ${f}`, 1);
    let d;
    try { d = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { fail(`${f} nu e JSON valid: ${e.message}`, 1); }
    for (const it of d.issues || []) {
      const okId = keepIds.length ? keepIds.includes(it.id) : true;
      const okSev = keepSev.length ? keepSev.includes(it.severity) : true;
      (okId && okSev ? kept : dropped).push(it);
    }
  }
  const doc = { issues: kept };
  if (flags.out) writeFileSync(flags.out, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  out({
    ok: true, kept: kept.length, dropped: dropped.length,
    keptIds: kept.map(i => i.id), droppedIds: dropped.map(i => i.id),
    out: flags.out ? String(flags.out) : null,
    ...(flags.out ? {} : { issues: kept }),
  });
};

function out(obj) { console.log(JSON.stringify(obj, null, 2)); }

// ---------------------------------------------------------------- dispatch

const argv = process.argv.slice(2);
const cmd = argv[0];
if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(`pipeline-json — extrage si valideaza verdictele subagentilor

  parse   --role <rol> --in <cale> [--out <cale>] [--cycle N] [--prefix R|S] [--repo nume] [--expect-ids S4]   (si pentru fixer-resolutions)
  triage  --in <issues.json> [--in <security.json>]
  filter  --in <cale> [--in <cale2>] (--ids ID | --severity blocker) [--out <cale>]

  --in si --expect-ids se pot da REPETAT. Pentru cai, aceea e forma sigura: din Git Bash,
  dintr-o lista lipita ("a.json,b.json") doar prima cale e tradusa in cale Windows.

  roluri: ${Object.keys(SCHEMAS).join(', ')}

  exit 0 ok · 3 fara JSON · 4 schema invalida (reia O DATA, apoi ESCALADEAZA)
`);
  process.exit(0);
}
const fn = commands[cmd];
if (!fn) fail(`subcomanda necunoscuta: ${cmd}`, 1);
const { positional, flags } = parseArgs(argv.slice(1));
try {
  fn(positional, flags);
} catch (e) {
  fail(e && e.stack ? e.stack : String(e), 1);
}
