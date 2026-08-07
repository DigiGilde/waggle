# Deployment - ZAD (zad.rijksapp.nl)

Deze checklist beschrijft hoe Waggle op ZAD ingericht wordt via de Operations
Manager UI. ZAD levert ingress, TLS, Postgres en Keycloak; wij leveren twee
container-images en de configuratie.

## Vereisten

- Beide images gepubliceerd in een ZAD-toegankelijke registry. Productie
  pullt het **versie-tag-image** (zie "Release & versionering" hieronder):
  - `code.overheid.nl/robbert.bos/waggle/waggle-backend:2026.5.12`
  - `code.overheid.nl/robbert.bos/waggle/waggle-frontend:2026.5.12`
- Postgres-service en Keycloak-realm geconfigureerd via Operations Manager UI
  (selfservice; ZAD biedt beide als platform-services binnen het deployment).

## Release & versionering

### Versieschema

CalVer `YYYY.M.D`, PEP 440-compatibel, afgeleid via hatch-vcs uit de
git-tag. Tag-formaat: `vYYYY.M.D` (de `v`-prefix wordt gestript). De
versie zit in de image-metadata (`importlib.metadata.version("waggle")`,
ook zichtbaar in `/openapi.json`).

### CI-workflows (`.forgejo/workflows/`)

De container-build zit in een herbruikbare workflow `_container-build.yaml`
(`workflow_call`, input `push`), aangeroepen door drie consumers - elk één doel:

| Workflow             | Trigger          | Doet                              | Image-tags             |
| -------------------- | ---------------- | --------------------------------- | ---------------------- |
| `test-build`         | pull request     | build + trivy-gate, **geen push** | -                      |
| `publish-main`       | push naar `main` | build + scan + push (dev-image)   | `:latest` + `:<sha>`   |
| `release-and-deploy` | CalVer-tag `vX`  | build + push, release, deploy     | `:<versie>` + `:<sha>` |

De `:<sha>`-tag wordt bij elke push gezet (immutable, herleidbaarheid). De versie
wordt in de image geinjecteerd via build-arg `WAGGLE_VERSION` ->
`SETUPTOOLS_SCM_PRETEND_VERSION` (de build-context heeft geen `.git`), dus de versie
is gekoppeld aan precies die commit/tag. Deployen gebeurt **alleen** in
`release-and-deploy` (op een tag); PR/main deployen nooit.

### Een release uitbrengen

1. Werk `CHANGELOG.md` bij: hernoem `## [Unreleased]` naar `## [vYYYY.M.D]`,
   zet een verse lege `## [Unreleased]` erboven, en voeg onderaan een
   reference-link toe
   (`[vYYYY.M.D]: https://code.overheid.nl/robbertbos/waggle/releases/tag/vYYYY.M.D`);
   werk ook de `[Unreleased]`-compare-link bij.
2. Merge naar `main`. CI bouwt en pusht `:latest` + `:<sha>` (dev-versie).
3. Tag de merge-commit en push de tag:
   ```bash
   git tag v2026.5.12 <merge-sha>
   git push origin v2026.5.12    # container-build + release-object + ZAD-deploy
   ```
4. CI bouwt op de tag `waggle-backend:2026.5.12` + `waggle-frontend:2026.5.12`
   (+ `:<sha>`). Dit zijn de productie-images.
5. `release-and-deploy.yaml` draait: `build` (push `:VERSION` + `:sha`), `release`
   (Forgejo-release uit de `## [v2026.5.12]`-changelog-sectie; faalt als die sectie
   ontbreekt of leeg is) en `deploy`.
6. De `deploy`-job deployt backend + frontend naar de ZAD-`productie`-deployment
   met de `:VERSION`-images - maar **alleen als build én release geslaagd zijn**
   (`needs: [build, release]`). Een gefaalde release (bv. ontbrekende changelog)
   blokkeert dus de deploy. Handmatig de versie-tag pinnen in Operations Manager UI
   is niet meer nodig; bestaande env-vars en ingress-config blijven behouden.

### Migraties die een kolomtype veranderen: stop-then-start

Migraties draaien bij het opstarten van de backend, dus tijdens een rolling
update commit de nieuwe pod zijn `upgrade head` terwijl de oude nog verkeer
afhandelt. Voor een additieve migratie is dat prima. Verandert een migratie een
**bestaand kolomtype**, dan is het de vraag: het oude image leest de database
dan door zijn eigen, inmiddels onjuiste aannames heen. Of dat misgaat hangt van
het type af - de sectie over `cleanup_undo_state` hieronder is een geval waarin
twee van de drie kolommen wél veilig zijn. Ga er dus niet vanuit dat elk
typewijziging-verhaal hetzelfde loopt; zoek per migratie uit welke casts
Postgres zelf toepast.

De uuid-migratie is daar het voorbeeld van. Zodra de kolommen `uuid` zijn, leest
het vorige image ze als `uuid`-objecten in `str`-velden: `GET /api/cards` geeft
500, `GET /api/auth/me` geeft 401, voor elke gebruiker, zolang de overlap duurt.
Schrijven faalt ook, want asyncpg weigert een `str`-bind tegen een
`uuid`-kolom.

Dus bij zo'n migratie: backend op **0 replicas**, wachten tot de oude pod weg
is, dan pas het nieuwe image starten. En reken op **geen in-place rollback** -
er is wel een `downgrade`, maar het oude image terugzetten terwijl het nieuwe
schrijft kan niet; dat is opnieuw stoppen, downgraden, starten.

#### Controle vooraf: alle identifiers zijn geldige UUID's

De uuid-migratie faalt hard op een rij waarvan een identifier geen geldige UUID
is - bewust, want de cast stilzwijgend versoepelen zou de fout de database in
schrijven. Tel die rijen dus eerst. Onderstaande query is een generator: hij
levert de echte controlequery op, die je daarna uitvoert.

**Zet eerst je `search_path` op het schema van de applicatie** (de waarde van
`DATABASE_SCHEMA`), anders kijkt de generator in het verkeerde schema:

```sql
SET search_path TO "<DATABASE_SCHEMA>";
```

Dat is niet vrijblijvend. Vindt de generator niets, dan geeft hij één lege
regel terug, en dat ziet er precies zo uit als "alles in orde". **De generator
hoort 17 regels op te leveren.** Krijg je er nul, dan zit je in het verkeerde
schema of is de migratie al gedraaid - niet: er valt niets te controleren.

```sql
SELECT string_agg(
  format(
    'SELECT %L AS col, count(*) AS bad FROM %I WHERE %I IS NOT NULL '
    'AND %I !~* ''^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$''',
    table_name || '.' || column_name, table_name, column_name, column_name
  ),
  E'\nUNION ALL '
)
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND data_type = 'character varying'
  AND character_maximum_length = 36
  AND (column_name = 'id' OR column_name LIKE '%\_id');
```

Elke regel van de uitvoer moet `bad = 0` melden. Is een telling niet nul, kijk
dan eerst wát er staat: de regex is strenger dan de cast zelf, dus `{...}`,
een vorm zonder streepjes of omringende spaties worden als fout gemeld terwijl
Postgres ze wel accepteert. Is het echt geen UUID, ruim die rij dan op vóór je
deployt - anders loopt de backend vast bij het opstarten.

Deze controle zegt alleen iets over de data. De stop-then-start hierboven blijft
nodig ook als alles op nul staat.

### `cleanup_undo_state` naar `json`: stop-then-start blijft nodig

