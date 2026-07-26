<!--
  Single source of the terms copy. Rendered on /welkom (accept step) and on
  /voorwaarden (read-only) - keep it one component so the text cannot drift
  between the two.
-->
<template>
  <div :class="$style.terms">
    <p>
      Waggle is een project ontwikkeld voor eigen gebruik. We doen ons best om het
      werkend en veilig te houden, maar er is geen formele support. Als er iets stuk
      gaat, kan het even duren voordat we 't oplossen.
    </p>
    <p>
      Het doel is dat je alleen toegang hebt tot je eigen gegevens en berichten. In
      Waggle krijg je een eigen werkruimte waarin je aan de slag kan. Dit wordt niet
      gedeeld met andere gebruikers, tenzij we per abuis een fout maken. Omdat dit
      een hobby-project is, moet je je bewust zijn van dit risico.
    </p>
    <p>
      Je kunt op elk moment stoppen en je account weggooien. Mocht je data willen
      bewaren, dan kun je deze exporteren. Indien gewenst kun je deze export
      versleutelen. Afgehandelde berichten en voltooide kaarten ruimt Waggle
      standaard na 90 dagen zelf op. Concepten en kaarten met een notitie
      blijven altijd staan.
    </p>
  </div>
</template>

<style module>
.terms {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

.terms p {
  color: var(--semantics-content-color);
  line-height: 1.6;
  margin: 0;
}
</style>
