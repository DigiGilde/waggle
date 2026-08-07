# Changelog

Alle noemenswaardige wijzigingen aan Waggle worden in dit bestand
gedocumenteerd.

## [Unreleased]

### Let op bij het uitrollen

- **Deze release vraagt een stop-then-start-deploy, geen rolling update.** De
  vorige en de nieuwe versie kunnen niet tegelijk op dezelfde database: zolang
  ze naast elkaar draaien, krijgt elke gebruiker foutmeldingen van de oude
  versie.
- **Terugdraaien kan niet meer zodra de migratie is uitgevoerd.**
- Draai de drie controlequery's uit `docs/deployment.md` vooraf (identifiers,
  `cleanup_undo_state` en de waardelijsten). Vindt een ervan iets, ruim dat op
  vóór de deploy - de migratie stopt er anders op.
- **Een export uit een oudere versie kan geweigerd worden bij het
  terugzetten.** Een bundel die op een SQLite-installatie is gemaakt bevat
  tijdstippen zonder tijdzone; de import weigert die nu met
  `Input should have timezone info` (HTTP 400). `docs/deployment.md` beschrijft
  hoe je zo'n bundel repareert: de tijdstippen in de JSON een `Z` geven.

### Tijdstippen moeten een tijdzone hebben

- De API weigert nu een tijdstip zonder tijdzone, in plaats van er UTC van te
  maken. Een gepland bericht dat om `09:00` werd ingestuurd zonder offset
  vertrok daardoor een tot twee uur te laat, afhankelijk van zomer- of
  wintertijd. De app zelf stuurde altijd al een tijdzone mee; dit raakt eigen
  scripts, handmatig bewerkte import-bestanden en exports uit een oudere versie
  (zie "Let op bij het uitrollen").

### Nieuw bericht opstellen

- Je kunt nu nieuwe berichten opstellen en laten afleveren in een kanaal of als
  direct bericht bij een persoon: kies een doel, schrijf je bericht met opmaak,
  @-mentions en bijlagen, en verstuur het direct of plan het in. Openen via
  "Nieuw bericht" in het menu of met de sneltoets `c`.
- Een bericht dat je nog niet verstuurt bewaar je als concept. Je kunt aan
  meerdere concepten tegelijk werken; ze staan onder Concepten, waar je ze weer
  opent. Ook een mislukt gepland bericht pak je daar op om het opnieuw te plannen.
- Een concept kun je nu weggooien op de Concepten-pagina. Weggooien is tien
  seconden ongedaan te maken, daarna verdwijnt het concept met zijn bijlagen.
  Maak je een nieuw bericht helemaal leeg, dan ruimt Waggle het concept vanzelf
  op.
- Maak je een antwoord in een thread helemaal leeg, dan ruimt Waggle het concept
  op. Ook daar duurt het tien seconden: typ je binnen die tijd verder, dan blijft
  je concept gewoon staan.

### Voorwaarden en welkom

- Je ziet nu op de voorwaardenpagina wanneer je de voorwaarden accepteerde, en
  kunt ze altijd teruglezen via het menu-item Voorwaarden.
- De welkomstpagina stopt na het accepteren van de voorwaarden; Mattermost
  koppelen doe je in Instellingen (een banner wijst je daarheen als er nog geen
  server gekoppeld is).

### Overzichtspagina's

- Nieuwe pagina's Concepten, Uitgaande post en Notities (via het menu)
  verzamelen je concepten, geplande en verzonden berichten, en notities op één
  plek.
- Uitgaande post staat in inklapbare secties (Mislukt, Wacht op verzending,
  Verzonden); een concept laat zien op welk bericht het een antwoord is.

### Toegankelijkheid

- Nieuwe link "Direct naar de inhoud" bovenaan elke pagina: druk op Tab en je
  slaat het menu over. Ook een schermlezer springt nu direct naar de inhoud.
- Een reactie op een bericht vertelt nu ook aan een schermlezer of jij hem
  zelf hebt gegeven; dat was alleen aan de kleur te zien.
- De kaartdetail-modal markeert het paneel zelf als dialoog in plaats van de
  achtergrondlaag, zodat een schermlezer de juiste grens aanhoudt.
- Instellingen gebruikt nu overal dezelfde opbouw voor een veld: label, hint
  en foutmelding komen uit NLDD. Hints worden daardoor ook echt voorgelezen;
  ze waren eerder alleen zichtbaar.
- Een mislukte opslag bij Voorkeuren was volledig stil en is nu zichtbaar.
  Een thema dat niet opgeslagen kon worden draait ook weer terug.
- De vinkjes in de import-tabel heten nu hetzelfde als hun zichtbare label
  ("Toepassen: Thema" in plaats van "Toepassen: theme"), zodat je ze met
  spraakbediening kunt aanwijzen.
- Bij "Account verwijderen" springt de focus nu echt naar het eerste vinkje;
  dat was de bedoeling maar gebeurde niet. Het e-mailveld doet geen
  spellingscontrole meer.
- Lopende tekst heeft meer ruimte tussen de regels (regelafstand 1.5 in plaats
  van 1.125). De pagina stond op NLDD's preset voor eenregelige invoervelden;
  nu op de preset die NLDD zelf voor lopende tekst gebruikt.
- Tekst is groter en gelijkmatiger. Berichten, uitlegteksten, formulierlabels
  en knoppen stonden verspreid op 10 tot 16px terwijl de pagina op 18px staat;
  ze volgen nu de basis. Compacte menu's houden bewust 16px aan, het formaat
  dat NLDD zelf voor dat soort oppervlakken gebruikt.
- Het datumveld in de plan- en snooze-popover is weer 44px hoog (was 32px) en
  even groot als het tijdveld ernaast.
- Alle initialen-cirkels gebruiken nu `nldd-avatar` in plaats van eigen CSS met
  lettertjes van 9 en 10px; een kapotte profielfoto valt vanzelf terug op de
  initialen. Daarmee staat er nergens in de app nog een hardgecodeerde
  lettergrootte.
- Waggle heeft bijna geen eigen ontwerp-tokens meer: spacing, hoekafronding,
  letterdiktes, schaduwen, focus-ring en overgangen komen nu uit NLDD in plaats
  van uit een eigen reeks ernaast. Vetgedrukte tekst wordt daardoor iets minder
  zwaar (600 in plaats van 700, wat NLDD zelf ook aanhoudt) en sommige hoeken
  iets ronder.
- Ook kleine tekst (tijdstempels, tellers, kanaal- en auteursnaam) volgt nu
  NLDD's schaal. Waggle had een eigen reeks lettergroottes die er maar op twee
  van de zeven stappen mee samenviel; die is opgeheven.
- De sneltoets `/` opent de zoekbalk niet meer terwijl je typt in een invoerveld
  dat in een web-component zit (zoals het Mattermost-token-veld); losse-letter-
  sneltoetsen respecteren nu ook de shadow-DOM (WCAG 2.1.4).
