# Training Coach • dziennik lokalny

Kod bazowy pochodzi z main (7abbb418). Paczka zawiera dziennik i analizę kadencji. Nie zawiera lokalnych zmian z gałęzi fix/weekly-kpi-duration-semantics w Codespace.

## Start

1. Rozpakuj ZIP do osobnego katalogu. Zainstaluj Docker z Compose v2. W katalogu z docker-compose.yml skopiuj .env.example jako .env. W trybie demonstracyjnym klucz może pozostać pusty.
2. Uruchom `docker compose up -d --build`. Przy pierwszym starcie pobierane są zależności, a API wykonuje migracje. Przed podłączeniem istniejącej bazy wykonaj jej kopię.
3. Otwórz http://localhost:3000 i kliknij wybrany trening. W trybie demo przykładowe dane nie są zapisywane. W Codespaces używaj prywatnego przekierowania portu 3000.
4. Do importu wpisz własny klucz Intervals.icu w INTERVALS_API_KEY w .env i ponownie uruchom `docker compose up -d`. Nie udostępniaj pliku .env. Profil lokalny nie zmienia konta Intervals.icu. Wszystkie importy korzystają z jednego konta skonfigurowanego na serwerze.
5. Wybierz swój profil lub utwórz nowy. Kliknij „Importuj 30 dni”, a następnie wybierz tydzień i sesję. Uzupełnij raport i zapisz go przed zmianą widoku. Puste pola usuwają poprzednie wartości. Tydzień zaczyna się w poniedziałek według czasu urządzenia.
6. Zatrzymaj aplikację przez `docker compose down`. Baza pozostaje w wolumenie. W razie problemu sprawdź `docker compose logs --tail 60 api web`.

Aplikacja jest przeznaczona do prywatnej pracy lokalnej. Brakuje logowania i izolacji kont. Nie publikuj portów ani nie wystawiaj serwera do internetu.

## Audyt i proponowana kolejność prac

- Backend ma import Intervals.icu, łączenie zapisów jednej sesji z zachowaniem źródeł, sprzęt, profile wydolności, testy, plany, dopasowanie sesji, raporty i decyzje. Widok tygodnia pokazuje wykonane sesje. Nie interpretuje ich jako realizacji planu.
- Przed dodaniem rekomendacji połączyć prace Weekly KPI z Codespace. Na main nadal są weekly-kpi-v1 i deterministic-weekly-v2. Sprawdzić przypadek 60 min jazdy przy 120 min planu i pełnym dopasowaniu sesji.
- Następnie pokazać plan i wykonanie obok siebie, osobno sesje KEY i brakujące dane. Dodać widok uzasadnienia decyzji oraz akceptację zmian przez zawodnika.
- Kadencja ma osobny endpoint dla próbek 1 Hz. MVP 9 dodaje pobieranie przebiegów i analizę okien planu; automatyczna rekonstrukcja okrążeń pozostaje otwarta. Średnia z całej jazdy nie zastępuje przebiegu interwału.
- Przed udostępnieniem innym osobom dodać uwierzytelnienie, kontrolę dostępu do danych i osobne połączenia z Intervals.icu.

## Przeniesienie zmian

ZIP służy do pracy w osobnym katalogu. Do istniejącego repo użyj zamiast kopiowania plików łatki training-coach-mvp11.patch. Zachowaj najpierw zmiany z Codespace w osobnym commicie. W czystym katalogu roboczym na nowej gałęzi opartej na 7abbb418 uruchom `git apply --check ../training-coach-mvp11.patch`, potem `git apply ../training-coach-mvp11.patch`. Łatka zawiera już MVP 1–11 i kadencję. Nie nakładaj jej na wcześniejsze paczki. Sprawdź zmiany przed commitem.

## MVP 2 • kalendarz

Przyciski obok daty przełączają tygodnie także w przyszłość. Wybierz plus w nagłówku dnia albo „Dodaj trening”. Wpisz czas w minutach, dyscyplinę, priorytet, nazwę i ewentualne założenia. Podgląd demo zapamiętuje wpisy do odświeżenia. Na własnym profilu zapis jest trwały.

Plan jest lokalny. Nie wysyła wydarzeń do Intervals.icu. Dopasowanie następuje w trakcie importu. Po dodaniu planu dla już zaimportowanej jazdy ponów import, jeśli mieści się w jego zakresie. Brak dopasowania nie przesądza o niewykonaniu. Kliknięcie wykonanej jednostki otwiera raport. Liczba dopasowań nie ocenia czasu ani bodźca. W widoku tygodnia sesja wykonana innego dnia jest opisana przy planie i widoczna pod datą wykonania. Czas wykonany liczony jest raz, według daty wykonania.

