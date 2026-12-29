# 🚂 Przystanek Leśna

Przytulna gra o małej stacji kolejowej. **Piotrek** (deadpan, technika) i **Marcin**
(jego chłopak, emocjonalny, pasażerowie i bufet) mają **30 dni**, by uratować stację
przed zamknięciem. Zawiadowcą jest **Lucyfer** — czarny kot, który chodzi własnymi
ścieżkami, śpi na rozkładzie jazdy i którego zdjęcia robią furorę w internecie.
Kurczaki są tylko dodatkiem: stadko na peronie trzeba zganiać przed pociągiem,
kura-podróżniczka jeździ pociągami, a jajka trafiają do bufetu.

Czysty HTML/CSS/JS/Canvas, **zero zależności**. Działa na GitHub Pages i lokalnie.

## Uruchomienie

- **GitHub Pages:** wgraj katalog do repozytorium i włącz Pages (branch + `/root`
  albo katalog gry). Gra to statyczne pliki: `index.html`, `styles.css`, `game.js`.
- **Lokalnie:** otwórz `index.html` w przeglądarce albo uruchom serwer:
  `python3 -m http.server` i wejdź na `http://localhost:8000`.
- Po pierwszym wczytaniu przez HTTP gra działa też **offline** (`sw.js`).

## Tryby gry

Ekran tytułowy: **Fabuła — nowa gra / Kontynuuj / Free Play / Pomoc / Ustawienia**.

### Fabuła (30 dni)

- **Świat:** perony i dworzec, wnętrze (poczekalnia / kasa / bufet / mieszkanie),
  miasteczko (sklep, piekarnia, warsztat, pensjonat), rzeka, most i las, wzgórze
  widokowe, bocznica z magazynem i przejazd kolejowy.
- **Czas i pogoda:** zegar, cykl dnia i nocy ze światłem lamp, deszcz / śnieg / mgła /
  wiatr / burza, pory roku zmieniające się co ~7 dni (wiosna → lato → jesień → zima).
- **Symulacja stacji:** rozkład jazdy (osobowe, towarowe, retro, specjalne) z zapowiedziami
  i opóźnieniami; zwrotnice i semafory obsługiwane ręcznie (zimą zwrotnice obladzają się!);
  pasażerowie z biletami, bagażami, zgubami i prośbami.
- **Ekonomia:** budżet, bufet „U Marcina” i sklepik (ceny, zamówienia), remonty:
  ławki, oświetlenie, ogród, parking rowerowy, elewacja dworca, bufet, perony.
- **Ludzie:** 8 mieszkańców z planami dnia, relacjami i zadaniami pobocznymi;
  zadania główne prowadzą przez 30 dni; wydarzenia: burza, pociąg retro,
  wycieczka szkolna, awaria lokomotywy, oblodzenie.
- **Potrzeby:** sen, jedzenie, energia i nastrój Piotrka i Marcina; opieka nad
  Lucyferem (karmienie, głaskanie, zdjęcia = reputacja).
- **Finał:** dzień 30 to inspekcja — jedno z **trzech zakończeń** zależnie od
  reputacji, czystości, remontów, relacji i incydentów.

### Free Play (edytor torów)

Osobny tryb bez limitów pieniężnych:

- **Edytor na siatce:** tory proste, łuki, zwrotnice, skrzyżowania, mosty, tunele,
  perony, budynki stacji, semafory, przejazdy, drzewa, domy/miasta, rzeka, drogi, gumka.
- **Zapis:** 3 sloty + autozapis (localStorage), **eksport/import JSON**.
- **Pociągi:** osobowy, towarowy i retro parowy jeżdżą po ułożonych torach
  (graf torów, łuki, zwrotnice), z fizyką masy i hamowania przed semaforem/stacją,
  sprzęgami, kołysaniem wagonów i stukotem. Proste przystanki (peron = postój),
  kamera podążająca za pociągiem i **tryb maszynisty** (W/S nastawnik/hamulec, gwizd).

## Sterowanie

| Klawisz | Fabuła | Free Play |
|---|---|---|
| WASD / strzałki | ruch (Shift = bieg) | przesuwanie mapy / maszynista W,S |
| E | interakcja | — |
| Q | przełącz Piotrek ⇄ Marcin | — |
| T / J / B / M / H | rozkład / zadania / budżet / mapa / pomoc | H = pomoc |
| F9 | ukryj HUD | — |
| N | wycisz | wycisz |
| R | — | obrót elementu edytora |
| C / V | — | kamera za pociągiem / tryb maszynisty |
| Spacja | — | gwizd |
| Esc | zamknij panel / menu | menu |
| Mysz | klik = interakcja, kółko = zoom | malowanie, prawy przycisk = przesuwanie, kółko = zoom |
| Dotyk | joystick + stuknięcie, dwa palce = zmiana postaci | malowanie palcem |

