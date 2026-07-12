# codex-dev-pipeline

## Instalare rapidă

Instalarea pluginului se face cu aceste 2 comenzi:

```powershell
codex plugin marketplace add zatbogdan99/codex-dev-pipeline --ref main
codex plugin add dev-pipeline@bogdan-plugins
```

Dacă marketplace-ul fusese deja adăugat și vrei doar să-l reîmprospătezi după push:

```powershell
codex plugin marketplace upgrade bogdan-plugins
codex plugin add dev-pipeline@bogdan-plugins
```

Un plugin Codex care reproduce conceptual un pipeline de dezvoltare multi-agent, cu bucle de retry:

```text
intake -> branch -> plan -> implement -> [review <-> fix, max 3 cicluri] -> verify
   -> daca verify pica prima data: inapoi la implement, o singura data
      (la reluare, bucla review <-> fix primeste un buget NOU de 3 cicluri)
   -> daca trece: Pull Request
   -> daca pica si a doua oara: scrie esecul in task, fara merge
```

Nu exista infrastructura externa: orchestrarea o face agentul principal. La fiecare rulare, inainte de orice mutatie, utilizatorul alege explicit intre subagenti Codex porniti nativ si procese copil `codex exec`.

## Alegerea mecanismului de delegare

Alegerea este obligatorie la FIECARE invocare si se aplica tuturor rolurilor acelei rulari:

- **Spawn nativ:** disponibil numai daca sesiunea expune atat `spawn_agent`, cat si `wait_agent`. Fiecare rol primeste un agent nou cu `fork_turns: "none"`. API-ul nativ curent nu garanteaza sandbox/cwd per copil; rolurile read-only sunt protejate prin instructiuni stricte si un mutation guard care compara recursiv toate fisierele din workspace, inclusiv fisierele ignored si inputurile temporare.
- **`codex exec`:** pastreaza procesele izolate cu sandbox `read-only` pentru plan/review/verify si `workspace-write` pentru implement/fix.

Alegerea nu se salveaza in `project.md`, nu se preia din rularea precedenta si nu are default. Daca spawn-ul nativ nu este disponibil, orchestratorul explica acest lucru si cere confirmarea continuarii cu `codex exec`. Pipeline-ul nu creeaza taskuri, branch-uri si nu modifica workspace-ul pana nu primeste raspunsul. Nu exista fallback silentios si nu se amesteca backend-uri: numai esecul primului spawn, inainte de aparitia unui agent id, permite o inlocuire globala aprobata cu `exec`; dupa pornirea oricarui agent nativ, un esec opreste rularea.

## Structura

```text
codex-dev-pipeline/
|-- .agents/
|   `-- plugins/
|       `-- marketplace.json          # catalogul Codex marketplace
|-- plugins/
|   `-- dev-pipeline/                 # pluginul propriu-zis
|       |-- .codex-plugin/
|       |   `-- plugin.json           # manifestul pluginului
|       `-- skills/
|           `-- dev-pipeline/
|               `-- SKILL.md          # orchestratorul fluxului
`-- README.md
```

## Initializare la prima rulare

La prima rulare intr-un proiect nou, dupa alegerea mecanismului de delegare, pluginul cauta `.dev-pipeline/project.md` in directorul curent. Daca nu exista, intreaba despre proiect (repo-uri, tehnologii, backlog, branch principal, comenzi de build si de test, optional guard-ul prin git hooks) si salveaza configuratia acolo. La rularile urmatoare citeste acel fisier direct, dar cere din nou alegerea mecanismului.

La fiecare rulare, orchestratorul curata `.dev-pipeline/tmp/` de starea ramasa, scrie mecanismul ales in `DELEGATION_BACKEND` si genereaza fisierele de rol/job ale subagentilor cu cai absolute.

## Inregistrare

Din GitHub:

```powershell
codex plugin marketplace add zatbogdan99/codex-dev-pipeline --ref main
codex plugin add dev-pipeline@bogdan-plugins
```

Local, din radacina acestui repo:

```powershell
codex plugin marketplace add .
codex plugin add dev-pipeline@bogdan-plugins
```

Porneste o sesiune Codex noua dupa instalare, ca pluginul si skill-urile lui sa fie incarcate.

## Folosire

Task existent:

```text
$dev-pipeline implementeaza task-50
```

Prompt direct:

```text
$dev-pipeline fa o pagina noua de contact cu formular si validare
```

Ambele forme de folosire declanseaza mai intai alegerea mecanismului de delegare. In modul prompt direct, dupa aceasta alegere, pluginul redacteaza un task complet cu acceptance criteria, il salveaza in backlog si cere separat confirmarea ta inainte sa porneasca implementarea.

## Activare si dezactivare

Starea pluginurilor se tine in `~/.codex/config.toml`. Dupa schimbari de manifest sau skill, reinstaleaza pluginul si porneste o sesiune noua.

## Guard optional (git hooks)

Optional (intrebarea 10 din wizard / sectiunea Guard din `project.md`), pipeline-ul instaleaza in fiecare repo git hooks locale (`pre-commit`, `pre-merge-commit`, `pre-push`) care fac enforcement HARD in timpul rularii: commit/push blocate pana la pasul Done (poarta `DONE_GATE`), merge blocat mereu. Hook-urile sunt INERTE in afara unei rulari (markerul `.dev-pipeline/tmp/PIPELINE_ACTIVE` lipseste), deci commit-urile tale normale nu sunt atinse. Pipeline-ul NU suprascrie hook-uri existente (ex. husky) — in acel caz te avertizeaza si sare instalarea pentru acel repo.

Limite cunoscute: `gh pr merge` nu poate fi blocat local (se decide pe server), iar `git commit --no-verify` ocoleste hook-urile — e protectie anti-greseala, nu anti-sabotaj.

**Dezinstalare:** sterge din `.git/hooks/` fisierele care contin linia `# dev-pipeline guard`.

**Troubleshooting:** daca o rulare a fost intrerupta (crash, Ctrl+C) si a ramas `.dev-pipeline/tmp/PIPELINE_ACTIVE` pe disc, hook-urile raman active in acel proiect (commit blocat si in afara pipeline-ului). Sterge fisierul (sau tot `.dev-pipeline/tmp/`) — oricum orchestratorul curata `tmp/` la inceputul fiecarei rulari.

## Note

Limitele de tip "maxim 3 cicluri" si "o singura reluare" sunt instructiuni pentru agent, nu contoare hard implementate in cod extern. Exceptie, daca activezi guard-ul prin git hooks: interdictia de commit/push inainte de Done si de merge local devine dura. Granita read-only vs write este impusa tehnic de sandbox numai in mecanismul `codex exec`; in spawn nativ este o regula de rol verificata detectiv prin mutation guard.