GET /v1/calendar przyjmuje athlete_id, start i end ze strefą czasu. Koniec przedziału jest wyłączny. POST /v1/calendar przyjmuje athlete_id i dane planowanej sesji z lokalnym przesunięciem UTC. Aplikacja używa tygodnia obejmującego wskazaną datę. Przy braku tygodnia używa pasującego makrocyklu. Gdy nie ma makrocyklu, tworzy osobny sezon kalendarzowy ISO i makrocykl „Plan własny”. Konflikty dat lub numeracji zwracają HTTP 409. Przed zapisem sprawdź strefę urządzenia i profilu.

## MVP 3 • jak czytać raport

Kliknij wykonaną sesję. Sekcja „Wnioski z sesji” porównuje czas z planem z tolerancją ±10%. Pokazuje reakcję zawodnika i pytanie do raportu. Wysokie zmęczenie nóg oznacza co najmniej 4/5. Reguły nie zmieniają planu automatycznie. Po zapisie RPE i zmęczenia nóg wnioski uwzględniają nowe wartości.

- Dla jazdy ciągłej porównania mocy i tętna korzystają z wyniku analizy backendu i wymagają odpowiednich profili. Cele podaje się w procentach FTP i tętna progowego. Brak danych nie jest zerem.
- Dla interwałów ustaw rozgrzewkę, liczbę i długość powtórzeń, odpoczynek oraz schłodzenie. Czas wynika z ich sumy. Między N powtórzeniami jest N−1 przerw. Cele mocy, tętna i opcjonalnej kadencji dotyczą pracy. RPE obejmuje całą sesję. MVP 9 umożliwia analizę zaplanowanych odcinków po potwierdzeniu rozkładu czasu.
- Priorytet opisuje rolę w tygodniu. Kluczowy, uzupełniający i opcjonalny odpowiadają KEY, SUPPORT i EASY. Wewnętrzny model decyzji nie zmienił się.
- Bez godziny zapis techniczny używa południa czasu lokalnego z flagą flexible_time. Zegar ma wówczas zerową wagę w dopasowaniu. Przy jawnie podanej godzinie zachowano dotychczasowe dopasowanie.
- Można edytować i usuwać lokalne, niedopasowane plany z edytora. Zmiana dnia w formularzu przenosi sesję w obrębie tygodnia. Plany z przypiętym sprzętem lub odrębnymi strukturami mogą być tylko do odczytu.
- „Pominięty” i „Zastępczy” to deklaracje zawodnika przy braku dopasowania. Nie przypisują automatycznie zastępstwa do konkretnej aktywności, nie zmieniają KPI ani nie blokują późniejszego dopasowania po imporcie.
- Lista sportów obejmuje rodzaje już zaimportowane na dany profil i podstawowe opcje. Raport pokazuje także nazwę typu z każdego źródła. Nie da się wywnioskować typu roweru z samego wpisu Ride.

## MVP 4 • Profil i pamięć

Otwórz zakładkę „Profil i pamięć”. Własne cele, staż, masę, typowy czas w poszczególne dni i notatki zatwierdź przez „Zapisz profil”. Zmiany w demo znikają po odświeżeniu. Dane przykładowe nie są danymi startowymi nowych zawodników. Profil lokalny przechowuje tylko ostatnią zapisaną wersję. Przy konflikcie wersji serwer zwraca HTTP 409.

Cele zadeklarowane uzupełniają istniejące wydarzenia sezonu. Aplikacja jako pierwszy pokazuje cel o najwyższym priorytecie, a przy remisie najbliższy termin. Nie zakłada dat zawodów. Aktywność notatki zależy od dat w strefie zawodnika. Obie daty graniczne wchodzą do zakresu. Brak daty końcowej oznacza wpis bezterminowy. Wygasłe wpisy można zmienić lub usunąć.

Profil wyświetla ostatnie obowiązujące strefy dla poszczególnych profili sportowych. Zestawienie obejmuje bieżący dzień i 27 poprzednich dni w strefie zawodnika. Każda sesja kanoniczna liczy się raz. Widać maksymalnie pięć najnowszych raportów, a brak wartości różni się od zera.

Na najbliższe 14 dni aplikacja zestawia czas oczekujących treningów z typową dostępnością. Pomija pozycje oznaczone jako pominięte lub zastąpione. Nie interpretuje automatycznie wolnego tekstu. Notatka o delegacji sama nie modyfikuje czasu ani planu. W widoku demonstracyjnym historia jest przykładowa.

