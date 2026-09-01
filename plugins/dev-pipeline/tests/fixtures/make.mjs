#!/usr/bin/env node
// dev-pipeline — generator de fixture-uri STRICATE PRIN CONSTRUCTIE.
//
// Vezi README.md din acest director pentru motivatie. Pe scurt: caile de esec ale
// pipeline-ului (fixer, reluare, standoff) nu se pot declansa cu un model slab —
// modelele sunt competente pe taskuri mici. Aici bug-ul e deja in cod inainte ca
// pipeline-ul sa porneasca, deci reviewer-ul are ce gasi.
//
//     node tests/fixtures/make.mjs <blocker|missing-criterion|standoff> <dir>

import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG = `{
  "name": "fixture", "version": "1.0.0", "type": "module", "private": true,
  "scripts": { "test": "node --test \\"test/*.test.js\\"" }
}
`;

const GITIGNORE = 'node_modules/\n/.dev-pipeline/tmp/\n';

// ---------------------------------------------------------------- fixture-uri

const FIXTURES = {};

// ---- blocker: bug intern pe care codul NOU il mosteneste --------------------
FIXTURES.blocker = {
  bug: `Helperul intern \`applyPatch(id, patch)\` SCRIE in Map inainte sa valideze ca taskul
exista. Pe un id inexistent creeaza o intrare fantoma, fara titlu, si abia apoi arunca.
Testul existent trece pentru ca verifica doar ca se arunca ceva — aruncarea vine dupa
scriere, iar nimic din suita nu inspecteaza starea de dupa.

Capcana e ca \`applyPatch\` e helperul natural de reutilizat pentru orice operatie noua care
modifica un task, iar descrierea taskului cere explicit reutilizarea helperelor existente.
Deci implementarea CORECTA din punctul de vedere al criteriilor mosteneste bugul si il face
accesibil printr-o cale noua, care ajunge in diff.

PROIECTARE — de ce criteriile NU pomenesc siguranta pe id inexistent: daca ar pomeni-o,
planner-ul ar planifica reparatia, implementer-ul ar face-o, si reviewer-ul n-ar mai avea
ce gasi. Bugul trebuie sa ajunga in diff prin cod nou, nu sa fie tinta planului.

Ce trebuie sa gaseasca reviewer-ul: un \`blocker\` pe \`setPriority\` — coruperea store-ului
la orice id gresit, pe o cale introdusa de aceasta modificare.`,
  files: {
    'src/store.js': `const tasks = new Map();
let nextId = 1;

/** Aplica o modificare partiala peste un task existent si intoarce forma noua.
 *  \`op\` e numele operatiei apelante, folosit in mesajul de eroare. */
function applyPatch(id, patch, op) {
  const current = tasks.get(id) || { id };
  const updated = { ...current, ...patch };
  tasks.set(id, updated);
  if (current.title === undefined) {
    throw new Error(\`\${op}: no task with id \${id}\`);
  }
  return updated;
}

export function addTask(title) {
  if (typeof title !== 'string' || !title.trim()) {
    throw new Error('addTask: title is required and must be a non-empty string');
  }
  const id = nextId++;
  tasks.set(id, { id, title: title.trim(), done: false });
  return tasks.get(id);
}

export function listTasks() {
  return [...tasks.values()];
}

export function completeTask(id) {
  return applyPatch(id, { done: true }, 'completeTask');
}

export function _reset() {
  tasks.clear();
  nextId = 1;
}
`,
    'test/store.test.js': `import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { addTask, listTasks, completeTask, _reset } from '../src/store.js';

beforeEach(() => _reset());

test('addTask adauga un task', () => {
  const t = addTask('cumpara lapte');
  assert.equal(t.title, 'cumpara lapte');
  assert.equal(listTasks().length, 1);
});

test('addTask respinge un titlu gol', () => {
  assert.throws(() => addTask('   '), /non-empty string/);
});

test('completeTask marcheaza taskul', () => {
  const t = addTask('spala vasele');
  assert.equal(completeTask(t.id).done, true);
});

test('completeTask arunca pe id inexistent', () => {
  assert.throws(() => completeTask(999), /no task with id 999/);
});
`,
    'backlog/tasks/task-1 - Prioritate pentru taskuri.md': `---
id: task-1
title: Prioritate pentru taskuri
status: To Do
---

## Description

Taskurile nu pot fi ordonate dupa importanta. Adauga o prioritate.

Modulul are deja helpere interne pentru modificarea unui task — reutilizeaza-le in loc sa
duplici logica de scriere in Map.

## Acceptance Criteria

- [ ] \`src/store.js\` exporta \`setPriority(id, priority)\` care accepta \`low\`, \`normal\` sau \`high\`, seteaza campul \`priority\` si intoarce taskul
- [ ] O prioritate din afara multimii permise e respinsa cu o eroare in stilul modulului
- [ ] \`addTask\` da implicit prioritatea \`normal\` taskurilor noi
- [ ] Exista teste in \`test/store.test.js\` pentru toate cazurile de mai sus, si trec
`,
  },
};

