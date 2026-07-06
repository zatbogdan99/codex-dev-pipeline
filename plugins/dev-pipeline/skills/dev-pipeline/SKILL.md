---
name: dev-pipeline
description: Foloseste acest skill cand utilizatorul cere rularea pipeline-ului de dezvoltare, in oricare din doua moduri. (A) pe un task EXISTENT din backlog (ex. "$dev-pipeline implementeaza task-50", "ruleaza dev-pipeline pentru TASK-50"); sau (B) pe o cerinta NOUA data direct ca prompt (ex. "$dev-pipeline fa o pagina noua care sa faca X si Y") — caz in care skill-ul intai creeaza un task detaliat in backlog, cere confirmarea utilizatorului, si abia apoi implementeaza. Duce un SINGUR task, cap-coada, prin: creare branch, plan, implementare, review iterativ cu fix, verificare pe criteriile de acceptare, si final cu Pull Request sau notare ca esuat. NU folosi pentru intrebari generale de cod sau refactorizari ad-hoc fara legatura cu un task de dezvoltare livrabil.
---

# Dev Pipeline — orchestrator multi-subagent

Esti **ORCHESTRATORUL** unui pipeline de dezvoltare. NU esti tu cel care planifica, scrie, revizuieste sau verifica codul. Fiecare pas de **rationament** (plan, implement, review, fix, verify) ruleaza ca un **subagent SEPARAT**, pornit de tine ca proces copil `codex exec`, cu **context propriu izolat** — exact ca sa nu fie acelasi „creier" care scrie codul si cel care il aproba.

Tu, orchestratorul, faci direct DOAR aceste lucruri:
- **Pasul P** (context de proiect) si **Intake** (triezi inputul);
- operatiile **git** si pe **fisiere**, determinist (branch, mutat task, instalat dependinte, commit, push, PR);
- rulezi **build/testele** si captezi rezultatul;
- **pornesti subagentii** pentru fiecare pas si iei **deciziile pe limite** (cate cicluri, reluare etc.).

> REGULA DE AUR: daca te surprinzi citind cod ca sa-ti formezi un plan, judecand un diff, sau decizand „singur" daca criteriile sunt indeplinite — STOP. Ai uitat sa pornesti subagentul. Aceste etape NU se intampla „in capul tau"; se intampla intr-un `codex exec` copil.

## Pasul P — Context de proiect (initializat la prima rulare)

Pipeline-ul NU presupune un proiect anume. Contextul (ce repo-uri exista, ce tehnologii, unde e backlogul, care e branch-ul principal, ce comenzi de build/test exista) se tine intr-un fisier de config si se completeaza O SINGURA DATA per proiect.

**Acesta e PRIMUL lucru pe care il faci, inainte de Intake:**
- Cauta fisierul `.dev-pipeline/project.md` in directorul de lucru curent.
- **Daca EXISTA** → citeste-l si foloseste-l ca sursa de adevar pentru „Context de proiect" in tot restul fluxului. Treci la pregatirea rularii (mai jos), apoi la Intake.
- **Daca NU exista** → ruleaza un scurt wizard: pune utilizatorului intrebarile de mai jos (grupat, nu una cate una), apoi SCRIE raspunsurile in `.dev-pipeline/project.md`, confirma-i ce ai salvat, si abia apoi continua.