GET /v1/coaching?athlete_id=UUID zwraca kontekst i wersję. PUT pod tym samym adresem zapisuje revision i preferences. Migracja 0015 dodaje tabelę coaching_profiles. Cofnięcie migracji usuwa tę tabelę. Przed aktualizacją wykonaj kopię bazy. Zapis profilu pozostaje lokalny. Opcjonalne przesyłanie danych opisano poniżej.

## MVP 5 • Trener

Otwórz zakładkę „Trener”. Demo oferuje trzy gotowe scenariusze bez połączenia z modelem. Po zaakceptowaniu propozycji sprawdź zakładkę „Profil i pamięć”. Demo przechowuje zmiany do odświeżenia strony.

### Uruchomienie rozmów na własnym profilu

1. Używaj aplikacji prywatnie. To nadal wersja bez logowania. Nie udostępniaj portów publicznie. Kto ma dostęp do serwera, może odczytywać dane i korzystać z jego klucza.
2. W lokalnym pliku .env przy docker-compose.yml ustaw OPENAI_API_KEY. Klucz należy wyłącznie do backendu. Nie podawaj go w rozmowie, repozytorium ani konfiguracji frontendu. OPENAI_MODEL domyślnie wskazuje gpt-4.1-mini. Wybrany model musi obsługiwać Responses API i ścisłe odpowiedzi JSON Schema.
3. Uruchom `docker compose up -d --build` po wykonaniu kopii bazy. API uruchomi migrację 0016. Cofnięcie tej migracji usuwa historię rozmów. Jeżeli uruchamiasz serwisy oddzielnie, przekaż ustawienia procesowi API i wykonaj `python -m alembic upgrade head` w apps/api.
4. Wybierz profil, zapisz jego zmiany, przejdź do „Trener” i rozwiń „Dane dołączane do wiadomości”. Pierwszy widok to podgląd, serwer odświeża kontekst przy wysyłaniu. Wyślij pytanie po zaznaczeniu zgody. Zapytania mogą generować koszty na koncie API. Skasowanie klucza i ponowne uruchomienie serwera wyłącza nowe zapytania.
5. Odpowiedź może zawierać propozycję wpisu. Sprawdź treść i daty. „Zapisz w pamięci” dodaje wpis do profilu. „Odrzuć” pozostawia wymianę w historii, wykluczając ją z następnych zapytań. Zaakceptowaną notatkę możesz edytować lub usunąć w profilu. Nie ma automatycznej zmiany planu, stref, FTP ani wysyłki do Intervals.icu.

### Dane i ograniczenia

Backend przesyła do OpenAI treść wiadomości i kontekst. Obejmuje on zapisane cele, dostępność, staż, masę, bieżące i przyszłe notatki, progi, nadchodzące starty, podsumowanie ostatnich 28 dni, do 12 sesji wraz z dostępną oceną wykonania, pięć raportów z komentarzami, najbliższe 14 dni planu i do ośmiu wymian z rozmowy. Pola tekstowe mogą zawierać informacje prywatne. Nie wpisuj danych, których nie chcesz przekazywać. Klucze, surowe pliki aktywności i identyfikatory profilu nie są częścią kontekstu. Żądanie używa store=false. Nie jest to gwarancja zerowej retencji po stronie dostawcy.

Historia udanych wymian pozostaje w PostgreSQL do jej usunięcia. Widok pokazuje ostatnie 50. „Usuń historię” usuwa wszystkie lokalne wymiany bieżącego zawodnika, zachowując zatwierdzone wpisy. Usunięcie notatki w profilu nie usuwa wypowiedzi z historii. Po błędzie lub przekroczeniu czasu sprawdź historię przed ponowieniem. Model nie ma dostępu do innych rozmów ChatGPT. Nie uruchamia się sam w tle.

### Testy

Testy backendu używają kontrolowanych odpowiedzi HTTP i nie wymagają klucza. Test działania z rzeczywistym kontem wymaga odrębnego sprawdzenia. Przykładowe pytanie po skonfigurowaniu połączenia brzmi „Której informacji brakuje Ci najbardziej do oceny mojego ostatniego treningu?”.

## MVP 6 • Sezon

Po migracji 0017 zapisz profil z przyszłym celem A i minutami dostępnymi każdego dnia tygodnia. Zero oznacza dzień wolny. Uzupełnij daty wszystkich celów A. W zakładce Sezon sprawdź zakres przekazywanych danych i dopisz uwagi własnymi słowami. Generowanie wymaga zgody i korzysta z płatnego API skonfigurowanego jak w MVP 5. Oprócz kontekstu treningowego wysyła zatwierdzoną strategię, poprzedni szkic i uwagi, bez historii czatu.