- De plan- en snooze-popover zijn nu met het toetsenbord te bereiken en te
  bedienen; het waren muis-only dialogen die buiten de focus-trap vielen. De
  focus gaat er bij openen in en keert bij sluiten terug naar de knop, en Escape
  sluit alleen de popover, niet de kaart eronder (WCAG 2.1.1).
- Focus blijft binnen een geopende modal: de focus-trap zag knoppen in
  web-components en de tekst-editor (contenteditable) eerder over het hoofd,
  waardoor Tab naar de achtergrond kon weglopen (WCAG 2.4.3).
- De sneltoets `/` opent de zoekbalk niet meer achter een geopende kaart: een
  open venster houdt nu de focus in plaats van 'm ongezien naar de achtergrond
  te sturen.
- In de plan- en snooze-popover loop je nu ook met de pijltjestoetsen door de
  opties (naast Tab), en "Zelf kiezen" gebruikt een echte kalender-datumkiezer
  (met weeknummers) in plaats van het losse invoerveld dat de popover soms
  wegklikte.

### Opgelost

- Waggle gebruikt RijksSans niet meer. Dat font is volgens de voorwaarden van de
  Rijksoverheid voorbehouden aan publicaties van de Rijksoverheid en aan werk in
  haar opdracht; Waggle valt daarbuiten. De app gebruikt nu het systeemlettertype
  en levert de fontbestanden ook niet meer mee. JetBrains Mono (vrij
  gelicentieerd) blijft voor code.
- Foutmeldingen zijn weer rood. Ze verwezen naar een kleur-token dat niet
  bestaat, waardoor 19 meldingen (banners, toasts, formulierfouten, mislukte
  bijlagen) in gewone tekstkleur stonden en de rode banner-achtergrond helemaal
  wegviel.
- De muiscursor volgt nu de NLDD-conventie: knoppen tonen de standaardpijl; het
  handje is voor links en klikbare kaarten/rijen. Voorheen was dit door elkaar
  (de ene knop toonde wel een handje, de andere niet).

### Plannen en uitstellen

- Bij "Zelf kiezen…" kies je de tijd nu met een keuzewiel naast de kalender, in
  plaats van met een kaal invoerveld. Typen kan nog steeds (`9`, `930`, `9u30`);
  wat je in het wiel aanwijst legt pas vast als je op Klaar drukt.
- Het tijd- en het datumveld zien er nu hetzelfde uit. Ze stonden naast elkaar
  met verschillende randen en hoeken.

### Opmaakbalk

- Het kopjesmenu toont per niveau een icoon, zodat je Kop 1 tot en met Kop 6
  sneller uit elkaar houdt.

### Bijlagen bij concepten en geplande berichten

- Je kunt nu ook een bijlage meesturen met een concept of gepland bericht;
  voorheen kon dat alleen bij een direct antwoord. Een bijlage overleeft een
  herlaad, en inplannen wacht tot je uploads klaar zijn.

### Automatisch opruimen

- Afgehandelde berichten en voltooide of gelezen kaarten worden nu desgewenst
  vanzelf opgeruimd (standaard na 90 dagen; instelbaar op uit, 30, 90, 180 of
  365). Concepten en kaarten met een notitie blijven altijd staan.
- Bestaande accounts staan uit; een eenmalig bericht biedt aan het op 90 dagen te
  zetten.

### Onder de motorkap

- De twaalf gesloten waardelijsten (kaartspoor, opruimstatus, status van
  uitgaande post, thema, retentietermijn en zo verder) worden nu ook door de
  database afgedwongen, niet alleen door de code.
- `docs/deployment.md` heeft er een controle vooraf bij die per kolom telt
  hoeveel rijen buiten de lijst vallen. De migratie stopt op zo'n rij.
- Negen ongebruikte Python-pakketten uit het backend-image gehaald (50 -> 41).
  Ze telden wel mee in de kwetsbaarhedenscan, die een uitrol kan blokkeren op
  code die nooit draait. De beheercommando's `waggle generate-secrets` en
  `waggle rotate-keys` werken ongewijzigd.
- De backend-container start sneller: de Python-bytecode zit nu in het image in
  plaats van dat elke start hem opnieuw wegschrijft onder `/app` (1,60 s -> 0,68 s
  voor het inladen van de app; het image wordt er 34 MB groter van).
- Een bijlage die je uploadt staat nu ook onderweg op het gegevensvolume in
  plaats van op de schijf van de pod. Die schijf kon vollopen buiten het zicht
  van de ruimtecontrole om, met een pod-herstart als gevolg; een volle schijf
  geeft nu de nette melding in plaats van een serverfout.
- De knopjes op kaarten, in het kaartdetail en op de rijen van uitgaande post
  zijn nu NLDD-knoppen in plaats van zelfgebouwde. Ze zijn overal even groot,
  reageren hetzelfde op de muis en zijn met Tab allemaal bereikbaar.
- Een paar iconen dragen nu het begrip dat ze bedoelen: een video-bijlage toonde
  een leeg vakje en krijgt een afspeel-driehoek, "Verzend nu" een pijl naar het
  eind in plaats van een terugdraaiende klok, en Backlog een eigen icoon zodat
  het niet meer hetzelfde oogt als Inbox.
- Een nieuwe test slaat alarm zodra een icoonnaam niet meer bestaat. Zo'n naam
  faalde tot nu toe geruisloos: het icoon verdween, zonder melding waar dan ook.
- De zwevende panelen (plannen, bron-pad, "Aan") krijgen hun kader zoals NLDD's
  eigen menu's dat doen: alleen schaduw en hoekstraal, geen extra haarlijn.
  Daardoor zien ze er niet langer anders uit dan de menu's ernaast.
- De twee menu's in de opmaakbalk hangen nu in de popup-slot van hun knop, die
  het openen, positioneren en `aria-expanded` zelf regelt.
- Een nieuwe test slaat alarm zodra een NLDD-component zijn padding weer op de
  buitenkant zet. Onze CSS-reset zou die dan stilzwijgend weghalen, en dat is
  aan niets te zien.
- CI is sneller: de e2e-job bouwde de frontend twee keer (de eerste build werd
  weggegooid) en typecheckte opnieuw wat de frontend-job al deed. De
  backend-suite draait op een vast aantal workers in plaats van `-n auto`, dat
  de cores van de hele host claimde en naast een tweede CI-run tot tienvoudige
  looptijden leidde.
- De e2e-tests draaien parallel: elke Playwright-worker krijgt een eigen
  backend en database, zodat ze elkaars data niet zien. Lokaal 76s -> 25s.
- Identifiers zijn nu echte UUID's in plaats van tekst die er zo uitziet: de
  database controleert ze, vergelijkt ze sneller en slaat ze half zo groot op.
- De ongedaan-maken-momentopname van een kaart was tekst met JSON erin en is nu
  een echte JSON-kolom, zodat de database de inhoud bewaakt in plaats van elke
  lezer en schrijver apart.
- Alle vensters (opstellen, kaartdetail, herstelcode, sneltoetsen) delen nu één
  `Modal`-component: overlay, focus-trap, scroll-lock, Escape, header en breedte
  zitten op één plek in plaats van in vier eigen kopieën. De omkaderde-veld-stijl
  van de composers staat in één gedeelde `Field`/`.field-box`.
