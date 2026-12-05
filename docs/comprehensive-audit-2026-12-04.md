# Комплексний аудит — 04.12.2026

## Первинне дослідження (до змін реалізації)

Перевірено структуру React/Fastify/SQLite, реєстрацію приватних API, маршрути
frontend, авторизацію, файлові операції/ZIP, процеси й команди, SQLite worker,
backup/restore, Telegram, ngrok, моніторинг і скрипти install/manage/maintenance.
Враховано попередні аудити й наявні тести; їхні попередні PASS не видаються за
новий прогін. Дані користувача не є тестовими fixtures.

Стан нижче — висновки за реалізацією, не результати виконання тестів.

| ID | Пріоритет | Проблема | План |
| --- | --- | --- | --- |
| A01 | P1 | Глобальні home/shared лишилися у файловому API після видалення standalone Files; /files/roots не використовується UI | Залишити файлові API лише в межах проєктів; home для адміністративного Terminal зберегти окремо |
| A02 | P1 | Захист публікації адміністративного порту ngrok не враховує фактичний порт listener при PORT override | Перевіряти реальний listener і збережений порт у create/start/restart |
| A03 | P1 | Не-UTF-8 файл декодується із заміною байтів і може бути зіпсований наступним Save | Відхиляти редагування непідтримуваного кодування; зберегти binary download |
| A04 | P2 | Атомарний Save створює новий файл з mode 0600, втрачаючи executable bit скрипта | Зберігати існуючі permission bits при заміні |
| A05 | P1 | Імпортований Node-репозиторій успадковує шаблонний index.js попри scripts.start у package.json | Визначати npm start для імпорту, якщо користувач не задав команду явно |
| A06 | P1 | Settings дозволяє зберегти порт панелі, вже призначений проєкту | Валідувати конфлікт до запису; аналогічно конфлікт з ngrok API |
| A07 | P2 | Frontend fetch не має дедлайну, а не-JSON відповідь показує технічну помилку | Обмежені таймаути з довшим бюджетом для install/backup; зрозумілі network/server errors |
| A08 | P2 | Паралельні login/setup/password-хешування проходять до перевірки завершених невдалих спроб | Обмежити одночасні дорогі auth-операції; зберегти чинний lockout |
| A09 | P1 | Немає явного видалення ngrok tunnel; видалення проєкту видаляє лише його запис у SQLite | Додати реальне Delete tunnel і очищення віддалених endpoint перед видаленням проєкту |
| A10 | P2 | Stop supervisor не має кінцевого дедлайну після ескалації сигналу; signal callback може кинути необроблений виняток | Обмежити очікування; не повідомляти stopped, якщо процес не завершився |
| A11 | P2 | Встановлення залежностей не використовує загальну чергу lifecycle проєкту | Серіалізувати install з Start/Stop/Delete/Rename |
| A12 | P2 | Немає технічної діагностики internalError; історія Git releases не обмежена під час запису | Безпечний обмежений журнал без body/секретів; retention releases |

Під час детальнішого проходу додано:

| ID | Пріоритет | Проблема | Результат |
| --- | --- | --- | --- |
| A13 | P2 | Windows update викликає npm без підтримки npm.cmd; перевірка збереження даних не охоплює backups | Використано спільний resolver npm, backups додано до захищених шляхів update і явного повного uninstall |
| A14 | P2 | SQL worker не обмежує число одночасних дочірніх процесів; exit без IPC-відповіді може лишити promise | Ліміт 4 workers, кінцевий timeout і звільнення слотів при exit/error |
| A15 | P2 | Видалення проєкту залишає ротації stdout/stderr/dependencies `.log.1` | Основні й ротовані файли очищаються також під час recovery |
| A16 | P2 | Project Details не повертається до Overview при URL без tab та не оновлює зовнішні зміни стану | Default tab, періодичне оновлення й захист від відповіді для попереднього project ID |
| A17 | P2 | Upload приймає некоректний base64; ліміт text рахував символи, а читання — байти | Строга base64-перевірка й узгоджений UTF-8 byte limit до запису |
| A18 | P3 | Windows node-pty іноді друкує AttachConsole failed при закритті PTY | Залишкова діагностика сторонньої бібліотеки; реальний shell і Ctrl+C пройшли перевірку |

Підтверджених P0 на цьому етапі немає. Це не гарантія відсутності вразливостей.
Зокрема проєкти й Terminal виконуються з правами користувача Termux: це
адміністративна панель, а не sandbox для недовірених застосунків.

## Межі та відсутні можливості