Sprawdź ocenę startów, bloki, kryteria przejścia i terminy testów. Przy pustej historii ocena realności celu pozostaje nieznana. Nowy szkic zastępuje poprzedni, a dotychczasowa strategia pozostaje aktywna do zatwierdzenia nowej. Zatwierdzona wersja trafia do kontekstu kolejnych rozmów. Zmiany profilu, celów lub stref mogą wymagać ponownej oceny. Aplikacja nie wpisuje jeszcze jednostek do kalendarza na podstawie strategii. Wersje pozostają w bazie także po usunięciu historii czatu.

Plik HTML pokazuje fikcyjny sezon. Działa bez połączenia z modelem i bez trwałego zapisu.

## MVP 7 • Plan tygodnia

Po wykonaniu migracji 0018 i zatwierdzeniu aktualnej strategii przejdź do zakładki Plan tygodnia. Wybierz bieżący lub następny tydzień, zapisz dostępność w profilu, dopisz jednorazowe uwagi i zaznacz zgodę na wywołanie API OpenAI. Dane do zapytania obejmują profil, strategię, realizację ostatnich 28 dni (w tym cztery kroczące siedmiodniowe podsumowania według dyscyplin), ostatnie raporty, aktualne wpisy w kalendarzu, wcześniejsze zatwierdzone uzasadnienia tygodni i poprzedni szkic. Nie jest wysyłana historia czatu. Uwagi do konkretnego planu nie zmieniają automatycznie profilu.

Model dobiera jednostki kolarskie, siłowe i mobilnościowe, objętość, priorytet, układ dni, cele, sposób wykonania i kryteria korekty. System niezależnie weryfikuje pełną listę dat, dostępność, sumę czasów, zgodność struktury interwałów, zakresy intensywności i kadencji. Moc i tętno w procentach są dozwolone tylko przy jednoznacznym progu dla danej konfiguracji indoor/outdoor. Jeśli istnieje więcej niż jeden profil kolarski w tym środowisku, model korzysta z RPE do czasu dopracowania wyboru konkretnego sprzętu. Zakres w watach/bpm jest obliczany z zapisanego progu, nie zgadywany przez model. RPE całej sesji i RPE odcinków są osobnymi celami.

Szkic można odrzucić, zmienić przez ponowne wygenerowanie lub zatwierdzić. Zatwierdzenie zapisuje cały zestaw w jednej transakcji i zachowuje uzasadnienie oraz powiązanie ze szkicem. Wcześniejsze wpisy pozostają bez zmian, a ich czas jest odejmowany od dostępności. Dni wykonanych treningów, startów, dni minione, dni poza strategią i wpisy o nieznanym czasie są chronione przed dodawaniem nowych ćwiczeń. Dni bez nowych jednostek mogą oznaczać odpoczynek. Nie jest narzucana godzina treningu; lokalne południe służy wyłącznie do technicznego zapisu daty. Zmiana kontekstu lub kalendarza unieważnia szkic i wymaga ponownego generowania. Po zatwierdzeniu jednostki można edytować ręcznie w kalendarzu. Automatyczna rewizja już zaplanowanych jednostek i wysyłka do Intervals.icu są kolejnymi etapami.

Aplikacja pozostaje prywatną wersją rozwojową bez logowania. Nie udostępniaj portów publicznie. Demo HTML pokazuje fikcyjne dane, zatwierdza plan do lokalnego podglądu kalendarza i przechowuje stan do odświeżenia. Model nie jest wywoływany w demo. Nie ma jeszcze automatycznych zmian na podstawie wellness ani oceny jakości wszystkich typów interwałów.

## MVP 8 • Korekta i wiedza trenera

Migracja 0019 dodaje wersjonowane decyzje o korektach oraz wspólny katalog literatury. W dzienniku pojawi się informacja o sygnałach do analizy z ostatnich siedmiu dni (RPE powyżej zapisanej górnej granicy, nogi 4–5/5, czas odbiegający o ponad 10%, kluczowe wpisy bez dopasowania). Są to proste progi przesiewowe, nie diagnoza ani dowód złej adaptacji. Brak dopasowania może wynikać z braku importu. Po synchronizacji lub zapisaniu raportu licznik jest odświeżany. W zakładce Korekta trener analizuje historię, bieżące jednostki, dostępność, strategię, raporty i swobodne uwagi. Wywołanie płatnego modelu nadal wymaga zgody, a każda zmiana planu osobnej akceptacji. Możliwe jest zachowanie, zastąpienie lub usunięcie lokalnej przyszłej jednostki, w tym przesunięcie jej w obrębie bieżącego tygodnia. Dni wykonanych treningów, startów, minione i wpisy połączone z aktywnościami, zewnętrzne oraz przypisane do konfiguracji sprzętu pozostają chronione. Usunięcie po zatwierdzeniu usuwa przyszły wpis z kalendarza; poprzednia treść oraz uzasadnienie pozostają w zapisie decyzji. Przy zmianie danych szkic nie zostanie przyjęty. Wersja nie zawiera automatycznej zmiany planu bez zatwierdzenia ani eksportu do Intervals.icu.