Deze release verandert drie kolomtypes. `cards.notes` en
`outgoing_posts.content` gaan van een onbegrensde `varchar` naar `text`, en
`cards.cleanup_undo_state` gaat van `varchar` naar `json`. Twee van die drie
zijn rolling-safe, één niet, en die ene beslist: **ook deze release gaat op 0
replicas voordat het nieuwe image start.** Dat is geen extra beperking - de
uuid-migratie hierboven eiste die stop-then-start toch al.

**Wel rolling-safe: `notes` en `content` naar `text`.** Het oude model
declareert beide als een onbegrensde `String`, dus de parameter compileert naar
`$n::VARCHAR`. `pg_cast` bevat `varchar` naar `text` als *implicit* cast, dus
Postgres past hem vanzelf toe. Nagemeten met de modellen van de merge-base
tegen een database op deze branch: een `UPDATE` van `notes` slaagt gewoon. Dat
de twee op de schijf hetzelfde zijn helpt hier niet - het gaat om wat `pg_cast`
toestaat.

**Niet rolling-safe: `cards.cleanup_undo_state`.** Het oude model declareert de
kolom als `String`; SQLAlchemy's `AsyncpgString` zet `render_bind_cast = True`,
dus die parameter compileert óók naar `$n::VARCHAR`. En `pg_cast` kent maar twee
casts die op `json` of `jsonb` uitkomen - `json` naar `jsonb` en omgekeerd,
beide *assignment* - dus geen `varchar` naar `json`. Postgres weigert:

```
column "cleanup_undo_state" is of type json but expression is of type character varying
```

Nagemeten met dezelfde merge-base-modellen:

- **INSERT van een kaart faalt**, ook een kaart die de kolom niet aanraakt: de
  ORM schrijft altijd de volledige kolomlijst, dus de `::VARCHAR`-bind zit er
  sowieso in. Tijdens een rolling window betekent dat: elke sync-tick die een
  nieuw Mattermost-bericht opslaat faalt, voor elke gebruiker.
- **UPDATE van de kolom faalt** met dezelfde fout.
- **Lezen faalt stil, en herstelt verkeerd**: de driver geeft nu een `dict`, de
  oude `json.loads(...)` daarop gooit een `TypeError`, en de oude code slikt die
  in en gaat verder met een lege momentopname. Ongedaan maken doet dan niet
  niets - het schrijft de defaults: de kaart gaat naar de inbox en verliest
  `started_at` en `completed_at`. Een gelezen leeslijst-kaart komt zo in de
  inbox terug.

**Tweede, losstaande reden.** `ALTER TABLE cards ALTER COLUMN ... TYPE json`
neemt een `ACCESS EXCLUSIVE`-lock en herschrijft de tabel, en niets zet een
`lock_timeout` (de `command.upgrade` in `waggle/sync_runner.py`,
`_run_migrations`). Bij een rolling update sluit de migratie aan in de rij
achter de openstaande transacties van de oude pod, en blokkeert intussen *alle*
toegang tot `cards`. Ook zonder de cast-fout hierboven zou een rolling update
dus geen goed idee zijn. De twee `text`-wijzigingen herschrijven de tabel niet.

Dus: backend op **0 replicas**, wachten tot de oude pod weg is, dan pas het
nieuwe image starten - net als bij de uuid-migratie hierboven.

#### Controle vooraf: `cleanup_undo_state` bevat geldige JSON

Eén kolom, één vraag. De zes bestaande `json`-kolommen (`cards.source_data`,
`audit_events.detail_json`, `connected_accounts.meta`, `outgoing_posts.files`,
`outgoing_posts.thread_baseline`, `settings.hints_seen`) veranderen niet en
hoeven dus niet gecontroleerd te worden. `cleanup_undo_state` wel: die was een
`varchar` die toevallig `json.dumps`-uitvoer ontving, dus niets garandeerde dat
er geldige JSON in staat. De cast controleert dat alsnog, en breekt de migratie
af op de eerste rij die niet deugt - en daarmee `_ensure_schema()`, en daarmee
het opstarten van de backend.

Zet eerst je `search_path`, om dezelfde reden als bij de uuid-controle
hierboven: in het verkeerde schema kijkt de query naar de verkeerde tabel.

```sql
SET search_path TO "<DATABASE_SCHEMA>";
```

```sql
SELECT count(*) AS bad FROM cards
WHERE cleanup_undo_state IS NOT NULL
  AND NOT pg_input_is_valid(cleanup_undo_state::text, 'json');
```

Dit hoort `bad = 0` te melden. `pg_input_is_valid` (Postgres 16 en later)
beantwoordt precies de vraag die de cast straks stelt - anders dan een regex op
het eerste teken, die `{oops` zou doorlaten. De `::text`-cast staat er zodat de
query in beide toestanden werkt: geverifieerd op de draaiende database, zowel
vóór de migratie (kolom nog `varchar`) als erna (kolom `json`). Zonder die cast
bestaat de functie-aanroep in één van de twee niet.

Is de telling niet nul, bekijk dan de rij. Je mag hem op `NULL` zetten: de kolom
bevat alleen een momentopname voor het tien-seconden-ongedaan-maken-venster, dus
dat verlies is onschadelijk.

#### Een oudere export terugzetten: tijdstippen hebben een `Z` nodig

Sinds deze release weigert `POST /api/me/import` een tijdstip zonder tijdzone.
Een bundel die op een SQLite-installatie is gemaakt (SQLite werd ondersteund
tot en met `v2026.7.24`) heeft die tijdzone niet: SQLite geeft een
`DateTime(timezone=True)`-kolom tijdzoneloos terug, en de export schreef die
waarde ongewijzigd weg. Zo'n bundel terugzetten geeft HTTP 400 met per veld
`Input should have timezone info` - op `exported_at` en op elke `created_at`,
`updated_at` en andere tijdstempel in de bundel.

De waarden zelf zijn UTC, alleen het achtervoegsel ontbreekt. Zet er een `Z`
achter en de bundel importeert weer. Op een **onversleutelde** bundel (een
versleutelde export is één blob ciphertext en moet eerst ontsleuteld worden):

```bash
python3 -c "import re,sys;p=sys.argv[1];s=open(p).read();open(p,'w').write(re.sub(r'\"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)\"', r'\"\1Z\"', s))" waggle-export-2026-07-24.json
```

Dit raakt alleen JSON-strings die niets anders bevatten dan een tijdstip zonder
offset; een waarde die al op `Z` of op `+02:00` eindigt blijft staan. Maak eerst
een kopie van het bestand - het commando schrijft in-place.

### CHECK-constraints op de waardelijsten: deze migratie is rolling-safe

Revisie `bbb61972ff62` legt twaalf `CHECK`-constraints aan: tien op de kolommen
met een gesloten waardelijst (`cards.track`, `cards.cleanup_status`,
`outgoing_posts.state`, `outgoing_posts.cancellation_reason`,
`outgoing_posts.channel_type`, `connected_accounts.status`,
`sync_logs.job_type`, `sync_logs.status`, `settings.theme`,
`audit_events.event_type`) en twee op de retentiekolommen in `settings`.

**Dit is de eerste revisie in deze reeks die op zichzelf geen stop-then-start
vraagt.** De reden is dat hij uitsluitend constraints toevoegt:

- **Geen enkel kolomtype verandert.** Nagemeten: `information_schema.columns`
  (type, lengte, nullability, alle tabellen) is byte-voor-byte gelijk op een
  database op `555e7b0d2c46` en één op `bbb61972ff62`. De `length=`-pin in
  `enum_column()` is precies wat dat garandeert; zonder die pin zou
  SQLAlchemy de kolom laten krimpen naar de langste waarde en was het wél een
  tabelherschrijving.
- **Geen enkele kolom versmalt zijn toegestane verzameling.** Er is dus geen
  waarde die het vorige image schreef en de nieuwe constraint weigert.
  Nagemeten met de modellen van de merge-base tegen een database op deze head:
  elke waarde die dat image kan schrijven is per kolom weggeschreven en werd
  geaccepteerd, en teruglezen slaagt ook. Als controle daarop: dezelfde
  merge-base-modellen die `track = 'rss'` proberen te schrijven worden wél
  geweigerd met `CheckViolationError`, dus het slagen hierboven zegt iets.
- `ALTER TABLE ... ADD CONSTRAINT` neemt wel een `ACCESS EXCLUSIVE`-lock, maar
  herschrijft de tabel niet; hij scant hem één keer.

**Dat zegt niets over de release als geheel: die gaat wél op 0 replicas.** De
uuid-migratie en `cleanup_undo_state` uit de twee secties hierboven zitten in
hetzelfde uitrolvenster en eisen die stop-then-start allebei. Deze sectie is er
voor de dag waarop deze revisie los van die twee uitrolt.

#### Controle vooraf: geen rij buiten de waardelijst

`ADD CONSTRAINT` faalt op een bestaande rij die niet voldoet, met
`CheckViolationError`. Dat breekt `_ensure_schema()` af en daarmee het opstarten
van de backend. Nagemeten op een wegwerpdatabase: de upgrade breekt af, en
`alembic_version` blijft op de vorige revisie staan omdat Postgres DDL
transactioneel is. Tel die rijen dus eerst.

Zet eerst je `search_path`, om dezelfde reden als bij de controles hierboven:

```sql
SET search_path TO "<DATABASE_SCHEMA>";
```

```sql
SELECT 'cards.track' AS col, count(*) AS bad FROM cards
  WHERE track NOT IN ('inbox', 'reading_list')
UNION ALL SELECT 'cards.cleanup_status', count(*) FROM cards
  WHERE cleanup_status NOT IN ('not_applicable', 'pending', 'running', 'succeeded', 'failed')
UNION ALL SELECT 'outgoing_posts.state', count(*) FROM outgoing_posts
  WHERE state NOT IN ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed')
UNION ALL SELECT 'outgoing_posts.cancellation_reason', count(*) FROM outgoing_posts
  WHERE cancellation_reason NOT IN ('cancelled_by_user', 'thread_changed', 'token_expired',
                                    'mm_failure', 'schedule_expired_during_import')
UNION ALL SELECT 'outgoing_posts.channel_type', count(*) FROM outgoing_posts
  WHERE channel_type NOT IN ('O', 'P', 'D', 'G')
UNION ALL SELECT 'connected_accounts.status', count(*) FROM connected_accounts
  WHERE status NOT IN ('ok', 'expired', 'error')
UNION ALL SELECT 'sync_logs.job_type', count(*) FROM sync_logs
  WHERE job_type NOT IN ('sync_poll', 'unsave_retry', 'manual_trigger')
UNION ALL SELECT 'sync_logs.status', count(*) FROM sync_logs
  WHERE status NOT IN ('success', 'error')
UNION ALL SELECT 'settings.theme', count(*) FROM settings
  WHERE theme NOT IN ('system', 'light', 'dark')
UNION ALL SELECT 'audit_events.event_type', count(*) FROM audit_events
  WHERE event_type NOT IN ('data_export', 'data_import_replace', 'data_import_merge',
                           'account_login', 'account_logout', 'account_deleted',
                           'terms_accepted', 'mm_token_connected', 'mm_token_removed',
                           'outgoing_attachment_sent', 'outgoing_attachment_quota',
                           'retention_purged')
UNION ALL SELECT 'settings.retention_finished_posts_days', count(*) FROM settings
  WHERE retention_finished_posts_days NOT IN (30, 90, 180, 365)
UNION ALL SELECT 'settings.retention_completed_cards_days', count(*) FROM settings
  WHERE retention_completed_cards_days NOT IN (30, 90, 180, 365);
```

**De query hoort 12 regels op te leveren, allemaal met `bad = 0`.** Krijg je er
minder, dan zit je in het verkeerde schema; dat ziet er anders precies zo uit
als "alles in orde".

`NOT IN` levert `NULL` op voor een `NULL`-waarde, dus een lege
`cancellation_reason`, `channel_type` of retentiekolom telt niet mee. Dat klopt:
die kolommen zijn nullable en een `CHECK` die `NULL` oplevert geldt als voldaan.

De query werkt in beide toestanden, geverifieerd op een draaiende database zowel
vóór als na de migratie: er verandert geen kolomtype, dus er is geen versie van
deze controle die maar in één van de twee bestaat.

Is een telling niet nul, dan staat daar data die er nooit had mogen staan: geen
enkele kolom versmalt in deze release, dus geen enkele waarde die de code ooit
schreef wordt nu geweigerd. Ruim die rij op vóór je deployt.

Twee kolommen verdienen extra aandacht, ook als je de migratie zou uitstellen:
`cards.track` en `cards.cleanup_status`. Sinds deze release leest de applicatie
ze door een `Enum`-type, en dat weigert een waarde buiten de verzameling **bij
het lezen**. Eén afwijkende rij maakt die kaart dus onlaadbaar, een harde 500 op
een kaart die de gebruiker gewoon ziet staan, en dat gebeurt al voordat de
migratie draait. `cards.track` was sinds het eerste schema een onbegrensde
`varchar(16)`, dus niets heeft dat ooit tegengehouden.

### ZAD auto-deploy (`deploy`-job in `release-and-deploy.yaml`)

Deployen gebeurt **alleen** bij een CalVer-tag (een nieuwe versie). PR's draaien
`test-build` en main `publish-main` - geen van beide deployt; testen doe je lokaal
(`just preview`). De `deploy`-job heeft `needs: [build, release]`, dus het start pas
na een geslaagde build én Forgejo-release. Het draait dan een guard (forward-only +
tag-op-main) en zet backend + frontend in één atomaire `zad-actions/deploy@v4`-call
op de `productie`-deployment, gegate op het `ZAD_API_KEY`-secret (no-op waar ZAD
niet geconfigureerd is).

#### Eenmalige ZAD-setup (checklist)

1. **Forgejo Actions** (Settings -> Actions): secret `ZAD_API_KEY` + variabele
   `ZAD_PROJECT_ID`. Zonder deze no-op't de deploy-stap. Optioneel: variabele
   `ZAD_DEPLOYMENT_NAME` om de deployment-naam te overschrijven (default `productie`).
2. **Componenten** `backend` en `frontend` bestaan in het ZAD-project op de
   deployment uit `ZAD_DEPLOYMENT_NAME` (default `productie`), matchend met wat de
   workflow stuurt - anders maakt de upsert nieuwe componenten aan i.p.v. de
   bestaande bij te werken. Het image moet public zijn (of zet een
   image-pull-secret op de deployment).
3. **Productie-env** (op de `productie`-deployment, Operations Manager UI): de
   echte `WAGGLE_SECRET_KEY`, echte OIDC, `WAGGLE_DRY_RUN=0`. `WAGGLE_ENVIRONMENT`
   blijft de image-default `production`. Zet hier **nooit** `WAGGLE_DEV_SYNTHETIC_AUTH`
   of `WAGGLE_ENVIRONMENT=development` - dat is een passwordless auth-bypass; de
   backend weigert te booten bij `production`+synthetic-auth, maar `development`
   zou de guard juist uitschakelen. De dev-login (`just preview`) is puur lokaal.