- Package Manager, Cron Jobs, Email, Webhooks як функція продукту, LocalXpose
  і Tailscale-інтеграція в маршрутах/меню не знайдені. Слово tailscale у
  ранжуванні реальних мережевих інтерфейсів не є інтеграцією; діагностика
  webhook-конфлікту Telegram потрібна чинному polling і не є Webhooks-модулем.
- `.env` має спеціальний екран із прихованими значеннями, але File Manager
  наразі дозволяє читати його напряму. Потрібно спрямувати секретні env-файли
  до явного Reveal/backup, а не приховувати це лише у frontend.
- HTTP/LAN лишається передбаченим режимом. HttpOnly/CSRF не захищають від
  перехоплення трафіку в недовіреній мережі. TLS і ізоляція процесів не
  заявляються реалізованими.
- Реальний Android/Termux, battery API, wake lock, OEM background restrictions,
  перезапуск Android та живі публічні інтеграції потребують пристрою/акаунтів.
  ADB у поточному середовищі не знайдено. Статус: NOT TESTED.
- SQL UI підтримує SQLite; довільні query-results обмежуються за кількістю й
  розміром. Текстовий редактор має ліміт 1 MiB, upload — 8 MiB, ZIP — 16 MiB.
  Зняття цих лімітів без потокової реалізації не є виправленням.
- Lint-команди в package scripts немає. TypeScript check є, але не називається lint.

## План виконання

1. A01/A02/A08 та захист env-файлів: API/security.
2. A03–A06, A09–A11: файли, конфігурація, процеси й інтеграції.
3. A07/A12: відновлення після збоїв, діагностика й обмеження ресурсів.
4. Termux/install/update: перевірка платформних припущень і документація Boot.
5. Точкове UI-покращення й єдині icon buttons; збереження Graphite & Blue.
6. Повний наявний check/test/build/smoke/browser-check один раз після змін;
   повторювати лише невдалі або змінені сценарії. Усі fixtures ізольовані.
7. Фінальні таблиці PASS / FAIL / NOT TESTED і залишкові обмеження.

## Вже виконана зовнішня перевірка

`npm audit --omit=dev --json`: **PASS**, 0 відомих advisories для runtime
залежностей за відповіддю registry у цьому проході. Це не аналіз власного коду.