### Wiedza
Katalog zawiera sprawdzone konsensusy i przeglądy (sprawdzono bibliografię i dostępne streszczenia / tekst konsensusu 29.12.2026), z linkami do źródła. Publiczna wyszukiwarka Europe PMC jest odpytywana przez backend przy pierwszym użyciu modelu oraz po siedmiu dniach od ostatniego sprawdzenia podczas kolejnego użycia. Po błędzie ponowienie podczas użycia po dniu, a ręczne sprawdzenie w zakładce Wiedza po 15 minutach. Nie działa w tle przy wyłączonej lub nieużywanej aplikacji. Ustawienie RESEARCH_ENABLED=false wyłącza pobieranie; katalog lokalny pozostaje. Zapytania do Europe PMC obejmują stałe tematy (HEAT, regeneracja, siła i wytrzymałość), zakres dat oraz typ publikacji; nie zawierają danych zawodnika. Przesiew odrzuca m.in. preprinty, niepasujące typy, wycofane publikacje według zwróconych metadanych i pozycje bez streszczenia. Nie zastępuje niezależnej oceny pełnego tekstu. Problemy z siecią nie blokują korzystania z zapisanej wiedzy; widoczna jest data i status ostatniego sprawdzenia. W zapytaniu do modelu wysyłany jest katalog wraz z kontekstem zawodnika. Przesiane streszczenia pozostają uzupełnieniem, nie mogą automatycznie nadpisywać zasad bezpieczeństwa. Identyfikatory źródeł w planie i korekcie są sprawdzane i linkowane przez backend.

### HEAT
Przy przygotowaniu tygodnia lub korekty można potwierdzić gotowość do ewentualnego treningu cieplnego. Model ma rozważyć adekwatność do celu, warunków startu oraz reakcji na obciążenie. Na tym etapie wyłącznie kontrolowana ekspozycja w ramach łatwej jazdy, z kategoryzacją HEAT, czasem w obrębie jednostki, celem, monitoringiem i warunkami przerwania. Aplikacja stosuje zachowawcze ograniczenia techniczne (np. brak intensywnych interwałów, do 60 minut ekspozycji) jako zasady tej wersji, nie uniwersalny protokół medyczny. Nie narzuca docelowej temperatury ciała, odwodnienia ani biernego przegrzewania. Bez potwierdzenia gotowości nie ma możliwości wygenerowania oznaczonej sesji HEAT. Demo pokazuje fikcyjną oznaczoną sesję.


## MVP 9 • Jakość treningu i durability

W Dzienniku wybierz wykonaną jazdę i sekcję „Jakość treningu”. Import 30 dni
z parametrem include_quality=true próbuje uzupełnić maksymalnie trzy brakujące
lub nieaktualne analizy wśród 30 najnowszych sesji z ostatnich 30 dni. Starsze
można pobierać z raportu. Błąd pobrania nie unieważnia importu podstawowych
danych. GET /v1/sessions/{id} zwraca quality bez wywołania sieciowego;
POST /v1/sessions/{id}/quality?athlete_id=UUID odświeża wynik. Opcjonalne
offset_s potwierdza rozkład czasu od początku zapisu, reset_alignment=true
usuwa potwierdzenie. Podaj offset tylko jeśli wszystkie fazy były zgodne
z planem (brak dodatkowych przerw, bez rozbieżnych czasów). Nie jest to
automatyczne dopasowanie okrążeń. Bez potwierdzenia wynik jest orientacyjny.

- Intervals.icu: GET /api/v1/activity/{id}/streams.json z types=time,watts,heartrate,cadence.
  Jedna oś czasu z jednego zapisu; pierwszeństwo ma źródło wybrane dla mocy,
  potem HR i źródło główne. Nie składa się próbek różnych rejestratorów.
  Jeśli wybrany zapis nie zawiera kanału, ten kanał pozostaje niedostępny.
- Próbki mają jawny czas w pełnych sekundach od startu zapisu. Nie interpolujemy
  luk, nie utożsamiamy braku z zerem, odrzucamy niezgodne długości kanałów
  i niepoprawne timestampy. Zapis maksymalnie 7 dni.
- Powtórzenia: średnia i odsetek ważnych próbek w zakresie z pokryciem ≥90%.
  Brak zgodnego źródła lub progu oznacza brak oceny celu; HR w pracy krótszej
  niż 5 min jest opisowe. Próg planu i wykonania musi być zgodny, jeśli został
  zapisany. Brak danych nie jest niepowodzeniem.