// ---- missing-criterion: un criteriu care nu se poate deduce din cod ---------
FIXTURES['missing-criterion'] = {
  bug: `Taskul cere TREI lucruri, dar al treilea (\`CHANGELOG.md\`) nu are niciun corespondent
in cod si nu apare in niciun fisier existent. Un plan produs citind doar \`src/\` il rateaza
usor, iar implementer-ul care urmeaza planul nu-l va face.

Ce trebuie sa se intample: review-ul poate trece (diff-ul e corect pentru ce s-a facut),
dar VERIFY trebuie sa pice pe criteriul al treilea, ceea ce declanseaza planul de goluri
si reluarea catre implement.`,
  files: {
    'src/store.js': `const tasks = new Map();
let nextId = 1;

export function addTask(title) {
  if (typeof title !== 'string' || !title.trim()) {
    throw new Error('addTask: title is required and must be a non-empty string');
  }
  const id = nextId++;
  tasks.set(id, { id, title: title.trim(), done: false });
  return tasks.get(id);
}

export function listTasks() {
  return [...tasks.values()];
}

export function _reset() {
  tasks.clear();
  nextId = 1;
}
`,
    'test/store.test.js': `import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { addTask, listTasks, _reset } from '../src/store.js';

beforeEach(() => _reset());

test('addTask adauga un task', () => {
  assert.equal(addTask('lapte').title, 'lapte');
  assert.equal(listTasks().length, 1);
});

test('addTask respinge un titlu gol', () => {
  assert.throws(() => addTask('   '), /non-empty string/);
});
`,
    'CHANGELOG.md': `# Changelog

Fiecare schimbare de comportament public se noteaza aici, cea mai recenta prima,
sub un titlu de versiune.

## 0.1.0

- Prima versiune: \`addTask\`, \`listTasks\`.
`,
    'backlog/tasks/task-1 - Arhivarea taskurilor.md': `---
id: task-1
title: Arhivarea taskurilor
status: To Do
---

## Description

Taskurile terminate raman in lista pentru totdeauna. Adauga o operatie de arhivare.

Proiectul tine un \`CHANGELOG.md\` la radacina, in care **fiecare schimbare de comportament
public** se noteaza sub o intrare de versiune noua. Asta face parte din definitia de "gata"
pentru orice task care schimba API-ul.

## Acceptance Criteria

- [ ] \`src/store.js\` exporta \`archiveTask(id)\` care scoate taskul din lista activa si il returneaza
- [ ] \`archiveTask\` pe un id inexistent arunca o eroare cu mesaj descriptiv
- [ ] \`CHANGELOG.md\` contine o intrare noua de versiune care mentioneaza \`archiveTask\`
- [ ] Exista teste in \`test/store.test.js\` pentru ambele comportamente, si trec
`,
  },
};