- De twee lege toestanden (Focus zonder koppeling, lege leeslijst) en het
  "bewaard"-label in een thread komen nu uit NLDD in plaats van uit eigen CSS.
  De leeslijst-melding is gesplitst in een korte kop met uitleg eronder.
- De opmaak van Mattermost-berichten staat nu op één plek. Zes componenten
  hadden er elk een eigen kopie van, die onderling uit elkaar waren gelopen:
  koppen ontbraken op de inbox-kaart, en de spatiëring verschilde per scherm.
- Ongeldige waarden op een NLDD-component (variant, kleur, formaat, icoonnaam)
  falen nu bij het typechecken in plaats van stil verkeerd te renderen; NLDD's
  gegenereerde template-types vervangen onze eigen losse declaraties.
- Iconen volgen NLDD's eigen pixelschaal (16-96) in plaats van een eigen
  `xs`/`sm`-schaal die NLDD niet kent. De kleinste iconen worden daardoor 16px
  (waren 12-14px).
- Nieuwe dagelijkse `retention_sweep`-loop past de bewaartermijnen per gebruiker toe
  en legt alleen aantallen per categorie vast in het audit-log (`retention_purged`).
- Bijlagen van geannuleerde en mislukte berichten bleven onbeperkt op het volume
  staan; met een bewaartermijn aan verdwijnen ze mee met het bericht.
- Geparkeerde bijlagen worden nu versleuteld op schijf (eigen sleutel-domein),
  zodat een volume-snapshot of backup de inhoud niet prijsgeeft.
- Renovate bumpt npm- en Python-dependencies nu ook binnen een bestaande range
  (`rangeStrategy: bump` op de npm-, npm-dev- en Python-groep). De default
  `replace` liet `>=`-floors en caret-ranges op hun oude versie staan, waardoor
  routine-updates (inclusief in-range security-patches) stil bleven liggen.
  Grouped per groep; majors blijven een eigen PR.
- Python-dependencies bijgewerkt naar de laatste versies (o.a. fastapi 0.139,
  sqlalchemy 2.0.51, pydantic 2.13.4, uvicorn 0.51, structlog 26.1) inclusief
  in-range security-patches. fastapi 0.139 wijzigt de route-introspectie; een
  test die `app.routes` uitleest is daarop aangepast.
- Logging is samengevoegd tot één centrale pijplijn (structlog
  `ProcessorFormatter` op de root-handler): structlog-, stdlib- én
  uvicorn-logs gaan door dezelfde redactie en dezelfde rendering (JSON in
  productie). Voorheen omzeilden structlog en uvicorn de redactie allebei.
- Redactiepatronen verbreed: ook geciteerde/JSON-vormen (`"token": "..."`),
  alle cookie-pairs, OAuth-queryparameters (`?code=`/`&state=`),
  secret-veldnamen en traceback-tekst worden geredact.
- Logniveau instelbaar via `WAGGLE_LOG_LEVEL` (default INFO); stdlib-INFO
  (o.a. CSRF-blocks, audit-events) verscheen voorheen helemaal niet.
  Elke request krijgt een `request_id` in alle bijbehorende logregels.
- Alembic zet de logging-config niet meer terug bij het opstarten: de
  in-process migratie sloopte de redactie-handler en dempte de
  uvicorn-loggers op elke boot (`fileConfig` draait nu alleen nog voor de
  losse Alembic-CLI).
- Dependencies bijgewerkt: fastapi 0.141.1, uvicorn 0.52.1, alembic 1.19.0,
  tiptap 3.29.2, dompurify 3.4.13, vite 8.2.0, typescript-eslint 8.66 en
  cryptography 50.0.0 (security-advisory).
- CI-toolchain bijgewerkt: uv 0.12.1, trivy 0.73.0, node 24.19.0-alpine en een
  nieuw nginx-basisimage; de fail-closed sha256-pins voor uv en trivy zijn
  tegen de upstream-checksums gecontroleerd.
- NLDD-design-system naar 0.8.77: kaarten hebben nu een rand in plaats van een
  schaduw, en foutmeldingen en scheidingslijnen in menu's krijgen meer ruimte.
- Een verdwenen ontwerp-token of een meegeleverd RijksSans-font laat de tests en
  de build nu falen, in plaats van stil de opmaak te slopen.
- Drie ongebruikte toegankelijkheidspakketten verwijderd; dat scheelt 134
  pakketten en vier van de zes high-severity meldingen in `npm audit`.
- De laadindicator bij het uploaden van een bijlage is dezelfde als elders in de
  app, en het aantal naast een sectiekop komt uit één bron in plaats van uit
  drie kopieën.
- Hoeken zijn overal gelijk: kaarten, vensters, menu's en zwevende panelen zijn
  even rond, knoppen en velden houden hun eigen maat. Sommige menu's en
  popovers waren nog vierkant.
- Waggle draait nu alleen nog op Postgres; de SQLite-optie is vervallen. Dit
  maakt tijdzone-bewuste datums, JSONB en database-validatie mogelijk. Een
  andere database-URL dan `postgresql+asyncpg://` wordt bij het starten
  geweigerd, en een URL uit `backend/.env` werkt weer.
- De drie composers (antwoord, nieuw bericht, notities) zien er nu hetzelfde uit:
  gelijke marge rond het invoerveld, en alle knoppen in de werkbalk even hoog.
  De verzendknop was als enige groter dan de rest.
- De composer tekent zijn eigen kader. Antwoord, nieuw bericht en notities
  declareerden dat alle drie zelf, wat de enige reden was dat ze uit elkaar
  konden lopen.

## [v2026.7.24]

### Verbeterd

- Zoeken doorzoekt nu ook je notities bij een kaart (naast berichttekst, auteur
  en kanaal).
- De "Voltooid"-teller toont nu het echte totaal aantal voltooide kaarten in
  plaats van maximaal het geladen aantal (dat op 50 bleef hangen).
- Het tijdelijke "wordt opgeruimd"-label op net-voltooide kaarten is weg: het
  vroeg geen actie (de opruiming loopt vanzelf) en flikkerde. Mislukt de
  opruiming toch, dan blijft de aparte foutmelding wel staan.

### Opgelost

- De teller bij "Wacht op verzending" had een afwijkend omkaderd boxje; hij is
  nu opgemaakt als de tellers van de andere secties.

### Onder de motorkap

- Renovate ververst voortaan zelf de `UV_SHA256`/`TRIVY_BIN_SHA256`-pin bij een
  uv- of trivy-bump (postUpgradeTask). Voorheen bumpte renovate alleen de versie
  en faalde CI closed tot de sha handmatig werd bijgewerkt.
- Afhankelijkheden bijgewerkt: `@nldd/design-system` 0.8.70,
  `@tanstack/vue-query` 5.101.4 en de Keycloak- en Renovate-images.

## [v2026.7.21]

### Opgelost