- Decoupling: EF = średnia moc / średnie tętno z par w tym samym czasie.
  Wynik = (EF1−EF2)/EF1 × 100%, dodatni to spadek W/bpm. Przynajmniej 60 min
  zapisu, pomijamy 10 min na obu krańcach, dwie równe połowy, każda ≥90% par,
  CV mocy ≤20%, zera mocy ≤5%, różnica średniej mocy ≤10%; wykluczamy oznaczone
  HEAT i interwały. Są to konserwatywne filtry projektu, nie progi kliniczne
  ani uniwersalne normy formy. Brak informacji o temperaturze i żywieniu.
- Durability: najlepsze pełne okna 5 i 20 min z pierwszej i ostatniej 1/3
  zapisu ≥90 min. Raport podaje stosunek późnej do wczesnej mocy i zmierzoną
  pracę mechaniczną (kJ = suma W × sekundy / 1000) przed późnym oknem.
  Luki w pomiarze pracy oznaczają dolną granicę. To obserwacje z treningu,
  nie test maksymalny ani protokół UDT-26. Nie przeliczamy na kJ/kg przy braku
  potwierdzonej masy z dnia sesji.
- Porównania: maks. pięć wcześniejszych wyników z 90 dni o znanej tej samej
  konfiguracji, tym samym źródle i środowisku, typie steady, bez HEAT, z czasem
  ±15% i średnią mocą połówek ±10%. Wyłącznie kandydaci do interpretacji,
  warunki i wykonany cel mogą się różnić.
- Trener, plany tygodniowe i korekty otrzymują aktualne kompaktowe wyniki bez
  surowych przebiegów i identyfikatorów aktywności. Po zmianie planu, setupu,
  źródeł lub odniesienia wynik staje się nieaktualny. Potwierdzone odcinki
  z oceną mocy poza celem generują sygnał do rozmowy, a nie automatyczną korektę.
- Migracja 0020 tworzy session_quality z jednym wynikiem na sesję kanoniczną.
  Cofnięcie migracji usuwa wyniki. Przebiegi pobierane są tylko do obliczeń
  i nie są zapisywane. Zachowana autonomia zawodnika przy zmianie obciążeń i FTP.
- Podgląd HTML korzysta z syntetycznych próbek. Integrację z kontem zawodnika
  i dostępność kanałów zweryfikuj po konfiguracji rzeczywistego klucza.

Podstawy metody i dokumentacja:
- Intervals.icu API, potwierdzenie endpointu: https://forum.intervals.icu/t/access-activities-streams-via-api/101065
- Maunder i wsp. (2021), *The Importance of 'Durability' in the Physiological Profiling of Endurance Athletes*: https://pubmed.ncbi.nlm.nih.gov/33886100/
- Mateo-March i wsp. (2025), *Reliability of the durability concept in professional cyclists: a field-based study*: https://pubmed.ncbi.nlm.nih.gov/40373793/

## MVP 10 • Testy i progres

Migracja 0021 rozszerza istniejące testy wydolnościowe. W widoku „Testy i progres”
wybierz protokół, datę, masę z dnia testu, dyscyplinę, środowisko i opcjonalnie
konfigurację roweru. Dla każdej obserwacji wskaż rzeczywisty miernik mocy,
nie rejestrator. Można zapisać maksymalnie trzy mierniki w ramach jednego testu.
Potwierdź wykonanie protokołu, źródło i warunki. Testy można wprowadzić ręcznie
lub obliczyć z zapisu zaimportowanej sesji Intervals.icu, osobno wskazując źródło
aktywności i rzeczywiste początki faz w sekundach od początku zapisu. Nie jest
to automatyczne rozpoznanie okrążeń; nie zgadujemy brakujących danych. Obliczenie
z przebiegu wymaga pełnych ważnych próbek w analizowanych przedziałach, bez
interpolacji. Nie przechowujemy surowych przebiegów.

- FTP20: średnia z dokładnego odcinka 20 min; szacunek FTP = 0,95 × P20 tylko
  przy potwierdzonym standardowym protokole, porównywalnych warunkach i bez
  HEAT. Jest to wskaźnik zależny od protokołu i indywidualnej relacji do progu,
  a nie zmierzony próg fizjologiczny.
- UDT-26: protokół projektu (praca wstępna 26 kJ/kg, faza 5 min, przerwa,
  faza 20 min). Przy 75 kg celem jest 1950 kJ. Rejestrujemy rzeczywistą pracę
  mechaniczną, czas, przerwę, moc 5 i 20 min w W oraz W/kg. Tolerancja pracy
  wstępnej ±5% to parametr porównania w aplikacji, nie norma naukowa. Nie
  przeliczamy wyników UDT-26 na FTP. Wyniki bez potwierdzonych warunków
  pozostają opisowe. Porównania UDT dodatkowo wymagają czasu pracy ±10%,
  rzeczywistej pracy względnej ±5% i przerwy ±60 s; miernik, dyscyplina,
  środowisko, konfiguracja, protokół i metoda pomiaru muszą być zgodne.