4. **Image-opruiming**: een Forgejo package-cleanup-rule (owner Settings ->
   Packages) op `waggle-backend`/`waggle-frontend`, bv. "verwijder versies ouder dan
   30 dagen, behoud `latest` en `v*`". Vangt de per-commit `:sha`-images zonder
   workflow-code.

### Release-notes & Forgejo-release (`release`-job in `release-and-deploy.yaml`)

Een CalVer-tag-push maakt automatisch een Forgejo-release (de `release`-job, naast
`build`; `deploy` heeft beide als `needs`). De notes komen uit de changelog-sectie
waarvan de header exact `## [<tag>]` is (bv. `## [v2026.5.12]`). De stap **faalt als
die sectie ontbreekt of leeg is** - zo ontstaan er geen lege releases, en een lege
changelog blokkeert meteen ook de deploy.

- Helper-scripts: `.forgejo/scripts/validate-calver-tag.sh` (tag-formaat) en
  `changelog-section.sh` (extractie + lege-notes-vangrail), getest in CI via
  `.forgejo/scripts/test-release-scripts.sh` (job `release-scripts`).
- **Mislukte release opnieuw draaien**: *Re-run* de `release-and-deploy`-run voor
  die tag (er is geen aparte handmatige release-workflow meer).
- Token: de automatische run-token (`forgejo.token`) met
  `permissions: contents: write`. Krijgt die op een instantie geen
  release-write, maak dan een applicatie-token (`write:repository`) en zet 'm
  als repo-secret.

### Meerdere builds op een dag

CalVer heeft dagresolutie, dus een tweede release op dezelfde dag botst.
Suffix met een oplopend extra segment (PEP 440-conform, blijft correct
sorteren):

- 1e van de dag: `v2026.5.16`
- 2e: `v2026.5.16.1`
- 3e: `v2026.5.16.2`

Controleer welke al bestaan voor je tagt:

```bash
git tag -l 'v2026.5.16*'
```

Voor de release-notes heeft elke same-day-tag een eigen changelog-header nodig
die exact matcht: `## [v2026.5.16.1]`, `## [v2026.5.16.2]`, enz.

### Voor de eerste tag

Zolang er nog geen `vYYYY.M.D`-tag bestaat geeft een main-build
`0.0.0.dev0+g<sha>` (hatch-vcs heeft geen tag om vanaf te tellen). Dat is
verwacht; na de eerste tag wordt het netjes. De `:<sha>`-tag werkt altijd.

## Operations Manager UI - services

### Service: `waggle-backend`

Image: zie hierboven.

Env-vars (ZAD injecteert de gemarkeerde automatisch via service-binding):

| Var | Waarde | Door |
|---|---|---|
| `WAGGLE_SECRET_KEY` | 32-byte base64-url; via `uv run waggle generate-secrets` | Ons (eenmalig in Operations Manager UI als secret-type env-var) |
| `DATABASE_SERVER_HOST` | Postgres-host | ZAD (auto via service-binding) |
| `DATABASE_SERVER_PORT` | Postgres-port | ZAD (auto via service-binding) |
| `DATABASE_SERVER_USER` | Postgres-user | ZAD (auto via service-binding) |
| `DATABASE_PASSWORD` | Postgres-password | ZAD (auto via service-binding) |
| `DATABASE_DB` | Postgres-database | ZAD (auto via service-binding) |
| `DATABASE_SCHEMA` | Postgres-schema; gemapped op `search_path` via asyncpg `server_settings` | ZAD (auto via service-binding) |
| `WAGGLE_OIDC_ISSUER` | `${OIDC_ISSUER}` | ZAD (auto) |
| `WAGGLE_OIDC_CLIENT_ID` | `${OIDC_CLIENT_ID}` | ZAD (auto) |
| `WAGGLE_OIDC_CLIENT_SECRET` | `${OIDC_CLIENT_SECRET}` | ZAD (auto) |
| `WAGGLE_PUBLIC_HOST` | `${PUBLIC_HOST}` (bv. `https://waggle.rijksapp.nl`) | ZAD (auto) |
| `WAGGLE_ALLOWED_ORIGINS` | `${PUBLIC_HOST}` | Ons |
| `WAGGLE_ENVIRONMENT` | `production` | Containerfile-default |
| `WAGGLE_FORWARDED_ALLOW_IPS` | CIDR van ZAD-ingress-controller-pods | **Ons - vragen aan ZAD-team** |
| `WAGGLE_DRY_RUN` | `0` voor productie (niet de Containerfile-default `1`). Let op: de bewaartermijn-sweep draait bewust ook met `1`, dus ook een dry-run-omgeving ruimt oude berichten en kaarten op | Ons |
| `WAGGLE_MAX_PARKED_BYTES_PER_USER` | Plafond op geparkeerde bijlagen per gebruiker; default 1 GB | Ons (alleen zetten als je wilt afwijken) |
| `WAGGLE_AUDIT_RETENTION_DAYS` | Bewaartermijn van `audit_events` in dagen; default 90. De nachtelijke `audit_purge`-loop verwijdert oudere rijen | Ons (alleen zetten als je wilt afwijken) |
| `WAGGLE_DATA_DIR` | Map voor runtime-data (geparkeerde bijlagen). Default `./data` -> `/app/data` onder `WORKDIR`. Zet gelijk aan het mountpad van het volume | Ons (alleen zetten bij een ander mountpad dan `/app/data`) |

### Postgres-versie

**Productie draait Postgres 17.** ZAD zet Postgres neer met CloudNativePG; de
basis-`Cluster` staat op `ghcr.io/cloudnative-pg/postgresql:17` en de
productie-overlay `odcn` patcht storage, PDB en resources, maar niet de image.
Bron: `RijksICTGilde/RIG-Cluster`, bestand
`infrastructure/bootstrap/infrastructure/postgresql/database/base/cluster.yaml`.

`compose.dev.yaml` pint dezelfde major, zodat lokaal testen van migraties
representatief is. Wijkt ZAD ooit af, dan is dat de plek om mee te bewegen.

Het is een gedeelde instance: Keycloak, Forgejo, OPI en alle project- en
PR-databases staan erop, met 2Gi geheugen en 2 CPU. Een migratie die een tabel
herschrijft, houdt de lock op onze eigen tabellen en raakt andere tenants niet,
maar CPU en I/O zijn wel gedeeld - plan een zware migratie buiten piekmomenten.

## Persistent volume voor runtime-data

**Zonder dit volume verdwijnen alle geparkeerde bijlagen bij elke deploy** - en elke
release is een herstart.

