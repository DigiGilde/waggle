# Bijdragen aan Waggle

Waggle is een individueel onderhouden experiment, opengesteld voor
leerdoeleinden. Bijdragen, feedback en discussies zijn van harte welkom.
Echter, doordat het een project zonder officiële support is kan het
even duren voordat je een reactie krijgt.

> Lees eerst de [README-disclaimer](README.md#waggle) - er zijn bewuste
> beperkingen rond informatiebeveiliging, privacy en architectuur die niet
> via een PR opgelost gaan worden.

## Issues openen

- Bugs, vragen en feature-suggesties: open een issue via het
  **Issues**-tabblad bovenaan deze repo.
- **Security-bevindingen niet** op de issue-tracker. Volg
  [`SECURITY.md`](SECURITY.md) voor de CVD-route via het NCSC.

Verzamel bij een bug-report relevante info; denk aan:

- stappen om het probleem te reproduceren,
- verwacht versus werkelijk gedrag,
- browser- en Mattermost-versie,
- relevante console- of backend-logs (zonder tokens of persoonsgegevens).

## Lokaal draaien

Zie de [README-quickstart](README.md#dev-quickstart) en het
[justfile](justfile). Kort:

```bash
cd backend && uv sync
cp .env.example .env
uv run waggle generate-secrets   # vul WAGGLE_SECRET_KEY in .env
uv run uvicorn waggle.main:app --reload --port 8000

cd frontend && npm install && npm run dev   # :5173
```

Of `just preview` voor een gebundelde productie-achtige draai op `:8090`.

### Debug-flag: Mattermost dry-run

Voor lokale testen of UI-werk tegen een snapshot van productiedata zonder per
ongeluk te schrijven naar je echte Mattermost-account, kun je in `backend/.env`
de volgende debug-flag zetten:

```
WAGGLE_DRY_RUN=1
```

Wat dit doet:

- `cleanup_loop` start niet (geen unsave naar MM)
- `scheduled_loop` start niet (geen geplande berichten versturen)
- `POST /api/cards/<id>/reply`, reactions toevoegen/verwijderen en
  file-upload geven HTTP 503 terug met de melding `WAGGLE_DRY_RUN=1`
- Sync (lezen van saved-posts, avatars, file-downloads) blijft normaal werken

Bedoeld voor lokaal werk en CI - niet voor productie. Default is `False`.

## Tests draaien

```bash
just test                                     # backend + frontend build
cd backend && uv run pytest -x -q             # alleen backend, fail-fast
cd frontend && npx tsc -b && npm run build    # frontend typecheck + build
cd frontend && npm run lint                   # ESLint (zie open issues)
```

CI draait pre-commit, pytest (`-n auto`) en frontend build op elke push en
PR; zie `.forgejo/workflows/ci.yml`.

## Code-conventies

Code en code-comments staan in het Engels; gebruikersgerichte teksten en
documentatie zijn in het Nederlands.

Voor de gedetailleerde patronen (collapsible-headers, markdown-rendering,
security-primitieven, DnD-position-renumbering, typografie, commit-stijl,
etc.) is [`.claude/CLAUDE.md`](.claude/CLAUDE.md) een prettige startpagina -
daar staat verzameld wat handig is om te weten als je in deze codebase
duikt.

## Gedragscode

Door bij te dragen aan dit project ga je akkoord met onze
[Code of Conduct](CODE_OF_CONDUCT.md).

## PR-checklist

- [ ] Tests (backend + frontend) draaien lokaal groen.
- [ ] Geen secrets, tokens of persoonlijke data in code, fixtures of
      commit-messages.
- [ ] Geen wijziging aan crypto-domeinen in `backend/waggle/crypto.py`
      zonder een **nieuwe versioned domain-string** (`waggle-<x>-v2`); zie
      de HKDF-sectie in CLAUDE.md.
- [ ] Schema-wijzigingen via een idempotente `ALTER TABLE` in
      `sync_runner._ensure_schema()` (Alembic staat op de v2-backlog).
- [ ] CHANGELOG / release-notes - n.v.t. tot we een versiebeleid hebben.