- Osobno prowadzimy historię i proponowane FTP dla każdego miernika oraz
  środowiska. W profilu można wskazać preferowany miernik i dyscyplinę
  osobno dla indoor/outdoor. Przy niejednoznacznym progu plan wykorzystuje
  RPE, nie zamienia progów między miernikami. Zmiana FTP wymaga jawnego
  zatwierdzenia, obowiązuje od tej chwili, nie zmienia historii, progów HR
  ani wcześniej zapisanych celów treningowych. Ręczne strefy mocy wymagają
  odrębnego przeglądu i blokują automatyczną propozycję do przyjęcia.
  Nowszy niekompletny test blokuje starszą propozycję; powtórzony import jest
  idempotentny. Błędny test można wycofać i zapisać poprawny, zachowując ślad
  audytu; wycofanie jest blokowane, jeśli zatwierdzono powiązaną zmianę FTP.
- Trener otrzymuje kompaktowe wyniki, porównania, blok sezonu i sygnały do
  rozważenia testu. Progi przeglądu (FTP20 42 dni, UDT-26 56 dni) to ustawienia
  projektu, a nie obowiązkowy kalendarz testów. Trener powinien dobrać termin
  albo odroczyć test zależnie od celu, gotowości, nadchodzącego startu i obciążeń.
  Nie planuje maksymalnego testu w połączeniu z HEAT. Nie zapisuje zmian FTP
  bez decyzji zawodnika. Zalecenie UDT-26 w planie ma opis faz, ale nie jest
  jeszcze automatycznie eksportowanym wielofazowym plikiem treningowym.
- Podgląd HTML to fikcyjne dane i lokalna symulacja procesu. Nie wywołuje
  OpenAI, Intervals.icu ani nie zapisuje danych na serwerze. Własne wyniki
  zapisuje zintegrowany backend. Wymaga prywatnej instalacji i rzeczywistych
  połączeń; nie publikuj portów. Przed aktualizacją zrób kopię bazy.
  Cofnięcie 0021 usuwa metadane wycofania i klucze idempotencji.

Podstawy interpretacji:
- Maunder i wsp. (2021), https://pubmed.ncbi.nlm.nih.gov/33886100/
- Katalog „Wiedza” zawiera również pozycje dotyczące powtarzalności testu
  FTP20 i ograniczeń relacji FTP do progów fizjologicznych.

## MVP 11 • Dzisiaj — wspólny proces trenera

Ekran startowy korzysta z GET /v1/workflow. Serwer odczytuje te same dane,
reguły przygotowania i odciski kontekstu co istniejące moduły. Nie generuje
odpowiedzi AI ani nie odpyta Intervals.icu podczas ładowania widoku. Wskazuje
następny krok: import, profil, sezon, aktualny/następny tydzień, odczucia
po ważnej sesji, test lub korektę. Wyróżnia szkice, nieaktualne decyzje i
zatwierdzony stan. 48 godzin to techniczny próg aktualności importu, nie
norma gotowości do wysiłku. Brak danych nie jest równoznaczny z odpoczynkiem
ani pominięciem.

### Wspólny cykl

1. Ustaw własny profil, cele oraz dostępność. Zaimportuj treningi z Intervals.icu.
2. Przygotuj i zaakceptuj strategię sezonu. Zatwierdź tydzień w osobnym kroku.
   Treningi trafiają do lokalnego kalendarza; nie są wysyłane do Intervals.icu.
3. Po wykonaniu wybierz Importuj 30 dni. Import, dopasowanie i analiza podstawowa
   zapisują się atomowo; analiza szczegółowa jest uzupełniana osobno i ma
   odrębny status. Powtórzenie importu nie tworzy duplikatów. Jeden fizyczny
   trening z wieloma źródłami nie może podwoić czasu. Niejednoznaczne historyczne
   dopasowania są widoczne jako wymagające wyjaśnienia, nie podwójna realizacja.
4. Kliknij sesję z ekranu Dzisiaj. Jeżeli potrzebne, dodaj raport tekstowy,
   RPE i odczucia nóg. Nie ma obowiązku raportowania codziennego. Raport
   zawsze trafia do kolejnych zapytań modelu w zakresie aktualnego kontekstu.