## Fizyka (prawdziwa, uproszczona kolejowo)

- Pociągi mają **masę, moc i prędkość maksymalną**; siła pociągowa `F = P/v`
  z limitem przyczepności, opór toczenia i aerodynamiczny.
- **Hamowanie ograniczone przyczepnością koło–szyna** (`a ≤ μ·g`): μ spada na
  deszczu, śniegu, lodzie i mokrych jesiennych liściach, więc droga hamowania
  realnie się wydłuża (80 km/h: sucho ≈312 m, deszcz ≈357 m, śnieg ≈441 m,
  liście jeszcze więcej). Automatyka liczy poziom hamulca do zatrzymania
  przed semaforem, przystankiem i końcem toru.
- Wagony podążają za lokomotywą po torze (w fabule z kołysaniem, w Free Play
  po śladzie sprzęgów), wózki bagażowe / skrzynie / beczki mają **pęd i kolizje**,
  zwrotnice zimą **obladzają się** i trzeba je odladzać.

## Muzyka i dźwięk

Długie utwory **generowane na żywo** (WebAudio): pianino, gitara i skrzypce,
progresje z wariacjami — pętla ok. 3 minut, inna rano / w dzień / wieczorem /
nocą / w Free Play, z pauzami oddechowymi. Do tego odgłosy stacji: stukot kół
zależny od prędkości, pisk hamulców, gwizd (inny parowy), dzwonek przejazdu,
zapowiedzi tekstowe i opcjonalny syntetyczny głos. Głośności i wyciszenie
w ustawieniach (N).

## Grafiki (opcjonalne)

Gra używa grafik z katalogu `assets/`, jeśli istnieją:

```
assets/bg-stacja.jpg  assets/bg-miasteczko.jpg  assets/bg-rzeka-las.jpg
assets/bg-wnetrze.jpg assets/bg-noc.jpg
assets/train-osobowy.png assets/train-towarowy.png assets/train-retro.png
assets/piotrek.png assets/marcin.png assets/lucyfer.png
assets/kura.png assets/pasazer.png
```

**Bez grafik gra działa w pełni** — tła, postacie, kot, kury i pociągi rysują
się wtedy kodem (fallback). Grafiki stref mieszają się z rysowanym światem.

## Zapisy

localStorage, osobno: fabuła (`pl_story_save`), Free Play autozapis
(`pl_free_auto`) i sloty (`pl_free_slot1..3`), ustawienia (`pl_settings`).
Zapis fabuły następuje automatycznie (odjazd pociągu, koniec dnia, menu).

## Testy

```bash
node --check game.js   # składnia
node tests.js          # harness: fizyka hamowania, graf torów, rozkład, zapis
```

Czyste funkcje silnika (fizyka, graf torów, rozkład, ekonomia, serializacja)
są eksportowane przez guard `module.exports`, więc harness działa bez przeglądarki.

## Pliki

| Plik | Rola |
|---|---|
| `index.html` | struktura UI: HUD, panele, dialogi, ekran tytułowy |
| `styles.css` | style (dyskretny HUD, panele nie zasłaniają środka ekranu) |
| `game.js` | cały silnik: fabuła, symulacja, fizyka, edytor, dźwięk, rysowanie |
| `tests.js` | harness testów Node |
| `sw.js` | service worker (offline) |
| `assets/` | opcjonalne grafiki (patrz wyżej) |

## Wersja 1.0.2

- Pociągi (fabuła i Free Play) rysowane jako cały skład ze sprite'a w naturalnych proporcjach, koła dokładnie na szynach — bez deformacji, doklejanych wagonów i dodatkowych kół.
- Responsywny HUD na małe okna: panele/dialog/modal mieszczą się w ekranie ze scrollem, pasek narzędzi Free Play przewijalny.

## Ograniczenia (wersja 1.0)

- Jeden zapis fabuły (bez slotów); Free Play ma 3 sloty + JSON.
- Mieszkańcy i pasażerowie chodzą prostymi ścieżkami (bez pełnego pathfindingu
  w fabule; graf torów w Free Play ma BFS do tras).
- Czas pociągów jest przyspieszony względem skali świata, żeby dojazd
  z hamowaniem trwał ~15 s gry (fizyka bez zmian).
- Głos zapowiedzi zależy od syntezatora mowy przeglądarki (opcjonalny).