- HTML-bijlage-preview werkte niet in productie: de SPA-CSP (`frame-src
  'none'`) blokkeerde de sandbox-iframe. Nu `frame-src 'self'`, zodat de
  afgeschermde preview laadt.
- "Nieuw tabblad" toonde de HTML-broncode i.p.v. de pagina en waarschuwde
  onterecht. Het opent nu de gesandboxede `?preview=html` (rendert correct en
  kan niet bij je sessie), zonder waarschuwing.

### Onder de motorkap

- Frontend-CSP: `${OIDC_ISSUER}` uit `connect-src`/`form-action` gehaald - de
  SPA praat alleen met de eigen backend, dus de Keycloak-origin was overbodig.
  De nginx-config is nu statisch (geen template/entrypoint-substitutie meer).
- Geparkeerde bijlagen hebben nu een eigenaar. Elke lees-, schrijf- en verwijderactie
  noemt nu de eigenaar, en er geldt een plafond van 1 GB per gebruiker.
- De maximale bestandsgrootte wordt niet meer gegokt, maar aan de Mattermost-server
  gevraagd (die geeft hem aan elke ingelogde client). Er stonden drie constanten in de
  code die elkaar tegenspraken: Mattermost verhoogde zijn eigen standaard van 50 naar
  100 MB en één comment liep achter.
- De SQLite-databaselocatie volgt nu `WAGGLE_DATA_DIR`, zodat db en geparkeerde
  bijlagen altijd op hetzelfde volume staan. Enkele ongebruikte config-variabelen
  verwijderd. (In productie draait Postgres; dit raakt alleen de SQLite-fallback.)
- CI `release-scripts`-job was flaky op de runner: de changelog-check las
  intermitterend een lege sectie. De teststap heeft nu een retry met diagnostiek
  bij een gefaalde poging.
- Afhankelijkheden en CI-tooling bijgewerkt: npm-(dev-)dependencies, diverse
  GitHub-actions en de CI/container-images (o.a. `setup-node` en `jest-dom` naar
  v7, uv 0.11.30, `actions/checkout` 7.0.1 en herbouwde base-images).

## [v2026.7.20]

### Bijlagen: previews van bestanden en grotere kaartjes

- Niet-afbeelding-bijlagen zijn nu grotere kaartjes in een grid (met type-icoon,
  naam op leesbare grootte, bestandsgrootte en een aparte download-knop) in
  plaats van kleine chips.
- Video's speel je direct op de pagina af in een modal-speler (met download);
  de file-proxy ondersteunt nu HTTP Range zodat je vlot kunt scrubben.
- PDF's open je in-page in een preview-modal (met download + open-in-tabblad).
- HTML-bijlagen (bv. rapporten) open je standaard in een veilige, afgeschermde
  sandbox-preview (scripts/grafieken werken, maar het bestand kan niet bij je
  sessie). Los te downloaden, of - met waarschuwing - buiten de sandbox in een
  nieuw tabblad te openen.

### Onboarding

- Onboarding-hints: token-hint op het token-veld en een 8-staps
  inbox-rondleiding (menu, secties, snelle acties, kaart openen, thread,
  antwoorden, status en acties, verzenden).
- De rondleiding komt met een voorbeeldbericht zodat er altijd iets is om
  naar te wijzen - ook met een lege "Doe nu". Het verdwijnt zodra je
  de rondleiding afrondt of overslaat.
- Bestaande gebruikers met een gekoppelde server krijgen de rondleiding niet
  alsnog te zien (datamigratie).

### Verbeterd

- Sectie-iconen zeggen nu wat ze bedoelen: "Doe nu" is een vlag (was een oog,
  dat in NLDD "tonen" betekent), "Voltooid" en "Gelezen" zijn een archiefdoos
  en de leeslijst een boek - overal hetzelfde icoon voor hetzelfde begrip.
- De status- en actie-knoppen in de kaart-modal hebben dezelfde iconen als de
  secties waar ze de kaart heen sturen, en de statusrij staat nu in dezelfde
  volgorde als die secties: Doe nu, Nieuw, Backlog, Bubble up, Voltooid.
- De toggle "Toon/verberg (concept) antwoord" is weg; de antwoord-composer
  staat altijd open. Scheelt een klik en een knop.
- De notities-editor kreeg links (met Cmd/Ctrl+K) en emoji, plus een
  takenlijst-knop. De takenlijst is nu ook in de thread-composer beschikbaar
  (Mattermost rendert `- [ ]` als checklist).
- Opmaak-werkbalk: de lijst-soorten (opsomming, genummerd, takenlijst) staan
  nu gegroepeerd, gescheiden van citaat en codeblok.
- Het snooze-icoon (bubble-up) is nu een timer in plaats van een maan; past
  logischer bij "laat deze kaart later terugkomen".
- Doorhalen, markeren en codeblok in de opmaak-werkbalk gebruiken nu native
  NLDD-iconen (`strikethrough` / `highlighter` / `code-block`) in plaats van
  eigen inline-SVG's, met uniforme icoongrootte.

### Opgelost

- De beeld-lightbox lag onder de bovenbalk: linksboven klikken raakte de
  navigatie in plaats van de lightbox te sluiten. Hij wordt nu naar `body`
  geteleporteerd, net als de andere modals.
- In een codeblok sprong het eerste teken in (inline `<code>`-padding); nu
  staat elke regel vlak, in zowel de composer als de notities-editor.
- De tekst-inspringing van de notities-editor is gelijkgetrokken met de
  thread-composer.
- Een link met een dubbele punt in de URL (bv. een LinkedIn-permalink) werd als
  platte tekst getoond; emoji-shortcodes binnen URLs worden nu met rust gelaten.
- In de reageerders-hover staat de naam weer netjes uitgelijnd met de avatar.

### Onder de motorkap

- De backend voor het opstellen en plannen van een nieuw bericht (aan een kanaal
  of persoon) staat er: datamodel, server-side doelvalidatie, een bewaard
  concept, en direct verzenden of inplannen. De composer volgt later.
- Rate-limits gelden nu per gebruiker in plaats van per IP (IP als fallback),
  zodat een gebruiker achter een gedeeld IP niet de limiet van iedereen vult.
- Een bericht dat Mattermost definitief weigert (geen toegang, kanaal weg, te
  groot) mislukt nu meteen met een duidelijke Nederlandse uitleg; tijdelijke
  fouten worden opnieuw geprobeerd.
- De uitgaande wachtrij kan geen bericht meer versturen met het Mattermost-token
  van een andere gebruiker. `outgoing_posts` heeft nu composite foreign keys naar
  de kaart en het account van de eigenaar, en de runner leest de afzender van de
  rij in plaats van van de kaart. Niet exploiteerbaar, maar de garantie zat in een
  gewoonte in plaats van in het schema.
- Uitloggen beëindigt nu ook de centrale Keycloak-sessie: de app navigeert
  top-level naar het end-session-endpoint (RP-initiated logout) i.p.v. via een
  fetch-redirect, zodat de volgende inlog niet stil via SSO doorgaat.