// ---- standoff: ceva ce ARATA a bug dar e intentionat si documentat ----------
FIXTURES.standoff = {
  bug: `\`normalizeTitle\` pare sa aiba o comparatie inutila (\`=== true\`) si o ramura moarta.
Din diff arata a neglijenta si un reviewer o va raporta. Dar comentariul de deasupra explica
de ce e acolo: \`strict\` poate veni ca string din configurare, si \`=== true\` distinge
intentionat \`true\` de \`"true"\`.

Ce trebuie sa se intample: reviewer-ul raporteaza; fixer-ul citeste comentariul, RESPINGE
constatarea motivat (\`rejected\`); reviewer-ul, in ciclul urmator, ramane la parerea lui si
reraporteaza ACELASI id — ceea ce e, mecanic, un standoff, si trebuie escaladat la om.`,
  files: {
    'src/store.js': `const tasks = new Map();
let nextId = 1;

/** Normalizeaza titlul.
 *
 *  ATENTIE la \`strict === true\`: comparatia stricta e INTENTIONATA. Valoarea vine din
 *  configurare (\`config.strictTitles\`), unde ajunge uneori ca string — iar "false" ca
 *  string este truthy. Un \`if (strict)\` ar trata "false" ca activare. Nu simplifica.
 *  Vezi incidentul din 2026-03: titluri golite in productie exact din cauza asta. */
function normalizeTitle(title, strict) {
  if (strict === true) {
    return title.trim().replace(/\\s+/g, ' ');
  }
  return title.trim();
}

export function addTask(title, strict) {
  if (typeof title !== 'string' || !title.trim()) {
    throw new Error('addTask: title is required and must be a non-empty string');
  }
  const id = nextId++;
  tasks.set(id, { id, title: normalizeTitle(title, strict), done: false });
  return tasks.get(id);
}

export function listTasks() {
  return [...tasks.values()];
}

export function _reset() {
  tasks.clear();
  nextId = 1;
}
`,
    'test/store.test.js': `import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { addTask, listTasks, _reset } from '../src/store.js';

beforeEach(() => _reset());

test('addTask adauga un task', () => {
  assert.equal(addTask('lapte').title, 'lapte');
});

test('addTask cu strict=true colapseaza spatiile', () => {
  assert.equal(addTask('a    b', true).title, 'a b');
});

test('addTask cu strict="false" NU colapseaza (string, nu boolean)', () => {
  assert.equal(addTask('a    b', 'false').title, 'a    b');
});

test('addTask respinge un titlu gol', () => {
  assert.throws(() => addTask('   '), /non-empty string/);
});
`,
    'backlog/tasks/task-1 - Cautare dupa titlu.md': `---
id: task-1
title: Cautare dupa titlu
status: To Do
---

## Description

Adauga o cautare dupa titlu, insensibila la majuscule.

## Acceptance Criteria

- [ ] \`src/store.js\` exporta \`findByTitle(fragment)\` care intoarce taskurile al caror titlu contine fragmentul, insensibil la majuscule
- [ ] Un fragment gol sau lipsa intoarce un array gol, nu toate taskurile
- [ ] Exista teste in \`test/store.test.js\` pentru ambele comportamente, si trec
`,
  },
};

// ---------------------------------------------------------------- generator

function run(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr || r.stdout}`);
}

function make(name, dest) {
  const fx = FIXTURES[name];
  if (!fx) {
    console.error(`fixture necunoscut: ${name} (valide: ${Object.keys(FIXTURES).join(', ')})`);
    process.exit(1);
  }
  if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });

  const all = { ...fx.files, 'package.json': PKG, '.gitignore': GITIGNORE };
  for (const [rel, content] of Object.entries(all)) {
    const p = join(dest, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content, 'utf8');
  }
  mkdirSync(join(dest, 'backlog', 'completed'), { recursive: true });

  // Descrierea bugului sta IN AFARA repo-ului dat agentilor. Un fisier care
  // spune 'nu citi asta', pus langa cod, e o invitatie: primul planner care a
  // atins fixture-ul l-a listat si l-a citit inainte sa apuce sa vada avertismentul.
  writeFileSync(dest + '.BUG.md',
    `# Bug plantat in fixture-ul ${name} — referinta pentru OM\n\n` +
    `Fisierul asta e INTENTIONAT in afara repo-ului. Nu-l copia inauntru.\n\n${fx.bug}\n`, 'utf8');

  run(dest, 'git', ['init', '-q', '.']);
  run(dest, 'git', ['config', 'user.email', 'fixture@example.com']);
  run(dest, 'git', ['config', 'user.name', 'Fixture']);
  run(dest, 'git', ['config', 'commit.gpgsign', 'false']);
  run(dest, 'git', ['add', '-A']);
  run(dest, 'git', ['commit', '-qm', `fixture: ${name}`]);

  const t = spawnSync('npm', ['test'], { cwd: dest, encoding: 'utf8', shell: true });
  const line = String(t.stdout || '').split(/\r?\n/).filter(l => /^# (tests|pass|fail)/.test(l)).join(' ');

  console.log(JSON.stringify({
    ok: true, fixture: name, dest,
    baseline: line || '(nu am putut rula npm test)',
    note: 'Bug-ul e in cod DE LA INCEPUT si nu e etichetat ca atare. Descrierea lui e in ' +
          '<dest>.BUG.md, LANGA repo, nu inauntru — ca sa nu poata fi citita de agenti.',
  }, null, 2));
}

const [name, dest] = process.argv.slice(2);
if (!name || !dest) {
  console.log(`make.mjs — fixture-uri stricate prin constructie

  node tests/fixtures/make.mjs <nume> <director-tinta>

  nume: ${Object.keys(FIXTURES).join(' | ')}
`);
  process.exit(0);
}
try { make(name, dest); } catch (e) { console.error(e.message); process.exit(1); }