5. „Omów tę sesję z trenerem” przygotowuje pytanie. Można je zmienić przed
   wysłaniem. Z odpowiedzi wybierz Korekta, Bieżący tydzień lub Następny
   tydzień. Ograniczony do 1500 znaków fragment rozmowy trafia do edytowalnych
   uwag (nie jest to automatyczna akceptacja odpowiedzi). Jeżeli uwagi już
   istnieją, można jawnie zdecydować o zastąpieniu. Wygenerowanie propozycji
   wymaga zgody, niezależnej od rozmowy. Odrzucone wpisy nie są przenoszone
   z interfejsu. Krótkie obserwacje nie unieważniają nowej zatwierdzonej
   strategii; zmiany celów, dostępności, trwałych ograniczeń lub stref tak.
   Strategie z wcześniejszych wersji zachowują ostrożną kontrolę rewizji.
6. Korekta zmienia wyłącznie dopuszczalne zaplanowane sesje po akceptacji.
   Po zatwierdzeniu zapisujemy podpis rozpatrzonego kontekstu w istniejącym
   rekordzie decyzji. Widoczne poprzednie sygnały nie wymagają automatycznie
   następnej korekty. Nowy raport, wynik, zmiana profilu, kalendarza lub zestawu
   sygnałów może ponownie otworzyć potrzebę przeglądu.
7. Testy FTP20/UDT-26, profile źródeł i HEAT pozostają częścią kontekstu.
   Przy nowym FTP konieczna jest jawna decyzja dla konkretnego miernika;
   wcześniejsze jednostki zachowują zapisane odniesienia. Baza wiedzy
   odświeża się według reguł MVP 8, przy użyciu modelu lub na żądanie.
   Nie uruchamiamy bez zgody zapytań płatnych ani mechanizmu automatycznej zmiany.

### Prywatna instalacja / GitHub Codespaces

Przenieś kod na osobną gałąź i uruchom CI. Sprawdź najpierw wszelkie
niezapisane zmiany w Codespace. Patch jest zbiorczy względem bazy 7abbb418,
nie nakładaj go ponownie na MVP 1–10. ZIP to komplet kodu bez sekretów.
Przed migracją zrób kopię bazy. W środowisku obsługującym Docker Compose:

```bash
cp -n .env.example .env
# Edytuj .env w prywatnym Codespace. Nie commituj kluczy.
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8000/ready
```

- INTERVALS_API_KEY i INTERVALS_ATHLETE_ID (0 — konto powiązane z kluczem)
  ustaw wyłącznie w backendzie. Jeżeli istnieje tylko jeden lokalny profil,
  może użyć konta. Jeżeli istnieje więcej profili, ustaw
  INTERVALS_LOCAL_ATHLETE_ID na właściwy lokalny UUID, widoczny w szczegółach
  konfiguracji na ekranie Dzisiaj. Nie kopiuj danych jednej osoby do innych
  profili. Ustawienie dotyczy także odczytu przebiegów. Nie zastępuje logowania.
- OPENAI_API_KEY i OPENAI_MODEL to odrębna konfiguracja API OpenAI, nie
  subskrypcja ChatGPT. Wprowadź klucz tylko w backendzie. Status informuje
  o konfiguracji, nie gwarantuje prawidłowej autoryzacji lub dostępnych środków.
- API /health bada proces; /ready wymaga dostępnej bazy i migracji
  0021_test_lab_capture. MVP 11 nie tworzy nowej tabeli. Docker uruchamia
  Alembic przed API. W CI po migracji pełny smoke jest powtarzany na PostgreSQL
  z kontrolowanymi odpowiedziami usług; żaden test nie wymaga realnego klucza.
- Otwórz port 3000 w **prywatnej** widoczności Codespaces. Nie publikuj
  aplikacji, API ani bazy. Na tym etapie nie ma uwierzytelniania aplikacyjnego
  ani izolacji wielu użytkowników. Nie jest to wdrożenie publiczne.
- Weryfikacja rzeczywistych usług po skonfigurowaniu: załóż/wybierz profil,
  zaimportuj 30 dni, zweryfikuj dopasowanie i dane źródłowe, a potem wyślij
  jedno rzeczywiste pytanie do trenera za zgodą na płatne wywołanie.
  Sprawdź, czy status importu i historia rozmowy się zmieniły. W przypadku
  błędu sprawdź stan i logi przed ponowieniem. Demo HTML nie ma dostępu
  do sieci ani właściwej bazy; akceptacje są demonstracyjne do odświeżenia.
  Przed samodzielnym publicznym wdrożeniem wymagane jest logowanie,
  autoryzacja, backup i przegląd bezpieczeństwa. Brak automatycznego eksportu
  do Intervals.icu, synchronizacji w tle i osobnego importu danych wellness.