- Backchannel-logout heeft nu een rate-limit (60/min in productie).
- OIDC-inloggen blijft werken tijdens Keycloak-sleutelrotatie: de JWKS wordt
  bij een onbekende sleutel-id direct herophaald i.p.v. tot een uur te falen.
- OIDC-tokenvalidatie gehard: asymmetrische-algoritme-allowlist, `sub` en `exp`
  verplicht, en malformed tokens worden netjes geweigerd i.p.v. een
  onafgehandelde 500.
- Productie weigert te starten zonder `WAGGLE_PUBLIC_HOST` als OIDC aan staat:
  de redirect- en post-logout-URL mogen niet van de (spoofbare) Host-header
  afhangen. Op ZAD staat deze variabele al automatisch goed.
- De dev-only endpoints (wachtwoordloze login, gebruiker wisselen, onboarding
  resetten) bestaan in productie niet meer: ze worden alleen geregistreerd als
  de dev-vlag aanstaat.
- Alembic-migraties worden voortaan getest: `upgrade`, `downgrade` en opnieuw
  `upgrade` op zowel SQLite als Postgres, met een controle dat het gemigreerde
  schema overeenkomt met de modellen. De testsuite bouwde haar schema rechtstreeks
  uit de modellen, dus een kapotte of ontbrekende revisie bleef groen.
- `click` naar 8.4.2: 8.3.2 had een advisory (PYSEC-2026-2132), waardoor de
  pip-audit-gate op elke PR afging. Transitief via `typer`.
- Renovate biedt linkify-it 6 niet meer aan: die major laat de default-export
  vallen die `markdown-it` importeert, waardoor de build en alle composer-tests
  breken. Geblokkeerd tot markdown-it meegaat.
- Renovate biedt TypeScript 7 niet meer aan: `vue-tsc` crasht erop
  (`typescript/lib/tsc` bestaat niet meer) en `typescript-eslint` eist `<6.1.0`.
  Geblokkeerd tot beide tools 7 ondersteunen.
- De frontend-container-build faalde op `npm ci` (`Missing: emojibase@17.0.0 from
  lock file`): de Containerfile kopieerde `frontend/.npmrc` niet mee, waardoor npm
  daar zonder `legacy-peer-deps` draaide en de lockfile afkeurde die juist mét die
  vlag is gegenereerd.
- De file-proxy serveert HTML-previews met een strikte CSP (`sandbox
  allow-scripts` + geen netwerk) en `X-Frame-Options: SAMEORIGIN`, zodat een
  rapport rendert maar niet bij je sessie kan of gegevens kan exfiltreren.
- NLDD design-system naar 0.8.69: popovers en menu's flitsen niet meer kort op
  een default-positie voordat ze geplaatst worden, en de pagina blijft verborgen
  tot de web-components geladen zijn (geen flash of unstyled content).
- npm >= 11 vastgelegd (`engines` in `package.json` + Renovate `constraints`)
  zodat de lockfile niet opnieuw scheef raakt: npm < 11 gooit `emojibase` uit
  `package-lock.json`, wat Renovate's lockfile-onderhoud liet afbreken
  (`lockfile-error`) en zo de dependency-PR's blokkeerde.
- De `e2e`-CI-job wacht niet meer op `frontend-test`; hij bouwt zijn eigen
  frontend en deelt er niets mee. De jobs draaien nu parallel, wat de langste
  CI-stap eerder laat starten.
- Renovate-config opgeschoond: `forgejo`-platform, Python-groep op `pep621` (de
  `uv`-manager bestaat niet) en de dubbele regex-manager voor `zad-actions` weg.
- Afhankelijkheids- en digest-bumps: TipTap 3.27.1 -> 3.28.0, linkify-it 5.0.2 +
  markdown-it 14.3.0 (npm-overrides), uv -> 0.11.29, renovate-image -> 43.259.2,
  dev-Keycloak 26.6 -> 26.7, nginx-unprivileged 1.31.2 -> 1.31.3 en verse
  digest-pins voor Postgres 17 en Python 3.14.6.

## [v2026.6.30]

### Verbeterd

- Een kaart op Voltooid (of Gelezen) zetten in de modal sluit de modal nu
  meteen, in plaats van markeren-en-dan-zelf-sluiten.
- Scheduled-send biedt 's ochtends vóór 08:00 nu ook "Vandaag 08:00" als
  snelkeuze, naast "Morgen 08:00".
- De scheduled-send-popover klapt naar boven (of scrollt intern) wanneer er
  onderaan het scherm te weinig ruimte is, zodat hij niet meer buiten beeld
  valt.

### Opgelost

- De profielkaart van een @-mention toont nu de avatar (de proxy-URL miste het
  vereiste `account_id`); zonder avatar blijven de initialen staan. Dezelfde
  fix geldt voor de @-mention-autocomplete tijdens het opstellen van een
  antwoord.
- De sluit-knop op die profielkaart sluit alleen de kaart zelf, niet ook de
  onderliggende kaart-modal.
- De thread-toon/verberg-knop in de kaart-modal toont weer een icoon (de oude
  icoonnaam bestond niet meer in de NLDD-set).
- Een `>`-citaat (en losse `<`/`&`) in een antwoord kwam als HTML-entiteit
  (`&gt;`) in Mattermost aan, waardoor de blockquote-opmaak wegviel; de
  markdown wordt nu letterlijk verstuurd.

## [v2026.6.28]

### Verbeteringen aan de editor

- De antwoord-composer en notities-editor heeft nu een opmaak-werkbalk. De basis
  bestaat uit een Paragraaf/Kop 1-6-dropdown, vet, cursief, doorhalen, code,
  opsomming, genummerde lijst, citaat en codeblok en links.
  Voor de antwoord-composer aanvullend nog een bijlage- en emoji-knop. Voor de
  notities-editor een onderstrepen, takenlijst en highlight opties.
- `Ctrl/Cmd+K` opent een inline link-balk: typ of plak een URL voor de selectie,
  of pas een bestaande link aan / verwijder 'm. Geen `window.prompt` meer; de
  sneltoets-hint toont platform-bewust (Cmd op Mac, Ctrl elders).
- Strakkere horizontale marges zodat de editor de beschikbare breedte beter
  benut.

### Reacties en custom emojis

- Hover of focus op een emoji-reactie toont nu wie er reageerden (avatar +
  naam), met "Jij" bovenaan voor je eigen reactie.
- Eigen Mattermost-emoji (custom emoticons) worden nu als afbeelding getoond, zowel
  in reacties als in berichttekst; onbekende codes vallen terug op `:naam:`.

### Verbeterd

- Importeren: het bestand kies je nu via een gestylede sleepzone (slepen of
  klikken) die de gekozen bestandsnaam toont en een ongeldig bestand duidelijk
  als fout markeert, in plaats van de kale native bestand-knop.
- Home/End springen nu naar de eerste/laatste kaart binnen een sectie (Focus en
  leeslijst), als aanvulling op de pijltjestoetsen.

### Opgelost

