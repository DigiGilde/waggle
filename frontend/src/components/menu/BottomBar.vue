<!-- The menu and the main pages, within reach of a thumb. On a page with a panel, its item opens that. -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { ACTION_ICON } from '../../lib/cardIcons';
import { MAIN_PLACES } from '../../lib/mainPlaces';
import { isPlainClick } from '../../lib/plainClick';
import { useComposer } from '../../stores/composer';
import { isMenuSheetOpen, openPagePanel } from '../../stores/menuPanel';

const route = useRoute();
const router = useRouter();
const composer = useComposer();

const places = computed(() => MAIN_PLACES.map((place) => ({
  ...place,
  to: { name: place.route },
  current: place.route === route.name,
})));
type Place = (typeof places.value)[number];

function open(place: Place): void {
  if (place.current && openPagePanel.value) openPagePanel.value();
  else void router.push(place.to);
}

function onClick(e: MouseEvent, place: Place): void {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  open(place);
}
</script>

<template>
  <nav aria-label="Snelkoppelingen">
    <nldd-container
      padding-block="4"
      padding-inline="8"
    >
      <nldd-toolbar accessible-label="Snelkoppelingen">
        <nldd-toolbar-item
          slot="start"
          :priority="9"
        >
          <nldd-icon-button
            appearance="neutral-transparent"
            icon="sidebar-left"
            text="Menu"
            data-testid="bottom-menu"
            @click="isMenuSheetOpen = true"
          />
          <nldd-menu-item
            slot="overflow"
            icon="sidebar-left"
            text="Menu"
            @select="isMenuSheetOpen = true"
          />
        </nldd-toolbar-item>
        <nldd-toolbar-item
          slot="center"
          :priority="8"
        >
          <nldd-tab-bar
            variant="icon"
            navigation
            accessible-label="Belangrijkste pagina's"
          >
            <nldd-tab-bar-item
              v-for="place in places"
              :key="place.text"
              :icon="place.icon"
              :text="place.text"
              :href="router.resolve(place.to).href"
              :current="place.current || undefined"
              @click="onClick($event, place)"
            />
          </nldd-tab-bar>
          <nldd-menu-group
            slot="overflow"
            text="Belangrijkste pagina's"
          >
            <nldd-menu-item
              v-for="place in places"
              :key="place.text"
              type="radio"
              :text="place.text"
              :selected="place.current || undefined"
              @select="open(place)"
            />
          </nldd-menu-group>
        </nldd-toolbar-item>
        <nldd-toolbar-item
          slot="end"
          :priority="1"
        >
          <nldd-icon-button
            appearance="neutral-transparent"
            :icon="ACTION_ICON.compose"
            text="Nieuw bericht"
            @click="composer.open()"
          />
          <nldd-menu-item
            slot="overflow"
            :icon="ACTION_ICON.compose"
            text="Nieuw bericht"
            @select="composer.open()"
          />
        </nldd-toolbar-item>
      </nldd-toolbar>
    </nldd-container>
  </nav>
</template>