De backend parkeert bijlagen van concepten en geplande berichten op schijf onder
`<data_dir>/outgoing-files/`, en uploadt ze pas naar Mattermost op het moment van
verzenden (zo omzeilen we MM's 7-dagen-vervaltermijn voor niet-gekoppelde bestanden).
Een bericht dat je maandag inplant, houdt zijn bijlage dus het hele weekend op dat
volume.

De database staat in productie in Postgres (via de ZAD-service-binding), dus het volume
draagt uitsluitend die bijlagen.

- **Pad**: `data_dir` is standaard `/app/data` (`WAGGLE_DATA_DIR=./data` onder `WORKDIR
  /app`). Het is configureerbaar: zet `WAGGLE_DATA_DIR` gelijk aan het mountpad als je
  het volume ergens anders mount (bv. `WAGGLE_DATA_DIR=/data` om het buiten `/app` te
  houden - de afweging rond read-only `/app` staat in issue #143).
- **Mount**: persistent volume op dat pad van de backend-component.
- **Uploads onderweg**: een upload boven 1 MB wordt tijdens het inlezen eerst volledig
  naar `<data_dir>/tmp` geschreven en pas daarna versleuteld weggezet. Dat is bewust het
  volume en niet de schijf van de pod: die bytes tellen anders mee voor
  `ephemeral-storage`, waar de straf geen foutmelding is maar eviction van de pod. De
  bestanden worden direct na aanmaak ontlinkt, dus er blijft niets staan na een crash.
- **Schrijfrechten**: de container draait non-root als uid **10001** (`waggle`). Een vers
  gemount volume overschaduwt de `chown` uit het image, dus de root van het volume moet
  schrijfbaar zijn voor uid 10001 - via `securityContext.fsGroup: 10001` of gelijkwaardige
  ownership. De app schrijft pas bij de eerste bijlage-upload (niet bij het opstarten),
  dus een gezonde pod is geen bewijs dat het volume schrijfbaar is; test met een upload of
  een one-shot job-pod (zie "Sleutelrotatie" voor het job-pod-mechanisme).
- **Grootte**: reken met 10 bijlagen per bericht x de bestandslimiet van je
  Mattermost-server (standaard 100 MB) x het aantal openstaande concepten en geplande
  berichten per gebruiker. `WAGGLE_MAX_PARKED_BYTES_PER_USER` (default 1 GB) begrenst
  dat per gebruiker; het volume moet dus ruwweg `1 GB x aantal gebruikers` aankunnen,
  plus marge - de uploadroute weigert al bij minder dan 100 MB vrije ruimte.
  Let op: dit per-gebruiker-plafond is een zachte grens - gelijktijdige uploads kunnen
  het begrensd overschrijden (ruwweg `gelijktijdigheid x per-bestand-limiet`). De
  globale disk-vol-guard beschermt het volume; reken bij de sizing met wat marge.
  Reken bovenop dat plafond nog `gelijktijdigheid x per-bestand-limiet` aan ruimte voor
  uploads onderweg (zie hierboven): die staan tijdelijk náást de definitieve kopie.
- **Versleuteling & privacy**: de bijlage-inhoud wordt op app-niveau versleuteld (Fernet,
  eigen HKDF-domein `waggle-parkedfile-v1`), dus een volume-snapshot of backup geeft de
  inhoud niet prijs. Versleutel het volume zelf als defense-in-depth. Bijlagen kunnen
  persoonsgegevens (mogelijk bijzondere categorieën) bevatten: leg deze verwerking en de
  bewaartermijn vast in het verwerkingsregister/de DPIA.
- **Bewaartermijn**: de gebruiker kiest zelf per categorie of en wanneer Waggle opruimt:
  niet opruimen, of na 30, 90, 180 of 365 dagen. Nieuwe accounts staan standaard op 90
  dagen; accounts van vóór deze wijziging staan uit tot de gebruiker het aanzet (anders
  had de eerste nachtelijke opruiming jaren archief gewist voor iemand de instelling had
  gezien). De dagelijkse `retention_sweep` verwijdert dan afgehandelde uitgaande berichten
  (verzonden, geannuleerd, mislukt) inclusief hun bijlagen, plus voltooide en gelezen
  kaarten zonder notitie. Concepten en kaarten met een notitie blijven altijd staan,
  ongeacht hun leeftijd; concepten zijn voor de gebruiker terug te vinden via "Concepten"
  in het menu. **Let op**: elke gebruiker kan het opruimen ook helemaal uitzetten, dus
  opslagbeperking is geen systeemgarantie - reken bij de sizing op accounts die niets
  opruimen. De 7-daagse opruiming geldt onveranderd alléén voor *losgekoppelde* bijlagen
  (chip verwijderd, tabblad gesloten) die geen enkel bericht meer refereert; een bijlage
  aan een concept of gepland bericht blijft staan tot het bericht verzonden of verwijderd
  is, ook als het maanden vooruit is ingepland.

Stond deze eis eerder alleen in een comment in `containers/backend/Containerfile`. Dat
was te dun voor iets waar bijlagen van afhangen: een comment is geen configuratie.

## Go-live-checklist (aanvullingen)

- [ ] Persistent volume gekoppeld op `data_dir` (default `/app/data`) en schrijfbaar
      voor uid 10001 - gecontroleerd met een test-upload of job-pod (zie hierboven).
- [ ] Volume versleuteld-at-rest (defense-in-depth naast de app-encryptie), en de
      bijlage-verwerking + bewaartermijn vastgelegd in het verwerkingsregister/DPIA.
- [ ] Handmatige toegankelijkheidstoets op inbox, kaartdetail, composer en instellingen.
      Automatische checks dekken 20 tot 30 procent van de WCAG-succescriteria; alleen
      axe is niet genoeg.
- [ ] Gepubliceerde toegankelijkheidsverklaring, met een link ernaartoe in de app.

Probes:

```yaml
livenessProbe:
  httpGet: { path: /api/health, port: 8000 }
  initialDelaySeconds: 30
  periodSeconds: 10
  failureThreshold: 3
readinessProbe:
  httpGet: { path: /api/health, port: 8000 }
  initialDelaySeconds: 10
  periodSeconds: 10
  failureThreshold: 2
```

`/api/health` is task-aware: `503` bij DB-down of crashed background-loop.
`failureThreshold: 3` op liveness geeft 30s grace voor transient DB-blips.

### Service: `waggle-frontend`

Image: zie hierboven.

Env-vars: geen. De nginx-config is statisch (`containers/frontend/default.conf`);
de CSP heeft geen Keycloak-origin nodig omdat de SPA uitsluitend met de eigen
same-origin backend praat. (De vroegere `OIDC_ISSUER`-var is vervallen.)

Probe: `GET /` (port 8080) - nginx serveert de SPA-index.

De frontend-container heeft géén `proxy_pass` naar de backend meer; ZAD's
HAProxy doet multi-path-routing op één hostname (zie "Path-based ingress"
onder Onderzoek hieronder). Operations Manager UI moet beide componenten
aan dezelfde ingress hangen met paden:
- `/api/*` → `waggle-backend`
- `/` → `waggle-frontend`

## Verificatie-checklist (voor go-live)

- [ ] **X-Forwarded-For-handling**: ZAD-ingress strip incoming
      `X-Forwarded-For` van extern verkeer en zet alleen z'n eigen waarde.
      `WAGGLE_FORWARDED_ALLOW_IPS` is gezet op die ingress-CIDR. **Verifieren
      met ZAD-team.**
- [ ] **Keycloak post-logout-allowlist**: realm-config bevat exact
      `https://waggle.rijksapp.nl/account-verwijderd` en
      `https://waggle.rijksapp.nl/inloggen` in `Valid post logout redirect URIs`.
      Geen `*` of wildcards. Voorkomt open-redirect via end-session-flow.
- [ ] **`acr_values` (eIDAS-niveau)**: bevestig welk LoA ZAD-Keycloak voor
      onze realm uitgeeft (`/substantial` of `/high`). Zet
      `WAGGLE_OIDC_REQUIRED_ACR` overeenkomstig. Waggle vraagt en valideert
      het niveau dan beide kanten op.
- [ ] **`WAGGLE_DRY_RUN=0`** bij productie - default in Containerfile is `1`
      als fail-safe. Zonder override blijft Waggle "read-only" naar
      Mattermost.
- [ ] **Package-visibility**: container-package op `code.overheid.nl` op
      `Public`, anders heeft ZAD een `imagePullSecret` nodig.
- [ ] **DNSSEC + IPv6 + RPKI**: ZAD/SIDN-verantwoordelijkheid voor de
      `rijksapp.nl`-zone, maar wij valideren via internet.nl-test (zie
      smoke-test). Bevestig met ZAD-team dat alle drie actief zijn.
- [ ] **`/.well-known/security.txt`**: 301-redirect naar
      `https://www.ncsc.nl/.well-known/security.txt` (door nginx, niet
      backend - corrigeert container-split-bug). Verifieer:
      `curl -I https://waggle.rijksapp.nl/.well-known/security.txt | grep -i location`

## Onderzoek naar ZAD (verifieer voor go-live)

Veel antwoorden komen uit `https://github.com/RijksICTGilde/RIG-Cluster`
(de publieke bron-of-truth voor ZAD's Operations Manager). De openstaande
vragen voor het Digi Gilde team staan onder elke sectie als concrete copy-paste.

### 1. `WAGGLE_FORWARDED_ALLOW_IPS` - ingress-CIDR

**Wat we weten over ZAD:**
Production-ingress is **HAProxy** (OpenShift-router), niet nginx-ingress.
Zie `bootstrap/.../odcn-production/ingress-rijksapp.yaml` met
`haproxy.router.openshift.io/*` annotations. HAProxy zet `X-Forwarded-For`
default goed (overschrijft binnenkomende waarde met het echte client-IP).

**Pragmatische default**: `WAGGLE_FORWARDED_ALLOW_IPS=*` is acceptabel
zolang ZAD-NetworkPolicy garandeert dat alleen HAProxy-router-pods de
backend mogen bereiken (geen directe pod-IP-access vanaf andere namespaces).

**Vraag aan Digi Gilde team voor 100% zekerheid:**
> Welk CIDR-range hebben jullie HAProxy-router-pods op odcn-production?
> En garandeert jullie NetworkPolicy dat `waggle-backend` alleen via die
> HAProxy bereikbaar is (geen oost-west verkeer van andere namespaces
> direct naar onze pods)?

### 2. `WAGGLE_OIDC_REQUIRED_ACR` - eIDAS Level of Assurance

**Wat we weten over ZAD:**
Geen ACR/eIDAS-LoA-vermelding in ZAD-docs of -templates
(`features/keycloak-*.md`, `docs/keycloak.md`). Het ZAD zelf
configureert geen `acr_values`-mapping in de standaard SSO-Rijk IDP-setup.

**Pragmatische default**: `WAGGLE_OIDC_REQUIRED_ACR=` (leeg) - check uit.
NL GOV profile is een SHOULD (niet MUST) voor acr-validatie zolang er
geen realm-specifieke LoA wordt uitgegeven.

**Vraag aan Digi Gilde team:**
> Geeft jullie SSO-Rijk-IDP een `acr`-claim mee in id-tokens voor
> rijksapp-projecten? Zo ja, welke waarde (eIDAS LoA URL of realm-specifieke
> ACR-naam)? Wij willen `WAGGLE_OIDC_REQUIRED_ACR` zo nodig zetten zodat we
> tokens met een lager niveau weigeren.

### 3. `WAGGLE_OIDC_CLIENT_AUTH_METHOD` - client-authenticatie

**Wat we weten over ZAD:**
ZAD gebruikt **`client_secret`**-based authenticatie. Zie
`features/keycloak-additional-clients.md` (de Kubernetes-secret bevat
`client-id` + `client-secret` + `realm` + `host` + `discovery-url`). Geen
`private_key_jwt`-setup in templates of bootstrap.

**Onze keuze**: `WAGGLE_OIDC_CLIENT_AUTH_METHOD=client_secret_basic` -
gemotiveerde afwijking van NL GOV OAuth profile zolang ZAD geen
`private_key_jwt` ondersteunt.

**Vraag aan Digi Gilde team (lange termijn):**
> Is er een roadmap-item om `private_key_jwt` (RFC 7521 + RFC 7523) als
> client-authentication-method op het Keycloak token-endpoint te
> ondersteunen? Het NL GOV Assurance Profile for OAuth 2.0 sectie 3.3
> stelt dit verplicht (`MUST`). Wij willen migreren zodra het beschikbaar
> is voor onze realm.

**Onderbouwing met referenties:**

- **NL GOV Assurance Profiles for OAuth 2.0, sectie 3.3 "Client Authentication"**:
  https://logius-standaarden.github.io/OAuth-NL-profiel/#client-authentication
  > "Clients with a confidential client_id MUST authenticate to the token
  > endpoint using either `private_key_jwt` ... or mutual TLS"
- **NL GOV Assurance Profiles for OpenID Connect 1.0, sectie 5.2 "Token Endpoint"**:
  https://logius-standaarden.github.io/OpenID-NL-profiel/#token-endpoint
  > "client_secret_basic and client_secret_post MUST NOT be used"
- **Forum Standaardisatie - pas-toe-of-leg-uit**: beide profielen staan op de
  lijst van verplichte open standaarden voor de overheid.

### 4. Redirect-URI's en wildcards

**Wat we weten over ZAD:**
ZAD gebruikt **wildcards** in Keycloak-redirect-URIs (bv.
`https://grist.rijksapp.nl/*`, zie `features/keycloak-additional-clients.md`).
Onze eis voor "exact match" voor post-logout-redirect-URI is daarmee
strenger dan ZAD's gangbare praktijk.

**Pragmatische default**: Waggle staat slechts twee post-logout-redirect-URI's
toe (`/account-verwijderd` en `/inloggen`). Bevestig dat de realm-config
dit ondersteunt - anders moet de Keycloak-client niet via de
`additional-clients`-template (wildcards) maar via een handmatige
realm-config (exact match) ingericht worden.

**Vraag aan Digi Gilde team:**
> Kunnen jullie Keycloak-realm de twee URIs als **exacte match** op
> `Valid post logout redirect URIs` zetten (in plaats van een wildcard
> `https://waggle.rijksapp.nl/*`)? Reden: open-redirect-mitigatie. Als
> wildcards de standaard zijn voor jullie SSO-template, accepteren we dat
> als gemotiveerde afwijking - maar exact-match is voorkeur.

### 5. Security-headers + HSTS - dubbele set

**Wat we weten over ZAD:**
`features/security-headers.md` toont dat ZAD zelf al security-headers
toepast via:

- HAProxy-router-annotatie:
  `haproxy.router.openshift.io/hsts_header: "max-age=31536000;includeSubDomains;preload"`
- `opi/middleware/security_headers.py` als FastAPI-middleware op
  Operations-Manager-apps

Onze nginx-container zet ook deze headers (8 stuks, strenger CSP).
**Dat is OK** - de browser honoreert de strengste waarde. Dubbele HSTS-set
is harmless. Dubbele CSP: de eerste-gezette wint per RFC, dus volgorde
maakt uit. Onze nginx-container zet ze direct in z'n response, dus die
hebben voorrang boven backend-middleware.

**Geen vraag voor Digi Gilde team**: onze headers werken naast hun ingress-headers.

### 6. Path-based ingress vs. nginx-proxy

**Wat we weten over ZAD:**
`features/multi-path-ingress.md` toont dat ZAD's Operations Manager UI
multiple paths per ingress ondersteunt. Voorbeeld:

```yaml
components:
  - name: backend
    publish-on-web: true
    path:
      - match: "/api"
  - name: frontend
    publish-on-web: true
    path:
      - match: "/"
```

Met deze setup routeert ZAD HAProxy direct:
- `waggle.rijksapp.nl/api/*` → `waggle-backend` (port 8000)
- `waggle.rijksapp.nl/*` → `waggle-frontend` (port 8080, alleen statisch)

**Onze keuze: multi-path-ingress**. Reden:
- Eén origin voor de browser → CSP `connect-src 'self'` blijft simpel
- Backend hoeft geen CORS-config voor een externe ingress-host
- Geen nginx-proxy-hop in het pad - minder latency, minder code
- par-dpia-form gebruikt hetzelfde patroon (referentie binnen het
  Logius-ecosysteem)

Dev-pariteit: lokaal werkt `just preview` zonder ingress doordat de
backend zelf de statische frontend-bundle serveert via `WAGGLE_STATIC_DIR`.
Geen ingress-simulator nodig - alleen de productie-deploy gebruikt
multi-path-routing.

**Operations Manager UI**: configureer beide componenten op dezelfde
ingress-hostname met de `path: match` settings hierboven.

### 7. Image-publishing flow

**Wat we weten over ZAD:**
Operations Manager UI pullt images vanaf een willekeurige OCI-registry zolang
die publiek bereikbaar is. Geen Logius-eigen-registry-eis.

**Onze keuze**: `code.overheid.nl/robbert.bos/waggle/waggle-{backend,frontend}` -
publicatie via Logius-Forgejo. Werkt mits het package public is (anders heeft
Operations Manager UI een imagePullSecret nodig).

**Geen vraag**: alleen verificatie dat `code.overheid.nl`-package public
staat (zie verificatie-checklist hieronder).

### 8. `WAGGLE_DRY_RUN=0` - schrijfacties naar Mattermost

Niet aan Digi Gilde team, maar aan jezelf: het Containerfile zet `WAGGLE_DRY_RUN=1`
als fail-safe (de container schrijft NIETS naar Mattermost zolang dit `1`
is - alle scheduled-posts/cleanup/reactions worden in de log gezet maar
niet uitgevoerd). In productie expliciet `WAGGLE_DRY_RUN=0` zetten in
Operations Manager UI.

## Hoe Containerfile-defaults te overschrijven

`containers/backend/Containerfile` zet:

```dockerfile
ENV WAGGLE_ENVIRONMENT=production \
    WAGGLE_FORWARDED_ALLOW_IPS=127.0.0.1
```

Deze `ENV`-directives zijn alleen defaults *binnen* de image. ZAD's
Operations Manager UI laat je per service-deployment env-vars zetten die
**voorrang krijgen**: de runtime-config overschrijft de Containerfile-default.

Volgorde van precedentie (laagste -> hoogste):

1. Containerfile `ENV` (alleen wat in stage-2 staat)
2. Service-deployment env-vars in Operations Manager UI ← jouw plek
3. `docker run -e VAR=...` als je lokaal test

Dus: zet in Operations Manager UI alle vars uit de tabel hierboven met de
echte productie-waarden, en de Containerfile-defaults raken irrelevant.

## Go-live planning

### Wat al kan zonder antwoord van Digi Gilde team

Met de huidige defaults + ZAD-bevindingen kan Waggle live:

| Item | Default | Bron |
|---|---|---|
| `WAGGLE_FORWARDED_ALLOW_IPS` | `*` | HAProxy zet `X-Forwarded-For` default goed (zie ZAD ingress-config) |
| `WAGGLE_OIDC_REQUIRED_ACR` | `` (leeg) | ZAD geeft geen `acr`-claim - check uitgeschakeld |
| `WAGGLE_OIDC_CLIENT_AUTH_METHOD` | `client_secret_basic` | ZAD-platform-keuze; afwijking van NL GOV gedocumenteerd |
| Redirect-URIs | wildcards via Operations Manager UI-template | Standaard ZAD-praktijk |
| Security-headers | onze nginx + ZAD's HAProxy gecombineerd | Browser eert de strengste; redundant maar harmless |
| HSTS preload | onze waarde komt door | ZAD-HAProxy zet dezelfde waarde |

### Issues om bij Digi Gilde team in te dienen (optimalisatie, niet blocker)

Vier concrete issues voor het Digi Gilde team (in te dienen op
[github.com/RijksICTGilde/RIG-Cluster](https://github.com/RijksICTGilde/RIG-Cluster/issues)):

#### Issue 1: HAProxy-router-CIDR + NetworkPolicy

**Titel**: "Documenteer HAProxy-router-IP-range voor `--forwarded-allow-ips`-config"

**Body**:
> Apps die uvicorn/gunicorn met `--forwarded-allow-ips` configureren
> hebben een specifieke ingress-CIDR nodig (i.p.v. `*`) voor strikte
> rate-limiting. Voor Waggle (`waggle.rijksapp.nl`):
>
> - Welke CIDR-range hebben de HAProxy-router-pods op odcn-production?
> - Garandeert jullie NetworkPolicy dat alleen HAProxy de backend pods
>   bereikt (geen oost-west verkeer van andere namespaces)?
>
> Documenteren in `features/`-folder zou bij meer apps helpen.

#### Issue 2: ACR/eIDAS-LoA roadmap

**Titel**: "Optionele `acr_values`-mapping in SSO-Rijk-IDP voor LoA-validatie"

**Body**:
> NL GOV OpenID Connect profile (SHOULD) vereist eIDAS LoA-validatie via
> de `acr`-claim. Op dit moment geeft jullie SSO-Rijk-IDP geen
> `acr`-claim mee (niet in `docs/keycloak.md` of templates). Voor apps
> die `WAGGLE_OIDC_REQUIRED_ACR=...` willen activeren (zoals Waggle bij
> v1.1), is een realm-config voor `acr_values` nodig.
>
> Concreet: kan de IDP-config een `acr`-mapper toevoegen die het
> SSO-Rijk-authenticatie-niveau door-mapt naar het eIDAS-LoA-formaat?

#### Issue 3: `private_key_jwt`-support voor Keycloak-clients

**Titel**: "Optionele `private_key_jwt`-client-auth-method voor NL GOV OAuth-profile-conformiteit"

**Body**:
> NL GOV Assurance Profiles for OAuth 2.0 sectie 3.3 (MUST):
>
> > "Clients with a confidential client_id MUST authenticate to the token
> > endpoint using either `private_key_jwt` ... or mutual TLS"
>
> ZAD gebruikt nu `client_secret_basic` (zie
> `features/keycloak-additional-clients.md` - het Kubernetes-secret bevat
> `client-secret`, geen public-key-pair). Voor apps die NL GOV-conform
> willen draaien (zoals Waggle bij v1.1), kunnen jullie een
> `private_key_jwt`-template toevoegen?
>
> Concreet: in `keycloak-additional-clients`-config een
> `client-auth-method: private_key_jwt`-optie + automatische
> key-pair-generatie + public-key-registratie bij Keycloak.

#### Issue 4: Exact-match `post.logout.redirect.uris` per client

**Titel**: "Optionele exact-match `Valid post logout redirect URIs` (geen wildcards)"

**Body**:
> Voor open-redirect-mitigatie willen wij dat onze
> `post.logout.redirect.uris` in Keycloak **exacte match**-strings zijn,
> niet wildcards (`https://waggle.rijksapp.nl/*`). Concrete URIs:
>
> - `https://waggle.rijksapp.nl/account-verwijderd`
> - `https://waggle.rijksapp.nl/inloggen`
>
> Kunnen jullie de `additional-clients`-template een
> `exact-post-logout-uris`-flag geven die deze URIs één-op-één in de
> realm-config zet (zonder `/*`-suffix)?
>
> Werk-around tot dan: handmatige realm-config voor onze client - we
> wijken af van de standaard-template.

### Volgorde van werkzaamheden

1. **Image-publishing** op de code.overheid.nl Forgejo-registry: werkt via CI
2. **Operations Manager UI** bij ZAD: services + env-vars + `code.overheid.nl`-image-paths
3. **`/api/health`-smoke-test** op de ZAD-staging-URL
4. **Internet.nl-scan** op de productie-URL (verwacht 80%+ score)
7. **Issues bij Digi Gilde team** indienen voor optimalisaties (parallel - geen go-live-blocker)

## Formele afwijking van NL GOV OAuth-standaard

NL GOV OAuth profile schrijft `private_key_jwt` (of mTLS) als verplichte
client-authentication-method op het token-endpoint. Waggle gebruikt nu
`client_secret`.

**Reden voor de afwijking:**

- ZAD-Keycloak-realm-config draait met `client_secret`. Realm-side support
  voor `private_key_jwt` is nog niet bevestigd voor onze realm
- Het secret wordt in transit beschermd door TLS (ZAD-ingress)
- ZAD-Keycloak-rotatieprocedure dekt restrisico

**Migratie-pad:**

- `WAGGLE_OIDC_CLIENT_AUTH_METHOD` setting is in deze release toegevoegd
  (default `client_secret`)
- Wanneer ZAD-Keycloak-realm `private_key_jwt` ondersteunt: genereer
  key-pair, registreer publieke key bij Keycloak, zet
  `WAGGLE_OIDC_CLIENT_AUTH_METHOD=private_key_jwt` plus de bijbehorende
  key-pair-env-vars
- Aparte issue voor v1.1 om de feitelijke `private_key_jwt`-implementatie
  in `backend/waggle/integrations/oidc.py` toe te voegen

## Sleutelrotatie

Wanneer `WAGGLE_SECRET_KEY` gewisseld moet worden (compromise, periodieke
rotatie, of bij eerste keer non-zero-salt-introductie):

1. Genereer nieuwe key: `uv run waggle generate-secrets` (lokaal of in
   admin-shell op de backend-pod)
2. Stop de backend (of zet 'm in maintenance-mode)
3. Run de rotation: `uv run waggle rotate-keys --from <oude-key> --to <nieuwe-key>`
   - Idempotent: re-runs zijn safe
   - Print rapportage van #re-encrypted vs skipped
4. Update Operations Manager UI:
   - `WAGGLE_SECRET_KEY` = `<nieuwe-key>`
   - `WAGGLE_SECRET_KEY_LEGACY` = `<oude-key>` (gedurende ~24u voor
     in-flight cookies/cached responses)
5. Restart backend
6. Na 24u: verwijder `WAGGLE_SECRET_KEY_LEGACY` uit Operations Manager UI

Werking: `MultiFernet` probeert decrypten met new EN legacy; encrypt
gebruikt altijd new. Alle bestaande tokens zijn al re-encrypted, maar de
LEGACY-window beschermt cookies en in-flight tokens die zijn uitgegeven
voor de rotation maar nog niet zijn herzien.

**LET OP**: zonder `WAGGLE_SECRET_KEY_LEGACY` na een verse rotation breken
sessie-cookies van actieve users (forced re-login). Dat kan acceptabel
zijn bij een security-incident, maar bij geplande rotatie is de
24u-window de gebruikersvriendelijke route.

### Uitvoer op ZAD

De `rotate-keys`-CLI moet toegang hebben tot de productie-Postgres, die
op ZAD niet publiek bereikbaar is. Drie reële opties:

1. **One-shot job-pod (aanbevolen)** - configureer in Operations Manager
   UI een tweede service met dezelfde image, service-binding naar Postgres,
   en `command: ["uv", "run", "waggle", "rotate-keys", "--from", "K1", "--to", "K2"]`
   plus `restartPolicy: Never`. Beide env-vars `WAGGLE_SECRET_KEY` en
   `WAGGLE_SECRET_KEY_LEGACY` zetten. Pod runt eenmalig, daarna verwijderen.
2. **Exec in draaiende backend-pod** - via een shell-feature in Operations
   Manager UI, indien beschikbaar. Snelste route, maar handmatig en met
   het risico op concurrent writes; scale-naar-0 vóór de CLI is veiliger.
3. **Lazy on-startup rotation in de backend** - niet geïmplementeerd in
   v1; blokkeert health-probes zolang de rotation duurt.

## Smoke-test na go-live

### Headers + endpoints

```bash
# Alle security-headers aanwezig op de SPA-respons:
curl -sI https://waggle.rijksapp.nl/ | grep -E '^(strict-transport|content-security|x-frame|x-content-type|referrer|permissions|cross-origin-opener-policy|cross-origin-resource-policy)'
# Verwacht: alle 8 headers (HSTS, CSP, X-Frame, X-Content-Type, Referrer-Policy,
# Permissions-Policy, COOP, CORP).

# HSTS ook op /api/* (niet alleen SPA):
curl -sI https://waggle.rijksapp.nl/api/health | grep -i strict-transport
# Verwacht: max-age=31536000; includeSubDomains; preload

# security.txt redirect:
curl -sI https://waggle.rijksapp.nl/.well-known/security.txt | grep -iE '^(http|location)'
# Verwacht: 301 Moved Permanently + Location: https://www.ncsc.nl/.well-known/security.txt

# Health-endpoint:
curl -s https://waggle.rijksapp.nl/api/health | jq
# Verwacht: {"status": "ok", "db": true, "tasks": {"sync": "running", ...}}
```

### Internet.nl-conformiteit-scan

```bash
# Web-test (mailtest niet relevant - we draaien geen mail-server):
open https://internet.nl/site/waggle.rijksapp.nl/
# Verwacht: minstens 80% score op:
# - HTTPS, TLS-versie + cipher-suites
# - HSTS (incl. preload-eligibility)
# - Security-headers (alle 8)
# - security.txt aanwezig
# - DNSSEC actief op rijksapp.nl-zone
# - IPv6 dual-stack
# - RPKI route origin-validation
```

### Browser-flow

- Login: https://waggle.rijksapp.nl -> redirect naar Keycloak -> inloggen ->
  redirect terug -> inbox laadt
- DevTools console: **geen** CSP-violations (`Refused to apply inline style`,
  `Refused to load script`, etc.)
- Logout via account-menu -> redirect naar Keycloak end-session ->
  doorverwijzing naar `/inloggen`

### HSTS preload-list submit (na 1 maand stable)

```
1. Verifieer dat HSTS-header gezet is met preload-token: zie smoke-test boven
2. Open https://hstspreload.org/?domain=waggle.rijksapp.nl
3. Voltooi de eligibility-check
4. Submit voor opname in Chromium-preload-list
```

LET OP: HSTS-preload is moeilijk uit te zetten (preload-list-removal duurt
maanden tot Chrome-versie-cycle). Pas submitten als de site stable is en
`includeSubDomains` echt klopt.