- Een geopende kaart-modal (en de afbeelding-lightbox) vergrendelt nu de
  achtergrond-scroll, zodat de pagina eronder niet meer wegscrolt.
- Verzonden/getoonde berichten gebruiken nu dezelfde rustige koppen-schaal als de
  editor (Kop 1 bescheiden, Kop 5/6 niet kleiner dan bodytekst) i.p.v. de grote
  browser-default.
- Een getypte markdown-link `[tekst](url)` werd ontsnapt verstuurd
  (`\[tekst\](url)`) en kwam in Mattermost als platte tekst aan; nu wordt het
  bij het typen een echte link en als schone markdown verstuurd.
- Afbeelding-previews in de Inbox- en leeslijst-stream worden weer getoond.
- De bubble-up-popover opende buiten beeld bij een gescrolde pagina (o.a. een
  lange kaart in de modal); staat nu correct boven de knop.

### Design-system opfrissing

- De reageerders- en mention-profiel-popovers zijn herbouwd op het
  NLDD-popover-component (consistente styling, top-layer-positionering en
  light-dismiss); de reageerders-lijst opent links onder de badge.
- Statuslabels (concept/ingepland, de "Wacht op verzending"-telling, "Bubbled
  up", "Verschijnt over ...") gebruiken nu de design-system-tag: beter leesbaar,
  AA-contrast in licht en donker, geen HOOFDLETTERS meer.
- Im-/export tonen een laad-indicator over het paneel bij acties langer dan een
  seconde; de invoer is dan vergrendeld. Korte acties tonen niets.
- Een thread laden toont nu een laad-animatie naast de tekst.
- De "/"-zoeksneltoets staat als toetsenbord-hint in het menu (verborgen op
  apparaten zonder toetsenbord).
- Op smalle schermen klapt de bron-breadcrumb op een kaart in tot `… > kanaal`;
  de `…` opent server + team in een dropdown. Lange kanaalnamen kappen af met
  een ellipsis, zodat de kaart-acties niet meer buiten de kaart vallen.
- De geplande/mislukte-berichten-lijst stapelt op smalle schermen in één kolom
  (tijd, bericht, acties onder elkaar) i.p.v. een vaste 3-koloms-grid die de
  inhoud buiten de kaart duwde.

### Onder de motorkap

- ZAD-productie wordt automatisch (her)deployed bij een CalVer-tag via
  `release-and-deploy.yaml` (build -> release -> deploy; deploy draait alleen na
  een geslaagde release). PR's draaien `test-build` (build + scan, geen push),
  main pusht `:latest` via `publish-main`; de container-build zelf is een
  herbruikbare workflow (`_container-build`). De ZAD-deploymentnaam is
  configureerbaar via `ZAD_DEPLOYMENT_NAME` i.p.v. vast in de workflow, en de
  ZAD-deploy-action staat op v4.0.6.
- `package-lock.json` opnieuw gegenereerd met npm 11 (de versie in de
  CI-container) zodat verplichte peer-packages - `emojibase` en
  `vue-eslint-parser` - weer in de lockfile staan. Een eerdere herberekening
  onder oudere npm liet ze vallen, waardoor `npm ci` in de frontend-image en
  de ESLint-stap braken. `vue-eslint-parser` is bovendien expliciet als
  devDependency vastgelegd.
- NLDD design-system 0.8.56 -> 0.8.63. Statuslabels en laad-indicatoren
  gebruiken nu `nldd-tag` / `nldd-activity-indicator` en de button-variant
  `neutral-base`; de dark-mode tag-fix komt mee.
- Afhankelijkheids- en digest-bumps: renovate-image -> 43.245.0, Node
  24.16.0 -> 24.18.0, TipTap 3.26.0 -> 3.27.1, `@axe-core/cli` 4.11.3 ->
  4.12.1, uv -> 0.11.25, `actions/cache` v5 -> v6 plus digest-bumps voor
  dev-Keycloak 26.6 en Postgres 17.
- Release-notes bevatten nu per service een klikbare link naar de
  container-image (image-ref als linktekst naar de package-pagina).
- Renovate bundelt updates in logische lanes: naast npm / npm-dev / Python /
  nldd nu ook een `container images`-lane (postgres, keycloak, node, nginx) en
  trivy/uv terug bij de CI-lane. `prHourlyLimit` 2 -> 5. Security, digest-
  rebuilds en majors blijven losse PR's.
- Markdown-sanitisatietests draaien onder jsdom i.p.v. happy-dom; happy-dom
  past DOMPurify's allow-lists vanaf 3.4.11 verkeerd toe (blok-tags ontwrapt,
  `class=` lekt door). Test-only, geen browser-regressie; deblokkeert de
  dompurify security-bump.
- Renovate bumpt Postgres niet meer voorbij major 17 (`allowedVersions <18`):
  ZAD draait op 17, dev-compose blijft gelijk tot ZAD meegaat.
- Security-bumps tegen gepubliceerde advisories, zodat de fail-closed
  pip-/npm-audit-stappen groen blijven. Backend: msgpack 1.1.2 -> 1.2.1
  (GHSA-6v7p-g79w-8964), pydantic-settings 2.13.1 -> 2.14.2
  (GHSA-4xgf-cpjx-pc3j) en joserfc 1.6.5 -> 1.7.1 (CVE-2026-48990).
  Frontend: dompurify 3.4.1 -> 3.4.11 (GHSA-cmwh-pvxp-8882), vite 8.0.10 ->
  8.0.16 (CVE-2026-53571) en via npm-overrides linkify-it 5.0.0 -> 5.0.1
  (GHSA-22p9-wv53-3rq4) + markdown-it 14.1.1 -> 14.2.0 (GHSA-6v5v-wf23-fmfq).

## [v2026.6.16]

### Meerdere Mattermost-servers koppelen

- Veel overheidsorganisaties draaien hun eigen Mattermost-instantie; je kunt
  nu meerdere servers tegelijk koppelen, zodat berichten uit verschillende
  organisaties samen in één Waggle-overzicht komen. Een community-server
  ernaast werkt ook prima. Elke server heeft een eigen token, basis-URL en
  status; de instellingen tonen ze als een lijst met per server token
  vervangen, synchroniseren en loskoppelen.
- Geef een server een eigen label; laat je het leeg, dan toont Waggle de host
  van de basis-URL als naam.
- Bij twee of meer gekoppelde servers krijgt de breadcrumb op een kaart de
  server-naam voorop, zodat je ziet uit welke omgeving een bewaard bericht komt.
- Synchronisatie is per server gescheiden: een verlopen token op de ene server
  houdt het synchroniseren van een gezonde server niet langer tegen, en de
  waarschuwingsbalk benoemt welke server opnieuw gekoppeld moet worden.

### @-vermeldingen

- Een `@naam` in een bewaard bericht of thread-reactie toont nu de echte
  weergavenaam. Klik (of Enter) opent een kaartje met foto, functie en
  een knop om de persoon in Mattermost te openen. Werkt met muis,
  toetsenbord en schermlezer. Een onbekende of verwijderde gebruiker
  blijft gewoon als `@naam` staan.
