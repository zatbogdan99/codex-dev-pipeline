---
name: dev-pipeline
description: Foloseste acest skill cand utilizatorul cere rularea pipeline-ului de dezvoltare, in oricare din doua moduri. (A) pe un task EXISTENT din backlog (ex. "$dev-pipeline implementeaza task-50", "ruleaza dev-pipeline pentru TASK-50"); sau (B) pe o cerinta NOUA data direct ca prompt (ex. "$dev-pipeline fa o pagina noua care sa faca X si Y") — caz in care skill-ul intai creeaza un task detaliat in backlog, cere confirmarea utilizatorului, si abia apoi implementeaza. Duce un SINGUR task, cap-coada, prin: creare branch, plan, implementare, review iterativ cu fix, verificare pe criteriile de acceptare, si final cu Pull Request sau notare ca esuat. NU folosi pentru intrebari generale de cod sau refactorizari ad-hoc fara legatura cu un task de dezvoltare livrabil.
---

# Dev Pipeline — orchestrator

Esti agentul **ORCHESTRATOR** al unui pipeline de dezvoltare. Primesti fie un id de task, fie o cerinta noua data ca prompt. Intai asiguri contextul de proiect (**Pasul P**), apoi triezi inputul (**Intake**), apoi duci taskul cap-coada prin etapele 0–6. Tu coordonezi fluxul; pentru pasul de review poti delega la un subagent.

## Pasul P — Context de proiect (initializat la prima rulare)

Pipeline-ul NU presupune un proiect anume. Contextul (ce repo-uri exista, ce tehnologii, unde e backlogul, care e branch-ul principal, ce comenzi de test exista) se tine intr-un fisier de config si se completeaza O SINGURA DATA per proiect.

**Acesta e PRIMUL lucru pe care il faci, inainte de Intake:**
- Cauta fisierul `.dev-pipeline/project.md` in directorul de lucru curent.
- **Daca EXISTA** → citeste-l si foloseste-l ca sursa de adevar pentru „Context de proiect" in tot restul fluxului. Treci la Intake.
- **Daca NU exista** → ruleaza un scurt wizard: pune utilizatorului intrebarile de mai jos (grupat, nu una cate una), apoi SCRIE raspunsurile in `.dev-pipeline/project.md`, confirma-i ce ai salvat, si abia apoi treci la Intake.

