# ADTsunami

[English](README.md) | Polski

[![CI](https://github.com/OpenWave-AppWave/ADTsunami/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenWave-AppWave/ADTsunami/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/OpenWave-AppWave/ADTsunami)](LICENSE)

ADTsunami to otwartoźródłowy panel do analizy i prowadzenia reklam Meta Ads (Facebook i Instagram) dla małego
zespołu, uruchamiany na własnym serwerze. Konta reklamowe podłączasz raz. Potem ADTsunami aktualizuje wyniki
kampanii, zbiera leady z formularzy Meta i w jednym miejscu pokazuje, ile naprawdę kosztował każdy lead i każdy
pozyskany klient. Zmiany w kampaniach wchodzą dopiero po potwierdzeniu przez członka zespołu.

Należy do pakietu aplikacji Ocean i korzysta ze wspólnego systemu wyglądu Ocean (Sea Glass).

## Co robi

**Konta reklamowe i wyniki**
- Konta reklamowe podłączasz natywnie, przez własną aplikację Meta, albo przez [Zernio](https://zernio.com) (konta
  firmowe w portfolio biznesowym i konta prywatne). Kilka połączeń może działać jednocześnie.
- Co godzinę worker synchronizuje każde śledzone konto: wydatki, wyświetlenia, kliknięcia, wyniki, CPL i więcej dla
  każdej kampanii, zestawu reklam i reklamy. Przez Zernio webhooki zgłaszają zmiany statusu i rozłączenia w kilka
  sekund.
- Podgląd reklam: galeria kreacji dla konta, strona każdej reklamy z odtwarzaniem wideo i podgląd od samej Meta.

**Leady (mini-CRM do pierwszego kontaktu)**
- Leady z formularzy Meta przychodzą przez Zernio w kilka sekund albo przez połączenie natywne.
- Etapy: nowy, skontaktowany, spotkanie umówione, nie przyszedł, zakwalifikowany, wygrany, nieosiągalny,
  odrzucony, przegrany. Każdy lead ma właściciela, notatki, dziennik kontaktów, kolejny kontakt i znacznik „w CRM”.
  Leady eksportujesz do CSV.
- Czas reakcji: czas do pierwszego kontaktu oraz alerty o nowych leadach i zaplanowanych kontaktach e-mailem i na Slacku.
- Umówione spotkania z przypomnieniem przed terminem i pytaniem „czy spotkanie się odbyło?” po nim.
- Trolle i zgłoszenia testowe: „Nie licz do statystyk” na leadzie albo na kilku naraz na liście. Taki lead znika ze
  statystyk, ocen reklam, alertów i decyzji menedżera AI i o niczym nie przypomina. Zostaje na liście z oznaczeniem i
  wraca jednym kliknięciem.
- Nagrania rozmów: do leada wgrywasz rozmowę (audio albo wideo, do 1 GB i 2 godzin) i dostajesz transkrypcję z podziałem na
  rozmówców oraz podsumowanie z ustaleniami i następnymi krokami, przez [OpenRouter](https://openrouter.ai).
- Usunięcie leada kasuje jego dane osobowe, a zostawia daty, etap i wartość na potrzeby statystyk.

**Analiza**
- Pulpit: najważniejsze liczby, trend dzienny, leady czekające na kontakt, najlepsze i najsłabsze reklamy, alerty i
  stan synchronizacji.
- Analiza: jedno konto reklamowe w porównaniu z poprzednim okresem. Jedno zdanie mówi, czy jest lepiej czy gorzej, dalej
  są kampanie, które zmieniły liczbę i koszt leadów (ich części sumują się do zmiany konta), to, co wymaga uwagi, lejek,
  najlepsze i najsłabsze reklamy oraz miejsca, wiek i płeć. Druga karta pokazuje wszystkie reklamy, zestawy i kampanie z
  filtrami, werdyktami i widokami zapisanymi dla zespołu.
- Raporty PDF: z Analizy robisz raport dla klienta albo dla zespołu, po polsku albo po angielsku. „Raport PDF” zapamiętuje
  liczby z okresu w szkicu, Ty dopisujesz komentarz (AI może napisać szkic), zatwierdzasz i pobierasz plik. W wersji dla
  klienta nie ma werdyktów, maks. CPL, celów ani niczego o osobach. Każda zmiana cofa zatwierdzenie. Plik znika po 7
  dniach, a raport zostaje i można go zrobić ponownie z tych samych liczb. Logo zespołu (PNG albo JPEG) i kolor
  ustawiasz raz w Integracje → Raporty PDF.
- Statystyki: CPL, koszt zakwalifikowanego leada, koszt spotkania, CAC, ROAS, lejek leadów i podziały. Koszty liczymy
  tylko z kampanii na leady. Konto, któremu brakuje danych z części dni, pomijamy i podajemy jego nazwę.
- Porównanie: dwie kampanie, zestawy reklam albo reklamy obok siebie, w jednym okresie albo każda w swoim, z testem,
  czy różnica jest prawdziwa. Wynik eksportujesz do CSV i udostępniasz linkiem.
- Zwycięzcy i zmęczenie kreacji: reklamy z kosztem wyraźnie niższym niż średnia konta i zmęczone kreacje do
  odświeżenia.
- Alerty i raporty: reguły typu „CPL powyżej X” albo „koszt spotkania powyżej X”, wysyłane e-mailem i na Slacka, oraz
  podsumowania dzienne albo tygodniowe.

**Zarządzanie kampaniami**
- Jeden widok konta reklamowego: kampanie, w kampanii zestawy reklam, w zestawie reklamy, każde z włącznikiem,
  budżetem, wynikami i werdyktem, jako tabela albo karty z kreacjami. Statystyki wybierasz sam, w tym zasięg,
  częstotliwość, unikalne kliknięcia wychodzące, zakupy oraz ROAS według Meta i z wygranych leadów. Główne liczby
  pokazują zmianę względem poprzedniego okresu. Naraz można wstrzymać albo wznowić do 20 pozycji.
- Przy kampanii ustawiasz maksymalny koszt leada: wartość klienta albo zysk brutto × % budżetu na marketing × konwersja
  leada na klienta. Widać go obok kosztu leada, według niego oceniamy tę kampanię w werdyktach i w menedżerze AI, a po
  jego przekroczeniu zespół może dostać powiadomienie.
- Edytujesz nazwę, daty, strategię stawek, odbiorców i umiejscowienia, duplikujesz kampanię, zestaw reklam albo
  reklamę (kopia startuje wstrzymana), a archiwizujesz albo usuwasz po wpisaniu nazwy.
- W reklamie zmieniasz teksty, przycisk, link, formularz, zdjęcie (wygenerowany obraz albo własne) i film, a obok
  widzisz podgląd. Zanim cokolwiek trafi do Meta, porównujesz starą i nową wersję.
- Formularze: wszystkie formularze błyskawiczne Twoich stron i leady z nich. Nowy zbudujesz z pomocą AI albo
  samodzielnie, z podglądem na żywo: wstęp, dane kontaktowe, własne pytania, zgody i podziękowanie. Istniejący poprawisz
  jako kopię albo zarchiwizujesz.
- Wstrzymujesz i wznawiasz kampanie, zestawy reklam i reklamy oraz zmieniasz budżety. Przed każdą zmianą widać
  aktualny podgląd z Meta. Zmiana wymaga potwierdzenia członka zespołu i trafia do historii zmian.
- O kampanię zapytasz AI własnymi słowami: „Zapytaj AI” jest na stronie kampanii, w menu ⋯ jej wiersza w **Kampaniach**,
  tam też nad listą jej zestawów reklam i reklam oraz w analizie otwartej na jednej kampanii. Claude Opus 5.6 (albo inny
  model, który wybierzesz) dostaje wyniki z aplikacji za 7, 30 lub 90 dni, budżety, ostatnie zmiany, teksty reklam i obrazy
  4 reklam z największymi wydatkami. Odpowiedź pojawia się słowo po słowie i powstaje dalej, gdy wyjdziesz ze strony. Pod
  nią widać koszt, okres i godzinę danych.
- AI niczego nie zmienia. Przycisk pod odpowiedzią (wstrzymanie, zmiana budżetu) otwiera zwykłe pytanie o potwierdzenie z
  aktualnym podglądem. Rozmowy widzi cały zespół: można do nich wrócić albo je usunąć.
- Reklamę, którą wstrzymuje też zestaw reklam albo kampania, włączysz jednym przyciskiem. Okno pokazuje budżety i inne
  reklamy, które przez to ruszą, a kampania włącza się na końcu.

**Menedżer AI**
- Jeden codzienny plan dla wszystkich kont, od największych pieniędzy: które reklamy i całe zestawy wstrzymać, gdzie
  zwiększyć albo zmniejszyć budżet, którą gotową reklamę włączyć w miejsce zmęczonej, które reklamy odrzuciła Meta, co
  przetestować w tym tygodniu i kiedy problemem jest obsługa leadów, a nie reklamy. Każda propozycja mówi dlaczego i
  czego się spodziewać. Liczby liczy kod względem docelowego kosztu leada, a dopóki go nie ustawisz, względem średniej
  konta z 30 dni; AI (Runware albo OpenRouter, model do wyboru) tylko wyjaśnia i ustala fokus dnia.
- Propozycję stosujesz przez zwykły podgląd i potwierdzenie. Opcjonalny autopilot dla
  wybranego konta wstrzymuje przegrane reklamy i zmienia istniejące budżety w twardych limitach (krok, odstęp, liczba
  zmian dziennie, limit wydatków dziennych i tygodniowych), z wyłącznikiem i powiadomieniem o każdej zmianie. Budżet
  podnosi tylko wtedy, gdy może odczytać wszystkie aktywne budżety dzienne konta.
- Dziennik testów A/B (jeden test tygodniowo) i audyt oferty według równania wartości. Z zapisanej oferty jednym
  kliknięciem zrobisz reklamę.

**Nowa reklama**
- Od opisu oferty do gotowej reklamy w pięciu krótkich krokach: oferta, tekst, obraz, budżet, podsumowanie.
  Każdy krok się zapisuje, więc możesz przerwać i wrócić.
- Wybierasz, co ma dać reklama: leady z formularza, wejścia na stronę, sprzedaż na stronie (liczoną przez Twój piksel
  Meta) albo wiadomości w Messengerze, na Instagramie lub w WhatsAppie, z powitaniem i gotowymi pytaniami.
- AI pisze trzy teksty do wyboru (dla leadów też formularz błyskawiczny), z samej oferty albo na wzór Twojej zwycięskiej reklamy.
  Obrazy pochodzą z [Runware](https://runware.ai), w ramach ustawionego przez Ciebie miesięcznego budżetu; możesz też
  użyć własnego zdjęcia lub filmu (MP4 albo MOV, do 200 MB i 4 minut) albo obrazu z innej reklamy.
- Tekst możesz też zawsze napisać samodzielnie. Zostaje do wyboru także wtedy, gdy poprosisz AI o kilka wersji obok niego.
- Widzisz słowa w chwili, gdy AI je pisze. Gotowy tekst możesz wybrać i poprawić, gdy pozostałe jeszcze powstają, a wyjście
  ze strony niczego nie przerywa: lista reklam pokaże, kiedy teksty będą gotowe.
- „Uzupełnij z AI” opisze szczegóły oferty za Ciebie. To, co wpiszesz lub poprawisz, zostaje bez zmian.
- To, co piszesz, zapisuje się samo. Gdy dwie osoby zmienią to samo pole, aplikacja zapyta, czyje słowa mają zostać.
- Strona, odbiorcy, formularz i budżet dzienny są już wypełnione na podstawie ostatniej kampanii i celu leadów.
- Kolejną reklamę do zestawu robisz na jednym ekranie, otwieranym z widoku kampanii. Wpisz tekst i nagłówek, dodaj obraz
  i utwórz ją, albo napisz w dwóch zdaniach, co reklamujesz, a AI wypełni puste pola. Strona, formularz, przycisk i adres
  są już wzięte z najnowszej reklamy zestawu. Reklama dzieli z zestawem budżet, odbiorców i daty.
- „Inna wersja” pokazuje po kolei teksty, które AI już napisało, bez opłat; Twoje własne zostają wśród nich. Nowe zamawia osobny przycisk z ceną.
- Parametry śledzenia (UTM) w reklamach prowadzących na stronę: typowy zestaw jednym kliknięciem albo własne, a przed
  utworzeniem reklamy widzisz cały adres.
- Zestaw do kampanii dodasz prosto z widoku kampanii.
- Kampanii o innym celu niż leady nie oceniamy po koszcie leada: nie mają werdyktu ani propozycji wstrzymania.
- Reklama powstaje w Meta wstrzymana. Nie wydaje pieniędzy, dopóki jej nie włączysz.

**Inspiracje i konkurencja**
- Szukaj w Bibliotece reklam Meta po słowach albo po stronie firmy: co reklama pokazuje i mówi, dokąd prowadzi, od ilu dni
  działa i ile osób w UE zobaczyło ją choć raz. Są tam tylko reklamy wyświetlane w UE lub Wielkiej Brytanii, przez rok od
  zakończenia. Nikt nie widzi cudzych wydatków ani leadów; długo działająca reklama to wskazówka, a nie dowód.
- Obserwuj do 50 stron. Aplikacja czyta je raz dziennie i pokazuje, które reklamy są nowe, które się zakończyły i które
  działają ponad 30 dni. Nowości przychodzą w jednym e-mailu dziennie, a jeśli zespół chce, także na Slacka.
- Zapisuj reklamy z notatką dla całego zespołu. Zapisana reklama zostaje, gdy zniknie z biblioteki Meta.
- „Rozłóż pomysł”: AI nazywa zaczep, obietnicę, dowód i to, co warto przejąć. Własną reklamę zaczniesz od tego jednym
  kliknięciem. Cudzy obraz nie trafia do Twojej. Tekst, który powtarza 7 słów z rzędu, powstaje jeszcze raz; jeśli nadal
  powtarza, fragment jest oznaczony i potwierdzasz go przed utworzeniem reklamy.

**Zespół**
- Logowanie e-mailem i hasłem, zaproszenia, reset hasła e-mailem, hasła tymczasowe, dezaktywacja i dziennik zdarzeń.
  Interfejs jest po polsku i po angielsku.

**API i asystenci AI**
- REST API dla innych Twoich narzędzi: wyniki, analiza reklam, alerty, historia zmian i leady. Klucze mają zakresy i
  datę ważności; bez osobnej zgody klucz nie dostaje danych osobowych. Przez API można pracować na leadach, nigdy na
  kampaniach, budżetach ani ustawieniach.
- Serwer MCP dla Claude i innych asystentów. Czytają wyniki, leady, całe transkrypcje rozmów i notatki, więc możesz zapytać,
  o co pytali klienci z danej kampanii. Nazwiska i dane kontaktowe zastępują tokeny, które Twój zespół odkodowuje w panelu;
  w rozmowach część może się przedostać. Asystenci tylko czytają i niczego nie zmienią.

## Jak to działa

```mermaid
flowchart LR
    browser["Przeglądarka"] --> web["web<br/>Next.js"]
    web --> db[("PostgreSQL")]
    web --> files[("wolumen recordings")]
    worker["worker<br/>zadania pg-boss"] --> db
    worker --> files
    web --> apis["Meta Graph API<br/>Zernio<br/>Runware<br/>OpenRouter"]
    worker --> apis
    zernio["Webhooki Zernio"] --> web
    worker --> notify["E-mail (SMTP)<br/>Slack"]
```

- Jeden obraz Dockera uruchamia obie usługi: `web` (aplikację i jej API) i `worker` (synchronizacje, alerty,
  przypomnienia, podsumowania, menedżer AI, teksty i obrazy od AI, sprawdzanie filmów, transkrypcja rozmów, raporty PDF).
- Dane są w PostgreSQL. Dużych plików w nim nie ma: nagrania rozmów, własne filmy i raporty PDF leżą na wolumenie
  `recordings`, z którego korzystają obie usługi. Kontener web wykonuje migracje bazy przy starcie.
- Każde wywołanie Meta i Zernio przechodzi przez jeden moduł ze stałą listą dozwolonych adresów i zapytań. Wywołania
  zmieniające konto reklamowe są odrzucane, chyba że odpowiadają zmianie, którą członek zespołu właśnie potwierdził,
  albo zmianie autopilota konta w jego zapisanych limitach.
- Tokeny dostępu, klucze API, hasło SMTP i webhook Slacka są zapisywane zaszyfrowane kluczami `ENCRYPTION_KEYS`.
  Nigdy nie trafiają do przeglądarki ani do logów.

Stos: TypeScript, Next.js 16 (App Router), React 19, PostgreSQL 18 z Drizzle ORM, pg-boss, better-auth, next-intl,
Tailwind CSS 4 z shadcn/ui. Testy: Vitest i Playwright z axe.

## Wymagania

- Docker z Docker Compose v2. To wystarczy, żeby uruchomić ADTsunami.
- Do pracy na własnej maszynie: Node.js 24 lub nowszy (obraz używa Node 26) i pnpm 12 (`corepack enable`).
- Do podłączenia prawdziwych kont co najmniej jedno z:
  - aplikacja Meta typu Business z tokenem użytkownika systemowego,
  - konto Zernio.
- Do tekstów i obrazów od AI w nowych reklamach: konto Runware (teksty może pisać też OpenRouter).
- Do nagrań rozmów: konto OpenRouter.

## Uruchomienie lokalne

Lokalny stos uruchamia ADTsunami razem z Postgresem, testowym serwerem poczty (GreenMail) i udawanym serwerem Meta,
Zernio, Runware i Slacka. Z tego samego stosu korzystają testy. Możesz przeklikać całą aplikację bez żadnego
prawdziwego konta.

1. Sklonuj repozytorium i utwórz plik env:

   ```sh
   git clone https://github.com/OpenWave-AppWave/ADTsunami.git
   cd ADTsunami
   cp .env.example .env
   ```

2. Uzupełnij `.env`:

   ```sh
   openssl rand -hex 24                # POSTGRES_PASSWORD, wpisz go też w DATABASE_URL w miejsce <POSTGRES_PASSWORD>
   openssl rand -base64 32             # BETTER_AUTH_SECRET
   echo "k1:$(openssl rand -base64 32)"   # ENCRYPTION_KEYS
   ```

   Potem odkomentuj `COMPOSE_FILE=compose.yaml:compose.dev.yaml`.

3. Uruchom stos i utwórz pierwszego członka zespołu:

   ```sh
   docker compose up --build -d --wait
   docker compose exec web node cli.mjs create-member --email ty@example.org --name "Imię Nazwisko"
   ```

   Hasło podajesz dwa razy w terminalu. Nigdy nie przekazujesz go jako argumentu.

4. Otwórz http://localhost:3001 i zaloguj się.

| Usługa | Adres |
|---|---|
| ADTsunami | http://localhost:3001 |
| PostgreSQL | `localhost:5434` |
| GreenMail (IMAPS) | `localhost:3994` |
| Udawane API Meta, Zernio, Runware i Slacka | http://localhost:3002 |

Nie ma publicznej rejestracji. Kolejne osoby zapraszasz w zakładce **Zespół**. Żeby zaproszenia i linki do resetu
hasła szły e-mailem, ustaw **Integracje → Poczta systemowa (SMTP)**.

Przez ten serwer idą wszystkie linki do zmiany hasła. Dlatego przy zapisie podajesz swoje hasło do ADTsunami, a zespół
dostaje wiadomość o każdej zmianie przez poprzedni serwer. Gdy osoba, która zapisała lub potwierdziła serwer, straci
dostęp albo zmieni hasło, poczta systemowa stoi, dopóki ktoś aktywny nie potwierdzi serwera w Integracjach. Jeśli nikt
nie może się zalogować, utwórz osobę poleceniem `create-member` (niżej), zaloguj się na nią i potwierdź lub zmień serwer.

> [!IMPORTANT]
> Z `compose.dev.yaml` każde wywołanie Meta, Zernio, Runware i Slacka trafia do udawanego serwera. Prawdziwe konta w
> tym stosie nie działają. Nigdy nie używaj `compose.dev.yaml` na serwerze.

### Praca z prawdziwymi kontami

Bazę uruchom w Dockerze, a aplikację na swojej maszynie, z tym samym plikiem `.env`. Aplikacja łączy się wtedy z
prawdziwym API Meta, Zernio i Runware:

```sh
docker compose up -d db
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev                 # http://localhost:3001
pnpm dev:worker          # w drugim terminalu: synchronizacje, alerty, przypomnienia
pnpm cli create-member --email ty@example.org --name "Imię Nazwisko"
```

Worker potrzebuje też na Twojej maszynie ffmpeg (z ffprobe, wersja 6 lub nowsza), a web i worker folderu na pliki, w którym
możesz zapisywać: odkomentuj `RECORDINGS_DIR` w `.env`. Bez tego wgrywanie plików i raporty PDF nie zadziałają, bo domyślny
`/data/recordings` należy do kontenera.

Natywne połączenie z Meta działa na localhost. Logowanie przez Zernio i webhooki Zernio wymagają publicznego adresu
https, więc testuj je na wdrożeniu.

## Podłączanie kont

### Meta natywnie (własna aplikacja Meta)

Dla własnych kont reklamowych nie potrzebujesz weryfikacji aplikacji przez Meta.

1. W [Meta for Developers](https://developers.facebook.com/) utwórz aplikację typu **Business**. Wystarczy tryb
   deweloperski.
2. W Ustawieniach firmy dodaj użytkownika systemowego z rolą **Pracownik** i przydziel mu konta reklamowe do analizy.
3. Wygeneruj dla aplikacji token z tymi uprawnieniami:
   - `ads_read` do odczytu wyników,
   - `ads_management` do wstrzymywania, zmiany budżetów i tworzenia reklam.

   Dla leadów dodaj też `leads_retrieval`, `pages_show_list`, `pages_read_engagement` i `pages_manage_ads`,
   przydziel użytkownikowi systemowemu strony na Facebooku, z których idą reklamy leadowe, i przełącz aplikację w tryb
   Live.
4. W ustawieniach zaawansowanych aplikacji włącz **Require App Secret**.
5. W ADTsunami wejdź w **Integracje → Meta Ads** i wklej App ID, App secret i token. ADTsunami ostrzeże tydzień
   przed wygaśnięciem tokenu.

### Meta przez Zernio

Zernio łączy się przez własną aplikację Meta, więc nie potrzebujesz swojej. Po wyczerpaniu darmowego limitu Zernio
pobiera opłaty.

1. Utwórz w Zernio klucz API z prawem zapisu i zapisz go w **Integracje → Zernio**.
2. Naciśnij **Połącz konto firmowe (Business)** dla kont reklamowych w portfolio biznesowym albo **Połącz konto prywatne** dla
   kont reklamowych założonych na Twoim profilu na Facebooku. Każde logowanie to osobne połączenie.
3. Żeby przychodziły leady, strona na Facebooku musi być też podłączona w Zernio.

Na wdrożeniu z publicznym adresem https zapisanie klucza ustawia też w Zernio podpisany webhook. Rozłączenia, zmiany
statusu i nowe leady przychodzą wtedy w kilka sekund. **Integracje → Zernio → Webhooki** pokazuje stan webhooka i ma
przyciski Wyślij test, Napraw i Usuń webhooki. Do ustawienia webhooków potrzebny jest klucz właściciela albo administratora
konta Zernio.

Przez ten sam klucz działa Biblioteka reklam (**Inspiracje**), bez żadnego połączonego konta. Zernio wymaga do niej karty
zapisanej w rozliczeniach, choć same wyszukiwania są bezpłatne. ADTsunami robi ich najwyżej 40 na godzinę dla całego
zespołu, w tym 20 na odczyt obserwowanych stron. Wszyscy klienci Zernio mają u Meta wspólny limit, więc Zernio może
poprosić o przerwę wcześniej.

### Po podłączeniu

Otwórz **Konta reklamowe** i zaznacz konta, które mają się synchronizować. Tam też usuniesz konto, którego już nie
potrzebujesz.

### Runware (nowe reklamy, pytania o kampanie)

W **Integracje → Runware** zapisz klucz API Runware i miesięczny budżet w USD. Gdy budżet na dany miesiąc się
wyczerpie, generowanie się zatrzymuje.

Pytania o kampanię („Zapytaj AI”) idą przez ten sam klucz i liczą się do tego samego budżetu. Rozmowa kończy się na 2 USD,
a jedna osoba może zadać 30 pytań na godzinę. Danych leadów nie wysyłamy: e-maile, telefony, adresy, numery PESEL i
kont oraz imiona i nazwiska 5000 najnowszych leadów konta reklamowego zastępujemy w pytaniu, zanim zostanie zapisane i
wysłane. Usuwamy to, co rozpoznamy, ale nie wszystko: nieznane nam nazwisko, zdrobnienie albo NIP zostanie, więc nie
wpisuj danych klientów. Usunięcie danych leada usuwa je też z wcześniejszych rozmów. Runware nie uczy modeli na danych z API, ale jego tryb
bez przechowywania nie obejmuje Claude: pytania, wyniki i obrazy reklam mogą tam przez pewien czas zostać. Rozmowy
usuwamy 12 miesięcy po ostatnim pytaniu.

### OpenRouter (nagrania rozmów, teksty od AI)

W **Integracje → OpenRouter** zapisz klucz API OpenRouter. Bez niego nie wgrasz nagrania rozmowy. Tam też wybierzesz model do
transkrypcji i model do podsumowań oraz ustawisz miesięczny budżet w USD na teksty od AI. Transkrypcja rozmów się do niego
nie wlicza: limit na nią ustaw przy kluczu w OpenRouter.

### Klucze API

Klucz tworzysz w **Integracje → API i MCP**; widać go tylko raz. Każde zapytanie go zawiera:

```sh
curl -H "Authorization: Bearer ocn_adtsunami_…" "https://ads.example.com/api/v1/stats?currency=PLN"
```

- `GET /api/v1/openapi.json` opisuje wszystkie ścieżki (bez klucza).
- Kwoty to liczby całkowite w najmniejszej jednostce waluty według ISO 4217 (`spendMinor`; 1900,00 HUF to 190000),
  daty są w ISO i w UTC, a listy kontynuuje `nextCursor`.
- `POST` wymaga nagłówka `Idempotency-Key`: to samo zapytanie wysłane drugi raz zadziała raz. `PATCH /leads/{id}`
  wymaga odczytanej wcześniej `version`; `409` oznacza, że lead zmienił się w międzyczasie.
- `GET /ad-accounts/{id}/analysis` podaje w `basis`, z jakim kosztem leada porównuje werdykty: `target` (cel konta) albo
  `average` (średnia konta z tego okresu). Pozycja z kampanii, która ma własne maksimum, ma je w `maxCostPerLeadMinor` i to
  według niego jest oceniana; `null` oznacza, że kampania go nie ma.
- W tej samej odpowiedzi `roasLeads` to kwoty wygranych leadów (`revenueMinor`) podzielone przez wydatki, a `roasMeta` to
  zakupy, które Meta przypisała reklamom (`purchaseValueMinor`), podzielone przez wydatki. `purchases`,
  `purchaseValueMinor` i `roasMeta` mają `null`, gdy Meta nie podała w tym okresie żadnego zakupu, a także gdy nie znamy
  wszystkich dni: tych dwóch przypadków nie rozróżniamy. `outboundClicks` ma `null` tylko wtedy, gdy nie znamy wszystkich
  dni. `roasLeads` ma `null`, gdy nie znamy wszystkich dni albo leadów, gdy kampania lub reklama nie zbiera leadów do
  aplikacji, gdy żaden wygrany lead nie ma kwoty w walucie konta i gdy nie było wydatków.
- Koszty liczymy tylko z kampanii, które zbierają leady do aplikacji. `otherGoalsSpendMinor` to wydatki na wszystko inne.
- `complete` ma `false`, gdy część dni okresu nie jest zsynchronizowana. `incompleteAdAccounts` wymienia te konta, a liczby
  ich nie obejmują. Gdy nie zostaje żadne inne konto, koszty i ROAS mają `null`. `spendMinor` niezsynchronizowanego dnia
  w `GET /stats/trend` też ma `null`.
- Żeby śledzić zmiany, pytaj `GET /leads` z `updatedSince` ustawionym na minutę przed początkiem poprzedniej rundy i
  pomijaj `id` z `updatedAt`, które już masz.
- Klucz może wysłać 120 zapytań na minutę. Dezaktywacja członka, reset jego hasła e-mailem i nadanie hasła
  tymczasowego odwołują jego klucze.

### Asystenci AI (MCP)

Podaj asystentowi adres `https://<twój adres>/api/mcp`. Claude, Claude Code i ChatGPT otworzą ADTsunami, gdzie się
logujesz i wyrażasz zgodę. W Claude Code:

```sh
claude mcp add --transport http adtsunami https://ads.example.com/api/mcp
```

Potem wpisz w Claude Code `/mcp` i wybierz logowanie. Twój adres musi być publiczny i używać https; pod
zwykłym `http` asystenci łączą się tylko kluczem.

- Pytanie pojawia się przy każdym łączeniu. Asystent może tylko czytać.
- **Integracje → Połączeni asystenci** pokazuje wszystkich. Każdy członek zespołu może odłączyć dowolnego, od razu. Reset
  hasła albo dezaktywacja członka odłącza jego asystentów.
- Inni asystenci używają klucza: utwórz klucz **Dla asystenta AI (MCP)** i wysyłaj go jako `Authorization: Bearer ocn_adtsunami_…`.

- Asystent czyta wyniki, alerty i leady; transkrypcje i podsumowania nagranych rozmów, notatki i zapisane kontakty wszystkich
  leadów; pytania i odpowiedzi z **Zapytaj AI**; oraz plan Menedżera AI. Samego nagrania ani nazwy jego pliku nie dostaje
  nigdy.
- Imiona i nazwiska, e-maile, telefony, adresy, PESEL i numery kont zamieniają się w tokeny, np. `[OSOBA_7F3K2Q]`, także
  w transkrypcjach, notatkach i odpowiedziach z formularzy, a telefon, PESEL i e-mail również wtedy, gdy ktoś wypowie je
  słowami. **Odkoduj tokeny** na tej samej stronie zamienia je z powrotem.
- To nie wyłapuje wszystkiego, zwłaszcza w mowie. Może się przedostać imię lub nazwisko innej osoby, adres podany bez „ul.”,
  numer dyktowany po kawałku ze słowami drugiej osoby pomiędzy, numer konta wypowiedziany słowami oraz nick lub adres strony
  z kawałkiem nazwiska leada.
- Asystenci i klucze sprzed tej wersji też czytają rozmowy i notatki. **Integracje** mówią o tym obok nich i pokazują, ile
  rozmów każdy przeczytał w ostatnich 7 dniach.
- Klucz dla asystenta otwiera tylko `/api/mcp`, a klucz API go nie otwiera. Nie dawaj asystentowi klucza API: z nim
  zobaczy prawdziwe dane osób.
- Żeby znaleźć osobę, asystent musi podać całe imię i nazwisko, e-mail lub telefon albo token.
- Asystenci niczego nie zmieniają: ani leadów, ani kampanii, budżetów i ustawień. Klucze i asystenci, którzy we
  wcześniejszej wersji mogli proponować zmiany leadów, działają dalej, ale tylko do odczytu.
- Usunięcie danych osobowych leada kasuje jego tokeny.

### Inne aplikacje Ocean

ADTsunami może rozmawiać z Hydrophone (CRM) i MailOcean (kampanie mailowe), jeśli Twój zespół ich używa. Każdą
łączysz raz, w **Integracje → Aplikacje Ocean**: w jednej aplikacji podajesz adres drugiej i tworzysz kod, a
w drugiej wklejasz go razem z adresem pierwszej. Kod działa raz, tylko dla tego adresu, przez 15 minut.

- Obie aplikacje muszą mieć publiczny adres https. ADTsunami sprawdza, czy adres jest publiczny, i dopytuje drugą
  aplikację, zanim jej zaufa.
- Każda wiadomość jest podpisana sekretem tego połączenia. Sekrety są zapisane w postaci zaszyfrowanej i znikają po
  rozłączeniu.
- Nic nie wychodzi samo: lead trafia do innej aplikacji dopiero, gdy ktoś go wyśle.
- **Wyślij do Hydrophone** (przy leadzie albo dla najwyżej 50 leadów zaznaczonych na liście) pokazuje dokładnie, co
  wychodzi, i pyta o lejek, etap i opiekuna. Hydrophone dodaje osobę i szansę. Odtąd etap i wartość prowadzi się tam, a
  lead ma link do szansy. Jeśli Hydrophone nie odpowiada, ADTsunami ponawia próby przez około 3 dni.
- Gdy szansa w Hydrophone zostanie wygrana albo przegrana, lead zmienia się tak samo, razem z wartością, więc statystyki
  pokazują klientów i przychód. **Dopasuj etapy** na karcie Hydrophone mówi, co znaczą tu pozostałe etapy.
- **Dodaj do kampanii** (przy leadzie z adresem e-mail) dodaje osobę do kampanii w MailOcean. Okno pokazuje stan
  kampanii, zgody z formularza i to, co wychodzi, a wysyłający musi potwierdzić, że zespół ma podstawę do pisania do tej
  osoby. MailOcean przyjmuje osoby tylko, gdy ktoś to tam włączy, i odrzuca zablokowane adresy.
- Nagrania rozmów trafiają do Hydrophone tylko po wybraniu: w oknie wysyłki albo pojedynczo przy nagraniu, razem z
  transkrypcją i podsumowaniem. Hydrophone pobiera plik i zachowuje własną kopię.
- **Usuń dane osobowe** przy leadzie zawiadamia też aplikacje, które go dostały, i ktoś decyduje tam o usunięciu. Osoba
  usunięta w Hydrophone albo MailOcean zostaje tu leadem i nikt nie dostaje o tym informacji. Kto wysyła ją tam
  ponownie, widzi, kiedy ją usunięto: tego samego leada tamta aplikacja już nie przyjmie, a inny lead z tym samym
  e-mailem lub telefonem wyjdzie tylko po zaznaczeniu, dopóki dane pierwszego leada są jeszcze tutaj.

### Slack i powiadomienia

W **Obsługa leadów** ustawiasz:
- kto dostaje nowe leady,
- przypomnienie przed spotkaniem,
- Incoming Webhook Slacka dla kanału zespołu.

Każdy członek zespołu sam wybiera na stronie **Konto**, jakie e-maile chce dostawać.

## Polecenia

| Cel | Polecenie |
|---|---|
| Instalacja zależności | `pnpm install --frozen-lockfile` |
| Serwer deweloperski / worker | `pnpm dev`, `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` |
| Lint / typy | `pnpm lint`, `pnpm typecheck` |
| Testy jednostkowe | `pnpm test` |
| Testy bazy (przy działającym lokalnym stosie) | `pnpm test:db` |
| Testy smoke / end-to-end (przy działającym lokalnym stosie) | `pnpm test:smoke`, `pnpm test:e2e` |
| Wszystkie testy bieżącego commita, na własnych kontenerach | `scripts/gate.sh` |
| Nowa migracja po zmianie `src/db/schema.ts` | `pnpm db:generate` |
| Utworzenie członka zespołu | `docker compose exec web node cli.mjs create-member --email <email> --name <imię>` |
| Jedna runda synchronizacji teraz | `docker compose exec web node cli.mjs ads-sync` |
| Plan menedżera AI teraz, bez tekstów od AI, i autopilot | `docker compose exec web node cli.mjs manager-run [--account <id>]` |
| Sprawdzenie reguł alertów teraz | `docker compose exec web node cli.mjs evaluate-alerts` |
| Wysłanie podsumowania członkowi teraz | `docker compose exec web node cli.mjs send-digest --email <email> --period daily` |

Testy end-to-end działają na lokalnym stosie. Żeby przetestować inny adres, ustaw `BASE_URL`. `scripts/gate.sh`
nie potrzebuje działającego stosu: buduje obraz, uruchamia osobny stos dla każdej części testów end-to-end, prowadzi
wszystkie testy naraz i kończy się na czerwono, gdy któryś się nie uda. Potrzebuje Linuksa, Dockera, ffmpeg i około 9 GB wolnej
pamięci, a na koniec usuwa swoje kontenery.

Konwencje i układ
kodu dla osób rozwijających projekt są w [AGENTS.md](AGENTS.md) (po angielsku).

## Wdrożenie

Na serwerze sam `compose.yaml` to stos produkcyjny: `web` i `worker` z jednego obrazu, z health checkami. Potrzebuje
istniejącej bazy PostgreSQL 18 i zmiennych środowiskowych opisanych niżej.

1. Utwórz bazę PostgreSQL i włącz regularne kopie zapasowe. W bazie są leady.
   Kopię rób też z wolumenu `recordings`: nagrania rozmów i własne filmy są tylko tam, a kopia bazy przywróci transkrypcje bez
   plików. Zostaw mu miejsce: nagranie zajmuje do 1 GB, filmy zespołu do 2 GB, a 1 GB zawsze zostaje wolny. Poniżej tej
   granicy aplikacja nie przyjmuje plików i nie robi raportów PDF.
   Przywróć bazę, zanim uruchomisz worker, bo usuwa on pliki, których baza nie zna; zostawia je, i raz dziennie zapisuje to
   w logu, tylko gdy nie ma żadnego leada albo gdy to pliki ponad 20 nagrań.
   Zanim przywrócisz starszą bazę, skopiuj wolumen: nie zna ona nagrań zrobionych później. Gdy masz pewność, że nowsza baza
   nie wróci, usuń ręcznie pliki, o których pisze log: aplikacja już do nich nie sięga, także gdy ktoś prosi o usunięcie
   swoich danych.
   Przywrócona kopia zawiera też osoby, których dane osobowe usunięto po jej zrobieniu: trzeba je usunąć ponownie.
2. Ustaw `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` i `ENCRYPTION_KEYS`.
3. Wdróż `compose.yaml`. Przed `web` (port 3000 w kontenerze) postaw reverse proxy z https.
4. Utwórz pierwszego członka zespołu w kontenerze web: `node cli.mjs create-member --email <email> --name <imię>`.
5. Sprawdź `https://<twoja-domena>/api/health`. Odpowiedź to `{"ok":true,"db":"up","worker":"up"}`. `"worker":"down"`
   oznacza, że worker od 5 minut nie daje znaku życia: wyniki, alerty, raporty i teksty od AI stoją, a przyczyna jest w jego
   logu. Status odpowiedzi zostaje 200, bo sama strona działa, więc w monitoringu szukaj tekstu `"worker":"up"`.

Wzorcowe wdrożenie działa na [Coolify](https://coolify.io):
- build pack Docker Compose z `/compose.yaml`,
- Postgres zarządzany przez Coolify z codzienną kopią zapasową,
- zmienne ustawione w środowisku aplikacji, a pierwszy członek zespołu utworzony z Terminala kontenera web.

## Zmienne środowiskowe

| Nazwa | Znaczenie |
|---|---|
| `DATABASE_URL` | Adres połączenia z PostgreSQL dla web i workera. |
| `BETTER_AUTH_SECRET` | Sekret do podpisywania sesji, co najmniej 32 losowe znaki (tylko web). |
| `BETTER_AUTH_URL` | Publiczny adres aplikacji. Wynikają z niego linki w zaproszeniach i resetach hasła, adresy webhooków i powrotów oraz bezpieczeństwo ciasteczek. |
| `ENCRYPTION_KEYS` | Klucze do zapisanych sekretów w formacie `<id>:<base64 z 32 bajtów>`, oddzielone przecinkami, najnowszy pierwszy. Przy rotacji dodaj nowy klucz na początku i zostaw stare. |
| `RECORDINGS_DIR` | Folder na nagrania rozmów, własne filmy i raporty PDF, dla web i workera. Domyślnie `/data/recordings`, czyli wolumen z `compose.yaml`. Ustaw tylko, gdy uruchamiasz aplikację poza Dockerem. |
| `POSTGRES_PASSWORD` | Tylko lokalny stos: hasło dołączonego Postgresa (hex albo litery i cyfry, bo trafia do `DATABASE_URL`). |
| `COMPOSE_FILE` | Tylko lokalny stos: `compose.yaml:compose.dev.yaml`. Na serwerze pomiń. |

`compose.dev.yaml` ustawia też zmienne tylko do testów (`ADS_TEST_HOST`, `META_GRAPH_URL`, `ZERNIO_API_URL`,
`RUNWARE_API_URL`, `OPENROUTER_API_URL`, `OAUTH_TEST_URL`, `SLACK_TEST_URL`, `INSECURE_MAIL_TEST_HOSTS`,
`OCEAN_TEST_HOSTS`, `OCEAN_TEST_BASE_URL`). Kierują aplikację do udawanego serwera i nigdy nie
są ustawiane na produkcji.

## Stan projektu

ADTsunami jest aktywnie rozwijany przez zespół OpenWave-AppWave. Wersje są numerowane według Semantic Versioning; przed
wersją 1.0.0 wersja minor może zmieniać działanie. Wydania są opisane na stronie [Releases](https://github.com/OpenWave-AppWave/ADTsunami/releases), a od
pierwszego wydania także w `CHANGELOG.md`.

Wydania przygotowuje [release-please](https://github.com/googleapis/release-please) na podstawie tytułów
scalonych pull requestów, pisanych według Conventional Commits. Zmiany od ostatniej wersji trafiają do jednego pull
requesta z wydaniem. Po jego scaleniu powstaje tag nowej wersji i wpis w `CHANGELOG.md`.

## Współtworzenie

ADTsunami to projekt open source, ale nie open contribution: możesz go używać, zmieniać i forkować na licencji MIT, ale
rozwija go wyłącznie zespół OpenWave-AppWave, a pull requesty spoza zespołu zamykamy bez przeglądu. Błędy zgłaszaj
i funkcje proponuj przez [formularze zgłoszeń](https://github.com/OpenWave-AppWave/ADTsunami/issues/new/choose), a pytania zadawaj w
[Discussions](https://github.com/OpenWave-AppWave/ADTsunami/discussions). Szczegóły (po angielsku): [CONTRIBUTING.md](CONTRIBUTING.md).

## Bezpieczeństwo

Podatności zgłaszaj prywatnie przez [prywatne zgłaszanie podatności](https://github.com/OpenWave-AppWave/ADTsunami/security/advisories/new), nigdy
w publicznym zgłoszeniu ani dyskusji. Potwierdzamy otrzymanie zgłoszenia w ciągu 5 dni roboczych. Szczegóły (po
angielsku): [SECURITY.md](.github/SECURITY.md).

## Licencja

[MIT](LICENSE)