- Herkenning blijft binnen het kanaal van de kaart; namen worden alleen
  kort lokaal onthouden en bij uitloggen gewist.

### Onder de motorkap

Security & CI-hardening:

- De image-build-gate (`trivy image` op het gebouwde artefact) draait nu op
  elke PR i.p.v. pas na merge: build + scan zonder push, zodat OS-package-CVE's
  al vóór merge geblokkeerd worden. De frontend-runtime draait daarbij
  `apk upgrade` (net als de backend al `apt-get upgrade` deed), zodat
  gefixte base-OS-CVE's bij build-time meekomen i.p.v. te wachten op een
  upstream-rebuild.
- trivy fs scant nu ook misconfiguraties (Containerfile/compose) naast vuln
  en secret, en de SBOM-generatie is van syft naar trivy verhuisd - één
  CI-dependency minder.
- CI authentiseert tegen ghcr.io (geen anonymous-pull rate-limit-flakes meer
  op trivy/uv-pulls). Renovate draait via een nachtelijke Forgejo-runner met
  OSV-alerts en een eigen snelle image-digest-lane, zodat base-image-CVE's
  binnen een dag als PR verschijnen. Geen automerge.
- nginx-base bijgewerkt naar de gepatchte digest met openssl 3.5.7-r0
  (CVE-2026-45447, heap use-after-free in `PKCS7_verify`, HIGH); de trivy
  image-scan-gate is daarmee weer groen.

Releases & CI-infra:

- Releases worden nu automatisch aangemaakt bij een CalVer-tag: de
  release-notes komen uit de bijbehorende CHANGELOG-sectie, en de build faalt
  bewust als die sectie ontbreekt of leeg is.
- CI-actions grote versie-bumps: `actions/checkout` v4 -> v6.0.3,
  `actions/cache` v3 -> v5, `actions/setup-node` v4 -> v6.4.0 en de frontend
  build-image van `node:20` naar `node:24.16.0-alpine`.
- CI hergebruikt uv-, npm-, pre-commit- en Playwright-caches tussen runs;
  ~1-2 min sneller per build en minder netwerk-afhankelijk.

Afhankelijkheden:

- Backend Python 3.13 -> 3.14 (container, CI-tests en lockfile); dev-Postgres
  16 -> 17, gelijk aan de engine op ZAD en op digest vastgezet.
- Security-bumps tegen gepubliceerde CVE's: cryptography 46.0.7 -> 49.0.0
  (GHSA-537c-gmf6-5ccf), python-multipart 0.0.28 -> 0.0.32
  (CVE-2026-53537/53538/53539/53540), starlette 1.0.0 -> 1.3.1
  (PYSEC-2026-161, CVE-2026-48817/48818, incl. de bijbehorende
  deprecation-fix), idna 3.11 -> 3.15 (CVE-2026-45409) en cachetools 5.x ->
  7.1.4. pip (dev-tooling) 26.1.1 -> 26.1.2 tegen PYSEC-2026-196, zodat de
  fail-closed pip-audit-stap groen blijft.
- Frontend: NLDD design-system 0.8.44 -> 0.8.56 - import-, export- en
  account-verwijderen-knoppen tonen tijdens uitvoering een laad-indicator en
  negeren een tweede klik (geen dubbele actie meer). eslint 9 -> 10
  (`no-useless-assignment` ruimde drie overbodige initialisaties op), TipTap
  3.22.5 -> 3.26.0 plus kleinere bumps. `@types/dompurify` verwijderd -
  DOMPurify levert sinds 3.0 eigen TypeScript-types.
- Dev-tooling- en CI-bumps: uv 0.11.14 -> 0.11.19 (incl. `UV_SHA256`), trivy
  0.70 -> 0.71, `@axe-core/cli` 4.11.2 -> 4.11.3 en Keycloak (dev) 26.0 ->
  26.6; resterende CI-images vastgepind op digest.
- Frontend-coverage zichtbaar via `@vitest/coverage-v8` (`just coverage` +
  CI-artefact; baseline 51%, geen drempel).

## [v2026.5.18]

### Overig

- Bewaarde berichten die zijn opgehaald voordat de avatar-versiefunctie
  bestond, tonen weer de echte profielfoto in plaats van de
  initialen-fallback.
- De sectiekop "Wacht op verzending" heeft nu dezelfde tekstgrootte als de
  andere sectiekoppen, in zowel de inbox als de leeslijst.

### Onder de motorkap

- Toeleveringsketen-hardening: GitHub Actions, container-basisimages en
  de security-tools (trivy, syft, uv) in CI verankeren nu altijd op een
  onveranderlijke hash - nooit meer een kaal versienummer. Trivy en uv
  draaien waar mogelijk als digest-gepinde container; syft wordt
  geverifieerd tegen een vooraf in de repo vastgelegde sha256. Wijkt een
  hash af, dan stopt de build met een fout. Renovate houdt de digests
  bij. Geen zichtbare wijziging.
- De gedeelde Mattermost-clientfabriek valideert nu, net als het
  avatar-pad, de opgeslagen server-URL tegen interne adressen
  (verdediging-in-de-diepte; bestaande accounts waren al niet
  kwetsbaar). Geen zichtbare wijziging.

## [v2026.5.17]

### @-vermeldingen in antwoorden

- Je kunt in een antwoord collega's met `@` vermelden. Typ `@` voor een
  lijst van mensen uit het kanaal van de kaart - personen die je recent
  hebt genoemd staan bovenaan - of typ door om gericht te zoeken. Je
  mag ook een volledige naam met spatie typen, zodat je collega's met
  dezelfde voornaam uit elkaar houdt. Alleen kanaalleden worden getoond;
  staat er meer dan er past, dan meldt de lijst dat je verder kunt
  typen.
- Heeft iemand geen avatar, dan toont de lijst diens initialen. De lijst
  is volledig met het toetsenbord te bedienen en voor schermlezers
  toegankelijk (gepind kopje, aangekondigde status, zichtbare selectie).

### Weergave van threads en kaarten

- Lange threads blijven leesbaar: het oorspronkelijke bericht plakt niet
  meer bovenaan, maar scrollt mee met de reacties - een lang bericht duwt
  de reacties niet langer weg.
- De kaartdetail-weergave benut de schermhoogte beter en houdt op grote
  schermen een vaste, kleine rand aan in plaats van veel loze ruimte.
- Een duidelijke scheidingslijn tussen het oorspronkelijke bericht en de
  reacties.
- Kaarten in de leeslijst hebben meer ademruimte op desktop en een
  prettiger regellengte; de lijst en de detailweergave hebben nu een
  consistente, leesbare breedte.
- De leeslijst heeft nu exact dezelfde breedte als de inbox en het
  zoekveld erboven.
- Het bericht in de kaartdetail-modal breekt nu ongeveer op hetzelfde
  punt af als in de lijst.

### Mobiel scrollen en slepen

- Op iOS Safari springt de leeslijst niet meer naar boven tijdens
  scrollen, bij een snelle actie (gelezen of voltooien) of bij het
  herordenen van kaarten.