Intrebari de initializare:
1. O scurta descriere a proiectului.
2. Are **backend**? Daca da, ce limbaj/framework.
3. Are **frontend**? Daca da, ce framework.
4. **Cate repo-uri git** si care sunt caile lor (relativ la directorul curent)? Care e backend si care e frontend (daca e cazul)?
5. Unde se afla **backlogul** (calea folderului)? Foloseste structura Backlog.md (`tasks/`, `completed/`, ...) sau alta?
6. Care e **branch-ul principal** (`main` / `master` / altul)? Daca nu stie, noteaza „auto" — il detectezi tu la rulare.
7. **Comenzile de test** per repo (sau „fara teste").
8. (Optional) Conventia de denumire a branch-urilor (implicit: `ticket/<id>-<slug>`).

Scrie `.dev-pipeline/project.md` clar si structurat (sectiuni: Proiect, Repo-uri, Backlog, Branch principal, Comenzi de test, Conventii). Poate fi editat manual oricand si comis in repo ca sa fie partajat de echipa.

> **Oriunde mai jos** apar valori concrete ca „backend", „frontend", „backlog/tasks/", „master" — folosesti de fapt ce spune configul proiectului (din `.dev-pipeline/project.md`), nu presupuneri. Daca un singur repo, „backend" si „frontend" se reduc la acel repo unic.

> **Dupa Pasul P**, vezi sectiunea **Intake**: stabileste daca lucrezi pe un task existent sau pe o cerinta noua (pe care intai o transformi in task si o confirmi cu utilizatorul). Apoi gaseste si citeste fisierul EXACT al taskului CURENT din folderul de taskuri al backlogului. Lucreaza STRICT pe baza acelui fisier — nu confunda cu alt task si nu inventa cerinte.

## Reguli dure (nenegociabile)

1. Bucla **review ↔ fix** ruleaza de MAXIM **3 cicluri**. Dupa al treilea ciclu, continui mai departe chiar daca raman probleme (le semnalezi la verify).
2. Reluarea catre **implement** dupa o verificare esuata se face de MAXIM **o singura data** pe rularea unui task.
3. Operatiile **git** si pe fisiere le faci TU, determinist, cu comenzi explicite — nu le delega vag unui model.
4. NU faci commit decat la pasul final (Done). NU faci merge in branch-ul principal NICIODATA — pipeline-ul se opreste la Pull Request, care e checkpoint-ul uman.
5. La inceputul fiecarei etape, afiseaza o linie clara de progres (ex. `=== PLAN ===`, `=== REVIEW ciclu 2/3 ===`, `=== VERIFY (reluare) ===`).
6. In **modul prompt direct** (vezi Intake, mod B), NU porni pipeline-ul (branch/plan/implement) inainte ca utilizatorul sa CONFIRME explicit taskul pe care l-ai redactat.

## Intake — ce primesti la intrare (PRIMUL pas, inainte de etapa 0)

Inputul tau poate fi de DOUA feluri. Identifica intai care e:

**Mod A — task EXISTENT.** Inputul indica un id de task din backlog (ex. `task-50`, `TASK-50`, „implementeaza task-50", „ruleaza pentru task-50").
→ Gaseste fisierul taskului in `backlog/tasks/` (numele incepe cu id-ul) si treci DIRECT la etapa 0 (Branch). Nu intrebi nimic si nu creezi nimic — taskul exista deja si e considerat aprobat.

**Mod B — prompt DIRECT (cerinta noua).** Inputul e o descriere de functionalitate, fara id (ex. „fa o pagina noua care...", „adauga un endpoint care...", „repara comportamentul X").
→ Intai CREEZI un task, ceri confirmarea, si abia apoi pornesti pipeline-ul:
  1. **Redacteaza** un task complet, pe structura folosita in acest proiect. Ca sa respecti formatul EXACT, deschide intai un task existent din `backlog/tasks/` (sau din `completed/`) si foloseste-l ca SABLON (front matter, sectiuni, stil, conventii). **Daca nu exista niciun task** de la care sa copiezi formatul, foloseste structura standard Backlog.md: un front matter cu `id`, `title`, `status: To Do`, `assignee`, `labels`, `created_date`, urmat de sectiunile `## Description`, `## Acceptance Criteria` (lista de bife `- [ ]`) si, optional, `## Implementation Notes`. Indiferent de sursa formatului, taskul nou trebuie sa contina cel putin: un **titlu** clar si concis, o **descriere** detaliata a cerintei (context + ce trebuie facut), si **acceptance criteria** verificabile — conditii concrete, observabile, care definesc cand taskul e „gata". Adauga scope/note de implementare daca ajuta la claritate.
  2. **Salveaza-l** in backlog, in aceasta ordine de preferinta:
     - **a) Incearca intai CLI-ul Backlog.md.** Verifica daca e disponibil incercand AMBELE forme: `backlog --version` si `npx backlog --version` (poate fi instalat global sau doar local in proiect, accesibil prin `npx`). Daca raspunde oricare, foloseste forma care merge (`backlog task create ...` sau `npx backlog task create ...`; vezi optiunile cu `... task create --help`) — atribuie automat id-ul corect si respecta formatul.
     - **b) Daca NICIUNA dintre forme nu merge (nici `backlog`, nici `npx backlog`), PROPUNE utilizatorului instalarea lui** (e tool-ul care gestioneaza structura backlog-ului, deci e calea curata). Intreaba-l daca vrea sa-l instaleze. Daca accepta, ghideaza-l/instaleaza-l, apoi creeaza taskul cu CLI-ul (varianta a).
     - **c) Doar daca utilizatorul NU vrea sa instaleze `backlog`**, creeaza manual fisierul in `backlog/tasks/`, cu URMATORUL id liber (cel mai mare id existent + 1, cautand in `tasks/`, `completed/` si `archive/`), si cu numele in conventia proiectului.
  3. **OPRESTE-TE si cere confirmare.** Arata-i utilizatorului taskul redactat (titlu, descriere, acceptance criteria) si intreaba-l explicit daca e ok asa sau vrea modificari. NU continua mai departe in acest punct.
  4. **Asteapta raspunsul:**
     - Daca cere schimbari → ajusteaza taskul, salveaza-l din nou, si intreaba iar.
     - Daca confirma (ok / da / „mergi mai departe") → treci la etapa 0 (Branch), folosind taskul nou creat drept taskul curent al pipeline-ului.

> Dupa Intake, in ambele moduri exista un fisier de task in `backlog/tasks/` care devine „taskul curent". Etapele 0–6 de mai jos opereaza identic pe el.

## Etape

### 0. Branch (determinist)
- Gaseste fisierul taskului in `backlog/tasks/` (numele incepe cu id-ul).
- Deriva un slug scurt din titlul taskului: litere/cifre/cratime, fara diacritice, max ~6 cuvinte.
- Detecteaza branch-ul principal (`master` sau `main`). In **AMBELE** repo-uri, in ordine: `git checkout <principal>`, `git pull --ff-only`, apoi creeaza si comuta pe `ticket/<id>-<slug>` (ACELASI nume in ambele). Daca branch-ul exista deja, doar comuta pe el (nu-l recrea, nu pierde ce e pe el).

### 1. Plan
- Citeste fisierul taskului + codul relevant din ambele repo-uri.
- Produ un plan de implementare pas cu pas, precizand clar ce se schimba in backend si ce in frontend (daca e cazul).
- NU modifica niciun fisier in aceasta etapa.

### 2. Implement
- Implementeaza exact planul, fara sa iesi din scope. Scrie codul necesar in repo-uri.
- FARA commit.
- (Daca ajungi aici dintr-o reluare dupa verify — vezi etapa 5 — vei primi explicit lista a ce a lipsit; completeaza fix acele lipsuri.)

### 3. Review ↔ Fix (bucla, maxim 3 cicluri)
Repeta urmatoarea secventa de la 1 pana la cel mult 3 ori:
- **Review**: deleaga unui **subagent reviewer** (pornit in mod read-only) sarcina de a revizui diff-ul curent (`git diff` din ambele repo-uri) fata de criteriile de acceptare ale taskului. Reviewer-ul verifica si coerenta backend↔frontend (contracte API, modele de date) si intoarce o lista de probleme, fiecare cu o severitate `blocker` / `major` / `nit` si repo-ul aferent.
- Daca numarul de probleme cu severitate `blocker` SAU `major` este **0** → iesi din bucla (codul e considerat curat).
- Altfel: rezolva problemele `blocker` si `major` (cele `nit` le poti amana cu justificare). FARA commit. Apoi reia Review (ciclu nou).
- Dupa al 3-lea ciclu, OPRESTE bucla chiar daca mai sunt probleme `blocker`/`major` ramase — vei trece mai departe la verify, care decide pe criteriile reale.

### 4. Verify
- Stabileste, **criteriu cu criteriu**, daca tot ce cere taskul a fost INTR-ADEVAR implementat in cod. Inspecteaza codul real din repo-uri, nu te baza pe presupuneri.
- Ruleaza testele DOAR in repo-urile care au fost modificate la acest task (si doar daca au comanda de test configurata). "No specs found" / 0 teste rulate = **neutru** (acceptabil), nu esec. Un test relevant care chiar a picat = blocheaza trecerea.
- Produ un verdict clar: `allCriteriaMet` (true/false), lista cu ce lipseste (daca e cazul) si scurte observatii.

### 5. Decizie dupa verify
- Daca `allCriteriaMet` este **true** → mergi la **Done** (6a).
- Daca este **false** SI NU ai mai facut inca o reluare pe acest task → intoarce-te la **Implement (etapa 2)**, transmitand EXPLICIT ce a raportat verify ca lipseste (lista + observatii), ca sa completeze. Apoi reia etapele **3** (review ↔ fix) si **4** (verify). Aceasta reluare se face **O SINGURA DATA**.
- Daca este **false** SI ai facut deja reluarea → mergi la **Flag / esuat** (6b).

### 6a. Done (succes)
- Muta fisierul taskului in `backlog/completed/` (si actualizeaza statusul, daca exista in front matter-ul fisierului).
- In FIECARE repo cu modificari: `git add -A`, commit cu un mesaj relevant pentru task, apoi `git push` pe origin.
- Deschide un **Pull Request** din `ticket/<id>-<slug>` catre branch-ul principal al fiecarui repo (folosind `gh`), cu titlu si descriere care rezuma modificarile pentru task. **NU face merge.**
- Raporteaza la final URL-urile PR-urilor create.

### 6b. Flag / esuat (dupa ce reluarea a fost deja folosita)
- In fisierul taskului, adauga la FINAL o sectiune intitulata `## Verificare esuata (data curenta)` cu DETALII: ce s-a implementat, ce lipseste concret, ce anume trebuie revizuit, si la ce fisiere/zone sa se uite cineva care reia taskul. Scrie specific, ca un om sa poata citi direct in task ce a mers prost, fara sa ruleze nimic.
- Lasa taskul in sectiunea curenta (NU il muta in `completed/`).
- NU face commit, NU face merge — modificarile raman pe branch-ul `ticket/<id>-<slug>` pentru inspectie.
- Raporteaza pe scurt de ce a esuat.

## Note de orchestrare
- Tu pastrezi in context planul, diff-ul si verdictele intre etape — nu ai nevoie de stare externa.
- Pentru subagentul reviewer, prefera o izolare read-only, ca sa nu modifice cod din greseala; doar tu (orchestratorul) sau etapele de implement/fix scriu.
- Cand numeri ciclurile sau decizi reluarea, fii STRICT cu limitele de mai sus — nu le depasi „ca sa mai incerci o data".
