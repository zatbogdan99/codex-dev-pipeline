# codex-dev-pipeline

Un plugin Codex care reproduce conceptual un pipeline de dezvoltare multi-agent (echivalentul fluxului din Flowise), cu bucle de retry:

```
branch -> plan -> implement -> [review <-> fix, max 3 cicluri] -> verify
   -> daca verify pica prima data: inapoi la implement (cu feedback), O SINGURA DATA
   -> daca trece: Pull Request
   -> daca pica si a doua oara: scrie esecul in task (fara merge)
```

Spre deosebire de varianta Flowise + runner, aici **nu exista infrastructura externa**: orchestrarea o face Codex (agentul principal + un subagent reviewer), iar limitele buclelor sunt instructiuni in skill.

## Structura

```
codex-dev-pipeline/
├── marketplace.json                 # catalogul (pentru install din Git/local)
├── dev-pipeline/                    # plugin-ul propriu-zis
│   ├── .codex-plugin/
│   │   └── plugin.json              # manifestul (obligatoriu)
│   └── skills/
│       └── dev-pipeline/
│           └── SKILL.md             # orchestratorul: tot fluxul + buclele
└── README.md
```

## Initializare la prima rulare (automata)

Nu trebuie sa editezi `SKILL.md` pentru fiecare proiect. La prima rulare intr-un proiect nou, plugin-ul cauta `.dev-pipeline/project.md` in directorul curent; daca nu-l gaseste, te intreaba despre proiect (repo-uri si cai, tehnologii, unde e backlogul, branch principal, comenzi de test) si salveaza configul acolo. La rularile urmatoare il citeste direct si nu mai intreaba.

Fisierul `.dev-pipeline/project.md` e lizibil si editabil — il poti ajusta manual oricand (s-a schimbat ceva in proiect) sau comite in repo ca sa-l aiba toata echipa. Asa, acelasi plugin merge identic pe orice proiect: unul sau mai multe repo-uri, cu sau fara backend/frontend, orice stack.

## Inregistrare

1. Pune folderul intr-un repo Git si fa push (ex. pe GitHub).
2. Adauga-l ca marketplace in Codex, din Git:
   ```
   codex plugin marketplace add <user>/codex-dev-pipeline --ref main
   ```
   sau local, in timpul dezvoltarii:
   ```
   codex plugin marketplace add ./codex-dev-pipeline --type local
   ```
3. Instaleaza plugin-ul:
   ```
   codex plugin install dev-pipeline
   ```
4. Porneste o sesiune NOUA (plugin-urile se incarca la inceput de sesiune).

> Daca `source: local` cu `path: ./dev-pipeline` nu se rezolva la instalarea din Git, schimba intrarea din `marketplace.json` in:
> ```json
> "source": { "source": "git-subdir", "url": "https://github.com/<user>/codex-dev-pipeline.git", "path": "dev-pipeline" }
> ```

## Folosire

Doua moduri de intrare:

**A. Task existent** — ai deja taskul in backlog:
```
$dev-pipeline implementeaza task-50
```
Porneste pipeline-ul direct pe TASK-50.

**B. Prompt direct** — descrii o cerinta noua:
```
$dev-pipeline fa o pagina noua de contact cu formular si validare
```
Plugin-ul intai redacteaza un task complet (titlu, descriere, acceptance criteria) pe structura backlog-ului tau, il salveaza, **ti-l arata si te intreaba daca e ok**. Abia dupa confirmarea ta porneste implementarea. Daca vrei modificari la task, le ceri si le reface inainte sa continue.

Pentru chestiile mici de zi cu zi, folosesti Codex normal — skill-ul nu se declanseaza decat daca ceri explicit pipeline-ul sau descrii un task care se potriveste descrierii lui (Codex tine in context doar metadata skill-ului, nu instructiunile complete, pana cand chiar il foloseste).

## Activare / dezactivare

Starea on/off a fiecarui plugin se tine in `~/.codex/config.toml`. Daca vrei sa-l opresti temporar fara sa-l dezinstalezi, dezactiveaza-l de acolo (sau din browserul `/plugins` in TUI) si reporneste Codex. Dezinstalare completa: din detaliile plugin-ului in `/plugins` -> „Uninstall".

## Doua note oneste

1. **Limitele sunt „soft".** „Maxim 3 cicluri" si „o singura reluare" sunt instructiuni pe care le respecta modelul (gpt-5.5 e bun la asta), NU un contor garantat in cod. Pentru garantie dura pe iteratii (sa nu se blocheze / sa nu arda cota niciodata), varianta cu cod de orchestrare (Codex ca MCP server + Agents SDK, in Python) ofera `while`-uri reale — dar cere API key (consum pe API, nu pe abonament).
2. **Single-vendor.** Aici toate rolurile (plan/implement/review/verify) ruleaza pe modele OpenAI. „A doua opinie" independenta de la alt furnizor (Codex la review, Gemini la verify) — avantajul setup-ului tau Flowise — nu exista in aceasta varianta. E un compromis constient pentru simplitate si zero infrastructura.

## Validare manifest (optional)

Codex are un scaffolder oficial, `@plugin-creator`, util daca vrei sa regenerezi/validezi structura. Poti valida manifestul si in CI:
```
ajv validate -s <(codex app-server generate-json-schema) -d dev-pipeline/.codex-plugin/plugin.json
```

> Incrementeaza `version` in `plugin.json` la fiecare modificare de skill — Codex foloseste versiunea drept cheie de cache, deci un bump forteaza reinstalarea la urmatorul sync.