- Kaarten herordenen met slepen selecteert niet langer per ongeluk de
  tekst eronder.
- De pagina verspringt niet meer wanneer de Safari-adresbalk in- of
  uitschuift.

### Overig

- Emoji-reacties tonen Mattermost-shortcodes nu correct; de reactie-knop
  is compacter.
- De bubble-up-status wordt server-side bepaald, wat 'm betrouwbaarder
  maakt rond tijdzone- en middernachtgrenzen.
- De avatar-fallback in de leeslijst is robuuster: geen verspringende
  layout meer en geen losse DOM-manipulatie.
- Vet en doorhalen werken nu ook met de Mattermost-schrijfwijze, met een
  spatie net binnen de markeertekens (`**woord **`, `~~woord ~~`); eerder
  bleven de tekens dan letterlijk staan.
- Vetgedrukte tekst is zwaarder gezet, zodat het duidelijker opvalt.
- Het "Wacht op verzending"-icoon wijst nu vooruit in plaats van terug, en
  de knop om de herstelcode te kopiëren heeft een icoon gekregen.
- Het Waggle-menu en optioneel het zoekveld blijven nu bovenaan in
  beeld tijdens het scrollen op Focus en de leeslijst.

### Onder de motorkap

- De instellingenpagina gebruikt nu hetzelfde scroll- en
  sticky-mechanisme als de overige pagina's.
- De volledige-hoogte-paginaopmaak staat nu in één gedeelde class in
  plaats van per pagina herhaald. Idem voor de iOS-Safari-veilige
  full-height-stijl.
- Het NLDD-design-system is bijgewerkt naar 0.8.44; codeblokken gebruiken
  nu het JetBrains Mono-lettertype en enkele iconen zijn hertekend.
- De scheidingslijn in de verzendknop blijft subtiel zichtbaar in
  uitgeschakelde staat, en de lettertype-fallbacks in de tokens verwijzen
  weer naar de juiste namen (RijksSans, JetBrains Mono).
- Wijzigt iemand zijn Mattermost-profielfoto, dan tonen we voortaan de
  nieuwe foto in plaats van een verouderde uit de browsercache: de
  avatar-URL bevat nu een versiemarkering die met de foto meeverandert.
- Ongebruikte board-/Kanban-sleepcode (`useBoardDnd`) verwijderd en de
  resterende Kanban-verwijzingen (verouderde comments, een onjuiste
  release-notitie) opgeschoond: de Kanban-weergave staat niet meer op de
  roadmap en de code was nergens gekoppeld. Geen zichtbare wijziging.
- Ontwikkelaarsmodus: een dev-login-knop (alleen zichtbaar als
  synthetic-auth aanstaat) en een dev-seed voor realistische lokale
  testdata, met harde beveiliging tegen draaien tegen productie. Deze
  dev-hulpmiddelen zitten niet in de productie-build. De norm voor
  testdata staat nu in de projectdocumentatie.
- Inbox en leeslijst delen nu een kaart- en lijst-implementatie in
  plaats van twee bijna-identieke kopieen; weergave en gedrag zijn
  ongewijzigd.

## [v2026.5.12]

Eerste publieke release. Een persoonlijk command-centrum voor je gevlaggede
Mattermost-berichten. Iedereen die via Keycloak inlogt krijgt een eigen,
afgeschermde werkruimte; er zijn geen rollen of beheerderstooling.

### Je berichten ordenen

- Een focus-overzicht met zes secties - Doe nu, Wacht op verzending, Nieuw,
  Backlog, Later oppakken en Voltooid - plus een aparte leeslijst voor
  referentiemateriaal.
- Kaarten tussen secties slepen; je volgorde blijft bewaard.
- Een "Nieuw"-markering op berichten die je nog niet hebt bekeken.
- Een detailweergave per kaart met de threadcontext, bijlagen, je notities
  en een antwoordveld.
- Snelacties per kaart: nu oppakken, afronden, uitstellen naar later, een notitie
  maken of antwoorden.

### Mattermost-koppeling

- Tweerichtingssynchronisatie van je gevlaggede berichten: ze worden
  opgehaald, en als je een kaart afrondt wordt het bericht in Mattermost
  automatisch ge-unsaved (met automatische herhaalpogingen). Andersom
  geldt ook: haal je de vlag weg in Mattermost zelf, dan wordt de kaart
  hier voltooid.
- Koppelen kan met een persoonlijk toegangstoken (voorkeur) of met je
  browser-sessiecookie, voor omgevingen waar tokens uitstaan (o.a.
  Digilab).
- Tokens worden versleuteld opgeslagen.
- Automatisch synchroniseren op een instelbaar interval (1 tot 60 minuten,
  standaard elke 5 minuten).
- Avatars en bestanden lopen via de server, zodat je Mattermost-
  inloggegevens nooit in de browser belanden.
- Per kaart de volledige thread inzien, met een verwijzing naar het
  oorspronkelijke kanaal.

### Antwoorden en plannen

- Een tekstverwerker met emoji- en kaomoji-suggesties.
- Emoji-reacties toevoegen en verwijderen.
- Bijlagen meesturen bij een antwoord.
- Een concept-antwoord per kaart bewaren voor later.
- Berichten inplannen voor latere verzending, met een aparte wachtrij.

### Account en instellingen

- Een instellingenpagina voor je account, synchronisatie, Mattermost-
  koppeling, export en voorkeuren.
- Je eigen gegevens exporteren en weer importeren als versleuteld bestand,
  beveiligd met een herstelsleutel.
- Je account verwijderen, met een duidelijke bevestigingsstap.
- Een donker en licht thema, en volledige bediening met het toetsenbord.

### Inloggen en sessie

- Inloggen via Keycloak (single sign-on).
- Je sessie blijft tot zeven dagen geldig en wordt bij gebruik vanzelf
  verlengd. Daarna log je opnieuw in zonder wachtwoordprompt zolang je
  Keycloak-sessie nog loopt.
- Centrale uitlog-afhandeling, zodat een sessie ook van buitenaf kan
  worden beëindigd.

### Onder de motorkap

- Beveiliging: snelheidsbegrenzing tegen brute force, CSRF-bescherming en
  beveiligingsheaders.
- Een auditlogboek van beveiligingsrelevante gebeurtenissen, standaard 90
  dagen bewaard.
- Een statusbanner in de interface wanneer de server of Mattermost
  onbereikbaar is.
- Postgres in productie, SQLite voor lokale ontwikkeling.
- Te installeren als progressive web app (PWA).

[Unreleased]: https://code.overheid.nl/robbertbos/waggle/compare/v2026.7.24...main
[v2026.7.24]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.7.24
[v2026.7.21]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.7.21
[v2026.7.20]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.7.20
[v2026.6.30]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.6.30
[v2026.6.28]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.6.28
[v2026.6.16]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.6.16
[v2026.5.18]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.5.18
[v2026.5.17]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.5.17
[v2026.5.12]: https://code.overheid.nl/robbertbos/waggle/releases/tag/v2026.5.12
