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
branch -> plan -> implement -> [review <-> fix, max 3 cicluri] -> verify
   -> daca verify pica prima data: inapoi la implement, o singura data
   -> daca trece: Pull Request
   -> daca pica si a doua oara: scrie esecul in task, fara merge
```

Nu exista infrastructura externa: orchestrarea o face Codex, prin agentul principal si un subagent reviewer.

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

La prima rulare intr-un proiect nou, pluginul cauta `.dev-pipeline/project.md` in directorul curent. Daca nu exista, intreaba despre proiect (repo-uri, tehnologii, backlog, branch principal, comenzi de test) si salveaza configuratia acolo. La rularile urmatoare citeste acel fisier direct.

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

In modul prompt direct, pluginul redacteaza intai un task complet cu acceptance criteria, il salveaza in backlog si cere confirmarea ta inainte sa porneasca implementarea.

## Activare si dezactivare

Starea pluginurilor se tine in `~/.codex/config.toml`. Dupa schimbari de manifest sau skill, reinstaleaza pluginul si porneste o sesiune noua.

## Note

Limitele de tip "maxim 3 cicluri" si "o singura reluare" sunt instructiuni pentru agent, nu contoare hard implementate in cod extern.