Intrebari de initializare:
1. O scurta descriere a proiectului.
2. Are **backend**? Daca da, ce limbaj/framework.
3. Are **frontend**? Daca da, ce framework.
4. **Cate repo-uri git** si care sunt caile lor (relativ la directorul curent)? Care e backend si care e frontend (daca e cazul)?
5. Unde se afla **backlogul** (calea folderului)? Foloseste structura Backlog.md (`tasks/`, `completed/`, ...) sau alta?
6. Care e **branch-ul principal** (`main` / `master` / altul)? Daca nu stie, noteaza „auto" — il detectezi tu la rulare.
7. **Comenzile de build si de test** per repo (sau „fara build" / „fara teste"). Build-ul e rulat de orchestrator dupa implement/fix si la verify, ca verificare timpurie.
8. (Optional) Conventia de denumire a branch-urilor (implicit: `ticket/<id>-<slug>`).
9. (Optional) Model/efort pentru subagenti (implicit: modelul configurat in Codex; vezi „Cum pornesti un subagent").
10. (Optional) **Guard dur prin git hooks locale?** (da/nu; implicit NU). Daca da, pipeline-ul instaleaza in fiecare repo hook-uri `pre-commit`/`pre-merge-commit`/`pre-push` care blocheaza HARD commit/push/merge in timpul rularii — vezi sectiunea „Guard optional (git hooks)".

Scrie `.dev-pipeline/project.md` clar si structurat (sectiuni: Proiect, Repo-uri, Backlog, Branch principal, Comenzi de build si test, Conventii, Guard). Poate fi editat manual oricand si comis in repo ca sa fie partajat de echipa.

**Tot la Pasul P, pregateste infrastructura rularii (la FIECARE rulare, nu doar la prima):**
1. **Calea absoluta:** calculeaza si retine calea ABSOLUTA a radacinii workspace-ului (directorul de lucru curent) — mai jos ii spunem `<WS>`, iar `<TMP>` = `<WS>/.dev-pipeline/tmp`. In prompturile subagentilor si in fisierele generate folosesti MEREU cai absolute, cu slash-uri normale (`/`) — caile RELATIVE se rup cand un subagent ruleaza cu cwd = un subrepo, nu workspace-ul.
2. **Directorul temporar:** asigura-te ca exista `<TMP>` si ca NU ajunge in commit: verifica `.gitignore` din fiecare repo si, daca lipseste, adauga linia `/.dev-pipeline/tmp/`. (Restul `.dev-pipeline/` — adica `project.md` — poate fi comis normal.)
3. **Curata starea reziduala:** goleste `<TMP>` de fisierele ramase din rulari anterioare (`PIPELINE_ACTIVE`, `DONE_GATE`, `missing.md`, `issues.md`, `nits.md`, `test-results.txt`, `role-*.md` etc.). Un `missing.md` vechi ar face implementer-ul sa creada ca e intr-o reluare care nu exista; un `PIPELINE_ACTIVE`/`DONE_GATE` ramas ar strica starea guard-ului.
4. **Scrie fisierele de rol:** copiaza cele 5 sabloane din sectiunea „Roluri" (finalul acestui skill) in `<TMP>/role-planner.md`, `role-implementer.md`, `role-reviewer.md`, `role-fixer.md`, `role-verifier.md`, inlocuind PESTE TOT textul `<TMP>` cu calea absoluta reala. Nu modifica altceva in sabloane.
5. **Guard (doar daca e activat in project.md):** instaleaza/actualizeaza git hook-urile — vezi „Guard optional (git hooks)".

> **Oriunde mai jos** apar valori concrete ca „backend", „frontend", „backlog/tasks/", „master" — folosesti de fapt ce spune configul proiectului (din `.dev-pipeline/project.md`), nu presupuneri. Daca un singur repo, „backend" si „frontend" se reduc la acel repo unic.

> **Dupa Pasul P**, vezi sectiunea **Intake**: stabileste daca lucrezi pe un task existent sau pe o cerinta noua (pe care intai o transformi in task si o confirmi cu utilizatorul). Apoi gaseste si citeste fisierul EXACT al taskului CURENT din folderul de taskuri al backlogului. Lucreaza STRICT pe baza acelui fisier — nu confunda cu alt task si nu inventa cerinte.

## Reguli dure (nenegociabile)

1. **Fiecare pas de rationament ruleaza ca subagent `codex exec` separat** (plan, implement, review, fix, verify). NU le executa tu, in contextul tau. Un pas „facut manual" de orchestrator e o incalcare a pipeline-ului.
2. Bucla **review ↔ fix** ruleaza de MAXIM **3 cicluri** per trecere prin etapa 3. Dupa o reluare catre Implement (etapa 5), bugetul se RESETEAZA: din nou maxim 3 cicluri. Dupa al treilea ciclu, continui mai departe chiar daca raman probleme (le pasezi verifier-ului prin `<TMP>/issues.md` — vezi etapele 3 si 4).
3. Reluarea catre **implement** dupa o verificare esuata se face de MAXIM **o singura data** pe rularea unui task.
4. Operatiile **git**, pe **fisiere**, instalarea de **dependinte** si rularea **build/testelor** le faci TU, determinist, cu comenzi explicite — nu le delega vag.
5. NU faci commit decat la pasul final (Done). NU faci merge in branch-ul principal NICIODATA — pipeline-ul se opreste la Pull Request, care e checkpoint-ul uman. Starea rularii e tinuta in markerele `<TMP>/PIPELINE_ACTIVE` (creat la etapa 0, sters la final) si `<TMP>/DONE_GATE` (existent doar la pasul Done); cu guard-ul git hooks activat, ele blocheaza HARD commit/push/merge inainte de Done. Chiar si FARA guard, respecta regula intocmai.
6. La inceputul fiecarei etape, afiseaza o linie clara de progres (ex. `=== PLAN (subagent) ===`, `=== REVIEW ciclu 2/3 (subagent) ===`, `=== VERIFY (reluare) ===`).
7. In **modul prompt direct** (vezi Intake, mod B), NU porni pipeline-ul (branch/plan/implement) inainte ca utilizatorul sa CONFIRME explicit taskul pe care l-ai redactat.

## Cum pornesti un subagent (mecanismul de delegare)

Fiecare pas de rationament e un proces COPIL `codex exec`, separat de contextul tau. Asa garantezi izolarea: subagentul de review/verify nu vede „gandurile" celui care a scris codul, ci doar codul real si criteriile.

Pentru fiecare subagent, procedeaza identic:

1. **Pune inputul in FISIERE, nu in argumente.** Scrie ce-i trebuie subagentului in `<TMP>`. Fisiere tipice: `task.md` (continutul taskului), `plan.md`, `diff.patch` (diff-ul din repo-urile modificate — generat OBLIGATORIU cu `git add -N .` intai, vezi etapa 3), `criteria.md` (acceptance criteria extrase din task), `issues.md` (problemele de la review), `nits.md` (nit-urile amanate, raportate la Done), `missing.md` (ce a raportat verify ca lipseste), `test-results.txt` (output build/teste), `role-*.md` (sabloanele de rol, scrise la Pasul P).
   **Motiv (important pe Windows):** prompturile multi-linie date ca ARGUMENT se trunchiaza la prima linie noua (cmd.exe). Deci payload-ul mare merge MEREU in fisiere, pe care subagentul le citeste singur — niciodata ca text multi-linie in argument. Si MEREU cu cai ABSOLUTE: subagentul poate rula cu alt cwd decat al tau.
2. **Promptul dat subagentului e O SINGURA propozitie, fara payload si fara ghilimele escapate:** „Citeste fisierul <TMP>/role-<rol>.md si urmeaza-l intocmai." Rolul, fisierele de citit si formatul exact de iesire sunt deja in fisierul de rol.
3. **Ruleaza-l cu sandbox-ul potrivit rolului si capteaza ULTIMUL mesaj in fisier:**
   `codex exec --sandbox <mod> --skip-git-repo-check --config model_reasoning_effort="xhigh" --output-last-message "<TMP>/<fisier-de-output>" "Citeste fisierul <TMP>/role-<rol>.md si urmeaza-l intocmai."`
   - `<mod>` = **`read-only`** pentru **plan / review / verify**; **`workspace-write`** pentru **implement / fix**.
   - **cwd:** pentru **implement/fix**, radacina repo-ului in care se scrie (cate un subagent per repo cu schimbari); pentru **plan/review/verify**, radacina workspace-ului `<WS>` (sandbox-ul read-only poate citi de oriunde, iar in multi-repo acesti pasi au nevoie de vedere peste toate repo-urile).
   - **Modelul:** implicit cel configurat in Codex (omiti `--model` ca sa nu spargi nimic cu un id gresit). Daca project.md fixeaza un model/efort, foloseste-le. Daca exec-ul ESUEAZA din cauza efortului (modelul configurat nu suporta `xhigh`), reia comanda FARA `--config model_reasoning_effort=...`.
   - **Retea:** sandbox-ul `workspace-write` NU are acces la retea. Dependintele noi le instalezi TU, determinist (vezi etapele 1 si 2) — subagentii doar le raporteaza.
4. **Capteaza rezultatul din fisierul de output** (`--output-last-message`):
   - **plan** → da direct `--output-last-message "<TMP>/plan.md"`: ultimul mesaj al subagentului E planul si aterizeaza in fisier.
   - **implement / fix** → codul e scris in repo (sandbox workspace-write); fisierul de output (`implement-summary.md` / `fix-summary.md`) contine rezumatul fisierelor atinse.
   - **review / verify** → fisierul de output (`review-verdict.md` / `verify-verdict.md`) trebuie sa contina DOAR un bloc de cod `json`; extragi JSON-ul de acolo. Daca NU contine JSON valid, reporneste subagentul O SINGURA DATA, cu precizarea explicita „raspunde DOAR cu blocul JSON cerut de rol"; daca nici a doua oara nu primesti JSON valid, opreste pipeline-ul si raporteaza utilizatorului.
5. **Curatare:** fisierele din `tmp/` sunt gitignorate, deci nu ajung in commit; le poti suprascrie intre rulari fara grija.

> Tu pastrezi in contextul tau planul si verdictele (JSON-ul de review/verify) ca sa le pasezi mai departe prin fisierele din `<TMP>`. Dar MUNCA de rationament o fac subagentii izolati, nu tu.

## Guard optional (git hooks)

Daca project.md are guard-ul ACTIVAT, la Pasul P instalezi in FIECARE repo, in `.git/hooks/`, trei hook-uri: `pre-commit`, `pre-push` (acelasi continut) si `pre-merge-commit`. Ele fac enforcement HARD al invariantelor DOAR cat timp pipeline-ul ruleaza (exista `PIPELINE_ACTIVE`) si sunt inerte in rest — commit-urile normale ale utilizatorului nu sunt atinse.

Reguli de instalare:
- In sabloane, inlocuieste `<WS>` cu calea absoluta reala a workspace-ului, cu slash-uri normale (`/`), NU backslash.
- Daca exista DEJA un hook cu acelasi nume care NU contine linia-marcaj `# dev-pipeline guard`, NU-l suprascrie: avertizeaza utilizatorul (probabil husky sau alt tool de hooks) si sari instalarea in acel repo.
- Pe sisteme non-Windows, fa fisierele executabile (`chmod +x`); pe Windows nu e necesar.
- Dezinstalare: sterge din `.git/hooks/` fisierele care contin linia-marcaj.
- Limite cunoscute: `gh pr merge` nu poate fi blocat local (se decide pe server), iar `--no-verify` ocoleste hook-urile — guard-ul e anti-greseala, nu anti-sabotaj.

Sablon `pre-commit` si `pre-push`:

```sh
#!/bin/sh
# dev-pipeline guard — generat automat; sterge acest fisier ca sa dezinstalezi guard-ul
T="<WS>/.dev-pipeline/tmp"
[ -f "$T/PIPELINE_ACTIVE" ] || exit 0
[ -f "$T/DONE_GATE" ] && exit 0
echo "[dev-pipeline] commit/push blocat: pipeline-ul e in curs, iar pasul Done nu a fost atins. Commit-ul si push-ul le face DOAR orchestratorul, la Done." >&2
exit 1
```

Sablon `pre-merge-commit`:

```sh
#!/bin/sh
# dev-pipeline guard — generat automat; sterge acest fisier ca sa dezinstalezi guard-ul
T="<WS>/.dev-pipeline/tmp"
[ -f "$T/PIPELINE_ACTIVE" ] || exit 0
echo "[dev-pipeline] git merge este interzis in timpul pipeline-ului: fluxul se opreste la Pull Request; merge-ul il face omul." >&2
exit 1
```

## Intake — ce primesti la intrare (PRIMUL pas dupa Pasul P)

Inputul tau poate fi de DOUA feluri. Identifica intai care e:

**Mod A — task EXISTENT.** Inputul indica un id de task din backlog (ex. `task-50`, `TASK-50`, „implementeaza task-50", „ruleaza pentru task-50").
→ Gaseste fisierul taskului in `backlog/tasks/`: numele incepe cu id-ul URMAT de un separator (spatiu, cratima sau punct — ex. `task-5 - Titlu.md`), ca sa nu confunzi `task-5` cu `task-50`. Apoi treci DIRECT la etapa 0 (Branch). Nu intrebi nimic si nu creezi nimic — taskul exista deja si e considerat aprobat.

**Mod B — prompt DIRECT (cerinta noua).** Inputul e o descriere de functionalitate, fara id (ex. „fa o pagina noua care...", „adauga un endpoint care...", „repara comportamentul X").
→ Intai CREEZI un task, ceri confirmarea, si abia apoi pornesti pipeline-ul:
  1. **Redacteaza** un task complet, pe structura folosita in acest proiect. Ca sa respecti formatul EXACT, deschide intai un task existent din `backlog/tasks/` (sau din `completed/`) si foloseste-l ca SABLON (front matter, sectiuni, stil, conventii). **Daca nu exista niciun task** de la care sa copiezi formatul, foloseste structura standard Backlog.md: un front matter cu `id`, `title`, `status: To Do`, `assignee`, `labels`, `created_date`, urmat de sectiunile `## Description`, `## Acceptance Criteria` (lista de bife `- [ ]`) si, optional, `## Implementation Notes`. Indiferent de sursa formatului, taskul nou trebuie sa contina cel putin: un **titlu** clar si concis, o **descriere** detaliata a cerintei (context + ce trebuie facut), si **acceptance criteria** verificabile — conditii concrete, observabile, care definesc cand taskul e „gata". Adauga scope/note de implementare daca ajuta la claritate.
  2. **Salveaza-l** in backlog, in aceasta ordine de preferinta:
     - **a) Incearca intai CLI-ul Backlog.md** (pachetul npm se numeste `backlog.md`; binarul, `backlog`). Verifica daca e disponibil incercand AMBELE forme: `backlog --version` si `npx --no-install backlog --version` (instalat global, respectiv doar local in proiect). Foloseste OBLIGATORIU `--no-install` la npx: un `npx backlog` simplu ar descarca si executa ad-hoc pachetul npm strain numit `backlog`, care NU e Backlog.md. Daca raspunde oricare forma, foloseste-o (`backlog task create ...` sau `npx --no-install backlog task create ...`; vezi optiunile cu `... task create --help`) — atribuie automat id-ul corect si respecta formatul.
     - **b) Daca NICIUNA dintre forme nu merge (nici `backlog`, nici `npx --no-install backlog`), PROPUNE utilizatorului instalarea lui** (e tool-ul care gestioneaza structura backlog-ului, deci e calea curata). Intreaba-l daca vrea sa-l instaleze. Daca accepta, instaleaza pachetul CORECT: `npm i -g backlog.md` (NU `npm i -g backlog` — acela e alt pachet), apoi creeaza taskul cu CLI-ul (varianta a).
     - **c) Doar daca utilizatorul NU vrea sa instaleze `backlog`**, creeaza manual fisierul in `backlog/tasks/`, cu URMATORUL id liber (cel mai mare id existent + 1, cautand in `tasks/`, `completed/` si `archive/`), si cu numele in conventia proiectului.
  3. **OPRESTE-TE si cere confirmare.** Arata-i utilizatorului taskul redactat (titlu, descriere, acceptance criteria) si intreaba-l explicit daca e ok asa sau vrea modificari. NU continua mai departe in acest punct.
  4. **Asteapta raspunsul:**
     - Daca cere schimbari → ajusteaza taskul, salveaza-l din nou, si intreaba iar.
     - Daca confirma (ok / da / „mergi mai departe") → treci la etapa 0 (Branch), folosind taskul nou creat drept taskul curent al pipeline-ului.

> Dupa Intake, in ambele moduri exista un fisier de task in `backlog/tasks/` care devine „taskul curent". Etapele 0–6 de mai jos opereaza identic pe el.

## Etape

### 0. Branch (determinist — orchestratorul)
- Gaseste fisierul taskului in `backlog/tasks/` (id-ul urmat de separator — vezi Intake, mod A).
- **Verifica working tree curat:** in FIECARE repo al proiectului, `git status --porcelain`. Daca apare ceva in afara de `.dev-pipeline/`, OPRESTE-TE si intreaba utilizatorul cum procedezi (stash? commit separat facut de el? renunta?). NU face checkout peste modificari straine — la Done, `git add -A` le-ar baga in commit si ar ajunge in PR schimbari fara legatura cu taskul. Exceptie: daca esti DEJA pe branch-ul `ticket/<id>-<slug>` al acestui task si modificarile ii apartin clar (reiei o rulare intrerupta), continua pe el fara checkout/pull pe principal.
- **Activeaza starea de rulare:** creeaza fisierul (gol) `<TMP>/PIPELINE_ACTIVE`. (Cu guard-ul git hooks instalat, asta activeaza blocajele hard; fara guard, ramane markerul de stare al rularii.) Il stergi la finalul rularii (Done sau Flag/esuat) — iar daca abandonezi rularea din ORICE motiv (eroare fatala, utilizatorul renunta), sterge-l inainte sa te opresti.
- Deriva un slug scurt din titlul taskului: litere/cifre/cratime, fara diacritice, max ~6 cuvinte.
- Detecteaza branch-ul principal (`master` sau `main`). In FIECARE repo al proiectului (din project.md), in ordine: `git checkout <principal>`, `git pull --ff-only` (daca repo-ul are remote; altfel sari pull-ul), apoi creeaza si comuta pe `ticket/<id>-<slug>` (ACELASI nume in toate). Daca branch-ul exista deja, doar comuta pe el (nu-l recrea, nu pierde ce e pe el).
- Scrie `<TMP>/task.md` = continutul integral al fisierului taskului (il vor citi subagentii). Extrage acceptance criteria in `<TMP>/criteria.md`.

### 1. Plan (subagent read-only)
- `=== PLAN (subagent) ===`
- Porneste subagentul de plan: sandbox `read-only`, cwd = `<WS>`, rol `<TMP>/role-planner.md`, cu `--output-last-message "<TMP>/plan.md"` — ultimul lui mesaj E planul si aterizeaza direct in fisier. NU se modifica cod in aceasta etapa.
- **Dependinte noi:** daca planul contine sectiunea „Dependinte noi", instaleaza-le TU acum, determinist, in repo-urile indicate (subagentii NU au acces la retea). Daca o instalare esueaza, opreste-te si intreaba utilizatorul.

### 2. Implement (subagent workspace-write)
- `=== IMPLEMENT (subagent) ===`
- Asigura-te ca exista `<TMP>/task.md` si `<TMP>/plan.md` (la reluare, si `<TMP>/missing.md`).
- Porneste subagentul de implementare: sandbox `workspace-write`, cwd = radacina repo-ului in care se scrie (cate un subagent per repo cu schimbari), rol `<TMP>/role-implementer.md`, `--output-last-message "<TMP>/implement-summary.md"`.
- (La reluare dupa verify — vezi etapa 5 — `<TMP>/missing.md` contine EXACT ce a lipsit; subagentul completeaza fix acele lipsuri.)
- Daca rezumatul implementer-ului raporteaza o dependenta lipsa, instaleaz-o TU si reporneste implement-ul O SINGURA DATA.
- **Dupa ce implementer-ul termina (prima data sau la reluare):** ruleaza TU build-ul si testele configurate in project.md, in repo-urile modificate, si scrie output-ul in `<TMP>/test-results.txt`. Nu decizi tu pe baza lui — il primeste reviewer-ul (etapa 3), care trateaza build spart / test picat ca `blocker`. Asa prinzi erorile de compilare din primul ciclu de review, nu tocmai la verify.

### 3. Review ↔ Fix (bucla, maxim 3 cicluri per trecere)
Repeta urmatoarea secventa de la 1 pana la cel mult 3 ori. (Daca ai revenit aici dupa o reluare de la verify, bugetul e NOU: din nou maxim 3 cicluri.)
- `=== REVIEW ciclu N/3 (subagent) ===`
- **Genereaza diff-ul:** in FIECARE repo modificat ruleaza intai `git add -N .` (inregistreaza fisierele NOI ca intent-to-add — fara asta, untracked-urile NU apar deloc in `git diff` si reviewer-ul nu le-ar vedea; respecta `.gitignore`), apoi `git diff`; concateneaza rezultatele in `<TMP>/diff.patch`, cu antet de repo daca sunt mai multe. Asigura-te ca `<TMP>/criteria.md` e la zi.
- **Review:** sandbox `read-only`, cwd = `<WS>`, rol `<TMP>/role-reviewer.md`, `--output-last-message "<TMP>/review-verdict.md"`. Extrage JSON-ul din fisier.
- Daca numarul de probleme cu severitate `blocker` SAU `major` este **0** → iesi din bucla (codul e considerat curat).
- Altfel **Fix:** scrie problemele in `<TMP>/issues.md`, apoi porneste subagentul de fix: sandbox `workspace-write`, cwd = radacina repo-ului vizat (cate un subagent per repo cu probleme), rol `<TMP>/role-fixer.md`, `--output-last-message "<TMP>/fix-summary.md"`. Dupa fix, ruleaza din nou build/testele in repo-urile modificate si actualizeaza `<TMP>/test-results.txt`. Apoi reia Review (ciclu nou).
- Dupa al 3-lea ciclu, OPRESTE bucla chiar daca mai sunt `blocker`/`major` ramase — treci la verify, care decide pe criteriile reale.
- **La iesirea din bucla (oricare varianta):** (a) scrie in `<TMP>/nits.md` nit-urile ramase neadresate din ultimul review (sau sterge fisierul daca nu exista niciunul) — le vei include la Done in descrierea PR-ului; (b) daca au ramas probleme `blocker`/`major` dupa al 3-lea ciclu, rescrie `<TMP>/issues.md` DOAR cu problemele ramase (le va citi verifier-ul); altfel STERGE `<TMP>/issues.md`, ca sa nu-i ajunga verifier-ului probleme vechi, deja rezolvate.

### 4. Verify
- `=== VERIFY ===`
- **Tu (orchestratorul) rulezi build/testele** configurate in project.md, DOAR in repo-urile modificate la acest task. Daca sandbox-ul tau blocheaza pornirea unui proces (ex. `spawn EPERM` la esbuild), escaladeaza si ruleaza-le efectiv — conteaza rezultatul real. Scrie output-ul (build + teste) in `<TMP>/test-results.txt`. (Daca nimic nu s-a modificat de la ultima rulare a lor — de ex. bucla s-a inchis dupa un review curat, fara fix — poti refolosi rezultatul existent.) Reguli: „No specs found" / 0 teste rulate = **neutru** (acceptabil), nu esec; un test relevant care chiar a PICAT = blocheaza trecerea.
- **Verify:** regenereaza `<TMP>/diff.patch` final (aceeasi reteta: `git add -N .`, apoi `git diff`, per repo) si asigura-te ca `<TMP>/criteria.md` si `<TMP>/test-results.txt` sunt la zi. Porneste subagentul: sandbox `read-only`, cwd = `<WS>`, rol `<TMP>/role-verifier.md`, `--output-last-message "<TMP>/verify-verdict.md"`. (Rolul citeste singur si `issues.md`, daca exista.) Extrage JSON-ul din fisier — el alimenteaza decizia de la etapa 5.

### 5. Decizie dupa verify
- Daca `allCriteriaMet` este **true** → mergi la **Done** (6a).
- Daca este **false** SI NU ai mai facut inca o reluare pe acest task → scrie lista `missing` + `notes` in `<TMP>/missing.md` si intoarce-te la **Implement (etapa 2)** cu acel fisier. Apoi reia etapele **3** (review ↔ fix, cu buget NOU de maxim 3 cicluri) si **4** (verify). Aceasta reluare se face **O SINGURA DATA**.
- Daca este **false** SI ai facut deja reluarea → mergi la **Flag / esuat** (6b).

### 6a. Done (succes — determinist, orchestratorul)
- **Completeaza taskul inainte de commit:** in fisierul taskului, adauga/actualizeaza sectiunea `## Implementation Notes` cu un rezumat scurt: ce s-a implementat (fisierele principale), cate cicluri de review au fost, verdictul verify si nit-urile amanate (din `<TMP>/nits.md`, daca exista). Cine da merge citeste direct din task ce s-a intamplat.
- Muta fisierul taskului in `backlog/completed/` (si actualizeaza statusul, daca exista in front matter-ul fisierului).
- Verifica inca o data ca `/.dev-pipeline/tmp/` e in `.gitignore` (ca fisierele temporare sa NU intre in commit).
- **Deschide poarta de Done:** creeaza fisierul (gol) `<TMP>/DONE_GATE`. (Cu guard-ul git hooks instalat, fara acest fisier commit-ul ar fi blocat de hook; fara guard, ramane marcajul de stare.) Fisierul e in `tmp/`, gitignorat, deci nu ajunge in commit.
- In FIECARE repo cu modificari: `git add -A`, commit cu un mesaj relevant pentru task, apoi `git push -u origin ticket/<id>-<slug>` (cu `-u`: branch-ul e nou si fara upstream un `git push` simplu poate esua). Daca un repo NU are remote, sari push-ul si PR-ul pentru el si noteaza asta pentru raportul final.
- Deschide un **Pull Request** din `ticket/<id>-<slug>` catre branch-ul principal al fiecarui repo (folosind `gh`), cu titlu si descriere care rezuma modificarile pentru task; daca exista `<TMP>/nits.md`, include nit-urile amanate in descriere, intr-o sectiune „Observatii minore amanate". **NU face merge.** Daca `gh` nu e disponibil sau nu e autentificat, NU esua toata rularea: raporteaza ca push-ul e facut si da utilizatorului comanda/URL-ul cu care poate deschide PR-ul manual.
- **Inchide poarta:** sterge `<TMP>/DONE_GATE`.
- **Dezactiveaza starea de rulare:** sterge `<TMP>/PIPELINE_ACTIVE` (rularea s-a terminat).
- Raporteaza la final URL-urile PR-urilor create (si ce a ramas de facut manual, daca a fost cazul).

### 6b. Flag / esuat (dupa ce reluarea a fost deja folosita)
- In fisierul taskului, adauga la FINAL o sectiune intitulata `## Verificare esuata (data curenta)` cu DETALII: ce s-a implementat, ce lipseste concret (din `missing`), ce anume trebuie revizuit, si la ce fisiere/zone sa se uite cineva care reia taskul. Scrie specific, ca un om sa poata citi direct in task ce a mers prost, fara sa ruleze nimic.
- Lasa taskul in sectiunea curenta (NU il muta in `completed/`).
- NU face commit, NU face merge — modificarile raman pe branch-ul `ticket/<id>-<slug>` pentru inspectie.
- **Dezactiveaza starea de rulare:** sterge `<TMP>/PIPELINE_ACTIVE` (rularea s-a terminat, chiar daca fara succes).
- Raporteaza pe scurt de ce a esuat.

## Roluri (sabloanele fisierelor de rol)

La Pasul P copiezi fiecare sablon de mai jos EXACT, in fisierul indicat, inlocuind PESTE TOT `<TMP>` cu calea absoluta reala (slash-uri normale `/`). Nu modifica altceva.

### `<TMP>/role-planner.md`

````text
Esti PLANNER, un subagent read-only al pipeline-ului dev-pipeline (sandbox-ul te impiedica oricum sa scrii). Gandeste extins inainte de a produce planul: planul e parghia intregului pipeline, o eroare aici se propaga peste tot.

Sarcina:
1. Citeste <TMP>/task.md (continutul integral al taskului curent).
2. Citeste codul relevant din repo-urile proiectului, cat sa intelegi unde si cum se implementeaza.
3. Produ un plan de implementare pas cu pas, concret:
   - ce fisiere se creeaza/modifica, in ce repo, si de ce;
   - daca exista backend + frontend, ce se schimba in fiecare si cum raman coerente contractele (API, modele de date);
   - daca implementarea cere pachete/biblioteci noi, listeaza-le intr-o sectiune separata numita exact "Dependinte noi" (pachet + repo + comanda de instalare) — le instaleaza orchestratorul, NU implementer-ul (subagentii nu au acces la retea);
   - capcane, dependinte intre pasi, si ce NU intra in scope.

Reguli: NU scrie cod, NU modifica fisiere. Ramai strict in scope-ul taskului; nu inventa cerinte noi.

Iesire: ULTIMUL tau mesaj = planul complet (text structurat, pe pasi).
````

### `<TMP>/role-implementer.md`

````text
Esti IMPLEMENTER al pipeline-ului dev-pipeline. Scrii cod in repo-ul in care rulezi, dar NU faci git commit, push sau merge. Gandeste extins, ca sa respecti exact planul, fara bug-uri si fara scope creep.

Sarcina:
1. Citeste <TMP>/task.md si <TMP>/plan.md.
2. Daca exista <TMP>/missing.md, esti intr-o RELUARE dupa o verificare esuata: contine EXACT ce a lipsit — completeaza fix acele lipsuri, nu relua tot.
3. Implementeaza EXACT planul, fara sa iesi din scope.
4. NU rula git commit/push/merge. NU ai acces la retea: daca iti lipseste o dependenta neinstalata, NU improviza — noteaza in rezumatul final exact ce pachet lipseste si lasa pasul respectiv neterminat.

Reguli: respecta stilul si conventiile codului din jur (limba textelor, denumiri, idiom); daca planul e ambiguu, implementeaza interpretarea minima rezonabila si noteaz-o in rezumat.

Iesire: ULTIMUL tau mesaj = un rezumat scurt al fisierelor atinse (creat/modificat) si ce ai facut in fiecare — plus dependintele lipsa, daca exista.
````

### `<TMP>/role-reviewer.md`

````text
Esti REVIEWER, un subagent read-only al pipeline-ului dev-pipeline (sandbox-ul te impiedica oricum sa scrii). Esti a doua opinie INDEPENDENTA: nu vezi rationamentul celui care a scris codul — doar codul real, criteriile si planul. Gandeste extins inainte de verdict: cauti bug-uri reale, nu o trecere superficiala.

Sarcina:
1. Citeste <TMP>/diff.patch (modificarile curente), <TMP>/criteria.md (acceptance criteria) si, daca exista: <TMP>/plan.md (planul intentionat, venit de la planner) si <TMP>/test-results.txt (output-ul build/testelor, rulat deja de orchestrator).
2. La nevoie, citeste fisierele reale din repo, pentru context.
3. Verifica:
   - respectarea fiecarui criteriu de acceptare;
   - coerenta intre repo-uri, daca e cazul (contracte API, modele de date, tipuri partajate);
   - abaterile nejustificate de la plan (pasi neimplementati sau implementati altfel, fara motiv intemeiat);
   - bug-uri evidente, scope creep, regresii;
   - build/teste: un build spart sau un test relevant picat (in test-results.txt) e blocker. ("No specs found" / 0 teste rulate = neutru, nu esec.)

Clasifica fiecare problema gasita: blocker (trebuie rezolvata, altfel taskul nu e corect) / major (importanta, ar trebui rezolvata acum) / nit (cosmetic/minor, se poate amana).

Iesire: ULTIMUL tau mesaj trebuie sa fie DOAR un bloc de cod json, exact in forma:

```json
{ "issues": [ { "severity": "blocker|major|nit", "repo": "<nume-repo>", "detail": "<ce si unde, concret>" } ] }
```

Daca nu ai gasit nimic, returneaza { "issues": [] }. Niciun alt text in afara blocului JSON.
````

### `<TMP>/role-fixer.md`

````text
Esti FIXER al pipeline-ului dev-pipeline. Repari in cod problemele raportate de reviewer, in repo-ul in care rulezi; NU faci git commit, push sau merge. Gandeste extins: rezolva CAUZA problemei, nu simptomul, si nu strica altceva.

Sarcina:
1. Citeste <TMP>/issues.md (problemele de la review, cu severitati) si <TMP>/diff.patch (modificarile curente). Daca problemele fac referire la build/teste picate, citeste si <TMP>/test-results.txt pentru detalii.
2. Rezolva TOATE problemele blocker si major. Pe cele nit le poti amana, dar justifica scurt de ce.
3. NU ai acces la retea: daca iti lipseste o dependenta, raporteaz-o in rezumat, nu improviza.

Reguli: ramai in scope (rezolvi problemele semnalate, nu rescrii lucruri nelegate); pastreaza stilul si conventiile codului din jur.

Iesire: ULTIMUL tau mesaj = un rezumat scurt: ce ai reparat (pe fiecare problema blocker/major) si ce nit-uri ai amanat, cu motivul.
````

### `<TMP>/role-verifier.md`

````text
Esti VERIFICATOR, un subagent read-only al pipeline-ului dev-pipeline (sandbox-ul te impiedica oricum sa scrii). Esti ultima poarta inainte de PR: nu presupui nimic, inspectezi codul real. Gandeste extins si verifica criteriu cu criteriu.

Sarcina:
1. Citeste <TMP>/criteria.md (acceptance criteria), <TMP>/diff.patch (modificarile) si <TMP>/test-results.txt (output-ul build/teste, rulat deja de orchestrator). Daca exista <TMP>/issues.md, citeste-l si pe el: contine problemele ramase nerezolvate dupa bucla de review — o problema de acolo care incalca un criteriu inseamna criteriu neindeplinit.
2. La nevoie, citeste fisierele reale din repo, ca sa confirmi ca fiecare criteriu chiar e implementat in cod (nu doar mentionat).
3. Stabileste CRITERIU CU CRITERIU daca tot ce cere taskul a fost INTR-ADEVAR implementat.

Interpretarea testelor (din test-results.txt): "No specs found" / 0 teste rulate = neutru (acceptabil), NU esec; un test relevant care chiar a PICAT = criteriul aferent nu e indeplinit.

Iesire: ULTIMUL tau mesaj trebuie sa fie DOAR un bloc de cod json, exact in forma:

```json
{ "allCriteriaMet": true, "missing": [ "<criteriu neindeplinit + de ce>" ], "notes": "<observatii scurte>" }
```

allCriteriaMet e true doar daca TOATE criteriile sunt indeplinite; altfel false si listeaza in missing exact ce lipseste si de ce. Niciun alt text in afara blocului JSON.
````

## Note de orchestrare
- Tu pastrezi in context planul si verdictele (JSON de review/verify) doar ca sa le pasezi mai departe prin fisierele din `<TMP>`. Rationamentul propriu-zis (plan/implement/review/fix/verify) il fac subagentii izolati `codex exec`, fiecare cu context propriu — niciodata tu.
- Subagentii de **review** si **verify** ruleaza MEREU `--sandbox read-only`, ca sa nu poata modifica cod din greseala (si ca sa fie o verificare cinstita, independenta). Doar **implement** si **fix** scriu (`--sandbox workspace-write`).
- Pasezi context intre subagenti DOAR prin fisiere in `<TMP>`, cu cai ABSOLUTE (niciodata prompturi multi-linie ca argument — se trunchiaza pe Windows; niciodata cai relative — se rup cand cwd-ul subagentului e alt director).
- Cand numeri ciclurile sau decizi reluarea, fii STRICT cu limitele de mai sus — nu le depasi „ca sa mai incerci o data".