Офіційні джерела Termux підтверджують окремий npm для nodejs-lts і пакет
python-ensurepip-wheels: [Node recipe](https://github.com/termux/termux-packages/blob/master/packages/nodejs-lts/build.sh),
[Python recipe](https://github.com/termux/termux-packages/blob/master/packages/python/build.sh).
Обмеження Android на фонові процеси описані у
[Termux README](https://github.com/termux/termux-app/blob/master/README.md).
Це перевірка документації, не PASS встановлення на телефоні.

## Результати після виправлень

### 1. Загальний стан

Виявлено **18 пунктів**: початкові 12 і ще 6 під час поглибленої перевірки.
Для **17 внесено виправлення**, **1 залишено** — A18, Windows ConPTY diagnostic.
Частина платформних перевірок нижче має NOT TESTED; кількість внесених
виправлень не означає 17 повністю підтверджених Android-сценаріїв.

Архітектуру Fastify/React/SQLite і Graphite & Blue збережено. Тести використовують
окремі тимчасові корені; проєкт SilentChat і користувацька база не є fixtures.

Після перевірок панель запущено штатним менеджером на порту 9000. Перевірено
HTTP 200 для HTML і обох актуальних JS/CSS entry assets. Користувацькі проєкти
не перезапускалися примусово.

### 2. Безпека

- Закрито глобальні файлові корені для File Manager. Видалено невикористовуваний
  `/api/files/roots`; home залишено лише для явно адміністративного Terminal.
- `.env` та секретні `.env.*` блокуються у generic read/download/write/actions;
  приклади `.env.example`/`.env.sample` дозволені. Звичайний folder ZIP виключає
  секретні env-файли. Спеціальний Environment Reveal і попереджений backup
  зберігають своє призначення.
- Фактичний порт listener захищено від непідтвердженої публікації ngrok навіть
  при `PORT` override. API надає UI ознаку необхідності підтвердження.
- Вартісні auth-операції обмежені двома одночасними хешуваннями; чинний
  lockout після невдалих паролів збережений.
- 89 приватних method/route-пар перевірено на відмову без сесії. Це перевірка
  захисту доступу, а не заява про повне функціональне тестування 89 операцій.
- Runtime і dev npm audit: 0 відомих advisories за відповіддю registry.

Невирішені межі безпеки: HTTP лише для довіреної LAN; Terminal і проєкти мають
права користувача Termux. Захист від викраденої активної bearer-cookie потребує
захищеного транспорту; існують timeout/revocation, але не обіцянка неможливості
повторного використання викраденого секрету. Це не sandbox для чужого коду.

### 3. Функціональність

| Модуль | Фактичний результат |
| --- | --- |
| Dashboard | Реальні метрики, LAN links, короткий список, події, переходи та адаптивна верстка перевірені браузером; недоступні OS-метрики лишаються null/Unavailable |
| Projects / Details | Створення, rename, lifecycle, Cards/Table/Details delete, exact-name/cancel, runtime recovery і autostart пройшли тести; імпорт Node підхоплює scripts.start; explicit command збережена |
| File Manager | Реальний CRUD, scoped search/delete, download, ZIP, захист шляхів/симлінків, UTF-8 validation і byte-exact upload/download. Некоректне кодування не перекодовується мовчки |
| Terminal | Справжній PTY/WebSocket, введення shell-команди в браузері, output, Ctrl+C довгої команди; backend тест також перевіряє закриття після відкликання сесії |
| Databases | SQLite CRUD/query/table pagination, відмова від доступу до внутрішньої бази та backup/restore пройшли тести. Workers обмежені й мають timeout |
| Backups | Реальні ZIP, local catalogue/retention, вибірковий restore, відкат помилки та persisted journal recovery пройшли перевірку |
| Monitoring / Network | Реальні доступні вимірювання, історія, IPv4/IPv6 групування, налаштування й responsive UI перевірені на Windows; Android sensors — NOT TESTED |
| Ngrok | Create/stop/delete через локальний тестовий HTTP API, захист admin port і очищення remote endpoints перед Delete project перевірені. Справжній Agent/публічний URL — NOT TESTED |
| Notifications / Telegram | Rules/read-all/outbox/retry/menu/backup paths пройшли backend та browser tests; транспорт Telegram у тестах підмінений |
| Settings | Усі сім вкладок, URL/history/keyboard, dark/light, збереження параметрів через API, відновлення після reload перевірені; конфлікти портів відхиляються до запису |

При недоступному API ngrok видалення проєкту з зареєстрованим тунелем
зупиняється з помилкою: система не вдає, що публічний endpoint видалено.
Потрібно відновити доступ до Agent і повторити дію.

### 4. Termux / Android

- Перевірено платформні гілки шляхів, сигналів, PTY, npm resolver і install
  package list. Windows-специфічна зупинка не виконується на Android.
- README доповнено opt-in Termux:Boot, autostart після reboot і межами wake lock.
  Boot script на пристрій не встановлювався; живлення/Android налаштування не
  змінювалися. Офіційне джерело: [Termux:Boot](https://github.com/termux/termux-boot).
- Поточне середовище: Windows x64, Node 24.14.0, SQLite 3.51.2, Python 3.11.9,
  Git 2.41.0.windows.3. Doctor повідомив bash/ngrok unavailable.
- Реальний ARM64 PTY, Ctrl+D/Tab/Esc у Termux, battery/temperature, Wake Lock,
  LAN з іншого пристрою, фонова робота та Android reboot: **NOT TESTED**.
- Збереження executable bits реалізовано; POSIX-тест коректно пропущено на Windows.

### 5. UI/UX

- Збережено структуру сторінок, палітру, спільні компоненти й dark/light.
- Refresh/Search/Copy/Rename-Move/Delete у File Manager використовують спільні
  SVG-іконки, title, aria-label і наявні touch targets. Основні дії створення
  й завантаження залишено текстовими.
- Захищений env-файл має перехід до відповідної вкладки замість доступного
  generic download; заблоковані дії позначені disabled.
- Ngrok отримав реальну кнопку Delete з підтвердженням і коректне підтвердження
  для нестандартного адміністративного порту.
- Project Details відновлює Overview за URL без tab і оновлює стан з backend.
- Спільний API client має дедлайни, зрозумілу не-JSON/network помилку та
  об'єднання однакових паралельних GET. Mutation автоматично не повторюється.

Перевірені desktop viewport: **1366×768, 1440×900, 1600×900, 1920×1080,
2560×1440**; додатково **393×851**. Обхід усіх основних сторінок і project tabs
автоматичний; вибрані screenshots перевірені візуально. Це не ручна перевірка
кожної можливої комбінації станів.

Нові скриншоти:
[File Manager desktop](../temp/audit-files-1440.png),
[File Manager mobile](../temp/audit-files-393.png),
[реальний Terminal](../temp/layout-terminal-desktop.png),
[Dashboard](../temp/preview-desktop.png),
[Monitoring](../temp/layout-monitoring-desktop.png),
[Settings desktop](../temp/preview-settings-desktop.png),
[Settings mobile](../temp/preview-settings-mobile.png).
Скріншоти зроблено на ізольованій панелі з явно названим qa-node; метрики
походять із системи, а не вигаданих значень.

### 6. Код і зміни

Backend:
[auth](../backend/src/auth.ts), [paths](../backend/src/paths.ts),
[files](../backend/src/files.ts), [archive](../backend/src/archive.ts),
[system](../backend/src/system.ts), [application errors](../backend/src/app.ts),
[SQLite routes](../backend/src/databases/routes.ts),
[ngrok](../backend/src/integrations/ngrok.ts),
[project routes](../backend/src/projects/routes.ts),
[manager](../backend/src/projects/manager.ts),
[supervisor](../backend/src/projects/supervisor.ts),
[Git history](../backend/src/projects/git.ts).

Frontend:
[API client](../frontend/src/api.ts), [icons](../frontend/src/Icon.tsx),
[Files](../frontend/src/pages/Files.tsx), [Integrations](../frontend/src/pages/Integrations.tsx),
[Project](../frontend/src/pages/Project.tsx), [messages](../shared/messages.json).

Перевірки/документація:
[нові regression tests](../backend/test/audit-hardening.test.ts),
[project tests](../backend/test/projects.test.ts),
[monitor test](../backend/test/monitor-notifications.test.ts),
[browser checks](../scripts/browser-check.mjs),
[maintenance](../scripts/maintenance.mjs), [README](../README.md),
[architecture](./architecture.md), цей звіт.

Наявні незакомічені зміни попереднього проходу Telegram/Settings збережено;
вони не видаються за нові зміни цього аудиту. Нових dependency-пакетів або
масової міграції SQLite не додано. Видалено лише невикористовуваний endpoint
переліку глобальних файлових коренів. Заборонених шести продуктових модулів
у поточному застосунку немає.

### 7. Тести

| Перевірка | Статус | Доказ / межа |
| --- | --- | --- |
| `npm run check` | PASS | Backend + frontend TypeScript |
| `npm test` | PASS | 60 passed, 0 failed; 1 skipped POSIX-only test, не зарахований як PASS |
| `npm run build` | PASS | Свіжий backend/dist і frontend/dist; наявні bundle/import warnings |
| `npm run smoke` | PASS | Ізольований production startup, HTML, setup, private API |
| `npm run browser-check` | PASS | Реальні файли/SQLite/ZIP/processes; усі заявлені viewport; shell input і Ctrl+C; 502→зрозуміла помилка→reload recovery |
| `node scripts/settings-check.mjs` | PASS | Сім вкладок, persistent API saves, URL/history, theme, desktop/mobile |
| `npm run doctor` | PASS | Host probe; відсутність bash/ngrok чесно показана, Android acceptance не заявлена |
| `npm audit --omit=dev --json`, `npm audit --json` | PASS | 0 відомих advisories runtime і всіх залежностей |
| Lint | NOT TESTED | Команди/налаштованого linter немає; вигадану npm-команду не додано |
| POSIX mode після Save | NOT TESTED | Тест пропущений на Windows; потрібен Linux/Termux |
| Real Telegram / ngrok public service | NOT TESTED | Без реальної відправки/публікації; тести перевіряють protocol fixtures |
| Android restart/background/battery | NOT TESTED | Реального пристрою в цьому середовищі немає |
| Багатодобова робота / фізичний disk-full / power-loss | NOT TESTED | Є обмежені журнали, timeouts і regression failure/recovery cases, але не фізична тривала перевірка |
| Фізично пошкоджена основна SQLite | NOT TESTED | Не імітували на даних користувача; автоматичне руйнівне «лікування» не додається |

Початковий повний прогін мав 1 FAIL через сторонню реальну подію highCpu в
тесті маршрутизації notification. Тест обмежено своїм source; фінальний повний
прогін пройшов. Початковий browser-run надсилав команду одразу після Ctrl+C,
поки PowerShell очищував input; очікування нового shell prompt виправлено,
фінальна перевірка пройшла. Це зміни test synchronization, не приховування
результатів або підміна PTY.

### 8. Залишкові проблеми

1. A18: Windows node-pty може надрукувати AttachConsole failed під час cleanup.
   Parent-процес і перевірені сценарії працюють; залежність не патчилась навмання.
2. Android/Termux acceptance і зовнішні інтеграції залишаються NOT TESTED,
   а не PASS на підставі Windows або тестового HTTP-сервера.
3. Наявні build warnings щодо CodeMirror chunk і mixed imports збережені.
   Великого рефакторингу тільки заради зникнення попередження не зроблено.
4. Після code update старі живі supervisors зберігають завантажений код до свого
   завершення; перезапуск панелі спеціально не обриває користувацькі проєкти.
5. Ліміти файлів/ZIP та вимога зупинених проєктів для консистентного restore
   лишаються явними. Вони не замінені небезпечним копіюванням активних даних.
